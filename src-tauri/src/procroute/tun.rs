//! 左路 TUN 进程分流（三端通用纯逻辑，无循环依赖）：
//! - 为 `config_gen` 生成 mihomo `PROCESS-PATH` / `PROCESS-NAME` 规则与安全别名组；
//! - 为 `core/apply` 计算配置重载后需要断开存量连接的受影响进程；
//! - 从 mihomo `/connections` 快照反哺单应用实时速率（`Flow`）与新进程路径（`LearnedPath`）。

use std::collections::{BTreeMap, HashSet};

use routa_procsvc_proto::{guard_path_problem, Flow, LearnedPath, ProcessKind};

use super::decide::spec_id;
use super::learn::{self, exe_key};
use crate::core::api::Conn;
use crate::model::health::{ExitStatus, Health};
use crate::model::hidden::rule_listener;
use crate::model::normalize::normalize_exe_path;
use crate::model::{ExitId, Model, NodeRef, ProcessEntry, ProcessRuleId};

/// 写入 mihomo `proxy-groups` 的安全别名组（避免用户出口名含逗号破坏规则语法）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TunAliasGroup {
    pub alias: String,
    pub exit_name: String,
}

/// 供 `EffectivePlan` 做 diff 断旧连接的规则快照。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PlannedTunRule {
    pub processes: Vec<ProcessEntry>,
    /// 真实出口名或 `"REJECT"`。
    pub target: String,
    pub exit_fingerprint: u64,
    pub reset_on_change: bool,
}

/// `tun_rules` 的完整产出。
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct TunRulePlan {
    pub alias_groups: Vec<TunAliasGroup>,
    /// 按优先级排好的 mihomo 规则行（`PROCESS-PATH` 优先于 `PROCESS-NAME`）。
    pub rules: Vec<String>,
    pub planned: BTreeMap<ProcessRuleId, PlannedTunRule>,
}

/// 平台感知的路径/进程名比较键：Windows 不区分大小写且统一反斜杠，非 Windows 保持大小写敏感。
fn match_key(s: &str) -> String {
    #[cfg(windows)]
    {
        normalize_exe_path(s).to_lowercase()
    }
    #[cfg(not(windows))]
    {
        s.trim().to_string()
    }
}

fn file_name_of(path: &str) -> &str {
    path.rsplit(['\\', '/']).next().unwrap_or(path)
}

/// 生成供 `config_gen::generate_for_capture` 使用的进程分流规则与别名组。
/// 精确路径规则（`PROCESS-PATH`）始终排在按进程名规则（`PROCESS-NAME`）之前。
pub fn tun_rules(
    model: &Model,
    health: &Health,
    fingerprints: &BTreeMap<ExitId, u64>,
) -> TunRulePlan {
    let mut alias_groups = Vec::new();
    let mut path_rules = Vec::new();
    let mut name_rules = Vec::new();
    let mut planned = BTreeMap::new();

    for rule in model.process_routing.rules.iter().filter(|r| r.user_enabled) {
        let resolved = rule
            .node
            .as_ref()
            .and_then(|_| rule_listener(model, rule))
            .and_then(|l| l.exit.as_ref())
            .and_then(|eid| model.exits.iter().find(|e| &e.id == eid))
            .filter(|e| {
                health
                    .exits
                    .get(&e.id)
                    .is_some_and(|h| h.status == ExitStatus::Ok)
            })
            .and_then(|e| fingerprints.get(&e.id).map(|&fp| (e.name.as_str(), fp)));

        let (rule_target, target_name, exit_fingerprint) = match resolved {
            Some((exit_name, fp)) => {
                let alias = format!("__proc_{}", rule.id.0);
                alias_groups.push(TunAliasGroup {
                    alias: alias.clone(),
                    exit_name: exit_name.to_string(),
                });
                (alias, exit_name.to_string(), fp)
            }
            None => ("REJECT".to_string(), "REJECT".to_string(), 0),
        };

        for p in &rule.processes {
            match p.kind {
                ProcessKind::Path => {
                    path_rules.push(format!("PROCESS-PATH,{},{}", p.value, rule_target));
                }
                ProcessKind::Name => {
                    name_rules.push(format!("PROCESS-NAME,{},{}", p.value, rule_target));
                }
            }
        }

        planned.insert(
            rule.id.clone(),
            PlannedTunRule {
                processes: rule.processes.clone(),
                target: target_name,
                exit_fingerprint,
                reset_on_change: rule.reset_on_change,
            },
        );
    }

    let mut rules = Vec::with_capacity(path_rules.len() + name_rules.len());
    rules.extend(path_rules);
    rules.extend(name_rules);

    TunRulePlan { alias_groups, rules, planned }
}

/// 用于判断 `mutate_process_routing` 在 TUN 开启时是否需要热重载 mihomo
/// （忽略 `name` / `learned` 等不影响 mihomo 规则的字段）。
pub fn rules_signature(model: &Model) -> Vec<(ProcessRuleId, Vec<ProcessEntry>, Option<NodeRef>, bool)> {
    model
        .process_routing
        .rules
        .iter()
        .filter(|r| r.user_enabled)
        .map(|r| (r.id.clone(), r.processes.clone(), r.node.clone(), r.reset_on_change))
        .collect()
}

/// 对比新旧 `EffectivePlan::tun_rules`，返回配置重载后需要断开存量连接的进程条目。
/// 仅包含发生变更（新增、删除、进程列表变化或目标/指纹变化）且 `reset_on_change == true` 的规则。
pub fn affected_tun_processes(
    old: &BTreeMap<ProcessRuleId, PlannedTunRule>,
    new: &BTreeMap<ProcessRuleId, PlannedTunRule>,
) -> Vec<ProcessEntry> {
    let mut out = Vec::new();
    let mut seen: HashSet<(ProcessKind, String)> = HashSet::new();
    let mut push_entries = |entries: &[ProcessEntry]| {
        for e in entries {
            if seen.insert((e.kind, match_key(&e.value))) {
                out.push(e.clone());
            }
        }
    };

    for (id, n) in new {
        let changed = match old.get(id) {
            None => true,
            Some(o) => {
                o.processes != n.processes
                    || o.target != n.target
                    || o.exit_fingerprint != n.exit_fingerprint
            }
        };
        if changed && n.reset_on_change {
            push_entries(&n.processes);
            if let Some(o) = old.get(id) {
                push_entries(&o.processes);
            }
        }
    }
    for (id, o) in old {
        if !new.contains_key(id) && o.reset_on_change {
            push_entries(&o.processes);
        }
    }
    out
}

/// 判断一条 mihomo `/connections` 连接是否命中指定进程条目。
pub fn conn_matches_entry(conn: &Conn, entry: &ProcessEntry) -> bool {
    let want = match_key(&entry.value);
    if want.is_empty() {
        return false;
    }
    match entry.kind {
        ProcessKind::Path => {
            !conn.metadata.process_path.is_empty() && match_key(&conn.metadata.process_path) == want
        }
        ProcessKind::Name => {
            let proc_name = if !conn.metadata.process.is_empty() {
                conn.metadata.process.as_str()
            } else if !conn.metadata.process_path.is_empty() {
                file_name_of(&conn.metadata.process_path)
            } else {
                return false;
            };
            match_key(proc_name) == want
        }
    }
}

/// 将一条 mihomo 连接归属到命中的启用进程规则（`Path` 精确匹配优先于 `Name`）。
pub fn match_connection_rule(model: &Model, conn: &Conn) -> Option<ProcessRuleId> {
    let enabled = || model.process_routing.rules.iter().filter(|r| r.user_enabled);
    for r in enabled() {
        if r.processes
            .iter()
            .any(|p| p.kind == ProcessKind::Path && conn_matches_entry(conn, p))
        {
            return Some(r.id.clone());
        }
    }
    for r in enabled() {
        if r.processes
            .iter()
            .any(|p| p.kind == ProcessKind::Name && conn_matches_entry(conn, p))
        {
            return Some(r.id.clone());
        }
    }
    None
}

/// 将命中进程规则的 mihomo `/connections` 转为 `Flow`，供 `Rates` 算速率与前端展示。
pub fn conn_to_flows(model: &Model, conns: &[Conn]) -> Vec<Flow> {
    let mut out = Vec::new();
    for c in conns {
        let Some(rule_id) = match_connection_rule(model, c) else { continue };
        let host = if !c.metadata.host.is_empty() {
            c.metadata.host.clone()
        } else {
            c.metadata.destination_ip.clone()
        };
        let port = c.metadata.destination_port.parse::<u16>().unwrap_or(0);
        let udp = c.metadata.network.eq_ignore_ascii_case("udp");
        let exe_path = (!c.metadata.process_path.is_empty()).then(|| c.metadata.process_path.clone());
        out.push(Flow {
            pid: 0,
            rule_id: Some(rule_id.0),
            exe_path,
            host,
            port,
            udp,
            age_ms: None,
            sent: c.upload,
            received: c.download,
        });
    }
    out
}

/// 从 mihomo `/connections` 中为处于学习状态的规则（`Name + on_fault=Block`）提取新进程路径。
pub fn learn_from_connections(model: &Model, conns: &[Conn]) -> Vec<LearnedPath> {
    let mut out = Vec::new();
    let mut seen: HashSet<(String, String)> = HashSet::new();
    for c in conns {
        if c.metadata.process_path.is_empty() {
            continue;
        }
        let Some(rule_id) = match_connection_rule(model, c) else { continue };
        let Some(rule) = model.process_routing.rules.iter().find(|r| r.id == rule_id) else {
            continue;
        };
        if !learn::is_learning(rule) {
            continue;
        }
        let path = normalize_exe_path(&c.metadata.process_path);
        for p in rule.processes.iter().filter(|p| p.kind == ProcessKind::Name) {
            if guard_path_problem(&p.value, &path).is_none() {
                let sid = spec_id(&rule.id, &p.value);
                if seen.insert((sid.clone(), exe_key(&path))) {
                    out.push(LearnedPath { rule_id: sid, path: path.clone() });
                }
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;

    use routa_procsvc_proto::FaultPolicy;

    use super::*;
    use crate::core::api::ConnMeta;
    use crate::model::health::ExitHealth;
    use crate::model::{
        ManualNode, ManualNodeId, ManualNodeKind, ProcessRule,
    };

    fn model_with_rules() -> (Model, Health, BTreeMap<ExitId, u64>) {
        let mut m = Model::default();
        m.manual_nodes.push(ManualNode {
            id: ManualNodeId("n1".into()),
            name: "节点1".into(),
            groups: vec![],
            kind: ManualNodeKind::Proxy {
                raw: serde_json::json!({"name": "n1", "type": "ss", "server": "1.1.1.1", "port": 443}),
            },
        });
        let n1 = NodeRef::Manual { manual_id: ManualNodeId("n1".into()) };
        // r1: Name rule, r2: Path rule (defined AFTER r1 to test Path-first ordering)
        m.process_routing.rules.push(ProcessRule {
            id: ProcessRuleId("r1".into()),
            name: "按名".into(),
            processes: vec![ProcessEntry::name("ChatGPT.exe")],
            node: Some(n1.clone()),
            on_fault: FaultPolicy::Block,
            reset_on_change: true,
            user_enabled: true,
            ..Default::default()
        });
        m.process_routing.rules.push(ProcessRule {
            id: ProcessRuleId("r2".into()),
            name: "按路径".into(),
            processes: vec![ProcessEntry::path(r"C:\Apps\ChatGPT.exe")],
            node: Some(n1),
            on_fault: FaultPolicy::Direct,
            reset_on_change: true,
            user_enabled: true,
            ..Default::default()
        });
        m.process_routing.rules.push(ProcessRule {
            id: ProcessRuleId("r3".into()),
            name: "未选节点".into(),
            processes: vec![ProcessEntry::name("bad.exe")],
            node: None,
            on_fault: FaultPolicy::Direct,
            reset_on_change: true,
            user_enabled: true,
            ..Default::default()
        });
        crate::model::hidden::reconcile_hidden_listeners(&mut m);

        let mut exits = HashMap::new();
        let mut fps = BTreeMap::new();
        for e in &m.exits {
            exits.insert(
                e.id.clone(),
                ExitHealth {
                    status: ExitStatus::Ok,
                    effective_members: vec![],
                    missing_members: vec![],
                    interface: None,
                },
            );
            fps.insert(e.id.clone(), 12345);
        }
        let health = Health { exits, listeners: HashMap::new() };
        (m, health, fps)
    }

    #[test]
    fn tun_rules_orders_path_before_name_and_rejects_missing_node() {
        let (m, h, fps) = model_with_rules();
        let plan = tun_rules(&m, &h, &fps);
        assert_eq!(
            plan.rules,
            vec![
                r"PROCESS-PATH,C:\Apps\ChatGPT.exe,__proc_r2",
                "PROCESS-NAME,ChatGPT.exe,__proc_r1",
                "PROCESS-NAME,bad.exe,REJECT",
            ]
        );
        assert_eq!(plan.alias_groups.len(), 2);
        assert_eq!(plan.planned.len(), 3);
    }

    #[test]
    fn affected_tun_processes_respects_reset_on_change_and_diffs_properly() {
        let (m, h, mut fps) = model_with_rules();
        let old = tun_rules(&m, &h, &fps).planned;
        assert!(affected_tun_processes(&old, &old).is_empty());

        // 改变出口指纹应命中所有 reset_on_change=true 的规则
        for v in fps.values_mut() {
            *v = 99999;
        }
        let new = tun_rules(&m, &h, &fps).planned;
        let affected = affected_tun_processes(&old, &new);
        assert_eq!(affected.len(), 2); // r1 & r2 changed; r3 is REJECT with fp=0
    }

    #[test]
    fn conn_matching_flows_and_learning_prefer_path_over_name() {
        let (m, _, _) = model_with_rules();
        let c_path = Conn {
            id: "1".into(),
            chains: vec![],
            upload: 100,
            download: 200,
            metadata: ConnMeta {
                process: "ChatGPT.exe".into(),
                process_path: r"c:\apps\chatgpt.exe".into(),
                host: "api.openai.com".into(),
                destination_port: "443".into(),
                network: "tcp".into(),
                ..Default::default()
            },
        };
        let c_other = Conn {
            id: "2".into(),
            chains: vec![],
            upload: 50,
            download: 60,
            metadata: ConnMeta {
                process: "ChatGPT.exe".into(),
                process_path: r"C:\Other\ChatGPT.exe".into(),
                host: "chat.openai.com".into(),
                destination_port: "443".into(),
                network: "udp".into(),
                ..Default::default()
            },
        };

        assert_eq!(match_connection_rule(&m, &c_path), Some(ProcessRuleId("r2".into())));
        assert_eq!(match_connection_rule(&m, &c_other), Some(ProcessRuleId("r1".into())));

        let flows = conn_to_flows(&m, &[c_path.clone(), c_other.clone()]);
        assert_eq!(flows.len(), 2);
        assert_eq!(flows[0].rule_id.as_deref(), Some("r2"));
        assert!(!flows[0].udp);
        assert_eq!(flows[1].rule_id.as_deref(), Some("r1"));
        assert!(flows[1].udp);

        // 只有命中 Name+Block 规则 r1 的 c_other 会产出学习路径
        let learned = learn_from_connections(&m, &[c_path, c_other]);
        assert_eq!(
            learned,
            vec![LearnedPath {
                rule_id: "r1|chatgpt.exe".into(),
                path: r"C:\Other\ChatGPT.exe".into(),
            }]
        );
    }
}

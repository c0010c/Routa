//! 应用规则的纯函数变换：冲突检测、启用、停用、与列表同步。

use super::catalog::{Catalog, CatalogApp};
use crate::model::normalize::fold_exe_key;
use crate::model::types::{RuleTarget, ProcessEntry, ProcessKind, ProcessRouting, ProcessRule, ProcessRuleId};
use crate::model::validate::{process_file_name, process_rule_label};
use serde::Serialize;

#[derive(Serialize, Clone, Debug, PartialEq, specta::Type)]
pub struct AppConflict {
    pub rule_id: ProcessRuleId,
    pub rule_name: String,
    pub process: String,
    pub removes_rule: bool,
}

pub fn app_rule<'a>(pr: &'a ProcessRouting, app_id: &str) -> Option<&'a ProcessRule> {
    pr.rules.iter().find(|r| r.app_id.as_deref() == Some(app_id))
}

/// 将应用配置里的进程字符串解析为 Name 或 Path 条目（兼容历史纯进程名配置）。
pub(crate) fn entry_from_str(raw: &str) -> ProcessEntry {
    let v = raw.trim();
    if v.contains('\\') || v.contains('/') || v.contains(':') {
        ProcessEntry::path(v)
    } else {
        ProcessEntry::name(v)
    }
}

/// 条目是否指向进程名 `process`：进程名直接比，路径比文件名；按平台大小写规则判同。
fn entry_matches(e: &ProcessEntry, process: &str) -> bool {
    let name = match e.kind {
        ProcessKind::Name => e.value.as_str(),
        ProcessKind::Path => process_file_name(&e.value),
    };
    fold_exe_key(process) == fold_exe_key(name)
}

fn entry_conflicts_with(manual: &ProcessEntry, app_entry: &ProcessEntry) -> bool {
    match app_entry.kind {
        ProcessKind::Name => entry_matches(manual, &app_entry.value),
        ProcessKind::Path => {
            manual.kind == ProcessKind::Path
                && fold_exe_key(&manual.value) == fold_exe_key(&app_entry.value)
        }
    }
}

fn entry_conflicts(e: &ProcessEntry, app: &CatalogApp) -> bool {
    app_entries(app).iter().any(|p| entry_conflicts_with(e, p))
}

pub fn conflicts(pr: &ProcessRouting, app: &CatalogApp) -> Vec<AppConflict> {
    let mut out = vec![];
    for r in pr.rules.iter().filter(|r| r.app_id.is_none()) {
        let hits: Vec<&ProcessEntry> = r.processes.iter().filter(|e| entry_conflicts(e, app)).collect();
        let removes_rule = !hits.is_empty() && hits.len() == r.processes.len();
        for e in hits {
            out.push(AppConflict {
                rule_id: r.id.clone(),
                rule_name: process_rule_label(r),
                process: e.value.clone(),
                removes_rule,
            });
        }
    }
    out
}

fn app_entries(app: &CatalogApp) -> Vec<ProcessEntry> {
    app.processes.iter().map(|p| entry_from_str(p)).collect()
}

/// 移除冲突条目（规则变空就删除），插入或更新应用规则（node、processes、on_fault、name、
/// reset_on_change=true、user_enabled=true）。返回被整条删除的规则 id。
pub fn enable(pr: &mut ProcessRouting, app: &CatalogApp, target: RuleTarget) -> Vec<ProcessRuleId> {
    let mut removed = vec![];
    for r in pr.rules.iter_mut().filter(|r| r.app_id.is_none()) {
        let before = r.processes.len();
        r.processes.retain(|e| !entry_conflicts(e, app));
        if before > 0 && r.processes.is_empty() {
            removed.push(r.id.clone());
        }
    }
    pr.rules.retain(|r| !removed.contains(&r.id));

    let idx = match pr.rules.iter().position(|r| r.app_id.as_deref() == Some(app.id.as_str())) {
        Some(i) => i,
        None => {
            pr.rules.push(ProcessRule { app_id: Some(app.id.clone()), reset_on_change: true, ..ProcessRule::default() });
            pr.rules.len() - 1
        }
    };
    let r = &mut pr.rules[idx];
    r.name = app.name.clone();
    r.processes = app_entries(app);
    r.on_fault = if target == RuleTarget::Direct { crate::model::FaultPolicy::Direct } else { app.on_fault.clone() };
    r.target = Some(target);
    r.user_enabled = true;

    removed
}

pub fn disable(pr: &mut ProcessRouting, app_id: &str) {
    if let Some(r) = pr.rules.iter_mut().find(|r| r.app_id.as_deref() == Some(app_id)) {
        r.user_enabled = false;
    }
}

/// 让现有应用规则跟上列表：更新 name/processes/on_fault；删除列表里已经没有的应用的规则。返回是否有改动。
/// 列表新增的进程若已在手动规则里（进程名或路径的文件名），先不加入，免得整次同步因校验失败作废；
/// 用户下次开启该应用时由冲突确认移走。全被占用时保留现有进程，避免规则变空。
pub fn sync_with_catalog(pr: &mut ProcessRouting, catalog: &Catalog) -> bool {
    let before = pr.rules.len();
    pr.rules.retain(|r| match &r.app_id {
        Some(id) => catalog.apps.iter().any(|a| &a.id == id),
        None => true,
    });
    let mut changed = pr.rules.len() != before;
    let manual: Vec<ProcessEntry> =
        pr.rules.iter().filter(|r| r.app_id.is_none()).flat_map(|r| r.processes.iter().cloned()).collect();
    for r in pr.rules.iter_mut() {
        let Some(app) = r.app_id.as_ref().and_then(|id| catalog.apps.iter().find(|a| &a.id == id)) else {
            continue;
        };
        let free: Vec<ProcessEntry> = app_entries(app)
            .into_iter()
            .filter(|p| !manual.iter().any(|e| entry_conflicts_with(e, p)))
            .collect();
        let entries = if free.is_empty() { r.processes.clone() } else { free };
        let on_fault = if matches!(r.target, Some(crate::model::RuleTarget::Direct)) {
            crate::model::FaultPolicy::Direct
        } else {
            app.on_fault.clone()
        };
        if r.name != app.name || r.processes != entries || r.on_fault != on_fault {
            r.name = app.name.clone();
            r.processes = entries;
            r.on_fault = on_fault;
            changed = true;
        }
    }
    changed
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::types::{ManualNodeId, NodeRef};
    use routa_procsvc_proto::FaultPolicy;

    fn app(id: &str, procs: &[&str]) -> CatalogApp {
        CatalogApp {
            id: id.into(),
            name: id.to_uppercase(),
            icon: String::new(),
            download_url: String::new(),
            on_fault: FaultPolicy::Block,
            install: vec![],
            processes: procs.iter().map(|s| s.to_string()).collect(),
            macos: None,
            linux: None,
        }
    }

    fn rule(id: &str, entries: Vec<ProcessEntry>) -> ProcessRule {
        ProcessRule { id: ProcessRuleId(id.into()), processes: entries, ..ProcessRule::default() }
    }

    fn pr(rules: Vec<ProcessRule>) -> ProcessRouting {
        ProcessRouting { rules, ..ProcessRouting::default() }
    }

    fn node(n: &str) -> NodeRef {
        NodeRef::Manual { manual_id: ManualNodeId(n.into()) }
    }

    #[test]
    fn conflict_matches_name_per_platform_case_rules() {
        #[cfg(any(windows, target_os = "macos"))]
        let manual_name = "chatgpt.EXE";
        #[cfg(not(any(windows, target_os = "macos")))]
        let manual_name = "ChatGPT.exe";
        let p = pr(vec![rule("r", vec![ProcessEntry::name(manual_name)])]);
        let c = conflicts(&p, &app("chatgpt", &["ChatGPT.exe"]));
        assert_eq!(c.len(), 1);
        assert_eq!(c[0].rule_id, ProcessRuleId("r".into()));
        assert_eq!(c[0].process, manual_name);
        assert!(c[0].removes_rule);

        #[cfg(not(any(windows, target_os = "macos")))]
        {
            let diff_case = pr(vec![rule("r", vec![ProcessEntry::name("chatgpt.EXE")])]);
            assert!(conflicts(&diff_case, &app("chatgpt", &["ChatGPT.exe"])).is_empty());
        }
    }

    #[test]
    fn conflict_matches_path_file_name() {
        #[cfg(any(windows, target_os = "macos"))]
        let manual_path = "C:\\X\\chatgpt.EXE";
        #[cfg(not(any(windows, target_os = "macos")))]
        let manual_path = "/opt/x/ChatGPT.exe";
        let p = pr(vec![rule("r", vec![ProcessEntry::path(manual_path), ProcessEntry::name("a.exe")])]);
        let c = conflicts(&p, &app("chatgpt", &["ChatGPT.exe"]));
        assert_eq!(c.len(), 1);
        assert_eq!(c[0].process, manual_path);
        assert!(!c[0].removes_rule);
    }

    #[test]
    fn conflict_ignores_other_app_rules() {
        let mut r = rule("r", vec![ProcessEntry::name("ChatGPT.exe")]);
        r.app_id = Some("other".into());
        assert!(conflicts(&pr(vec![r]), &app("chatgpt", &["ChatGPT.exe"])).is_empty());
    }

    #[test]
    fn enable_removes_only_conflicting_entries() {
        let mut p = pr(vec![
            rule("a", vec![ProcessEntry::name("ChatGPT.exe"), ProcessEntry::name("notepad.exe")]),
            rule("b", vec![ProcessEntry::name("Codex.exe")]),
        ]);
        let removed = enable(&mut p, &app("chatgpt", &["ChatGPT.exe", "Codex.exe"]), RuleTarget::Node(node("n")));
        assert_eq!(removed, vec![ProcessRuleId("b".into())]);
        assert_eq!(p.rules.len(), 2);
        assert_eq!(p.rules[0].processes, vec![ProcessEntry::name("notepad.exe")]);
    }

    #[test]
    fn direct_app_survives_disable_reenable_and_catalog_refresh() {
        let a = app("editor", &["editor.exe"]);
        let mut p = pr(vec![]);
        enable(&mut p, &a, RuleTarget::Direct);
        disable(&mut p, &a.id);
        enable(&mut p, &a, RuleTarget::Direct);
        let mut catalog = crate::apps::bundled();
        catalog.apps = vec![a];
        sync_with_catalog(&mut p, &catalog);
        assert_eq!(p.rules[0].target, Some(RuleTarget::Direct));
        assert_eq!(p.rules[0].on_fault, FaultPolicy::Direct);
        assert!(p.rules[0].user_enabled);
    }

    #[test]
    fn enable_creates_enabled_tagged_rule() {
        let mut p = pr(vec![]);
        let a = app("chatgpt", &["ChatGPT.exe", "Codex.exe"]);
        enable(&mut p, &a, RuleTarget::Node(node("n")));
        let r = app_rule(&p, "chatgpt").unwrap();
        assert_eq!(r.app_id.as_deref(), Some("chatgpt"));
        assert_eq!(r.name, a.name);
        assert_eq!(r.processes, vec![ProcessEntry::name("ChatGPT.exe"), ProcessEntry::name("Codex.exe")]);
        assert!(r.reset_on_change && r.user_enabled);
        assert_eq!(r.on_fault, FaultPolicy::Block);
        assert_eq!(r.node().cloned(), Some(node("n")));
    }

    #[test]
    fn enabling_one_app_keeps_other_apps_and_manual_rules_disabled() {
        let mut manual = rule("manual", vec![ProcessEntry::name("git.exe")]);
        manual.user_enabled = false;
        let mut other = rule("other", vec![ProcessEntry::name("Claude.exe")]);
        other.app_id = Some("claude".into());
        other.user_enabled = false;
        let mut p = pr(vec![manual.clone(), other.clone()]);
        enable(&mut p, &app("chatgpt", &["ChatGPT.exe"]), RuleTarget::Node(node("n")));
        assert!(app_rule(&p, "chatgpt").unwrap().user_enabled);
        assert_eq!(p.rules[0], manual);
        assert_eq!(p.rules[1], other);
        disable(&mut p, "chatgpt");
        assert!(p.rules.iter().all(|r| !r.user_enabled));
    }

    #[test]
    fn enable_again_updates_node_without_duplicating() {
        let mut p = pr(vec![]);
        let a = app("chatgpt", &["ChatGPT.exe"]);
        enable(&mut p, &a, RuleTarget::Node(node("n1")));
        let id = p.rules[0].id.clone();
        p.rules[0].learned = vec!["C:\\x\\ChatGPT.exe".into()];
        p.rules[0].user_enabled = false;
        enable(&mut p, &a, RuleTarget::Node(node("n2")));
        assert_eq!(p.rules.len(), 1);
        assert_eq!(p.rules[0].id, id);
        assert_eq!(p.rules[0].learned.len(), 1);
        assert_eq!(p.rules[0].node().cloned(), Some(node("n2")));
        assert!(p.rules[0].user_enabled);
    }

    #[test]
    fn disable_keeps_rule_and_node() {
        let mut p = pr(vec![]);
        enable(&mut p, &app("chatgpt", &["ChatGPT.exe"]), RuleTarget::Node(node("n")));
        disable(&mut p, "chatgpt");
        let r = app_rule(&p, "chatgpt").unwrap();
        assert!(!r.user_enabled);
        assert_eq!(r.node().cloned(), Some(node("n")));
    }

    fn cat(apps: Vec<CatalogApp>) -> Catalog {
        Catalog { schema_version: 1, revision: 1, apps }
    }

    #[test]
    fn sync_updates_processes_and_on_fault() {
        let mut p = pr(vec![]);
        enable(&mut p, &app("chatgpt", &["ChatGPT.exe"]), RuleTarget::Node(node("n")));
        let mut a = app("chatgpt", &["ChatGPT.exe", "New.exe"]);
        a.name = "Renamed".into();
        a.on_fault = FaultPolicy::Direct;
        assert!(sync_with_catalog(&mut p, &cat(vec![a])));
        let r = app_rule(&p, "chatgpt").unwrap();
        assert_eq!(r.name, "Renamed");
        assert_eq!(r.processes.len(), 2);
        assert_eq!(r.on_fault, FaultPolicy::Direct);
        assert_eq!(r.node().cloned(), Some(node("n")));
    }

    #[test]
    fn sync_removes_rules_of_apps_gone_from_catalog() {
        let mut p = pr(vec![rule("plain", vec![ProcessEntry::name("a.exe")])]);
        enable(&mut p, &app("gone", &["Gone.exe"]), RuleTarget::Node(node("n")));
        assert!(sync_with_catalog(&mut p, &cat(vec![])));
        assert_eq!(p.rules.len(), 1);
        assert!(p.rules[0].app_id.is_none());
    }

    #[test]
    fn sync_skips_processes_held_by_manual_rules_and_still_removes_gone_apps() {
        #[cfg(windows)]
        let (manual_name, helper_path) = ("codex.EXE", "C:\\X\\Helper.exe");
        #[cfg(target_os = "macos")]
        let (manual_name, helper_path) = ("codex.EXE", "/opt/x/Helper.exe");
        #[cfg(not(any(windows, target_os = "macos")))]
        let (manual_name, helper_path) = ("Codex.exe", "/opt/x/helper.exe");
        let manual = vec![
            rule("byname", vec![ProcessEntry::name(manual_name)]),
            rule("bypath", vec![ProcessEntry::path(helper_path)]),
        ];
        let mut p = pr(manual.clone());
        enable(&mut p, &app("chatgpt", &["ChatGPT.exe"]), RuleTarget::Node(node("n")));
        enable(&mut p, &app("gone", &["Gone.exe"]), RuleTarget::Node(node("n")));
        let added = app("chatgpt", &["ChatGPT.exe", "Codex.exe", "helper.exe"]);
        assert!(sync_with_catalog(&mut p, &cat(vec![added])));
        assert_eq!(app_rule(&p, "chatgpt").unwrap().processes, vec![ProcessEntry::name("ChatGPT.exe")]);
        assert!(app_rule(&p, "gone").is_none());
        assert_eq!(p.rules.iter().filter(|r| r.app_id.is_none()).cloned().collect::<Vec<_>>(), manual);
        let model = crate::model::Model { process_routing: p, ..Default::default() };
        assert_eq!(crate::model::validate::validate(&model), Ok(()));
    }

    #[test]
    fn sync_keeps_current_processes_when_all_new_ones_are_held() {
        let mut p = pr(vec![]);
        enable(&mut p, &app("chatgpt", &["ChatGPT.exe"]), RuleTarget::Node(node("n")));
        p.rules.push(rule("m", vec![ProcessEntry::name("Other.exe")]));
        let mut moved = app("chatgpt", &["Other.exe"]);
        moved.name = "Renamed".into();
        assert!(sync_with_catalog(&mut p, &cat(vec![moved])));
        let r = app_rule(&p, "chatgpt").unwrap();
        assert_eq!(r.name, "Renamed");
        assert_eq!(r.processes, vec![ProcessEntry::name("ChatGPT.exe")]);
    }

    #[test]
    fn sync_reports_no_change_when_equal() {
        let mut p = pr(vec![]);
        let a = app("chatgpt", &["ChatGPT.exe"]);
        enable(&mut p, &a, RuleTarget::Node(node("n")));
        assert!(!sync_with_catalog(&mut p, &cat(vec![a])));
    }

    #[test]
    fn app_supports_path_process_entries_without_downgrade() {
        let mut p = pr(vec![
            rule("other_path", vec![ProcessEntry::path("D:\\Other\\tool.exe")]),
            rule("same_path", vec![ProcessEntry::path("C:\\Tools\\tool.exe")]),
        ]);
        let a = app("tool", &["C:\\Tools\\tool.exe"]);
        let c = conflicts(&p, &a);
        assert_eq!(c.len(), 1);
        assert_eq!(c[0].rule_id, ProcessRuleId("same_path".into()));
        let removed = enable(&mut p, &a, RuleTarget::Node(node("n")));
        assert_eq!(removed, vec![ProcessRuleId("same_path".into())]);
        let r = app_rule(&p, "tool").unwrap();
        assert_eq!(r.processes, vec![ProcessEntry::path("C:\\Tools\\tool.exe")]);
        assert!(p.rules.iter().any(|r| r.id == ProcessRuleId("other_path".into())));
    }
}

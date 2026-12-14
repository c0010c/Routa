use std::collections::HashMap;
use routa_procsvc_proto::{Action, DesiredState, FaultPolicy, ProcessKind, RuleSpec};
use super::learn;
use crate::error::BackendError;
use crate::model::{Model, ProcessRule, ProcessRuleId};

fn specs_for(
    model: &Model,
    routa_pid: u32,
    action_for: impl Fn(&ProcessRule) -> Option<Action>,
) -> DesiredState {
    let rules = active_rules(model)
        .flat_map(|r| {
            let action = action_for(r);
            action.into_iter().flat_map(move |act| {
                r.processes.iter().map(move |p| RuleSpec {
                    id: spec_id(&r.id, &p.value),
                    exe_path: p.value.clone(),
                    kind: p.kind,
                    // 只有按进程名阻断的条目需要守护已知位置。
                    guard_paths: if p.kind == ProcessKind::Name && r.on_fault == FaultPolicy::Block
                    {
                        learn::guard_paths(model, r, &p.value)
                    } else {
                        vec![]
                    },
                    action: act.clone(),
                    on_fault: r.on_fault.clone(),
                    reset_on_change: r.reset_on_change,
                })
            })
        })
        .collect();
    DesiredState { rules, routa_pid }
}

/// WFP only permits the TUN for process rules confirmed by the current hosted core.
pub fn hosted_rules(
    model: &Model,
    routa_pid: u32,
    reasons: &HashMap<ProcessRuleId, Option<BackendError>>,
) -> DesiredState {
    specs_for(model, routa_pid, |r| match r.on_fault {
        FaultPolicy::Direct => None,
        FaultPolicy::Block if matches!(reasons.get(&r.id), Some(None)) => Some(Action::Tun),
        FaultPolicy::Block => Some(Action::Block),
    })
}

/// 规则 `rule` 中进程 `process` 在服务端的规则 id：`<规则 id>|<进程判同键>`。
/// 按进程而不是序号命名，增删其中一个进程不会牵动其它进程的服务端规则。
pub fn spec_id(rule: &ProcessRuleId, process: &str) -> String {
    format!("{}|{}", rule.0, crate::model::normalize::fold_exe_key(process))
}

/// 服务端规则 id 所属的 Routa 规则 id（[`spec_id`] 的逆）。
pub fn rule_of_spec(spec: &str) -> &str {
    spec.split_once('|').map_or(spec, |(rule, _)| rule)
}

/// 下发给助手的规则：用户启用的规则。
fn active_rules(model: &Model) -> impl Iterator<Item = &ProcessRule> {
    let routing = &model.process_routing;
    routing.rules.iter().filter(move |r| r.user_enabled)
}

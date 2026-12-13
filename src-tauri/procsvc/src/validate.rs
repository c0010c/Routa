//! 跨平台服务端 `DesiredState` 二次校验。
//!
//! 防止客户端下发非法路径、重复 ID、冲突的守护路径，或将 `routa-procsvc` / 托管 `routa-mihomo`
//! 自身加入规则导致自锁。

use std::collections::{HashMap, HashSet};

use routa_procsvc_proto::{Action, DesiredState, ProcessKind};

use crate::paths::{matches_process, same_path};
use crate::reconcile::exe_key;

/// 服务端对 Apply / RetryApply 的跨平台校验。
pub fn validate_desired(state: &DesiredState, own_exes: &[String]) -> Result<(), String> {
    let mut ids = HashSet::new();
    // 守护路径（exe_key）→ 所属规则 id
    let mut guards: HashMap<String, &str> = HashMap::new();
    let mut exes = HashSet::new();
    for r in &state.rules {
        if !ids.insert(r.id.as_str()) {
            return Err(format!("duplicate rule id: {}", r.id));
        }
        let exe = &r.exe_path;
        match r.kind {
            ProcessKind::Path => {
                if let Some(reason) = routa_procsvc_proto::exe_path_problem(exe) {
                    return Err(format!("invalid program path ({reason}): {exe}"));
                }
                if !r.guard_paths.is_empty() {
                    return Err(format!(
                        "only name-based rules may carry guard paths: {exe}"
                    ));
                }
            }
            ProcessKind::Name => {
                if let Some(reason) = routa_procsvc_proto::process_name_problem(exe) {
                    return Err(format!("invalid process name ({reason}): {exe}"));
                }
            }
        }
        if own_exes.iter().any(|o| matches_process(r.kind, exe, o)) {
            return Err(format!(
                "cannot target routing service component itself: {exe}"
            ));
        }
        // 守护路径交给平台门卫按完整路径阻断：必须是完整路径，不能是服务或托管内核自身，
        // 也不能与某条按路径的规则重叠、不能出现在两条规则上（同一个 exe 的阻断 / 放行只能归一条规则管），
        // 文件名必须就是该规则的进程名。
        for g in &r.guard_paths {
            if own_exes.iter().any(|o| same_path(g, o)) {
                return Err(format!(
                    "cannot target routing service component itself: {g}"
                ));
            }
            if let Some(reason) = routa_procsvc_proto::guard_path_problem(exe, g) {
                return Err(format!("invalid guard path ({reason}): {g}"));
            }
            if let Some(p) = state
                .rules
                .iter()
                .find(|p| p.kind == ProcessKind::Path && exe_key(&p.exe_path) == exe_key(g))
            {
                return Err(format!("guard path overlaps rule {}: {g}", p.id));
            }
            if *guards.entry(exe_key(g)).or_insert(r.id.as_str()) != r.id {
                return Err(format!("duplicate guard path: {g}"));
            }
        }
        if !exes.insert(exe_key(exe)) {
            return Err(format!("duplicate program path: {exe}"));
        }
        if matches!(r.action, Action::Proxy(_) | Action::Direct) {
            return Err("service only accepts TUN guard or Block rules".into());
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use routa_procsvc_proto::{FaultPolicy, RuleSpec};

    fn rule(id: &str, kind: ProcessKind, exe: &str, guard_paths: Vec<&str>) -> RuleSpec {
        RuleSpec {
            id: id.into(),
            exe_path: exe.into(),
            kind,
            guard_paths: guard_paths.into_iter().map(String::from).collect(),
            action: Action::Tun,
            on_fault: FaultPolicy::Block,
            reset_on_change: false,
        }
    }

    #[cfg(unix)]
    #[test]
    fn rejects_self_core_duplicates_and_guard_overlaps_on_unix() {
        let own = vec![
            exe_key("/usr/local/libexec/routa-procsvc/routa-procsvc"),
            exe_key("/usr/local/libexec/routa-procsvc/routa-mihomo"),
        ];

        // Valid rules
        let ok = DesiredState {
            routa_pid: 1,
            rules: vec![
                rule("r1", ProcessKind::Path, "/usr/bin/curl", vec![]),
                rule("r2", ProcessKind::Name, "firefox", vec!["/usr/bin/firefox"]),
            ],
        };
        assert_eq!(validate_desired(&ok, &own), Ok(()));

        // Rejects targeting routa-procsvc or routa-mihomo by name or path or guard_path
        for bad_rule in [
            rule("r1", ProcessKind::Name, "routa-procsvc", vec![]),
            rule("r1", ProcessKind::Name, "routa-mihomo", vec![]),
            rule(
                "r1",
                ProcessKind::Path,
                "/usr/local/libexec/routa-procsvc/routa-mihomo",
                vec![],
            ),
            rule(
                "r1",
                ProcessKind::Name,
                "routa-mihomo",
                vec!["/usr/local/libexec/routa-procsvc/routa-mihomo"],
            ),
        ] {
            let ds = DesiredState {
                routa_pid: 1,
                rules: vec![bad_rule],
            };
            assert!(
                validate_desired(&ds, &own)
                    .unwrap_err()
                    .contains("routing service component"),
                "{ds:?}"
            );
        }

        // Duplicate ID
        let dup_id = DesiredState {
            routa_pid: 1,
            rules: vec![
                rule("r1", ProcessKind::Path, "/usr/bin/curl", vec![]),
                rule("r1", ProcessKind::Path, "/usr/bin/wget", vec![]),
            ],
        };
        assert!(validate_desired(&dup_id, &own)
            .unwrap_err()
            .contains("duplicate rule id"));

        // Path rule carrying guard_paths
        let bad_guard = DesiredState {
            routa_pid: 1,
            rules: vec![rule(
                "r1",
                ProcessKind::Path,
                "/usr/bin/curl",
                vec!["/usr/bin/curl"],
            )],
        };
        assert!(validate_desired(&bad_guard, &own)
            .unwrap_err()
            .contains("only name-based rules"));

        // Guard path overlapping Path rule
        let overlap = DesiredState {
            routa_pid: 1,
            rules: vec![
                rule("r1", ProcessKind::Path, "/usr/bin/curl", vec![]),
                rule("r2", ProcessKind::Name, "curl", vec!["/usr/bin/curl"]),
            ],
        };
        assert!(validate_desired(&overlap, &own)
            .unwrap_err()
            .contains("overlaps"));

        // Rejects Action::Direct
        let mut direct_rule = rule("r1", ProcessKind::Path, "/usr/bin/curl", vec![]);
        direct_rule.action = Action::Direct;
        let ds_direct = DesiredState {
            routa_pid: 1,
            rules: vec![direct_rule],
        };
        assert!(validate_desired(&ds_direct, &own)
            .unwrap_err()
            .contains("TUN guard or Block"));
    }
}

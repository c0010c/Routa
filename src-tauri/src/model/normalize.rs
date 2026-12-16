//! Pure model normalization; wired into the runtime elsewhere.

use super::resolve::{expand, resolve, Resolved};
use super::types::*;

fn tailscale_interface(model: &Model, r: &NodeRef) -> Option<Option<InterfaceGuid>> {
    match resolve(model, r) {
        Some(Resolved::Tailscale { opts, .. }) => Some(opts.interface.clone()),
        _ => None,
    }
}

/// exe 路径规范化：Windows 去首尾空白并将 `/` → `\`；Unix 保留 `/`。
pub fn normalize_exe_path(p: &str) -> String {
    #[cfg(windows)]
    {
        p.trim().replace('/', "\\")
    }
    #[cfg(not(windows))]
    {
        p.trim().to_string()
    }
}

/// 进程名或路径的判同键：先做 [`normalize_exe_path`]，Windows 与 macOS（默认 APFS）按不区分大小写折叠，
/// Linux 区分大小写（与服务端 `exe_key` 及前端 `foldProcessKey` 一致）。
pub fn fold_exe_key(p: &str) -> String {
    let norm = normalize_exe_path(p);
    #[cfg(any(windows, target_os = "macos"))]
    {
        norm.to_lowercase()
    }
    #[cfg(not(any(windows, target_os = "macos")))]
    {
        norm
    }
}

/// 修剪规则已知的程序位置：规则停用或 `on_fault≠Block` 时清空；否则只保留文件名对得上
/// 某个 `Name` 条目、且不是本规则 `Path` 条目的路径，按平台大小写规则去重。
pub fn prune_learned(r: &mut ProcessRule) {
    if !r.user_enabled || r.on_fault != FaultPolicy::Block {
        r.learned.clear();
        return;
    }
    let names: Vec<&str> = r.processes.iter().filter(|p| p.kind == ProcessKind::Name).map(|p| p.value.as_str()).collect();
    let paths: Vec<String> = r.processes.iter().filter(|p| p.kind == ProcessKind::Path).map(|p| fold_exe_key(&p.value)).collect();
    let mut seen = std::collections::HashSet::new();
    r.learned = std::mem::take(&mut r.learned)
        .into_iter()
        .map(|p| normalize_exe_path(&p))
        .filter(|p| {
            let k = fold_exe_key(p);
            is_guard_path_for(&names, p) && !paths.contains(&k) && seen.insert(k)
        })
        .collect();
}

/// `path` 是 `names` 中某个进程名的合法守护路径（与服务端 Apply 校验同一判断，见
/// [`routa_procsvc_proto::guard_path_problem`]）：本地完整路径、不含 `,` `;`、文件名相符。
pub fn is_guard_path_for<S: AsRef<str>>(names: &[S], path: &str) -> bool {
    names.iter().any(|n| routa_procsvc_proto::guard_path_problem(n.as_ref(), path).is_none())
}

#[cfg(any(target_os = "macos", all(test, unix)))]
fn migrate_legacy_macos_app_bundle_entries(pr: &mut ProcessRouting) {
    use crate::model::validate::{process_entry_problem, process_file_name};
    use std::collections::HashSet;
    use std::path::Path;

    let is_legacy_bundle = |p: &ProcessEntry| {
        p.kind == ProcessKind::Path
            && crate::apps::platform::macos::is_app_bundle_path_str(&p.value)
    };

    if !pr.rules.iter().any(|r| r.processes.iter().any(is_legacy_bundle)) {
        return;
    }

    let mut claimed: HashSet<(ProcessKind, String)> = pr
        .rules
        .iter()
        .flat_map(|r| r.processes.iter())
        .filter(|p| !is_legacy_bundle(p))
        .map(|p| (p.kind, fold_exe_key(&p.value)))
        .collect();

    let manual_path_names: HashSet<String> = pr
        .rules
        .iter()
        .filter(|r| r.app_id.is_none())
        .flat_map(|r| r.processes.iter())
        .filter(|p| !is_legacy_bundle(p) && p.kind == ProcessKind::Path)
        .map(|p| fold_exe_key(process_file_name(&p.value)))
        .collect();

    let mut emptied_by_migration: HashSet<ProcessRuleId> = HashSet::new();

    for r in pr.rules.iter_mut().filter(|r| r.app_id.is_some()) {
        if !r.processes.iter().any(is_legacy_bundle) {
            continue;
        }
        let mut next = Vec::with_capacity(r.processes.len());
        let mut own_seen = HashSet::new();
        let mut fallback_names = Vec::new();
        for p in r.processes.drain(..) {
            if is_legacy_bundle(&p) {
                let clean = crate::apps::platform::trim_unix_trailing_slash(&p.value);
                let expanded = crate::apps::platform::macos::expand_app_bundle(Path::new(clean));
                if !expanded.rejected_only_scripts && !expanded.main_exe_name.is_empty() {
                    fallback_names.push(expanded.main_exe_name.clone());
                }
                for cand in expanded.app_processes {
                    if process_entry_problem(cand.kind, &cand.value).is_some() {
                        continue;
                    }
                    let folded = fold_exe_key(&cand.value);
                    if cand.kind == ProcessKind::Name && manual_path_names.contains(&folded) {
                        continue;
                    }
                    let key = (cand.kind, folded);
                    if !claimed.contains(&key) && own_seen.insert(key.clone()) {
                        claimed.insert(key);
                        next.push(cand);
                    }
                }
            } else {
                let key = (p.kind, fold_exe_key(&p.value));
                if own_seen.insert(key) {
                    next.push(p);
                }
            }
        }
        if next.is_empty() {
            for fb in fallback_names {
                let cand = ProcessEntry::name(fb);
                if process_entry_problem(cand.kind, &cand.value).is_none() {
                    let folded = fold_exe_key(&cand.value);
                    if manual_path_names.contains(&folded) {
                        continue;
                    }
                    let key = (cand.kind, folded);
                    if !claimed.contains(&key) {
                        claimed.insert(key);
                        next.push(cand);
                        break;
                    }
                }
            }
        }
        if next.is_empty() {
            emptied_by_migration.insert(r.id.clone());
        }
        r.processes = next;
    }

    let app_names: HashSet<String> = pr
        .rules
        .iter()
        .filter(|r| r.app_id.is_some())
        .flat_map(|r| r.processes.iter())
        .filter(|e| e.kind == ProcessKind::Name)
        .map(|e| fold_exe_key(&e.value))
        .collect();

    for r in pr.rules.iter_mut().filter(|r| r.app_id.is_none()) {
        if !r.processes.iter().any(is_legacy_bundle) {
            continue;
        }
        let mut next = Vec::with_capacity(r.processes.len());
        let mut own_seen = HashSet::new();
        for p in r.processes.drain(..) {
            if is_legacy_bundle(&p) {
                let clean = crate::apps::platform::trim_unix_trailing_slash(&p.value);
                let expanded = crate::apps::platform::macos::expand_app_bundle(Path::new(clean));
                for cand in expanded.rule_processes {
                    if process_entry_problem(cand.kind, &cand.value).is_some() {
                        continue;
                    }
                    if cand.kind == ProcessKind::Path
                        && app_names.contains(&fold_exe_key(process_file_name(&cand.value)))
                    {
                        continue;
                    }
                    let key = (cand.kind, fold_exe_key(&cand.value));
                    if !claimed.contains(&key) && own_seen.insert(key.clone()) {
                        claimed.insert(key);
                        next.push(cand);
                    }
                }
            } else {
                let key = (p.kind, fold_exe_key(&p.value));
                if own_seen.insert(key) {
                    next.push(p);
                }
            }
        }
        if next.is_empty() {
            emptied_by_migration.insert(r.id.clone());
        }
        r.processes = next;
    }

    if !emptied_by_migration.is_empty() {
        pr.rules.retain(|r| !emptied_by_migration.contains(&r.id));
    }
}

pub fn normalize(model: &mut Model) {
    for sub in &mut model.subscriptions {
        if let Some(id) = &sub.fallback_listener {
            sub.fallback_exit = model.listeners.iter().find(|l| &l.id == id).and_then(|l| l.exit.clone());
        }
    }
    #[cfg(target_os = "macos")]
    migrate_legacy_macos_app_bundle_entries(&mut model.process_routing);
    for r in &mut model.process_routing.rules {
        for p in &mut r.processes {
            p.value = normalize_exe_path(&p.value);
        }
        r.name = r.name.trim().to_string();
        prune_learned(r);
    }

    // Compute against the immutable model first, then apply.
    let mut ifaces: Vec<Option<Option<InterfaceGuid>>> = Vec::new();
    let mut selects: Vec<Option<Option<NodeRef>>> = Vec::new();
    for e in &model.exits {
        // (a) exits made only of Tailscale instances sharing one interface follow it.
        let nodes = match &e.kind {
            ExitKind::Node { node } => vec![node.clone()],
            ExitKind::Group { members, .. } => expand(model, members).nodes,
            ExitKind::Direct => vec![],
        };
        let all: Option<Vec<Option<InterfaceGuid>>> = nodes.iter().map(|r| tailscale_interface(model, r)).collect();
        ifaces.push(match all {
            Some(v) if !v.is_empty() && v.iter().all(|i| *i == v[0]) => Some(v[0].clone()),
            _ => None,
        });
        // (b) a Select exit's selection must be one of its expanded nodes.
        selects.push(match &e.kind {
            ExitKind::Group { strategy: GroupStrategy::Select, members, selected } => {
                let nodes = expand(model, members).nodes;
                if selected.as_ref().is_some_and(|s| nodes.contains(s)) {
                    None
                } else {
                    Some(nodes.first().cloned())
                }
            }
            _ => None,
        });
    }
    for ((e, i), s) in model.exits.iter_mut().zip(ifaces).zip(selects) {
        if let Some(i) = i {
            e.interface = i;
        }
        if let (Some(s), ExitKind::Group { selected, .. }) = (s, &mut e.kind) {
            *selected = s;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::validate;

    fn guid(s: &str) -> Option<InterfaceGuid> {
        Some(InterfaceGuid(s.into()))
    }
    fn ts(id: &str, iface: Option<InterfaceGuid>) -> ManualNode {
        let mut o = TailscaleOpts::defaults_for(id);
        o.interface = iface;
        ManualNode {
            id: ManualNodeId(id.into()),
            name: id.into(),
            groups: vec![],
            kind: ManualNodeKind::Tailscale(o),
        }
    }
    fn mref(id: &str) -> NodeRef {
        NodeRef::Manual { manual_id: ManualNodeId(id.into()) }
    }
    fn sref(name: &str) -> NodeRef {
        NodeRef::Subscription { subscription_id: SubscriptionId("s".into()), name: name.into() }
    }
    fn sub_with(node: &str) -> Subscription {
        Subscription {
            info: None,
            fallback_listener: None,
            id: SubscriptionId("s".into()),
            name: "s".into(),
            url: "https://x".into(),
            update_interval_mins: None,
            fallback_exit: None,
            last_updated: None,
            last_result: None,
            nodes: vec![Node {
                name: node.into(),
                proxy_type: "ss".into(),
                server: "x".into(),
                raw: serde_json::Value::Null,
            }],
        }
    }
    fn exit(kind: ExitKind, interface: Option<InterfaceGuid>) -> Exit {
        Exit { id: ExitId::new(), name: "e".into(), kind, interface }
    }

    #[test]
    fn tailscale_only_exit_follows_instance_interface() {
        let mut m = Model::default();
        m.manual_nodes.push(ts("t", guid("{B}")));
        m.exits.push(exit(ExitKind::Node { node: mref("t") }, guid("{A}")));
        normalize(&mut m);
        assert_eq!(m.exits[0].interface, guid("{B}"));
        assert_eq!(validate(&m), Ok(()));
    }

    #[test]
    fn mixed_exit_interface_not_touched() {
        let mut m = Model::default();
        m.manual_nodes.push(ts("t", guid("{B}")));
        m.subscriptions.push(sub_with("HK"));
        m.exits.push(exit(
            ExitKind::Group {
                strategy: GroupStrategy::UrlTest,
                members: vec![ExitMember::Node(sref("HK")),ExitMember::Node(mref("t"))],
                selected: None,
            },
            guid("{A}"),
        ));
        normalize(&mut m);
        assert_eq!(m.exits[0].interface, guid("{A}"));
    }

    #[test]
    fn differing_instance_interfaces_not_touched() {
        let mut m = Model::default();
        m.manual_nodes.push(ts("t1", guid("{B}")));
        m.manual_nodes.push(ts("t2", guid("{C}")));
        m.exits.push(exit(
            ExitKind::Group {
                strategy: GroupStrategy::UrlTest,
                members: vec![ExitMember::Node(mref("t1")), ExitMember::Node(mref("t2"))],
                selected: None,
            },
            guid("{A}"),
        ));
        normalize(&mut m);
        assert_eq!(m.exits[0].interface, guid("{A}"));
    }

    #[test]
    fn prune_learned_clears_on_direct_disable_and_removed_name() {
        #[cfg(windows)]
        let (proc_name, own_p, p_a, p_a_dup, p_b) = (
            "a.exe",
            r"C:\P\a.exe",
            r"C:\A\a.exe",
            r"c:/a/A.EXE",
            r"C:\B\b.exe",
        );
        #[cfg(target_os = "macos")]
        let (proc_name, own_p, p_a, p_a_dup, p_b) = (
            "a",
            "/opt/P/a",
            "/opt/A/a",
            " /opt/a/A ",
            "/opt/B/b",
        );
        #[cfg(not(any(windows, target_os = "macos")))]
        let (proc_name, own_p, p_a, p_a_dup, p_b) = (
            "a",
            "/opt/P/a",
            "/opt/A/a",
            " /opt/A/a ",
            "/opt/B/b",
        );
        let base = ProcessRule {
            processes: vec![ProcessEntry::name(proc_name), ProcessEntry::path(own_p)],
            learned: vec![
                p_a.into(),
                p_a_dup.into(),
                own_p.into(),
                p_b.into(),
            ],
            on_fault: FaultPolicy::Block,
            ..ProcessRule::default()
        };
        let mut r = base.clone();
        prune_learned(&mut r);
        assert_eq!(r.learned, vec![p_a.to_string()]);

        let mut r = ProcessRule { on_fault: FaultPolicy::Direct, ..base.clone() };
        prune_learned(&mut r);
        assert!(r.learned.is_empty());

        let mut r = ProcessRule { user_enabled: false, ..base.clone() };
        prune_learned(&mut r);
        assert!(r.learned.is_empty());

        // 去掉进程名条目后，它的位置一并清掉。
        let mut r = ProcessRule { processes: vec![ProcessEntry::path(own_p)], ..base.clone() };
        prune_learned(&mut r);
        assert!(r.learned.is_empty());

        // normalize 对每条规则都修剪。
        let mut m = Model::default();
        m.process_routing.rules.push(ProcessRule { on_fault: FaultPolicy::Direct, ..base });
        normalize(&mut m);
        assert!(m.process_routing.rules[0].learned.is_empty());
        #[cfg(not(any(windows, target_os = "macos")))]
        {
            // Linux 路径区分大小写：同进程名下不同大小写目录应当保留，不同大小写文件名由 guard_path_problem 剔除。
            let mut r = ProcessRule {
                processes: vec![ProcessEntry::name("a")],
                learned: vec!["/opt/A/a".into(), "/opt/a/a".into(), "/opt/A/A".into()],
                on_fault: FaultPolicy::Block,
                ..ProcessRule::default()
            };
            prune_learned(&mut r);
            assert_eq!(r.learned, vec!["/opt/A/a".to_string(), "/opt/a/a".to_string()]);
        }
    }

    #[test]
    fn prune_learned_drops_paths_the_service_would_reject() {
        #[cfg(windows)]
        let (proc_name, learned, expected) = (
            "a.exe",
            vec![
                r"\\srv\share\a.exe".into(),
                r"C:\x,y\a.exe".into(),
                r"C:\x;y\a.exe".into(),
                r"\\?\C:\A\a.exe".into(),
                r"C:\A\a.exe".into(),
            ],
            r"C:\A\a.exe",
        );
        #[cfg(not(windows))]
        let (proc_name, learned, expected) = (
            "a",
            vec![
                "//srv/share/a".into(),
                "/opt/x,y/a".into(),
                "/opt/x;y/a".into(),
                "rel/a".into(),
                "/opt/A/a".into(),
            ],
            "/opt/A/a",
        );
        let mut r = ProcessRule {
            processes: vec![ProcessEntry::name(proc_name)],
            learned,
            on_fault: FaultPolicy::Block,
            ..ProcessRule::default()
        };
        prune_learned(&mut r);
        assert_eq!(r.learned, vec![expected.to_string()]);
    }

    #[test]
    fn select_falls_back_to_first_expanded() {
        let mut m = Model::default();
        m.subscriptions.push(sub_with("HK"));
        let members = vec![ExitMember::Group { group: GroupRef::Subscription(SubscriptionId("s".into())) }];
        let sel = |selected| ExitKind::Group { strategy: GroupStrategy::Select, members: members.clone(), selected };
        m.exits.push(exit(sel(Some(sref("gone"))), None));
        m.exits.push(exit(sel(Some(sref("HK"))), None));
        m.exits.push(exit(sel(None), None));
        normalize(&mut m);
        let got = |m: &Model, i: usize| match &m.exits[i].kind {
            ExitKind::Group { selected, .. } => selected.clone(),
            _ => unreachable!(),
        };
        assert_eq!(got(&m, 0), Some(sref("HK")));
        assert_eq!(got(&m, 1), Some(sref("HK")));
        assert_eq!(got(&m, 2), Some(sref("HK")));

        m.subscriptions[0].nodes.clear();
        normalize(&mut m);
        assert_eq!(got(&m, 0), None);
        assert_eq!(got(&m, 1), None);
    }

    #[cfg(unix)]
    #[test]
    fn migrates_legacy_macos_app_bundle_paths_without_leaving_bundle_dirs() {
        let dir = tempfile::tempdir().unwrap();
        let bundle = dir.path().join("Cursor.app");
        std::fs::create_dir_all(bundle.join("Contents").join("MacOS")).unwrap();
        std::fs::write(
            bundle.join("Contents").join("Info.plist"),
            r#"<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
  <key>CFBundleIdentifier</key><string>com.todesktop.cursor</string>
  <key>CFBundleExecutable</key><string>Cursor</string>
</dict></plist>"#,
        )
        .unwrap();
        std::fs::write(
            bundle.join("Contents").join("MacOS").join("Cursor"),
            [0xCF, 0xFA, 0xED, 0xFE],
        )
        .unwrap();

        let script_bundle = dir.path().join("ScriptOnly.app");
        std::fs::create_dir_all(script_bundle.join("Contents").join("MacOS")).unwrap();
        std::fs::write(
            script_bundle.join("Contents").join("MacOS").join("ScriptOnly"),
            b"#!/bin/sh\nexit 0\n",
        )
        .unwrap();

        let mut pr = ProcessRouting {
            rules: vec![
                ProcessRule {
                    id: ProcessRuleId("manual-1".into()),
                    processes: vec![ProcessEntry::path(format!("{}/", bundle.display()))],
                    ..Default::default()
                },
                ProcessRule {
                    id: ProcessRuleId("offline-2".into()),
                    processes: vec![ProcessEntry::path("/Applications/UninstalledFoo.app")],
                    ..Default::default()
                },
                ProcessRule {
                    id: ProcessRuleId("app-claimed".into()),
                    app_id: Some("bar".into()),
                    name: "Bar".into(),
                    processes: vec![ProcessEntry::name("Bar")],
                    ..Default::default()
                },
                ProcessRule {
                    id: ProcessRuleId("manual-colliding-and-script".into()),
                    processes: vec![
                        ProcessEntry::path("/Applications/Bar.app"),
                        ProcessEntry::path(script_bundle.to_string_lossy()),
                    ],
                    ..Default::default()
                },
            ],
            ..Default::default()
        };
        migrate_legacy_macos_app_bundle_entries(&mut pr);
        assert_eq!(pr.rules.len(), 3);
        assert_eq!(
            pr.rules[0].processes,
            vec![ProcessEntry::path(
                bundle
                    .join("Contents")
                    .join("MacOS")
                    .join("Cursor")
                    .to_string_lossy()
            )]
        );
        assert_eq!(
            pr.rules[1].processes,
            vec![ProcessEntry::path(
                "/Applications/UninstalledFoo.app/Contents/MacOS/UninstalledFoo"
            )]
        );
        assert_eq!(pr.rules[2].id, ProcessRuleId("app-claimed".into()));
    }
}

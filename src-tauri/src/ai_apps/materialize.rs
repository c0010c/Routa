//! Turns `Model.ai_apps` into hidden listener / exit / process rule objects
//! (reserved ids `ai-app:<app id>`), so the regular health, config and process
//! routing pipelines handle AI apps without knowing about them.

use crate::model::normalize::normalize_exe_path;
use crate::model::validate::process_file_name;
use crate::model::*;

pub const AI_PREFIX: &str = "ai-app:";

/// Display-name prefix of the managed objects (`AI 应用 · <app name>`).
pub const AI_NAME_PREFIX: &str = "AI 应用 · ";

/// The hidden listener / exit display name for an app: `AI 应用 · <name>` made valid
/// for mihomo object names (`check_name`): `/` becomes the fullwidth `／`, the app
/// name is trimmed, and a blank one gets a placeholder.
pub fn internal_name(app_name: &str) -> String {
    let n = app_name.trim().replace('/', "／");
    let n = if n.is_empty() { "未命名" } else { n.as_str() };
    format!("{AI_NAME_PREFIX}{n}")
}

/// Range `pick_port` hands out loopback ports from.
pub const PORT_RANGE_START: u16 = 41000;
pub const PORT_RANGE_END: u16 = 41999;

/// Whether a listener / exit / process rule id is reserved for an AI app.
pub fn is_ai_managed(id: &str) -> bool {
    id.starts_with(AI_PREFIX)
}

/// The listener, exit and process rule ids of one AI app (all `ai-app:<app id>`).
pub fn managed_ids(app_id: &str) -> (ListenerId, ExitId, ProcessRuleId) {
    let id = format!("{AI_PREFIX}{app_id}");
    (ListenerId(id.clone()), ExitId(id.clone()), ProcessRuleId(id))
}

/// The exit kind for a target, or `None` while the target does not resolve
/// (the listener then has no exit: health `NoExit`, never a `DanglingRef`).
fn exit_kind(m: &Model, target: &AiTarget) -> Option<ExitKind> {
    match target {
        AiTarget::Node { node } => resolve(m, node).is_some().then(|| ExitKind::Node { node: node.clone() }),
        AiTarget::Group { group } => {
            let exists = match group {
                GroupRef::Custom(gid) => m.node_groups.iter().any(|g| &g.id == gid),
                GroupRef::Subscription(sid) => m.subscriptions.iter().any(|s| &s.id == sid),
            };
            exists.then(|| ExitKind::Group {
                strategy: GroupStrategy::UrlTest,
                members: vec![ExitMember::Group { group: group.clone() }],
                selected: None,
            })
        }
    }
}

/// Whether `target` still resolves (its node, group or subscription exists).
pub fn target_valid(m: &Model, target: &AiTarget) -> bool {
    exit_kind(m, target).is_some()
}

/// Rebuilds every AI-managed object from `m.ai_apps`. Output depends only on
/// the model: the objects of enabled, complete apps are appended, sorted by
/// app id, at the end of each list, so an unchanged app yields identical
/// objects at the same relative position on every rebuild.
pub fn materialize(m: &mut Model) {
    m.listeners.retain(|l| !is_ai_managed(&l.id.0));
    m.exits.retain(|e| !is_ai_managed(&e.id.0));
    m.process_routing.rules.retain(|r| !is_ai_managed(&r.id.0));

    let mut apps: Vec<&AiAppConfig> = m
        .ai_apps
        .apps
        .iter()
        .filter(|a| a.enabled && a.target.is_some() && a.port.is_some() && !a.processes.is_empty())
        .collect();
    apps.sort_by(|a, b| a.id.cmp(&b.id));

    let mut listeners = Vec::new();
    let mut exits = Vec::new();
    let mut rules = Vec::new();
    for app in apps {
        let (lid, eid, rid) = managed_ids(&app.id);
        let (Some(target), Some(port)) = (&app.target, app.port) else { continue };
        let name = internal_name(&app.name);
        let exit = exit_kind(m, target).map(|kind| {
            exits.push(Exit { id: eid.clone(), name: name.clone(), kind, interface: None });
            eid
        });
        listeners.push(Listener {
            id: lid.clone(),
            name: name.clone(),
            listener_type: ListenerType::Mixed,
            listen: "127.0.0.1".into(),
            port,
            auth: None,
            exit,
            user_enabled: true,
            routing: None,
        });
        // A 阻断 app stays blocked on any fault (core crash, restart, Routa crash).
        let on_fault = match app.on_node_failure {
            NodeFailurePolicy::Block => FaultPolicy::Block,
            NodeFailurePolicy::Direct => FaultPolicy::Direct,
        };
        rules.push(ProcessRule {
            id: rid,
            name,
            processes: app.processes.clone(),
            match_full_path: false,
            listener: lid,
            on_fault,
            reset_on_change: false,
            user_enabled: true,
            exe_path: String::new(),
        });
    }
    m.listeners.extend(listeners);
    m.exits.extend(exits);
    m.process_routing.rules.extend(rules);
}

/// A loopback port in `PORT_RANGE_START..=PORT_RANGE_END` that no listener and
/// no AI app uses and that can be bound on 127.0.0.1 right now.
pub fn pick_port(m: &Model) -> Option<u16> {
    let used: std::collections::HashSet<u16> = m
        .listeners
        .iter()
        .map(|l| l.port)
        .chain(m.ai_apps.apps.iter().filter_map(|a| a.port))
        .chain(std::iter::once(m.settings.controller_port))
        .collect();
    (PORT_RANGE_START..=PORT_RANGE_END)
        .filter(|p| !used.contains(p))
        .find(|p| std::net::TcpListener::bind(("127.0.0.1", *p)).is_ok())
}

/// The port the AI app `app_id` should listen on: its saved port while no other
/// listener, other AI app or the controller uses it and it is either already the
/// app's own listener port or bindable on 127.0.0.1 right now; otherwise a fresh
/// `pick_port`. Deterministic for an enabled app keeping a valid port.
pub fn port_for(m: &Model, app_id: &str) -> Option<u16> {
    let (own, _, _) = managed_ids(app_id);
    if let Some(p) = m.ai_apps.apps.iter().find(|a| a.id == app_id).and_then(|a| a.port) {
        let taken = p == m.settings.controller_port
            || m.listeners.iter().any(|l| l.id != own && l.port == p)
            || m.ai_apps.apps.iter().any(|a| a.id != app_id && a.port == Some(p));
        let ours = m.listeners.iter().any(|l| l.id == own && l.port == p);
        if !taken && (ours || std::net::TcpListener::bind(("127.0.0.1", p)).is_ok()) {
            return Some(p);
        }
    }
    pick_port(m)
}

/// User (non-AI) process rules containing any of `processes`, compared by file
/// name case-insensitively: the rules that would conflict with the AI app
/// `_app_id`. AI rules (including the app's own) are never returned.
pub fn owner_rules<'a>(m: &'a Model, processes: &[String], _app_id: &str) -> Vec<&'a ProcessRule> {
    let key = |p: &str| process_file_name(&normalize_exe_path(p)).to_lowercase();
    let wanted: std::collections::HashSet<String> = processes.iter().map(|p| key(p)).collect();
    m.process_routing
        .rules
        .iter()
        .filter(|r| !is_ai_managed(&r.id.0) && r.processes.iter().any(|p| wanted.contains(&key(p))))
        .collect()
}

/// The model as the UI sees it: without AI-managed objects (`ai_apps` kept).
pub fn user_view(m: &Model) -> Model {
    let mut v = m.clone();
    v.listeners.retain(|l| !is_ai_managed(&l.id.0));
    v.exits.retain(|e| !is_ai_managed(&e.id.0));
    v.process_routing.rules.retain(|r| !is_ai_managed(&r.id.0));
    v
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;

    use super::*;
    use crate::config_gen::{generate, EffectivePlan, GenInput};
    use crate::core::process::CoreState;
    use crate::model::health::{evaluate, Health};
    use crate::runtime::RuntimeStatus;
    use crate::stats::delay::DelayBook;

    fn hk() -> NodeRef {
        NodeRef::Subscription { subscription_id: SubscriptionId("s1".into()), name: "HK".into() }
    }

    fn base() -> Model {
        let mut m = Model::default();
        m.subscriptions.push(Subscription {
            id: SubscriptionId("s1".into()),
            name: "机场".into(),
            nodes: vec![Node {
                name: "HK".into(),
                proxy_type: "ss".into(),
                server: "1.1.1.1".into(),
                raw: serde_json::json!({"name":"HK","type":"ss","server":"1.1.1.1","port":443,"cipher":"aes-128-gcm","password":"pw"}),
            }],
            ..Subscription::default()
        });
        m.process_routing.enabled = true;
        m
    }

    fn app(id: &str, name: &str, port: u16, process: &str) -> AiAppConfig {
        AiAppConfig {
            id: id.into(),
            name: name.into(),
            processes: vec![process.into()],
            target: Some(AiTarget::Node { node: hk() }),
            enabled: true,
            port: Some(port),
            ..AiAppConfig::default()
        }
    }

    fn ai_count(m: &Model) -> (usize, usize, usize) {
        (
            m.listeners.iter().filter(|l| is_ai_managed(&l.id.0)).count(),
            m.exits.iter().filter(|e| is_ai_managed(&e.id.0)).count(),
            m.process_routing.rules.iter().filter(|r| is_ai_managed(&r.id.0)).count(),
        )
    }

    #[test]
    fn enabled_app_materializes_listener_exit_and_rule() {
        let mut m = base();
        m.ai_apps.apps.push(app("cursor", "Cursor", 41000, "Cursor.exe"));
        materialize(&mut m);
        assert_eq!((m.listeners.len(), m.exits.len(), m.process_routing.rules.len()), (1, 1, 1));
        let (lid, eid, rid) = managed_ids("cursor");
        assert_eq!((lid.0.as_str(), eid.0.as_str(), rid.0.as_str()), ("ai-app:cursor", "ai-app:cursor", "ai-app:cursor"));
        let l = &m.listeners[0];
        assert_eq!(l.id, lid);
        assert_eq!(l.name, "AI 应用 · Cursor");
        assert_eq!((l.listener_type.clone(), l.listen.as_str(), l.port), (ListenerType::Mixed, "127.0.0.1", 41000));
        assert!(l.auth.is_none() && l.user_enabled && l.routing.is_none());
        assert_eq!(l.exit, Some(eid.clone()));
        let e = &m.exits[0];
        assert_eq!(e.id, eid);
        assert_eq!(e.kind, ExitKind::Node { node: hk() });
        assert_eq!(e.interface, None);
        let r = &m.process_routing.rules[0];
        assert_eq!(r.id, rid);
        assert_eq!(r.listener, lid);
        assert_eq!(r.processes, vec!["Cursor.exe".to_string()]);
        assert!(!r.match_full_path && !r.reset_on_change && r.user_enabled);
        assert_eq!(r.on_fault, FaultPolicy::Direct);
        assert_eq!(validate(&m), Ok(()));
    }

    #[test]
    fn rule_on_fault_follows_the_app_policy() {
        for (policy, want) in [(NodeFailurePolicy::Direct, FaultPolicy::Direct), (NodeFailurePolicy::Block, FaultPolicy::Block)] {
            let mut m = base();
            m.ai_apps.apps.push(AiAppConfig { on_node_failure: policy, ..app("cursor", "Cursor", 41000, "Cursor.exe") });
            materialize(&mut m);
            assert_eq!(m.process_routing.rules[0].on_fault, want);
            assert_eq!(validate(&m), Ok(()));
        }
    }

    #[test]
    fn slash_in_app_name_stays_valid() {
        let mut m = base();
        m.ai_apps.apps.push(app("openai", "ChatGPT / Codex", 41000, "Codex.exe"));
        materialize(&mut m);
        assert_eq!(m.listeners[0].name, "AI 应用 · ChatGPT ／ Codex");
        assert_eq!(m.exits[0].name, "AI 应用 · ChatGPT ／ Codex");
        assert_eq!(validate(&m), Ok(()));
        assert_eq!(internal_name("  "), "AI 应用 · 未命名");
        assert_eq!(crate::model::validate::ai_app_name(&m, &m.process_routing.rules[0]).as_deref(), Some("ChatGPT / Codex"));
    }

    #[test]
    fn every_bundled_app_materializes_valid() {
        let mut m = base();
        for (i, e) in crate::ai_apps::catalog::bundled().apps.iter().enumerate() {
            m.ai_apps.apps.push(app(&e.id, &e.name, 41000 + i as u16, &e.processes[0]));
        }
        materialize(&mut m);
        assert_eq!(m.listeners.len(), m.ai_apps.apps.len());
        assert_eq!(validate(&m), Ok(()));
    }

    #[test]
    fn process_conflict_message_names_real_app() {
        let mut m = base();
        m.ai_apps.apps.push(app("openai", "ChatGPT / Codex", 41000, "Codex.exe"));
        let l = Listener::new_default("U".into(), 7891);
        m.process_routing.rules.push(ProcessRule {
            id: ProcessRuleId("u1".into()),
            processes: vec!["Codex.exe".into()],
            listener: l.id.clone(),
            user_enabled: true,
            ..ProcessRule::default()
        });
        m.listeners.push(l);
        materialize(&mut m);
        let errs = validate(&m).unwrap_err();
        assert!(
            errs.iter().any(|e| matches!(e, ValidationError::ProcessUsedByAiApp { app, .. } if app == "ChatGPT / Codex")),
            "{errs:?}"
        );
    }

    #[test]
    fn group_target_materializes_url_test_exit() {
        let mut m = base();
        let mut a = app("a", "A", 41000, "a.exe");
        a.target = Some(AiTarget::Group { group: GroupRef::Subscription(SubscriptionId("s1".into())) });
        m.ai_apps.apps.push(a);
        materialize(&mut m);
        assert_eq!(
            m.exits[0].kind,
            ExitKind::Group {
                strategy: GroupStrategy::UrlTest,
                members: vec![ExitMember::Group { group: GroupRef::Subscription(SubscriptionId("s1".into())) }],
                selected: None,
            }
        );
        // A missing custom group: no exit.
        m.ai_apps.apps[0].target = Some(AiTarget::Group { group: GroupRef::Custom(NodeGroupId("g".into())) });
        materialize(&mut m);
        assert!(m.exits.is_empty() && m.listeners[0].exit.is_none());
        assert_eq!(validate(&m), Ok(()));
    }

    #[test]
    fn disabled_app_materializes_nothing_and_rerun_is_idempotent() {
        let mut m = base();
        m.ai_apps.apps.push(AiAppConfig { enabled: false, ..app("cursor", "Cursor", 41000, "Cursor.exe") });
        materialize(&mut m);
        assert_eq!(ai_count(&m), (0, 0, 0));
        // Incomplete apps (no target / port / processes) materialize nothing either.
        m.ai_apps.apps = vec![
            AiAppConfig { target: None, ..app("a", "A", 41001, "a.exe") },
            AiAppConfig { port: None, ..app("b", "B", 41002, "b.exe") },
            AiAppConfig { processes: vec![], ..app("c", "C", 41003, "c.exe") },
        ];
        materialize(&mut m);
        assert_eq!(ai_count(&m), (0, 0, 0));

        m.ai_apps.apps.push(app("d", "D", 41004, "d.exe"));
        materialize(&mut m);
        let once = m.clone();
        materialize(&mut m);
        assert_eq!(m, once);
        assert_eq!(ai_count(&m), (1, 1, 1));
        // Turning it off removes everything again.
        m.ai_apps.apps[3].enabled = false;
        materialize(&mut m);
        assert_eq!(ai_count(&m), (0, 0, 0));
    }

    #[test]
    fn unresolvable_target_keeps_listener_and_rule_without_exit() {
        let mut m = base();
        let mut a = app("cursor", "Cursor", 41000, "Cursor.exe");
        a.target = Some(AiTarget::Node { node: NodeRef::Manual { manual_id: ManualNodeId("gone".into()) } });
        m.ai_apps.apps.push(a);
        materialize(&mut m);
        assert_eq!(ai_count(&m), (1, 0, 1));
        assert_eq!(m.listeners[0].exit, None);
        assert_eq!(m.process_routing.rules[0].listener, m.listeners[0].id);
        assert_eq!(validate(&m), Ok(()));
    }

    fn plan(m: &Model) -> EffectivePlan {
        let h = evaluate(m, &[]);
        generate(&GenInput { model: m, health: &h, secret: "s", fetch_listeners: &[], nics: &[] }).plan
    }

    /// Core running; every listener the model derives as healthy is in effect.
    fn status(m: &Model) -> RuntimeStatus {
        let health: Health = evaluate(m, &[]);
        RuntimeStatus {
            core: CoreState::Running,
            last_apply: None,
            effective_listeners: m.listeners.iter().map(|l| l.id.clone()).collect(),
            health,
            delays: DelayBook::default(),
            traffic: None,
            interfaces: vec![],
            failed_listeners: vec![],
            startup_error: None,
            save_error: None,
            tailscale: HashMap::new(),
            tailscale_exit_errors: HashMap::new(),
            tailscale_exit_retrying: HashMap::new(),
            core_stop_reason: None,
            core_recovering: false,
        }
    }

    fn specs_of(m: &Model, rule: &ProcessRuleId) -> Vec<routa_procsvc_proto::RuleSpec> {
        let prefix = format!("{}|", rule.0);
        crate::procroute::decide::decide(m, &status(m), 1).rules.into_iter().filter(|s| s.id.starts_with(&prefix)).collect()
    }

    #[test]
    fn rebuild_is_deterministic_and_leaves_others_untouched() {
        let mut m = base();
        let direct = Exit { id: ExitId("ud".into()), name: "直连".into(), kind: ExitKind::Direct, interface: None };
        let mut u = Listener::new_default("U".into(), 7891);
        u.id = ListenerId("u".into());
        u.exit = Some(direct.id.clone());
        m.exits.push(direct);
        m.listeners.push(u);
        // Out of id order on purpose: output is sorted by app id.
        m.ai_apps.apps = vec![app("b", "B", 41002, "b.exe"), app("a", "A", 41001, "a.exe")];
        materialize(&mut m);
        let ids: Vec<&str> = m.listeners.iter().map(|l| l.id.0.as_str()).collect();
        assert_eq!(ids, ["u", "ai-app:a", "ai-app:b"]);
        let before = m.clone();
        let plan1 = plan(&m);
        let (_, _, rid_a) = managed_ids("a");
        let specs_a = specs_of(&m, &rid_a);
        assert_eq!(specs_a.len(), 1);
        assert!(matches!(specs_a[0].action, routa_procsvc_proto::Action::Proxy(_)), "{specs_a:?}");

        // The user adds a listener after the AI objects: the rebuild moves them back to the end.
        let i = m.listeners.iter().position(|l| l.id.0 == "u").unwrap();
        let u = m.listeners.remove(i);
        m.listeners.push(u);
        materialize(&mut m);
        assert_eq!(m, before);
        assert_eq!(plan(&m), plan1);

        // Turning B off only affects B's listener; A's rule spec is unchanged.
        m.ai_apps.apps.iter_mut().find(|a| a.id == "b").unwrap().enabled = false;
        materialize(&mut m);
        let plan2 = plan(&m);
        assert_eq!(crate::core::apply::affected_listeners(&plan1, &plan2), vec!["AI 应用 · B".to_string()]);
        assert_eq!(specs_of(&m, &rid_a), specs_a);
    }

    #[test]
    fn user_view_hides_managed_objects() {
        let mut m = base();
        m.listeners.push(Listener::new_default("U".into(), 7891));
        m.ai_apps.apps.push(app("cursor", "Cursor", 41000, "Cursor.exe"));
        materialize(&mut m);
        let v = user_view(&m);
        assert!(v.listeners.iter().all(|l| !l.id.0.starts_with("ai-app:")));
        assert!(v.exits.iter().all(|e| !e.id.0.starts_with("ai-app:")));
        assert!(v.process_routing.rules.iter().all(|r| !r.id.0.starts_with("ai-app:")));
        assert_eq!(v.listeners.len(), 1);
        assert_eq!(v.ai_apps, m.ai_apps);
    }

    #[test]
    fn pick_port_avoids_model_ports() {
        let mut m = base();
        let mut taken = vec![];
        for (i, p) in (PORT_RANGE_START..PORT_RANGE_START + 5).enumerate() {
            m.listeners.push(Listener::new_default(format!("l{i}"), p));
            taken.push(p);
        }
        for (i, p) in (PORT_RANGE_START + 5..PORT_RANGE_START + 10).enumerate() {
            m.ai_apps.apps.push(AiAppConfig { enabled: false, ..app(&format!("x{i}"), "X", p, "x.exe") });
            taken.push(p);
        }
        let p = pick_port(&m).expect("a free port");
        assert!(!taken.contains(&p), "{p}");
        assert!((PORT_RANGE_START..=PORT_RANGE_END).contains(&p));
        // A port bound by another program is skipped too.
        let busy = std::net::TcpListener::bind(("127.0.0.1", p)).unwrap();
        let q = pick_port(&m).expect("a free port");
        assert!(q != p && !taken.contains(&q), "{q}");
        drop(busy);
    }

    #[test]
    fn owner_rules_matches_by_file_name_case_insensitively() {
        let mut m = base();
        let l = Listener::new_default("U".into(), 7891);
        let user = ProcessRule {
            processes: vec![r"D:\x\CODE.exe".into()],
            match_full_path: true,
            listener: l.id.clone(),
            ..ProcessRule::default()
        };
        let other = ProcessRule { processes: vec!["other.exe".into()], listener: l.id.clone(), ..ProcessRule::default() };
        m.listeners.push(l);
        m.process_routing.rules = vec![user.clone(), other];
        m.ai_apps.apps.push(app("vscode", "VS Code", 41000, "Code.exe"));
        materialize(&mut m);
        let found = owner_rules(&m, &["Code.exe".to_string()], "vscode");
        assert_eq!(found, vec![&user]);
        assert!(owner_rules(&m, &["none.exe".to_string()], "vscode").is_empty());
    }
}

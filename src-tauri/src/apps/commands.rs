//! 应用页的命令：列表视图、冲突预览、按应用测延迟、启动、打开下载页、用户自定义/覆盖层管理，以及规则与列表同步。

use std::collections::HashSet;
#[cfg(not(windows))]
use std::path::Path;
use std::path::PathBuf;
use std::sync::Arc;

use routa_procsvc_proto::{ExePathProblem, FaultPolicy};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, State};

use super::catalog::{Catalog, CatalogApp};
use super::launch::LaunchOutcome;
#[cfg(not(windows))]
use super::platform::is_shebang_script;
use super::platform::{expand_tilde_with, trim_unix_trailing_slash};
use super::rules::{self, AppConflict};
use super::{detect, BuiltinAppOverride, CustomAppEntry, EffectiveApp, ManagedApps};
use crate::desktop::Desktop;
use crate::error::{BackendError, ErrorCode};
#[cfg(not(windows))]
use crate::model::ProcessKind;
use crate::model::{
    InterfaceGuid, Model, NodeRef, ProcessEntry, ProcessRuleId, RuleTarget,
};
use crate::runtime::Runtime;

type Apps<'a> = State<'a, Arc<ManagedApps>>;
type Dt<'a> = State<'a, Arc<Desktop>>;
type Rt<'a> = State<'a, Arc<Runtime>>;

#[derive(Serialize, Clone, Debug, PartialEq, specta::Type)]
pub struct AppView {
    pub id: String,
    pub name: String,
    /// 本机已安装时为该应用自己的图标，否则为列表里的占位图。
    pub icon: String,
    pub download_url: String,
    pub installed: bool,
    pub running: bool,
    pub rule_id: Option<ProcessRuleId>,
    pub enabled: bool,
    pub node: Option<NodeRef>,
    /// 开关开着时，列表里这个应用的进程中仍由手动规则管着的那些（列表更新新增、同步时跳过的）。
    pub held: Vec<AppConflict>,
    pub source: String,
    pub hidden: bool,
    pub customized: bool,
    pub can_launch: bool,
    pub launch_path: Option<String>,
    pub processes: Vec<String>,
    pub on_fault: FaultPolicy,
    pub reset_on_change: bool,
    pub interface: Option<InterfaceGuid>,
    pub target: Option<RuleTarget>,
}

#[derive(Deserialize, Clone, Debug, specta::Type)]
pub struct AppConfigDraft {
    pub id: Option<String>,
    pub name: String,
    pub launch_path: Option<String>,
    pub processes: Vec<String>,
    pub on_fault: FaultPolicy,
    pub reset_on_change: bool,
    pub interface: Option<InterfaceGuid>,
    pub target: Option<RuleTarget>,
    /// 若提供，则在单事务中将对应手动进程分流规则原子转换为该应用并移除原手动规则。
    pub from_rule_id: Option<ProcessRuleId>,
    pub keep_enabled: bool,
}

#[derive(Serialize, Clone, Debug, PartialEq, Eq, specta::Type)]
pub struct PickedExe {
    pub path: String,
    pub name: String,
    pub exe_path: String,
    pub exe_name: String,
    pub icon: Option<String>,
    pub app_processes: Vec<ProcessEntry>,
    pub rule_processes: Vec<ProcessEntry>,
}

pub(crate) fn resolve_picked_target(
    p: PathBuf,
    treat_app_bundle: bool,
) -> Result<(PickedExe, detect::LaunchTarget), BackendError> {
    let raw_str = p.to_string_lossy().into_owned();
    let clean_path_str = if cfg!(windows) {
        raw_str.clone()
    } else {
        trim_unix_trailing_slash(&raw_str).to_string()
    };
    let clean_p = PathBuf::from(&clean_path_str);

    #[cfg(any(target_os = "macos", all(test, unix)))]
    {
        let is_bundle = treat_app_bundle
            && clean_p
                .extension()
                .is_some_and(|e| e.eq_ignore_ascii_case("app"))
            && clean_p.is_dir();
        if is_bundle {
            let expanded = super::platform::macos::expand_app_bundle(&clean_p);
            if expanded.rejected_only_scripts {
                return Err(BackendError::invalid_app_process(
                    clean_path_str,
                    ExePathProblem::ScriptNotSupported,
                ));
            }
            let target = detect::LaunchTarget::AppBundle(expanded.bundle_path.clone());
            return Ok((
                PickedExe {
                    path: expanded.bundle_path.to_string_lossy().into_owned(),
                    name: expanded.display_name,
                    exe_path: expanded.main_exe_path.to_string_lossy().into_owned(),
                    exe_name: expanded.main_exe_name,
                    icon: None,
                    app_processes: expanded.app_processes,
                    rule_processes: expanded.rule_processes,
                },
                target,
            ));
        }
    }
    #[cfg(not(any(target_os = "macos", all(test, unix))))]
    let _ = treat_app_bundle;

    #[cfg(target_os = "linux")]
    if clean_p
        .extension()
        .is_some_and(|e| e.eq_ignore_ascii_case("desktop"))
        && clean_p.is_file()
    {
        if let Some(info) = super::platform::linux::parse_desktop_file_at(&clean_p) {
            if is_shebang_script(&info.exec) {
                return Err(BackendError::invalid_app_process(
                    info.exec.to_string_lossy().into_owned(),
                    ExePathProblem::ScriptNotSupported,
                ));
            }
            let (app_entry, rule_entry, resolved_exec) =
                super::platform::normalize_unix_binary_entries(&info.exec, true);
            let exe_path = resolved_exec.to_string_lossy().into_owned();
            let exe_name = resolved_exec
                .file_name()
                .and_then(|n| n.to_str())
                .filter(|s| !s.is_empty())
                .unwrap_or(&info.id)
                .to_string();
            let name = info.name.unwrap_or_else(|| info.id.clone());
            let target = detect::LaunchTarget::Desktop {
                id: info.id,
                exec: info.exec,
                icon: info.icon,
                terminal: info.terminal,
            };
            return Ok((
                PickedExe {
                    path: clean_path_str,
                    name,
                    exe_path,
                    exe_name,
                    icon: None,
                    app_processes: vec![app_entry],
                    rule_processes: vec![rule_entry],
                },
                target,
            ));
        }
    }

    #[cfg(not(windows))]
    {
        if is_shebang_script(&clean_p) {
            return Err(BackendError::invalid_app_process(
                clean_path_str,
                ExePathProblem::ScriptNotSupported,
            ));
        }
        let (app_entry, rule_entry, resolved) =
            super::platform::normalize_unix_binary_entries(&clean_p, true);
        let display_name = clean_p
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("")
            .to_string();
        let exe_name = match &app_entry {
            ProcessEntry {
                kind: ProcessKind::Name,
                value,
            } => value.clone(),
            _ => display_name.clone(),
        };
        let exe_path = resolved.to_string_lossy().into_owned();
        let target = detect::LaunchTarget::Exe(clean_p);
        Ok((
            PickedExe {
                path: clean_path_str,
                name: display_name,
                exe_path,
                exe_name,
                icon: None,
                app_processes: vec![app_entry],
                rule_processes: vec![rule_entry],
            },
            target,
        ))
    }

    #[cfg(windows)]
    {
        let exe_name = clean_p
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("")
            .to_string();
        let app_processes = if exe_name.is_empty() {
            vec![]
        } else {
            vec![ProcessEntry::name(&exe_name)]
        };
        let rule_processes = vec![ProcessEntry::path(&clean_path_str)];
        let target = detect::LaunchTarget::Exe(clean_p);
        Ok((
            PickedExe {
                exe_path: clean_path_str.clone(),
                path: clean_path_str,
                name: exe_name.clone(),
                exe_name,
                icon: None,
                app_processes,
                rule_processes,
            },
            target,
        ))
    }
}

pub(crate) fn resolve_process_input_sync(
    raw: &str,
    for_app: bool,
) -> Result<Vec<ProcessEntry>, BackendError> {
    let trimmed = raw.trim();
    let unquoted = trimmed
        .strip_prefix('"')
        .and_then(|s| s.strip_suffix('"'))
        .or_else(|| trimmed.strip_prefix('\'').and_then(|s| s.strip_suffix('\'')))
        .unwrap_or(trimmed)
        .trim();
    if unquoted.is_empty() {
        return Ok(Vec::new());
    }
    if unquoted.chars().any(char::is_control) {
        return Err(BackendError::invalid_app_process(
            unquoted.to_string(),
            ExePathProblem::ControlChars,
        ));
    }

    #[cfg(windows)]
    {
        let _ = for_app;
        let clean = unquoted.replace('/', "\\");
        let entry = if clean.contains(['\\', '/', ':']) {
            ProcessEntry::path(clean)
        } else if clean.to_ascii_lowercase().ends_with(".exe") {
            ProcessEntry::name(clean)
        } else {
            ProcessEntry::name(format!("{clean}.exe"))
        };
        if let Some(reason) =
            crate::model::validate::process_entry_problem(entry.kind, &entry.value)
        {
            return Err(BackendError::invalid_app_process(entry.value, reason));
        }
        Ok(vec![entry])
    }

    #[cfg(not(windows))]
    {
        let home = std::env::var("HOME").ok();
        let expanded_str = if unquoted.starts_with("~/") {
            expand_tilde_with(unquoted, home.as_deref())
                .map(|p| p.to_string_lossy().into_owned())
                .unwrap_or_else(|| unquoted.to_string())
        } else {
            unquoted.to_string()
        };

        if expanded_str.contains(['/', '\\', ':']) {
            #[cfg(target_os = "macos")]
            if super::platform::macos::is_app_bundle_path_str(&expanded_str) {
                let clean_bundle = trim_unix_trailing_slash(&expanded_str);
                if let Some(reason) =
                    crate::model::validate::process_entry_problem(ProcessKind::Path, clean_bundle)
                {
                    return Err(BackendError::invalid_app_process(
                        clean_bundle.to_string(),
                        reason,
                    ));
                }
                let expanded = super::platform::macos::expand_app_bundle(Path::new(clean_bundle));
                if expanded.rejected_only_scripts {
                    return Err(BackendError::invalid_app_process(
                        clean_bundle.to_string(),
                        ExePathProblem::ScriptNotSupported,
                    ));
                }
                return Ok(if for_app {
                    expanded.app_processes
                } else {
                    expanded.rule_processes
                });
            }

            #[cfg(target_os = "linux")]
            if Path::new(&expanded_str)
                .extension()
                .is_some_and(|e| e.eq_ignore_ascii_case("desktop"))
                && Path::new(&expanded_str).is_file()
            {
                if let Some(info) =
                    super::platform::linux::parse_desktop_file_at(Path::new(&expanded_str))
                {
                    if is_shebang_script(&info.exec) {
                        return Err(BackendError::invalid_app_process(
                            info.exec.to_string_lossy().into_owned(),
                            ExePathProblem::ScriptNotSupported,
                        ));
                    }
                    let (app_e, rule_e, _) =
                        super::platform::normalize_unix_binary_entries(&info.exec, true);
                    return Ok(vec![if for_app { app_e } else { rule_e }]);
                }
            }

            if let Some(reason) =
                crate::model::validate::process_entry_problem(ProcessKind::Path, &expanded_str)
            {
                return Err(BackendError::invalid_app_process(expanded_str, reason));
            }
            let path = Path::new(&expanded_str);
            if is_shebang_script(path) {
                return Err(BackendError::invalid_app_process(
                    expanded_str,
                    ExePathProblem::ScriptNotSupported,
                ));
            }
            let (app_e, rule_e, _) = super::platform::normalize_unix_binary_entries(path, false);
            let chosen = if for_app { app_e } else { rule_e };
            if let Some(reason) =
                crate::model::validate::process_entry_problem(chosen.kind, &chosen.value)
            {
                return Err(BackendError::invalid_app_process(chosen.value, reason));
            }
            Ok(vec![chosen])
        } else {
            if let Some(reason) =
                crate::model::validate::process_entry_problem(ProcessKind::Name, &expanded_str)
            {
                return Err(BackendError::invalid_app_process(expanded_str, reason));
            }
            Ok(vec![ProcessEntry::name(expanded_str)])
        }
    }
}

#[tauri::command]
#[specta::specta]
pub async fn resolve_process_input(
    raw: String,
    for_app: bool,
) -> Result<Vec<ProcessEntry>, BackendError> {
    tauri::async_runtime::spawn_blocking(move || resolve_process_input_sync(&raw, for_app))
        .await
        .map_err(|e| BackendError::detail(ErrorCode::OperationFailed, e.to_string()))?
}

fn effective_launch_target(eff: &EffectiveApp) -> Option<detect::LaunchTarget> {
    if let Some(ref lp) = eff.launch_path {
        let trimmed = if cfg!(windows) {
            lp.trim()
        } else {
            trim_unix_trailing_slash(lp)
        };
        let home = std::env::var("HOME").ok();
        let p = if !cfg!(windows) && trimmed.starts_with("~/") {
            expand_tilde_with(trimmed, home.as_deref())?
        } else {
            PathBuf::from(trimmed)
        };
        #[cfg(target_os = "macos")]
        if p.extension().is_some_and(|e| e.eq_ignore_ascii_case("app")) && p.is_dir() {
            return Some(detect::LaunchTarget::AppBundle(p));
        }
        #[cfg(target_os = "linux")]
        if p.extension()
            .is_some_and(|e| e.eq_ignore_ascii_case("desktop"))
            && p.is_file()
        {
            if let Some(info) = super::platform::linux::parse_desktop_file_at(&p) {
                return Some(detect::LaunchTarget::Desktop {
                    id: info.id,
                    exec: info.exec,
                    icon: info.icon,
                    terminal: info.terminal,
                });
            }
        }
        return p.is_file().then_some(detect::LaunchTarget::Exe(p));
    }
    if eff.is_custom {
        return None;
    }
    detect::detect(&eff.catalog)
}

pub(crate) fn build_effective_views(
    apps: &[EffectiveApp],
    model: &Model,
    target_for: impl Fn(&EffectiveApp) -> Option<detect::LaunchTarget>,
    running: impl Fn(&detect::LaunchTarget) -> bool,
    local_icon: impl Fn(&detect::LaunchTarget) -> Option<String>,
) -> Vec<AppView> {
    apps.iter()
        .map(|eff| {
            let a = &eff.catalog;
            let rule = rules::app_rule(&model.process_routing, &a.id);
            let enabled = rule.is_some_and(|r| r.user_enabled);
            let target = target_for(eff);
            let can_launch = target.is_some();
            // 保留手动绑定的卡片，以便路径失效时重新绑定。
            let installed = eff.is_custom || eff.launch_path.is_some() || can_launch;
            let icon = target
                .as_ref()
                .and_then(&local_icon)
                .unwrap_or_else(|| a.icon.clone());
            let route = rule.map(|r| &r.target).unwrap_or(&eff.target).clone();
            let on_fault = match &route {
                Some(RuleTarget::Direct) => FaultPolicy::Direct,
                _ => rule
                    .map(|r| r.on_fault.clone())
                    .unwrap_or_else(|| a.on_fault.clone()),
            };
            AppView {
                id: a.id.clone(),
                name: a.name.clone(),
                icon,
                download_url: a.download_url.clone(),
                installed,
                running: target.as_ref().is_some_and(&running),
                rule_id: rule.map(|r| r.id.clone()),
                enabled,
                node: match &route {
                    Some(RuleTarget::Node(node)) => Some(node.clone()),
                    _ => None,
                },
                target: route,
                held: if enabled {
                    rules::conflicts(&model.process_routing, a)
                } else {
                    vec![]
                },
                source: if eff.is_custom {
                    "custom".into()
                } else {
                    "builtin".into()
                },
                hidden: eff.hidden,
                customized: eff.customized,
                can_launch,
                launch_path: eff.launch_path.clone(),
                processes: a.processes.clone(),
                on_fault,
                reset_on_change: rule.map(|r| r.reset_on_change).unwrap_or(eff.reset_on_change),
                interface: rule
                    .and_then(|r| r.interface.clone())
                    .or_else(|| eff.interface.clone()),
            }
        })
        .collect()
}

pub(crate) fn find_effective_app(
    apps: &ManagedApps,
    app_id: &str,
) -> Result<EffectiveApp, BackendError> {
    apps.effective_apps()
        .into_iter()
        .find(|a| a.catalog.id == app_id)
        .ok_or_else(|| ErrorCode::AppNotFound.into())
}

pub(crate) fn find_app(apps: &ManagedApps, app_id: &str) -> Result<CatalogApp, BackendError> {
    Ok(find_effective_app(apps, app_id)?.catalog)
}

/// 让应用规则跟上合并后的有效应用列表。先在副本上试跑，有改动才写入模型。
pub async fn sync_rules(rt: &Runtime, catalog: &Catalog) {
    let mut pr = rt.model().process_routing;
    if !rules::sync_with_catalog(&mut pr, catalog) {
        return;
    }
    if let Err(e) = rt
        .mutate_process_routing(|pr| {
            rules::sync_with_catalog(pr, catalog);
        })
        .await
    {
        eprintln!(
            "apps: syncing rules with catalog failed: {}",
            crate::desktop::validation(e)
        );
    }
}

#[tauri::command]
#[specta::specta]
pub async fn apps_list(app: AppHandle) -> Vec<AppView> {
    let apps_state = app.state::<Arc<ManagedApps>>();
    let rt_state = app.state::<Arc<Runtime>>();
    let effective = apps_state.effective_apps();
    let effective_cat = Catalog {
        schema_version: 1,
        revision: 0,
        apps: effective.iter().map(|e| e.catalog.clone()).collect(),
    };
    sync_rules(&rt_state, &effective_cat).await;
    let model = rt_state.model();
    tauri::async_runtime::spawn_blocking(move || {
        let procs = crate::procroute::processes::process_identities();
        build_effective_views(
            &effective,
            &model,
            effective_launch_target,
            |target| target.matching_pids(&procs).next().is_some(),
            super::icon::local_icon,
        )
    })
    .await
    .unwrap_or_else(|e| {
        eprintln!("apps: listing apps failed: {e}");
        Vec::new()
    })
}

#[tauri::command]
#[specta::specta]
pub fn app_conflicts(
    apps: Apps<'_>,
    rt: Rt<'_>,
    app_id: String,
) -> Result<Vec<AppConflict>, BackendError> {
    let app = find_app(&apps, &app_id)?;
    Ok(rules::conflicts(&rt.model().process_routing, &app))
}

#[tauri::command]
#[specta::specta]
pub async fn launch_app(
    apps: Apps<'_>,
    dt: Dt<'_>,
    rt: Rt<'_>,
    pr: State<'_, Arc<crate::procroute::ProcRouteManager>>,
    app_id: String,
) -> Result<LaunchOutcome, BackendError> {
    sync_rules(&rt, &apps.effective_catalog()).await;
    let eff = find_effective_app(&apps, &app_id)?;
    let target = tauri::async_runtime::spawn_blocking(move || effective_launch_target(&eff))
        .await
        .map_err(|e| BackendError::detail(ErrorCode::AppDetectFailed, e.to_string()))?
        .ok_or(ErrorCode::AppNotInstalledOrUnbound)?;
    let routing = rt.model().process_routing;
    let rule = rules::app_rule(&routing, &app_id).filter(|r| r.user_enabled);
    if rule.is_some() {
        dt.prepare_app(&rt, &pr, &app_id).await?;
    }
    tauri::async_runtime::spawn_blocking(move || super::launch::focus_or_launch(&target))
        .await
        .map_err(|e| BackendError::detail(ErrorCode::AppLaunchFailed, e.to_string()))?
}

#[tauri::command]
#[specta::specta]
pub fn open_app_download(apps: Apps<'_>, app_id: String) -> Result<(), BackendError> {
    let app = find_app(&apps, &app_id)?;
    let url = url::Url::parse(&app.download_url)
        .map_err(|e| BackendError::detail(ErrorCode::AppInvalidDownloadUrl, e.to_string()))?;
    crate::commands::open_in_os(url.as_str())
        .map_err(|e| BackendError::detail(ErrorCode::OpenBrowserFailed, e.to_string()))
}

#[tauri::command]
#[specta::specta]
pub async fn save_app_config(
    apps: Apps<'_>,
    rt: Rt<'_>,
    draft: AppConfigDraft,
    dt: Dt<'_>,
    pr_manager: State<'_, Arc<crate::procroute::ProcRouteManager>>,
) -> Result<String, BackendError> {
    let _operation = dt.operation.lock().await;
    let guard_supported = pr_manager.capabilities().supports_guard;
    let mut draft = draft;
    if draft.target == Some(RuleTarget::Direct) || !guard_supported {
        draft.on_fault = FaultPolicy::Direct;
    }
    let name = draft.name.trim().to_string();
    if name.is_empty() {
        return Err(ErrorCode::AppNameEmpty.into());
    }
    let raw_processes: Vec<String> = draft
        .processes
        .into_iter()
        .map(|p| p.trim().to_string())
        .filter(|p| !p.is_empty())
        .collect();
    if raw_processes.is_empty() {
        return Err(ErrorCode::AppProcessesEmpty.into());
    }
    let mut seen_keys = HashSet::new();
    let mut processes: Vec<String> = Vec::new();
    for raw_proc in &raw_processes {
        let resolved = resolve_process_input_sync(raw_proc, true)?;
        for entry in resolved {
            if let Some(reason) =
                crate::model::validate::process_entry_problem(entry.kind, &entry.value)
            {
                return Err(BackendError::invalid_app_process(entry.value, reason));
            }
            let key = (
                entry.kind,
                crate::model::normalize::fold_exe_key(&entry.value),
            );
            if seen_keys.insert(key) {
                processes.push(entry.value);
            }
        }
    }
    if processes.is_empty() {
        return Err(ErrorCode::AppProcessesEmpty.into());
    }
    let model = rt.model();
    if let Some(source) = &draft.from_rule_id {
        if !model
            .process_routing
            .rules
            .iter()
            .any(|r| &r.id == source && r.app_id.is_none())
        {
            return Err(ErrorCode::AppSourceRuleChanged.into());
        }
    }
    if let Some(RuleTarget::Node(target)) = &draft.target {
        if let Some(crate::model::Resolved::Tailscale { node, opts }) =
            crate::model::resolve(&model, target)
        {
            if !opts.permits_rule_interface(draft.interface.as_ref()) {
                return Err(BackendError::params(
                    ErrorCode::AppTailscaleInterfaceMismatch,
                    [("node", node.name.clone())],
                ));
            }
        }
    }
    let launch_path = draft
        .launch_path
        .map(|s| {
            if cfg!(windows) {
                s.trim().to_string()
            } else {
                trim_unix_trailing_slash(&s).to_string()
            }
        })
        .filter(|s| !s.is_empty());

    let catalog = apps.catalog();
    let app_id = draft.id.unwrap_or_else(|| {
        format!(
            "custom-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_millis())
                .unwrap_or(0)
        )
    });
    let builtin = catalog.apps.iter().find(|a| a.id == app_id);
    let is_builtin = builtin.is_some();

    let previous = apps.user_config();
    apps.mutate_user_config(|cfg| {
        if let Some(base) = builtin {
            let default_on_fault = if guard_supported {
                base.on_fault.clone()
            } else {
                FaultPolicy::Direct
            };
            let entry = cfg.builtin_overrides.entry(app_id.clone()).or_default();
            entry.name = (name != base.name).then(|| name.clone());
            entry.launch_path = launch_path.clone();
            let default_processes = super::default_effective_processes_for(base);
            entry.processes = (processes != default_processes).then(|| processes.clone());
            entry.target = draft.target.clone();
            entry.on_fault = (draft.on_fault != default_on_fault).then(|| draft.on_fault.clone());
            entry.reset_on_change = (!draft.reset_on_change).then_some(false);
            entry.interface = draft.interface.clone().map(Some);
            entry.hidden = false;
        } else {
            let item = CustomAppEntry {
                id: app_id.clone(),
                name: name.clone(),
                launch_path: launch_path.clone(),
                processes: processes.clone(),
                target: draft.target.clone(),
                on_fault: draft.on_fault.clone(),
                reset_on_change: draft.reset_on_change,
                interface: draft.interface.clone(),
            };
            if let Some(pos) = cfg.custom_apps.iter().position(|c| c.id == app_id) {
                cfg.custom_apps[pos] = item;
            } else {
                cfg.custom_apps.push(item);
            }
        }
        Ok(())
    })?;

    if draft.from_rule_id.is_none() && rules::app_rule(&model.process_routing, &app_id).is_none() {
        return Ok(app_id);
    }
    let effective_cat = apps.effective_catalog();
    let from_rule_id = draft.from_rule_id;
    let on_fault = draft.on_fault;
    let reset_on_change = draft.reset_on_change;
    let interface = draft.interface;
    let target_id = app_id.clone();

    let edited = apps.user_config();
    let result = crate::desktop::apply_confirmed(
        &rt,
        &pr_manager,
        |pr| {
            if let Some(ref src_id) = from_rule_id {
                if let Some(pos) = pr
                    .rules
                    .iter()
                    .position(|r| &r.id == src_id && r.app_id.is_none())
                {
                    let mut moved = pr.rules.remove(pos);
                    moved.user_enabled &= draft.keep_enabled;
                    moved.app_id = Some(target_id.clone());
                    moved.name = name.clone();
                    moved.processes = processes.iter().map(|s| rules::entry_from_str(s)).collect();
                    moved.target = draft.target.clone();
                    moved.on_fault = on_fault.clone();
                    moved.reset_on_change = reset_on_change;
                    moved.interface = interface.clone();
                    pr.rules.push(moved);
                }
            } else if let Some(rule) = pr
                .rules
                .iter_mut()
                .find(|r| r.app_id.as_deref() == Some(target_id.as_str()))
            {
                rule.name = name.clone();
                rule.target = draft.target.clone();
                rule.on_fault = on_fault.clone();
                rule.reset_on_change = reset_on_change;
                rule.interface = interface.clone();
            }
            rules::sync_with_catalog(pr, &effective_cat);
        },
        ErrorCode::AppConfigUnconfirmedReverted,
    )
    .await;
    if let Err(error) = result {
        apps.mutate_user_config(|cfg| {
            if is_builtin {
                if cfg.builtin_overrides.get(&app_id) == edited.builtin_overrides.get(&app_id) {
                    cfg.builtin_overrides.remove(&app_id);
                    if let Some(old) = previous.builtin_overrides.get(&app_id) {
                        cfg.builtin_overrides.insert(app_id.clone(), old.clone());
                    }
                }
            } else if cfg.custom_apps.iter().find(|a| a.id == app_id)
                == edited.custom_apps.iter().find(|a| a.id == app_id)
            {
                cfg.custom_apps.retain(|a| a.id != app_id);
                if let Some(old) = previous.custom_apps.iter().find(|a| a.id == app_id) {
                    cfg.custom_apps.push(old.clone());
                }
            }
            Ok(())
        })?;
        return Err(error);
    }

    Ok(app_id)
}

#[tauri::command]
#[specta::specta]
pub async fn delete_or_hide_app(
    apps: Apps<'_>,
    rt: Rt<'_>,
    app_id: String,
) -> Result<(), BackendError> {
    let is_builtin = apps.catalog().apps.iter().any(|a| a.id == app_id);
    apps.mutate_user_config(|cfg| {
        if is_builtin {
            cfg.builtin_overrides
                .entry(app_id.clone())
                .or_default()
                .hidden = true;
        } else {
            cfg.custom_apps.retain(|c| c.id != app_id);
        }
        Ok(())
    })?;

    rt.mutate_process_routing(|pr| {
        if is_builtin {
            rules::disable(pr, &app_id);
        } else {
            pr.rules
                .retain(|r| r.app_id.as_deref() != Some(app_id.as_str()));
        }
    })
    .await
    .map_err(crate::desktop::validation)?;

    Ok(())
}

#[tauri::command]
#[specta::specta]
pub async fn restore_hidden_app(apps: Apps<'_>, app_id: String) -> Result<(), BackendError> {
    apps.mutate_user_config(|cfg| {
        if let Some(ov) = cfg.builtin_overrides.get_mut(&app_id) {
            ov.hidden = false;
            if *ov == BuiltinAppOverride::default() {
                cfg.builtin_overrides.remove(&app_id);
            }
        }
        Ok(())
    })
}

#[tauri::command]
#[specta::specta]
pub async fn reset_builtin_app(
    apps: Apps<'_>,
    rt: Rt<'_>,
    app_id: String,
) -> Result<(), BackendError> {
    apps.mutate_user_config(|cfg| {
        if let Some(old) = cfg.builtin_overrides.remove(&app_id) {
            if old.target.is_some() {
                cfg.builtin_overrides.insert(
                    app_id.clone(),
                    BuiltinAppOverride {
                        target: old.target,
                        ..Default::default()
                    },
                );
            }
        }
        Ok(())
    })?;
    let eff = apps.effective_catalog();
    sync_rules(&rt, &eff).await;
    Ok(())
}

#[tauri::command]
#[specta::specta]
pub async fn pick_exe_file(app: AppHandle) -> Result<Option<PickedExe>, BackendError> {
    let lang = crate::i18n::current_lang();
    #[cfg(windows)]
    {
        let _ = app;
        let fp = &crate::i18n::catalog(lang).file_picker;
        let title = fp.dialog_title.clone();
        let filter = fp.exe_filter.clone();
        tauri::async_runtime::spawn_blocking(move || {
            let Some(p) = super::platform::windows::pick_executable_dialog(&title, &filter)? else {
                return Ok(None);
            };
            let (mut picked, target) = resolve_picked_target(p, false)?;
            picked.icon = super::icon::local_icon(&target);
            Ok(Some(picked))
        })
        .await
        .map_err(|e| BackendError::detail(ErrorCode::PickFileFailed, e.to_string()))?
    }
    #[cfg(target_os = "macos")]
    {
        let _ = app;
        let title = crate::i18n::catalog(lang).file_picker.unix_dialog_title.clone();
        tauri::async_runtime::spawn_blocking(move || {
            let Some(p) = super::platform::macos::pick_executable_dialog(&title)? else {
                return Ok(None);
            };
            let (mut resolved, target) = resolve_picked_target(p, true)?;
            resolved.icon = super::icon::local_icon(&target);
            Ok(Some(resolved))
        })
        .await
        .map_err(|e| BackendError::detail(ErrorCode::PickFileFailed, e.to_string()))?
    }
    #[cfg(target_os = "linux")]
    {
        let title = crate::i18n::catalog(lang).file_picker.unix_dialog_title.clone();
        let selected = super::platform::linux::pick_executable_dialog(&app, &title).await?;
        let Some(p) = selected else {
            return Ok(None);
        };
        tauri::async_runtime::spawn_blocking(move || {
            let (mut resolved, target) = resolve_picked_target(p, false)?;
            resolved.icon = super::icon::local_icon(&target);
            Ok(Some(resolved))
        })
        .await
        .map_err(|e| BackendError::detail(ErrorCode::PickFileFailed, e.to_string()))?
    }
    #[cfg(not(any(windows, target_os = "macos", target_os = "linux")))]
    {
        let _ = (app, lang);
        Ok(None)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[cfg(unix)]
    use crate::apps::platform::linux::parse_portal_file_uri;

    #[cfg(windows)]
    #[test]
    fn card_tracks_the_bound_executable_independently_of_routing() {
        let dir = tempfile::tempdir().unwrap();
        let apps = ManagedApps::new(dir.path().join("catalog.json"));
        let mut app = find_effective_app(&apps, "cursor").unwrap();
        app.is_custom = true;
        let exe = std::env::current_exe().unwrap();
        let process_name = exe.file_name().unwrap().to_string_lossy().into_owned();
        let procs = crate::procroute::processes::process_identities();
        let view = |app: &EffectiveApp| {
            build_effective_views(
                std::slice::from_ref(app),
                &Model::default(),
                effective_launch_target,
                |target| target.matching_pids(&procs).next().is_some(),
                |_| None,
            )
            .pop()
            .unwrap()
        };

        app.catalog.processes = vec![process_name.clone()];
        let unbound = view(&app);
        assert!(!unbound.running && !unbound.can_launch);
        assert_eq!(unbound.processes, [process_name]);

        let stopped = dir.path().join("notepad++.exe");
        std::fs::File::create(&stopped).unwrap();
        app.launch_path = Some(stopped.to_string_lossy().into_owned());
        let idle = view(&app);
        assert!(!idle.running && idle.can_launch);

        app.launch_path = Some(exe.to_string_lossy().into_owned());
        app.catalog.processes = vec!["other.exe".into()];
        assert!(view(&app).running);
    }

    #[test]
    fn saved_direct_target_survives_a_restart_without_creating_or_enabling_a_rule() {
        let dir = tempfile::tempdir().unwrap();
        let cache = dir.path().join("catalog.json");
        let apps = ManagedApps::new(cache.clone());
        apps.mutate_user_config(|cfg| {
            cfg.builtin_overrides
                .entry("cursor".into())
                .or_default()
                .target = Some(RuleTarget::Direct);
            Ok(())
        })
        .unwrap();
        let app = find_effective_app(&ManagedApps::new(cache), "cursor").unwrap();
        let view =
            build_effective_views(&[app], &Model::default(), |_| None, |_| false, |_| None)
                .pop()
                .unwrap();
        assert_eq!(view.target, Some(RuleTarget::Direct));
        assert_eq!(view.on_fault, FaultPolicy::Direct);
        assert!(view.node.is_none() && view.rule_id.is_none() && !view.enabled);
    }

    #[test]
    fn find_app_rejects_unknown_ids() {
        let apps = crate::apps::ManagedApps::new(
            std::env::temp_dir().join("routa-apps-cmd-missing.json"),
        );
        assert_eq!(find_app(&apps, "chatgpt").unwrap().id, "chatgpt");
        assert!(find_app(&apps, "nope").is_err());
    }

    #[cfg(unix)]
    #[test]
    fn parses_portal_file_uri_with_spaces_and_rejects_non_file() {
        let path = std::env::temp_dir().join("My App").join("cursor");
        let uri = url::Url::from_file_path(&path).unwrap();
        assert!(uri.as_str().contains("My%20App"));
        assert_eq!(parse_portal_file_uri(uri.as_str()), Some(path));
        assert_eq!(parse_portal_file_uri("https://example.com/a"), None);
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn resolve_picked_target_unwraps_linux_desktop_entry() {
        let dir = tempfile::tempdir().unwrap();
        let bin = dir.path().join("mytool");
        std::fs::write(&bin, b"\x7fELF\x02\x01\x01\x00").unwrap();
        let desktop = dir.path().join("mytool.desktop");
        std::fs::write(
            &desktop,
            format!(
                "[Desktop Entry]\nType=Application\nName=My Tool\nExec={} %U\nIcon=mytool\n",
                bin.display()
            ),
        )
        .unwrap();

        let (picked, target) = resolve_picked_target(desktop.clone(), false).unwrap();
        assert_eq!(
            target,
            detect::LaunchTarget::Desktop {
                id: "mytool".into(),
                exec: bin.clone(),
                icon: Some("mytool".into()),
                terminal: false,
            }
        );
        assert_eq!(picked.path, desktop.to_string_lossy());
        assert_eq!(picked.name, "My Tool");
        assert_eq!(picked.exe_name, "mytool");
        assert_eq!(picked.exe_path, bin.to_string_lossy());
        assert_eq!(picked.app_processes, vec![ProcessEntry::name("mytool")]);
        assert_eq!(
            picked.rule_processes,
            vec![ProcessEntry::path(bin.to_string_lossy())]
        );
    }

    #[cfg(unix)]
    #[test]
    fn resolve_picked_target_unwraps_macos_app_bundle_and_helpers() {
        let dir = tempfile::tempdir().unwrap();
        let bundle = dir.path().join("Visual Studio Code.app");
        std::fs::create_dir_all(bundle.join("Contents/MacOS")).unwrap();
        std::fs::write(
            bundle.join("Contents/Info.plist"),
            r#"<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
  <key>CFBundleIdentifier</key><string>com.microsoft.VSCode</string>
  <key>CFBundleName</key><string>Code</string>
  <key>CFBundleExecutable</key><string>Electron</string>
</dict></plist>"#,
        )
        .unwrap();
        std::fs::write(bundle.join("Contents/MacOS/Electron"), b"").unwrap();

        let helper = bundle.join("Contents/Frameworks/Code Helper (Renderer).app");
        std::fs::create_dir_all(helper.join("Contents/MacOS")).unwrap();
        std::fs::write(
            helper.join("Contents/Info.plist"),
            r#"<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
  <key>CFBundleIdentifier</key><string>com.microsoft.VSCode.helper</string>
  <key>CFBundleExecutable</key><string>Code Helper (Renderer)</string>
</dict></plist>"#,
        )
        .unwrap();
        std::fs::write(helper.join("Contents/MacOS/Code Helper (Renderer)"), b"").unwrap();

        let (picked, target) = resolve_picked_target(bundle.clone(), true).unwrap();
        assert_eq!(target, detect::LaunchTarget::AppBundle(bundle.clone()));
        assert_eq!(picked.path, bundle.to_string_lossy());
        assert_eq!(picked.name, "Visual Studio Code");
        assert_eq!(picked.exe_name, "Electron");
        assert_eq!(
            PathBuf::from(picked.exe_path),
            bundle.join("Contents/MacOS/Electron")
        );
        assert_eq!(
            picked.app_processes,
            vec![
                ProcessEntry::name("Electron"),
                ProcessEntry::name("Code Helper (Renderer)"),
            ]
        );
        assert_eq!(
            picked.rule_processes,
            vec![
                ProcessEntry::path(bundle.join("Contents/MacOS/Electron").to_string_lossy()),
                ProcessEntry::path(
                    helper
                        .join("Contents/MacOS/Code Helper (Renderer)")
                        .to_string_lossy()
                ),
            ]
        );
    }

    #[cfg(not(windows))]
    #[test]
    fn resolve_picked_target_and_resolve_process_input_reject_shebang_scripts() {
        let dir = tempfile::tempdir().unwrap();
        let script = dir.path().join("gemini");
        std::fs::write(&script, b"#!/usr/bin/env node\nconsole.log('hi');\n").unwrap();

        let err = resolve_picked_target(script.clone(), true).unwrap_err();
        assert_eq!(err.code, ErrorCode::AppInvalidProcess);
        assert_eq!(err.exe_problem, Some(ExePathProblem::ScriptNotSupported));

        let err2 = resolve_process_input_sync(&script.to_string_lossy(), true).unwrap_err();
        assert_eq!(err2.code, ErrorCode::AppInvalidProcess);
        assert_eq!(err2.exe_problem, Some(ExePathProblem::ScriptNotSupported));
    }

    #[test]
    fn builtin_platform_defaults_do_not_pollute_customized_flag() {
        let dir = tempfile::tempdir().unwrap();
        let apps = ManagedApps::new(dir.path().join("catalog.json"));
        let base = apps
            .catalog()
            .apps
            .into_iter()
            .find(|a| a.id == "cursor")
            .unwrap();
        let default_procs = base.effective_processes().to_vec();
        let default_fault = if crate::procroute::platform::supports_guard() {
            base.on_fault.clone()
        } else {
            FaultPolicy::Direct
        };
        apps.mutate_user_config(|cfg| {
            let entry = cfg.builtin_overrides.entry("cursor".into()).or_default();
            entry.processes = (default_procs.as_slice() != base.effective_processes())
                .then(|| default_procs.clone());
            entry.on_fault = (default_fault != default_fault).then(|| default_fault.clone());
            entry.target = Some(RuleTarget::Direct);
            Ok(())
        })
        .unwrap();
        let eff = find_effective_app(&apps, "cursor").unwrap();
        assert!(
            !eff.customized,
            "saving platform-default processes/fault must not mark app customized"
        );
    }
}

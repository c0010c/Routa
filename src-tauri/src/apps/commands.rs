//! 应用页的命令：列表视图、冲突预览、按应用测延迟、启动、打开下载页、用户自定义/覆盖层管理，以及规则与列表同步。

use std::path::PathBuf;
use std::sync::Arc;

use routa_procsvc_proto::FaultPolicy;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, State};

use super::catalog::{Catalog, CatalogApp};
use super::launch::LaunchOutcome;
use super::rules::{self, AppConflict};
use super::{detect, BuiltinAppOverride, CustomAppEntry, EffectiveApp, ManagedApps};
use crate::desktop::Desktop;
use crate::error::{BackendError, ErrorCode};
use crate::model::{InterfaceGuid, Model, NodeRef, ProcessRuleId, RuleTarget};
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
}

fn extract_xml_plist_string(xml: &str, key: &str) -> Option<String> {
    let needle = format!("<key>{key}</key>");
    let rest = xml.get(xml.find(&needle)? + needle.len()..)?;
    let trimmed = rest.trim_start();
    let inner = trimmed.strip_prefix("<string>")?;
    let end = inner.find("</string>")?;
    let val = inner[..end].trim();
    (!val.is_empty()).then(|| val.to_string())
}

fn read_bundle_executable(bundle: &std::path::Path) -> Option<String> {
    let plist = bundle.join("Contents/Info.plist");
    if let Ok(text) = std::fs::read_to_string(&plist) {
        if let Some(exec) = extract_xml_plist_string(&text, "CFBundleExecutable") {
            return Some(exec);
        }
    }
    #[cfg(target_os = "macos")]
    if plist.is_file() {
        if let Ok(out) = std::process::Command::new("/usr/bin/plutil")
            .args(["-extract", "CFBundleExecutable", "raw", "-o", "-"])
            .arg(&plist)
            .output()
        {
            if out.status.success() {
                let val = String::from_utf8_lossy(&out.stdout).trim().to_string();
                if !val.is_empty() {
                    return Some(val);
                }
            }
        }
    }
    let macos_dir = bundle.join("Contents/MacOS");
    if let Ok(entries) = std::fs::read_dir(&macos_dir) {
        let files: Vec<String> = entries
            .flatten()
            .filter(|e| e.path().is_file())
            .filter_map(|e| e.file_name().into_string().ok())
            .collect();
        if files.len() == 1 {
            return files.into_iter().next();
        }
    }
    None
}

pub(crate) fn resolve_picked_target(
    p: PathBuf,
    treat_app_bundle: bool,
) -> (PickedExe, detect::LaunchTarget) {
    let path = p.to_string_lossy().into_owned();
    let is_bundle = treat_app_bundle
        && p.extension().is_some_and(|e| e.eq_ignore_ascii_case("app"))
        && p.is_dir();
    if is_bundle {
        let stem = p
            .file_stem()
            .and_then(|n| n.to_str())
            .filter(|s| !s.is_empty())
            .unwrap_or("App")
            .to_string();
        let exe_name = read_bundle_executable(&p).unwrap_or_else(|| stem.clone());
        let exe_path = p
            .join("Contents/MacOS")
            .join(&exe_name)
            .to_string_lossy()
            .into_owned();
        let target = detect::LaunchTarget::AppBundle(p);
        return (
            PickedExe {
                path,
                name: stem,
                exe_path,
                exe_name,
                icon: None,
            },
            target,
        );
    }
    #[cfg(target_os = "linux")]
    if p.extension().is_some_and(|e| e.eq_ignore_ascii_case("desktop")) && p.is_file() {
        if let Some(info) = detect::parse_desktop_file_at(&p) {
            let exe_path = info.exec.to_string_lossy().into_owned();
            let exe_name = info
                .exec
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
            };
            return (
                PickedExe {
                    path,
                    name,
                    exe_path,
                    exe_name,
                    icon: None,
                },
                target,
            );
        }
    }
    let exe_name = p
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("")
        .to_string();
    let target = detect::LaunchTarget::Exe(p);
    (
        PickedExe {
            exe_path: path.clone(),
            path,
            name: exe_name.clone(),
            exe_name,
            icon: None,
        },
        target,
    )
}

fn effective_launch_target(eff: &EffectiveApp) -> Option<detect::LaunchTarget> {
    if let Some(ref lp) = eff.launch_path {
        let p = PathBuf::from(lp.trim());
        #[cfg(target_os = "macos")]
        if p.extension().is_some_and(|e| e.eq_ignore_ascii_case("app")) && p.is_dir() {
            return Some(detect::LaunchTarget::AppBundle(p));
        }
        #[cfg(target_os = "linux")]
        if p.extension().is_some_and(|e| e.eq_ignore_ascii_case("desktop")) && p.is_file() {
            if let Some(info) = detect::parse_desktop_file_at(&p) {
                return Some(detect::LaunchTarget::Desktop {
                    id: info.id,
                    exec: info.exec,
                    icon: info.icon,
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
                _ => rule.map(|r| r.on_fault.clone()).unwrap_or_else(|| a.on_fault.clone()),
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
                node: match &route { Some(RuleTarget::Node(node)) => Some(node.clone()), _ => None },
                target: route,
                held: if enabled {
                    rules::conflicts(&model.process_routing, a)
                } else {
                    vec![]
                },
                source: if eff.is_custom { "custom".into() } else { "builtin".into() },
                hidden: eff.hidden,
                customized: eff.customized,
                can_launch,
                launch_path: eff.launch_path.clone(),
                processes: a.processes.clone(),
                on_fault,
                reset_on_change: rule.map(|r| r.reset_on_change).unwrap_or(eff.reset_on_change),
                interface: rule.and_then(|r| r.interface.clone()).or_else(|| eff.interface.clone()),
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
    let effective = app.state::<Arc<ManagedApps>>().effective_apps();
    let model = app.state::<Arc<Runtime>>().model();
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
    let processes: Vec<String> = draft
        .processes
        .into_iter()
        .map(|p| p.trim().to_string())
        .filter(|p| !p.is_empty())
        .collect();
    if processes.is_empty() {
        return Err(ErrorCode::AppProcessesEmpty.into());
    }
    for process in &processes {
        let entry = rules::entry_from_str(process);
        if let Some(reason) = crate::model::validate::process_entry_problem(entry.kind, &entry.value) {
            return Err(BackendError::invalid_app_process(process.clone(), reason));
        }
    }
    let model = rt.model();
    if let Some(source) = &draft.from_rule_id {
        if !model.process_routing.rules.iter().any(|r| &r.id == source && r.app_id.is_none()) {
            return Err(ErrorCode::AppSourceRuleChanged.into());
        }
    }
    if let Some(RuleTarget::Node(target)) = &draft.target {
        if let Some(crate::model::Resolved::Tailscale { node, opts }) = crate::model::resolve(&model, target) {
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
        .map(|s| s.trim().to_string())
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
            entry.processes =
                (processes.as_slice() != base.effective_processes()).then(|| processes.clone());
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
    let result = crate::desktop::apply_confirmed(&rt, &pr_manager, |pr| {
        if let Some(ref src_id) = from_rule_id {
            if let Some(pos) = pr.rules.iter().position(|r| &r.id == src_id && r.app_id.is_none()) {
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
        } else if let Some(rule) = pr.rules.iter_mut().find(|r| r.app_id.as_deref() == Some(target_id.as_str())) {
            rule.name = name.clone();
            rule.target = draft.target.clone();
            rule.on_fault = on_fault.clone();
            rule.reset_on_change = reset_on_change;
            rule.interface = interface.clone();
        }
        rules::sync_with_catalog(pr, &effective_cat);
    }, ErrorCode::AppConfigUnconfirmedReverted).await;
    if let Err(error) = result {
        apps.mutate_user_config(|cfg| {
            if is_builtin {
                if cfg.builtin_overrides.get(&app_id) == edited.builtin_overrides.get(&app_id) {
                    cfg.builtin_overrides.remove(&app_id);
                    if let Some(old) = previous.builtin_overrides.get(&app_id) {
                        cfg.builtin_overrides.insert(app_id.clone(), old.clone());
                    }
                }
            } else if cfg.custom_apps.iter().find(|a| a.id == app_id) == edited.custom_apps.iter().find(|a| a.id == app_id) {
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
            cfg.builtin_overrides.entry(app_id.clone()).or_default().hidden = true;
        } else {
            cfg.custom_apps.retain(|c| c.id != app_id);
        }
        Ok(())
    })?;

    rt.mutate_process_routing(|pr| {
        if is_builtin {
            rules::disable(pr, &app_id);
        } else {
            pr.rules.retain(|r| r.app_id.as_deref() != Some(app_id.as_str()));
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
                cfg.builtin_overrides.insert(app_id.clone(), BuiltinAppOverride { target: old.target, ..Default::default() });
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
        let esc = |s: &str| s.replace('\'', "''");
        let fp = &crate::i18n::catalog(lang).file_picker;
        let title = esc(&fp.dialog_title);
        let filter = esc(&fp.exe_filter);
        tauri::async_runtime::spawn_blocking(move || {
            let ps = format!(
                "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8\n\
Add-Type -AssemblyName System.Windows.Forms\n\
$d = New-Object System.Windows.Forms.OpenFileDialog\n\
$d.Filter = '{filter}'\n\
$d.Title = '{title}'\n\
if ($d.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) {{\n\
    Write-Output $d.FileName\n\
}}\n"
            );
            let output = std::process::Command::new("powershell")
                .args(["-NoProfile", "-STA", "-Command", &ps])
                .output()
                .map_err(|e| BackendError::detail(ErrorCode::OpenFilePickerFailed, e.to_string()))?;
            let path = String::from_utf8_lossy(&output.stdout).trim().to_string();
            if path.is_empty() {
                return Ok(None);
            }
            let p = PathBuf::from(&path);
            let (mut picked, target) = resolve_picked_target(p, false);
            picked.icon = super::icon::local_icon(&target);
            Ok(Some(picked))
        })
        .await
        .map_err(|e| BackendError::detail(ErrorCode::PickFileFailed, e.to_string()))?
    }
    #[cfg(target_os = "macos")]
    {
        let _ = app;
        let title = crate::i18n::catalog(lang).file_picker.dialog_title.clone();
        tauri::async_runtime::spawn_blocking(move || {
            let selected = pick_unix_executable_dialog(&title)?;
            let Some(p) = selected else {
                return Ok(None);
            };
            let (mut resolved, target) = resolve_picked_target(p, true);
            resolved.icon = super::icon::local_icon(&target);
            Ok(Some(resolved))
        })
        .await
        .map_err(|e| BackendError::detail(ErrorCode::PickFileFailed, e.to_string()))?
    }
    #[cfg(target_os = "linux")]
    {
        let title = crate::i18n::catalog(lang).file_picker.dialog_title.clone();
        let selected = pick_linux_executable_dialog(&app, &title).await?;
        let Some(p) = selected else {
            return Ok(None);
        };
        tauri::async_runtime::spawn_blocking(move || {
            let (mut resolved, target) = resolve_picked_target(p, false);
            resolved.icon = super::icon::local_icon(&target);
            Ok(Some(resolved))
        })
        .await
        .map_err(|e| BackendError::detail(ErrorCode::PickFileFailed, e.to_string()))?
    }
    #[cfg(all(unix, not(any(target_os = "macos", target_os = "linux"))))]
    {
        let _ = app;
        let title = crate::i18n::catalog(lang).file_picker.dialog_title.clone();
        tauri::async_runtime::spawn_blocking(move || {
            let selected = pick_cli_executable_dialog(&title)?;
            let Some(p) = selected else {
                return Ok(None);
            };
            let (mut resolved, target) = resolve_picked_target(p, false);
            resolved.icon = super::icon::local_icon(&target);
            Ok(Some(resolved))
        })
        .await
        .map_err(|e| BackendError::detail(ErrorCode::PickFileFailed, e.to_string()))?
    }
    #[cfg(not(any(windows, unix)))]
    {
        let _ = (app, lang);
        Ok(None)
    }
}

#[cfg(target_os = "macos")]
fn pick_unix_executable_dialog(title: &str) -> Result<Option<PathBuf>, BackendError> {
    let escaped = title.replace('\\', "\\\\").replace('"', "\\\"");
    let script = format!(
        "POSIX path of (choose file with prompt \"{escaped}\" default location (POSIX file \"/Applications\"))"
    );
    let out = std::process::Command::new("/usr/bin/osascript")
        .args(["-e", &script])
        .output()
        .map_err(|e| BackendError::detail(ErrorCode::OpenFilePickerFailed, e.to_string()))?;
    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr);
        if stderr.contains("-128") || stderr.to_lowercase().contains("user canceled") {
            return Ok(None);
        }
        return Err(BackendError::detail(
            ErrorCode::OpenFilePickerFailed,
            stderr.trim().to_string(),
        ));
    }
    let path = String::from_utf8_lossy(&out.stdout).trim().to_string();
    Ok((!path.is_empty()).then(|| PathBuf::from(path)))
}

#[cfg(any(target_os = "linux", test))]
fn parse_portal_file_uri(uri: &str) -> Option<PathBuf> {
    let url = url::Url::parse(uri).ok()?;
    if url.scheme() != "file" {
        return None;
    }
    url.to_file_path().ok()
}

#[cfg(target_os = "linux")]
enum PortalPickOutcome {
    Picked(PathBuf),
    Cancelled,
    Unavailable,
}

#[cfg(target_os = "linux")]
async fn pick_via_xdg_portal(title: &str) -> PortalPickOutcome {
    use futures_util::StreamExt;
    use std::collections::HashMap;
    use zbus::zvariant::{OwnedObjectPath, OwnedValue, Value};

    let Ok(conn) = zbus::Connection::session().await else {
        return PortalPickOutcome::Unavailable;
    };
    let Some(unique_name) = conn.unique_name() else {
        return PortalPickOutcome::Unavailable;
    };
    let sender = unique_name
        .as_str()
        .trim_start_matches(':')
        .replace('.', "_");
    let token = format!("routa_{}", uuid::Uuid::new_v4().simple());
    let expected_path = format!("/org/freedesktop/portal/desktop/request/{sender}/{token}");

    let Ok(rule) = zbus::MatchRule::builder()
        .msg_type(zbus::message::Type::Signal)
        .interface("org.freedesktop.portal.Request")
        .and_then(|b| b.member("Response"))
        .and_then(|b| b.path(expected_path.as_str()))
        .map(|b| b.build())
    else {
        return PortalPickOutcome::Unavailable;
    };

    // 先订阅 Response 信号再发起 OpenFile，避免极快响应/取消时的信号竞态。
    let Ok(mut stream) = zbus::MessageStream::for_match_rule(rule, &conn, Some(4)).await else {
        return PortalPickOutcome::Unavailable;
    };

    let mut options: HashMap<&str, Value<'_>> = HashMap::new();
    options.insert("handle_token", Value::from(token.as_str()));
    options.insert("modal", Value::from(true));
    options.insert("multiple", Value::from(false));

    let reply = conn
        .call_method(
            Some("org.freedesktop.portal.Desktop"),
            "/org/freedesktop/portal/desktop",
            Some("org.freedesktop.portal.FileChooser"),
            "OpenFile",
            &("", title, options),
        )
        .await;

    let Ok(msg) = reply else {
        return PortalPickOutcome::Unavailable;
    };
    if let Ok(actual_path) = msg.body().deserialize::<OwnedObjectPath>() {
        if actual_path.as_str() != expected_path {
            // 极老版本 portal 忽略 handle_token 时，退回 GTK3 避免永久挂起。
            return PortalPickOutcome::Unavailable;
        }
    }

    while let Some(Ok(sig)) = stream.next().await {
        let Ok((response, results)) = sig
            .body()
            .deserialize::<(u32, HashMap<String, OwnedValue>)>()
        else {
            continue;
        };
        if response == 0 {
            if let Some(uris_val) = results.get("uris") {
                if let Ok(uris) = Vec::<String>::try_from(uris_val.clone()) {
                    if let Some(path) = uris.first().and_then(|u| parse_portal_file_uri(u)) {
                        return PortalPickOutcome::Picked(path);
                    }
                }
            }
            return PortalPickOutcome::Cancelled;
        }
        // response == 1（用户取消）或 2（对话关闭）不再回退弹窗。
        return PortalPickOutcome::Cancelled;
    }

    PortalPickOutcome::Unavailable
}

#[cfg(target_os = "linux")]
async fn pick_via_gtk_dialog(app: &AppHandle, title: &str) -> Result<Option<PathBuf>, ()> {
    use gtk::prelude::*;

    let (tx, rx) = tokio::sync::oneshot::channel();
    let app_handle = app.clone();
    let title = title.to_string();
    let scheduled = app.run_on_main_thread(move || {
        let parent = app_handle
            .get_webview_window("main")
            .and_then(|w| w.gtk_window().ok());
        let dialog = gtk::FileChooserDialog::with_buttons(
            Some(&title),
            parent.as_ref(),
            gtk::FileChooserAction::Open,
            &[
                ("_Cancel", gtk::ResponseType::Cancel),
                ("_Open", gtk::ResponseType::Accept),
            ],
        );
        dialog.set_select_multiple(false);
        dialog.set_modal(true);
        let resp = dialog.run();
        let selected = (resp == gtk::ResponseType::Accept)
            .then(|| dialog.filename())
            .flatten();
        dialog.close();
        unsafe {
            dialog.destroy();
        }
        let _ = tx.send(selected);
    });
    if scheduled.is_err() {
        return Err(());
    }
    rx.await.map_err(|_| ())
}

#[cfg(target_os = "linux")]
async fn pick_linux_executable_dialog(
    app: &AppHandle,
    title: &str,
) -> Result<Option<PathBuf>, BackendError> {
    match pick_via_xdg_portal(title).await {
        PortalPickOutcome::Picked(p) => return Ok(Some(p)),
        PortalPickOutcome::Cancelled => return Ok(None),
        PortalPickOutcome::Unavailable => {}
    }

    if let Ok(selected) = pick_via_gtk_dialog(app, title).await {
        return Ok(selected);
    }

    let title_owned = title.to_string();
    tauri::async_runtime::spawn_blocking(move || pick_cli_executable_dialog(&title_owned))
        .await
        .map_err(|e| BackendError::detail(ErrorCode::PickFileFailed, e.to_string()))?
}

#[cfg(all(unix, not(target_os = "macos")))]
fn pick_cli_executable_dialog(title: &str) -> Result<Option<PathBuf>, BackendError> {
    use std::io::ErrorKind;
    use std::process::Command;

    match Command::new("zenity")
        .args(["--file-selection", &format!("--title={title}")])
        .output()
    {
        Ok(out) => {
            if out.status.success() {
                let p = String::from_utf8_lossy(&out.stdout).trim().to_string();
                return Ok((!p.is_empty()).then(|| PathBuf::from(p)));
            }
            // zenity returns 1 or 5 on user cancel / dialog close
            if matches!(out.status.code(), Some(1 | 5)) {
                return Ok(None);
            }
            return Err(BackendError::detail(
                ErrorCode::OpenFilePickerFailed,
                String::from_utf8_lossy(&out.stderr).trim().to_string(),
            ));
        }
        Err(e) if e.kind() == ErrorKind::NotFound => {}
        Err(e) => return Err(BackendError::detail(ErrorCode::OpenFilePickerFailed, e.to_string())),
    }

    let start_dir = std::env::var("HOME").unwrap_or_else(|_| "/usr/bin".into());
    match Command::new("kdialog")
        .args(["--getopenfilename", &start_dir, "--title", title])
        .output()
    {
        Ok(out) => {
            if out.status.success() {
                let p = String::from_utf8_lossy(&out.stdout).trim().to_string();
                return Ok((!p.is_empty()).then(|| PathBuf::from(p)));
            }
            if out.status.code() == Some(1) {
                return Ok(None);
            }
            return Err(BackendError::detail(
                ErrorCode::OpenFilePickerFailed,
                String::from_utf8_lossy(&out.stderr).trim().to_string(),
            ));
        }
        Err(e) if e.kind() == ErrorKind::NotFound => {}
        Err(e) => return Err(BackendError::detail(ErrorCode::OpenFilePickerFailed, e.to_string())),
    }

    Err(BackendError::detail(
        ErrorCode::OpenFilePickerFailed,
        "neither zenity nor kdialog is installed".to_string(),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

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
                std::slice::from_ref(app), &Model::default(), effective_launch_target,
                |target| target.matching_pids(&procs).next().is_some(), |_| None,
            ).pop().unwrap()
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
            cfg.builtin_overrides.entry("cursor".into()).or_default().target = Some(RuleTarget::Direct);
            Ok(())
        }).unwrap();
        let app = find_effective_app(&ManagedApps::new(cache), "cursor").unwrap();
        let view = build_effective_views(&[app], &Model::default(), |_| None, |_| false, |_| None).pop().unwrap();
        assert_eq!(view.target, Some(RuleTarget::Direct));
        assert_eq!(view.on_fault, FaultPolicy::Direct);
        assert!(view.node.is_none() && view.rule_id.is_none() && !view.enabled);
    }

    #[test]
    fn find_app_rejects_unknown_ids() {
        let apps =
            crate::apps::ManagedApps::new(std::env::temp_dir().join("routa-apps-cmd-missing.json"));
        assert_eq!(find_app(&apps, "chatgpt").unwrap().id, "chatgpt");
        assert!(find_app(&apps, "nope").is_err());
    }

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
        std::fs::write(&bin, b"#!/bin/sh\n").unwrap();
        let desktop = dir.path().join("mytool.desktop");
        std::fs::write(
            &desktop,
            format!(
                "[Desktop Entry]\nType=Application\nName=My Tool\nExec={} %U\nIcon=mytool\n",
                bin.display()
            ),
        )
        .unwrap();

        let (picked, target) = resolve_picked_target(desktop.clone(), false);
        assert_eq!(
            target,
            detect::LaunchTarget::Desktop {
                id: "mytool".into(),
                exec: bin.clone(),
                icon: Some("mytool".into()),
            }
        );
        assert_eq!(picked.path, desktop.to_string_lossy());
        assert_eq!(picked.name, "My Tool");
        assert_eq!(picked.exe_name, "mytool");
        assert_eq!(picked.exe_path, bin.to_string_lossy());
    }

    #[test]
    fn resolve_picked_target_unwraps_macos_app_bundle_executable() {
        let dir = tempfile::tempdir().unwrap();
        let bundle = dir.path().join("Visual Studio Code.app");
        std::fs::create_dir_all(bundle.join("Contents/MacOS")).unwrap();
        std::fs::write(
            bundle.join("Contents/Info.plist"),
            r#"<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
  <key>CFBundleName</key><string>Code</string>
  <key>CFBundleExecutable</key><string>Electron</string>
</dict></plist>"#,
        )
        .unwrap();
        std::fs::write(bundle.join("Contents/MacOS/Electron"), b"").unwrap();

        let (picked, target) = resolve_picked_target(bundle.clone(), true);
        assert_eq!(target, detect::LaunchTarget::AppBundle(bundle.clone()));
        assert_eq!(picked.path, bundle.to_string_lossy());
        assert_eq!(picked.name, "Visual Studio Code");
        assert_eq!(picked.exe_name, "Electron");
        assert_eq!(
            PathBuf::from(picked.exe_path),
            bundle.join("Contents/MacOS/Electron")
        );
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
        assert!(!eff.customized, "saving platform-default processes/fault must not mark app customized");
    }
}

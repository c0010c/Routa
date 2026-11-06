//! Commands of the AI apps page. The logic lives in plain async functions over
//! `&Runtime` / `&AiAppsService` (testable without Tauri); the `ai_*` commands are thin.

use std::path::Path;
use std::sync::Arc;

use serde::Serialize;
use tauri::State;

use super::icon::{exe_icon_png, icon_data_url};
use super::materialize::{is_ai_managed, managed_ids, materialize, internal_name, owner_rules, port_for};
use super::service::{AiAppView, AiAppsService};
use crate::model::normalize::{normalize, normalize_exe_path};
use crate::model::validate::{process_file_name, process_rule_label, validate_forbidden_exes};
use crate::core::apply::ApplyOutcome;
use crate::model::*;
use crate::procroute::client::ComponentState;
use crate::runtime::Runtime;

#[derive(Serialize, Clone, Debug, PartialEq, specta::Type)]
pub enum AiAppError {
    /// User rules own some of the app's processes; retry with them in `disable_rules`.
    Conflict { rules: Vec<AiConflict> },
    /// Enabling needs a node: none chosen before and none given.
    NeedsTarget,
    /// The process routing component is not installed.
    ComponentMissing,
    Invalid { message: String },
}

#[derive(Serialize, Clone, Debug, PartialEq, specta::Type)]
pub struct AiConflict {
    pub rule_id: ProcessRuleId,
    pub rule_name: String,
    /// The rule's processes the app also proxies (as written in the rule).
    pub processes: Vec<String>,
    /// The rule's other processes.
    pub others: Vec<String>,
}

/// What a picked exe suggests for a new custom app.
#[derive(Serialize, Clone, Debug, PartialEq, specta::Type)]
pub struct AiProbe {
    /// File name without extension.
    pub name: String,
    pub icon: Option<String>,
    /// `[file name]`
    pub processes: Vec<String>,
}

/// A user-facing message for `e`, raised while changing the AI app `self_id` (`""`: none)
/// of model `m` (the model before the rejected change). Worded like the other pages
/// (`desktop.rs` `validation`), with AI listeners and rules named as their apps.
pub fn validation_message(e: &ValidationError, m: &Model, self_id: &str) -> String {
    let self_name = m.ai_apps.apps.iter().find(|a| a.id == self_id).map(|a| a.name.as_str());
    match e {
        ValidationError::DuplicateName { name, .. } => format!("名称「{name}」已存在"),
        ValidationError::PortConflict { port, with } if with == "控制端口" => format!("端口 {port} 与控制端口冲突"),
        ValidationError::PortConflict { port, with } => match m.ai_apps.apps.iter().find(|a| internal_name(&a.name) == *with) {
            Some(a) if Some(a.name.as_str()) == self_name => format!("内部端口 {port} 已被占用，请重试"),
            Some(a) => format!("端口 {port} 已被 AI 应用「{}」使用", a.name),
            None => format!("端口 {port} 已被「{with}」占用"),
        },
        ValidationError::InvalidName { reason, .. } | ValidationError::InvalidProxy { reason, .. } => reason.clone(),
        ValidationError::InvalidExePath { exe_path, reason } => format!("{exe_path}：{reason}"),
        ValidationError::IntervalOutOfRange { .. } => "更新间隔不在允许范围内".into(),
        ValidationError::DanglingRef { .. } => "引用的监听器、出口或节点已不存在，请重新选择".into(),
        ValidationError::InterfaceMismatch { exit, node } => format!("出口「{exit}」与节点「{node}」使用的网卡不一致"),
        ValidationError::CoreRejected { message } => format!("内核未接受配置：{message}"),
        ValidationError::DuplicateProcessRule { exe_path } => {
            let key = process_key(exe_path);
            let other = m
                .ai_apps
                .apps
                .iter()
                .find(|a| a.id != self_id && a.enabled && a.processes.iter().any(|p| process_key(p) == key));
            match other {
                Some(a) => format!("{exe_path} 已由 AI 应用「{}」代理", a.name),
                None => format!("{exe_path} 已在其他规则中"),
            }
        }
        ValidationError::ProcessUsedByAiApp { exe_path, .. } => format!("{exe_path} 已在其他规则中"),
        ValidationError::ListenerTypeNotAllowed { listener } => format!("监听器「{listener}」不支持 SOCKS5"),
        ValidationError::ListenerAddressNotAllowed { listener, .. } => format!("监听器「{listener}」需要 IPv4 地址"),
        ValidationError::TooManyProcessRules { max } => {
            format!("已启用的分流进程超过 {max} 个，请先关闭一些应用或规则")
        }
        ValidationError::EmptyProcessRule { rule } => format!("规则「{rule}」至少要有一个进程"),
        ValidationError::ProcessNameCannotBlock { rule } => {
            format!("规则「{rule}」按进程名匹配，组件故障时不能阻断；需要阻断请改为按完整路径匹配")
        }
    }
}

/// Distinct messages of `errors`, joined.
fn messages(errors: &[ValidationError], model: &Model, self_id: &str) -> String {
    let mut out: Vec<String> = Vec::new();
    for m in errors.iter().map(|e| validation_message(e, model, self_id)) {
        if !out.contains(&m) {
            out.push(m);
        }
    }
    out.join("；")
}

/// The error a failed apply turns into, worded like the frontend's `applyOutcomeMessages`.
/// A reload that merely lost some listeners, or a core that is not running, is not a failure.
pub(crate) fn outcome_error(o: &ApplyOutcome) -> Option<String> {
    match o {
        ApplyOutcome::Reloaded { .. } | ApplyOutcome::NotRunning { .. } => None,
        ApplyOutcome::FailedKeptPrevious { .. } => Some("已保存，但未生效，目前仍使用原配置".to_string()),
        ApplyOutcome::FailedClosed { .. } => {
            Some("已保存，但未生效，代理端口已关闭，请检查配置后手动重试".to_string())
        }
        ApplyOutcome::FailedCoreStopped { .. } => {
            Some("已保存，但未生效，内核已停止，请检查配置后手动重试".to_string())
        }
    }
}

/// Applies `f` unless it leaves the canonical model (materialized + normalized) unchanged:
/// a no-op must not save or reload the core (a reload would cut connections).
/// Fails with a message on validation errors and on outcomes that did not take effect.
pub(crate) async fn update(rt: &Runtime, f: impl Fn(&mut Model)) -> Result<(), String> {
    try_update(rt, "", |m| {
        f(m);
        Ok(())
    })
    .await
}

/// Like `update`, but `f` may refuse the change, and errors are worded for the AI app
/// `self_id`. `f` runs on a snapshot (the no-op check) and then again on the live model
/// under the engine lock, so it must decide from the model it is given.
pub(crate) async fn try_update(
    rt: &Runtime,
    self_id: &str,
    f: impl Fn(&mut Model) -> Result<(), String>,
) -> Result<(), String> {
    let current = rt.model();
    let mut candidate = current.clone();
    f(&mut candidate)?;
    materialize(&mut candidate);
    normalize(&mut candidate);
    if candidate == current {
        return Ok(());
    }
    let refused = std::sync::Mutex::new(None);
    let result = rt
        .mutate_with(|m| {
            f(m).map_err(|e| {
                *refused.lock().unwrap() = Some(e);
                Vec::new()
            })
        })
        .await;
    let outcome = match result {
        Ok((outcome, ())) => outcome,
        Err(errors) => {
            return Err(refused.into_inner().unwrap().unwrap_or_else(|| messages(&errors, &current, self_id)));
        }
    };
    match outcome_error(&outcome) {
        Some(message) => Err(message),
        None => Ok(()),
    }
}

/// The stored settings of `id`, or fresh ones from its catalog entry.
fn config_or_default(m: &Model, svc: &AiAppsService, id: &str) -> Result<AiAppConfig, String> {
    if let Some(c) = m.ai_apps.apps.iter().find(|a| a.id == id) {
        return Ok(c.clone());
    }
    let e = svc.entry(id).ok_or_else(|| "未找到该应用".to_string())?;
    Ok(AiAppConfig {
        id: e.id,
        name: e.name,
        processes: e.processes,
        on_node_failure: e.on_node_failure,
        ..AiAppConfig::default()
    })
}

fn find_mut<'a>(m: &'a mut Model, id: &str) -> Option<&'a mut AiAppConfig> {
    m.ai_apps.apps.iter_mut().find(|a| a.id == id)
}

/// Runs `edit` on the stored settings of `fallback.id`, or on `fallback` added to the model.
fn edit_or_insert(m: &mut Model, fallback: &AiAppConfig, edit: impl Fn(&mut AiAppConfig)) {
    match find_mut(m, &fallback.id) {
        Some(a) => edit(a),
        None => {
            let mut a = fallback.clone();
            edit(&mut a);
            m.ai_apps.apps.push(a);
        }
    }
}

fn process_key(p: &str) -> String {
    process_file_name(&normalize_exe_path(p)).to_lowercase()
}

fn conflict_of(r: &ProcessRule, processes: &[String]) -> AiConflict {
    let wanted: Vec<String> = processes.iter().map(|p| process_key(p)).collect();
    let (hit, others): (Vec<String>, Vec<String>) =
        r.processes.iter().cloned().partition(|p| wanted.contains(&process_key(p)));
    AiConflict { rule_id: r.id.clone(), rule_name: process_rule_label(r), processes: hit, others }
}

/// Process names as file names (`C:\x\a.exe` → `a.exe`), deduplicated; each must be an exe.
fn clean_processes(list: &[String]) -> Result<Vec<String>, String> {
    let mut out: Vec<String> = Vec::new();
    for p in list {
        let p = normalize_exe_path(p);
        let name = process_file_name(&p).trim().to_string();
        if name.is_empty() {
            continue;
        }
        if name.len() <= 4 || !name.to_lowercase().ends_with(".exe") {
            return Err(format!("{name} 不是 .exe 程序"));
        }
        if let Some(reason) = routa_procsvc_proto::process_name_problem(&name) {
            return Err(format!("{name}：{reason}"));
        }
        if !out.iter().any(|o| o.eq_ignore_ascii_case(&name)) {
            out.push(name);
        }
    }
    if out.is_empty() {
        return Err("至少填写一个进程".to_string());
    }
    Ok(out)
}

/// Routa itself and the mihomo cores can never be proxied: such an AI rule would make
/// every later process routing save fail.
fn check_forbidden(rt: &Runtime, processes: &[String]) -> Result<(), String> {
    let pr = ProcessRouting {
        rules: vec![ProcessRule { processes: processes.to_vec(), ..ProcessRule::default() }],
        ..ProcessRouting::default()
    };
    validate_forbidden_exes(&pr, &rt.forbidden_exes()).map_err(|errors| match &errors[0] {
        ValidationError::InvalidExePath { exe_path, reason } => format!("{exe_path}：{reason}"),
        e => validation_message(e, &rt.model(), ""),
    })
}

/// A trimmed, valid custom app name. Its managed objects are named `internal_name(name)`
/// (`AI 应用 · <name>`, sanitized for mihomo), which must not clash with a user's
/// listener / exit / subscription or another app.
fn check_app_name(m: &Model, svc: &AiAppsService, self_id: &str, name: &str) -> Result<String, String> {
    let name = name.trim().to_string();
    if name.is_empty() {
        return Err("名称无效：名称不能为空".into());
    }
    let display = internal_name(&name);
    let clash = m.listeners.iter().filter(|l| !is_ai_managed(&l.id.0)).any(|l| l.name == display)
        || m.exits.iter().filter(|e| !is_ai_managed(&e.id.0)).any(|e| e.name == display)
        || m.subscriptions.iter().any(|s| s.name == display);
    if clash {
        return Err(format!("名称与已有的代理「{display}」重名"));
    }
    let taken = m.ai_apps.apps.iter().any(|a| a.id != self_id && internal_name(&a.name) == display)
        || svc.catalog().apps.iter().any(|e| e.id != self_id && internal_name(&e.name) == display);
    if taken {
        return Err(format!("已有名为「{name}」的应用"));
    }
    Ok(name)
}

/// Turns proxying of one app on or off. On needs a target (given or kept), an installed
/// component and no enabled user rule owning its processes unless listed in
/// `disable_rules` (those get disabled). Off keeps target and port for next time; the kept
/// port is re-picked on enable if something else took it meanwhile.
pub async fn set_enabled(
    rt: &Runtime,
    svc: &AiAppsService,
    id: &str,
    enabled: bool,
    target: Option<AiTarget>,
    disable_rules: Vec<ProcessRuleId>,
    component: &ComponentState,
) -> Result<(), AiAppError> {
    let invalid = |message: String| AiAppError::Invalid { message };
    if !enabled {
        return update(rt, |m| {
            if let Some(a) = find_mut(m, id) {
                a.enabled = false;
            }
        })
        .await
        .map_err(invalid);
    }
    let model = rt.model();
    let mut cfg = config_or_default(&model, svc, id).map_err(invalid)?;
    if target.is_some() {
        cfg.target = target;
    }
    if cfg.target.is_none() {
        return Err(AiAppError::NeedsTarget);
    }
    if matches!(component, ComponentState::NotInstalled) {
        return Err(AiAppError::ComponentMissing);
    }
    // Checked up front: validation would word the clash as the user rule's fault.
    let owners: Vec<&ProcessRule> =
        owner_rules(&model, &cfg.processes, id).into_iter().filter(|r| r.user_enabled).collect();
    let conflicts: Vec<AiConflict> = owners
        .iter()
        .filter(|r| !disable_rules.contains(&r.id))
        .map(|r| conflict_of(r, &cfg.processes))
        .collect();
    if !conflicts.is_empty() {
        return Err(AiAppError::Conflict { rules: conflicts });
    }
    // Only rules that actually conflict are disabled.
    let disable: Vec<ProcessRuleId> = owners.iter().map(|r| r.id.clone()).collect();
    // The port is chosen from the model being edited (under the engine lock when live):
    // the kept one while still usable, else a fresh one, so concurrent enables never collide.
    try_update(rt, id, |m| {
        for r in m.process_routing.rules.iter_mut().filter(|r| disable.contains(&r.id)) {
            r.user_enabled = false;
        }
        edit_or_insert(m, &cfg, |a| {
            a.enabled = true;
            a.target = cfg.target.clone();
        });
        let port = port_for(m, id).ok_or_else(|| "没有可用的内部端口".to_string())?;
        if let Some(a) = find_mut(m, id) {
            a.port = Some(port);
        }
        m.process_routing.enabled = true;
        Ok(())
    })
    .await
    .map_err(invalid)
}

pub async fn set_target(rt: &Runtime, svc: &AiAppsService, id: &str, target: AiTarget) -> Result<(), String> {
    let cfg = config_or_default(&rt.model(), svc, id)?;
    update(rt, |m| edit_or_insert(m, &cfg, |a| a.target = Some(target.clone())))
        .await
}

/// Same processes, ignoring order and case.
fn same_processes(a: &[String], b: &[String]) -> bool {
    let set = |l: &[String]| l.iter().map(|p| p.to_lowercase()).collect::<std::collections::BTreeSet<_>>();
    set(a) == set(b)
}

/// Saves the editable settings. `name` applies to custom apps only; `location`: `None`
/// keeps it, `""` returns to automatic detection.
pub async fn save(
    rt: &Runtime,
    svc: &AiAppsService,
    id: &str,
    name: Option<String>,
    processes: Vec<String>,
    on_node_failure: NodeFailurePolicy,
    location: Option<String>,
) -> Result<(), String> {
    let model = rt.model();
    let mut cfg = config_or_default(&model, svc, id)?;
    let processes = clean_processes(&processes)?;
    check_forbidden(rt, &processes)?;
    if cfg.custom {
        if let Some(n) = name {
            cfg.name = check_app_name(&model, svc, id, &n)?;
        }
    } else if let Some(e) = svc.entry(id) {
        cfg.processes_customized = !same_processes(&processes, &e.processes);
        cfg.failure_customized = on_node_failure != e.on_node_failure;
    }
    cfg.processes = processes;
    cfg.on_node_failure = on_node_failure;
    if let Some(loc) = location {
        let loc = loc.trim();
        if !loc.is_empty() {
            check_location(loc)?;
        }
        cfg.location = (!loc.is_empty()).then(|| loc.to_string());
    }
    try_update(rt, id, |m| {
        edit_or_insert(m, &cfg, |a| {
            a.name = cfg.name.clone();
            a.processes = cfg.processes.clone();
            a.processes_customized = cfg.processes_customized;
            a.on_node_failure = cfg.on_node_failure;
            a.failure_customized = cfg.failure_customized;
            a.location = cfg.location.clone();
        });
        Ok(())
    })
    .await
}

/// A typed program location must be an existing file or directory.
fn check_location(loc: &str) -> Result<(), String> {
    let p = Path::new(loc);
    if p.is_file() || p.is_dir() {
        Ok(())
    } else {
        Err("程序位置不存在".to_string())
    }
}

/// Processes and node-failure policy back to the catalog's.
pub async fn reset(rt: &Runtime, svc: &AiAppsService, id: &str) -> Result<(), String> {
    let e = svc.entry(id).ok_or_else(|| "该应用没有默认规则".to_string())?;
    update(rt, |m| {
        if let Some(a) = find_mut(m, id) {
            a.processes = e.processes.clone();
            a.processes_customized = false;
            a.on_node_failure = e.on_node_failure;
            a.failure_customized = false;
        }
    })
    .await
}

/// Adds a custom app (not enabled) and returns its id. `path` may be empty (process names only).
pub async fn add_custom(
    rt: &Runtime,
    svc: &AiAppsService,
    path: &str,
    name: &str,
    processes: Vec<String>,
) -> Result<String, String> {
    let model = rt.model();
    let processes = clean_processes(&processes)?;
    check_forbidden(rt, &processes)?;
    let id = format!("custom-{}", uuid::Uuid::new_v4());
    let name = check_app_name(&model, svc, &id, name)?;
    let path = path.trim();
    if !path.is_empty() {
        check_location(path)?;
    }
    let cfg = AiAppConfig {
        id: id.clone(),
        name,
        custom: true,
        location: (!path.is_empty()).then(|| path.to_string()),
        processes,
        ..AiAppConfig::default()
    };
    update(rt, |m| m.ai_apps.apps.push(cfg.clone())).await?;
    Ok(id)
}

/// Custom apps are deleted; catalog apps lose their manual location and stop being proxied.
pub async fn remove(rt: &Runtime, id: &str) -> Result<(), String> {
    update(rt, |m| {
        if m.ai_apps.apps.iter().any(|a| a.id == id && a.custom) {
            m.ai_apps.apps.retain(|a| a.id != id);
        } else if let Some(a) = find_mut(m, id) {
            a.location = None;
            a.enabled = false;
        }
    })
    .await
}

pub fn probe(path: &str) -> Result<AiProbe, String> {
    let p = Path::new(path.trim());
    let file = p.file_name().map(|f| f.to_string_lossy().into_owned()).unwrap_or_default();
    if file.len() <= 4 || !file.to_lowercase().ends_with(".exe") {
        return Err("请选择 .exe 程序".to_string());
    }
    if !p.is_file() {
        return Err("文件不存在".to_string());
    }
    Ok(AiProbe {
        name: file[..file.len() - 4].to_string(),
        icon: exe_icon_png(p).map(|png| icon_data_url(&png)),
        processes: vec![file],
    })
}

/// Shows a file selected in Explorer, or opens a directory.
fn reveal(path: &str) -> Result<(), String> {
    let p = Path::new(path);
    let mut cmd = std::process::Command::new("explorer.exe");
    if p.is_file() {
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            cmd.raw_arg(format!("/select,\"{path}\""));
        }
        #[cfg(not(windows))]
        cmd.arg(path);
    } else if p.is_dir() {
        cmd.arg(p);
    } else {
        return Err("应用位置不存在".to_string());
    }
    cmd.spawn().map(|_| ()).map_err(|e| format!("无法打开位置: {e}"))
}

type Rt<'a> = State<'a, Arc<Runtime>>;
type Svc<'a> = State<'a, Arc<AiAppsService>>;

/// All AI apps; `refresh` first downloads the catalog and rescans (never fails offline).
/// Takes the app handle (owned) rather than `State`s: an async command borrowing its
/// inputs would have to return a `Result`.
#[tauri::command]
#[specta::specta]
pub async fn ai_apps_list(app: tauri::AppHandle, refresh: bool) -> Vec<AiAppView> {
    use tauri::Manager;
    let rt = Arc::clone(&app.state::<Arc<Runtime>>());
    let svc = Arc::clone(&app.state::<Arc<AiAppsService>>());
    if refresh {
        svc.refresh(&rt).await;
    }
    let model = rt.model();
    tauri::async_runtime::spawn_blocking(move || svc.views(&model)).await.unwrap_or_default()
}

#[tauri::command]
#[specta::specta]
pub async fn ai_app_set_enabled(
    rt: Rt<'_>,
    svc: Svc<'_>,
    id: String,
    enabled: bool,
    target: Option<AiTarget>,
    disable_rules: Vec<ProcessRuleId>,
) -> Result<(), AiAppError> {
    let component = crate::procroute::client::status().component;
    set_enabled(&rt, &svc, &id, enabled, target, disable_rules, &component).await
}

#[tauri::command]
#[specta::specta]
pub async fn ai_app_set_target(rt: Rt<'_>, svc: Svc<'_>, id: String, target: AiTarget) -> Result<(), String> {
    set_target(&rt, &svc, &id, target).await
}

#[tauri::command]
#[specta::specta]
pub async fn ai_app_save(
    rt: Rt<'_>,
    svc: Svc<'_>,
    id: String,
    name: Option<String>,
    processes: Vec<String>,
    on_node_failure: NodeFailurePolicy,
    location: Option<String>,
) -> Result<(), String> {
    save(&rt, &svc, &id, name, processes, on_node_failure, location).await
}

#[tauri::command]
#[specta::specta]
pub async fn ai_app_reset(rt: Rt<'_>, svc: Svc<'_>, id: String) -> Result<(), String> {
    reset(&rt, &svc, &id).await
}

#[tauri::command]
#[specta::specta]
pub async fn ai_app_add_custom(
    rt: Rt<'_>,
    svc: Svc<'_>,
    path: String,
    name: String,
    processes: Vec<String>,
) -> Result<String, String> {
    add_custom(&rt, &svc, &path, &name, processes).await
}

#[tauri::command]
#[specta::specta]
pub async fn ai_app_probe(path: String) -> Result<AiProbe, String> {
    tauri::async_runtime::spawn_blocking(move || probe(&path)).await.map_err(|e| e.to_string())?
}

#[tauri::command]
#[specta::specta]
pub async fn ai_app_remove(rt: Rt<'_>, id: String) -> Result<(), String> {
    remove(&rt, &id).await
}

/// Reveals the app's location (picked or detected), else its running exe.
#[tauri::command]
#[specta::specta]
pub async fn ai_app_open_location(rt: Rt<'_>, svc: Svc<'_>, id: String) -> Result<(), String> {
    let svc = Arc::clone(&svc);
    let model = rt.model();
    tauri::async_runtime::spawn_blocking(move || {
        let running = crate::procroute::processes::running_processes();
        let views = svc.views_with(&model, &running);
        let v = views.iter().find(|v| v.id == id).ok_or_else(|| "未找到该应用".to_string())?;
        let exe = running
            .iter()
            .find(|r| v.processes.iter().any(|p| p.eq_ignore_ascii_case(&r.name)))
            .map(|r| r.exe_path.clone());
        let path = v.location.clone().or(exe).ok_or_else(|| "未找到应用位置".to_string())?;
        reveal(&path)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// How an app was brought up by `ai_app_launch`.
#[derive(Serialize, Clone, Copy, Debug, PartialEq, specta::Type)]
pub enum LaunchOutcome {
    Launched,
    Focused,
}

const CONFIRM_POLLS: u32 = 50;
const CONFIRM_INTERVAL: std::time::Duration = std::time::Duration::from_millis(100);

/// Polls `proxied` every 100 ms, at most 50 times (5 s), until it holds.
pub(crate) async fn wait_until_proxied(proxied: impl Fn() -> bool) -> Result<(), String> {
    for _ in 0..CONFIRM_POLLS {
        if proxied() {
            return Ok(());
        }
        tokio::time::sleep(CONFIRM_INTERVAL).await;
    }
    Err("代理未确认生效，已取消启动".to_string())
}

/// The app must be switched on, and the service must confirm that its rule proxies it.
pub(crate) async fn ensure_proxied(rt: &Runtime, id: &str, proxied: impl Fn() -> bool) -> Result<(), String> {
    if !rt.model().ai_apps.apps.iter().any(|a| a.id == id && a.enabled) {
        return Err("请先开启代理".to_string());
    }
    wait_until_proxied(proxied).await
}

/// Whether the service confirmed the current rules and reports `ai-app:<id>` as proxied.
fn rule_proxied(rt: &Runtime, id: &str) -> bool {
    crate::procroute::client::current_rules_confirmed(rt)
        && crate::procroute::client::status().actions.get(&managed_ids(id).2).is_some_and(|a| a.action == "Proxy")
}

/// Starts the app, or focuses it when it already runs (never a second instance, even if
/// it has no window to focus).
fn open_app(svc: &AiAppsService, model: &Model, id: &str) -> Result<LaunchOutcome, String> {
    let running = crate::procroute::processes::running_processes();
    let view = svc.views_with(model, &running).into_iter().find(|v| v.id == id).ok_or_else(|| "未找到该应用".to_string())?;
    let matching = running.iter().find(|r| view.processes.iter().any(|p| p.eq_ignore_ascii_case(&r.name)));
    if let Some(r) = matching {
        super::launch::focus(r.pid);
        return Ok(LaunchOutcome::Focused);
    }
    let cfg = model.ai_apps.apps.iter().find(|a| a.id == id);
    let detected = super::detect::Detected { location: view.location.clone(), running_exe: None };
    let target = super::launch::launch_target(svc.entry(id).as_ref(), cfg, &detected).ok_or_else(|| "未找到应用位置".to_string())?;
    super::launch::start(&target)?;
    Ok(LaunchOutcome::Launched)
}

/// Launches an app only after its proxy is confirmed.
#[tauri::command]
#[specta::specta]
pub async fn ai_app_launch(rt: Rt<'_>, svc: Svc<'_>, id: String) -> Result<LaunchOutcome, String> {
    ensure_proxied(&rt, &id, || rule_proxied(&rt, &id)).await?;
    let svc = Arc::clone(&svc);
    let model = rt.model();
    tauri::async_runtime::spawn_blocking(move || open_app(&svc, &model, &id)).await.map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use std::io;
    use std::path::Path;
    use std::sync::{Arc, Mutex};

    use async_trait::async_trait;
    use tokio::sync::mpsc;

    use super::*;
    use crate::ai_apps::catalog::Catalog;
    use crate::ai_apps::materialize::{is_ai_managed, managed_ids};
    use crate::ai_apps::service::AiAppsService;
    use crate::core::api::MihomoApi;
    use crate::core::fake::FakeApi;
    use crate::core::ports::FakePortOwners;
    use crate::core::process::{CheckError, CoreHandleLike, CoreLauncher, CoreState};
    use crate::netif::FakeInterfaces;
    use crate::procroute::client::ComponentState;
    use crate::runtime::{ApiFor, LauncherFor, Runtime};
    use crate::store::Store;

    struct NoLauncher;

    #[async_trait]
    impl CoreLauncher for NoLauncher {
        async fn launch(&self, _config: &Path) -> io::Result<Box<dyn CoreHandleLike + Send>> {
            Err(io::Error::other("no core in tests"))
        }
        async fn check_config(&self, _config: &Path) -> Result<(), CheckError> {
            Err(CheckError::Unavailable("no core in tests".into()))
        }
    }

    fn runtime(td: &tempfile::TempDir) -> Runtime {
        let store = Store::open(td.path().join("data")).unwrap();
        let launcher_for: LauncherFor = Arc::new(|_s: &Settings| Arc::new(NoLauncher) as Arc<dyn CoreLauncher>);
        let api_for: ApiFor = Box::new(|_, _| Arc::new(FakeApi::new()) as Arc<dyn MihomoApi>);
        let (tx, _rx) = mpsc::channel(16);
        Runtime::new(
            store,
            Arc::new(FakeInterfaces(Mutex::new(vec![]))),
            launcher_for,
            api_for,
            Arc::new(FakePortOwners(Mutex::new(Default::default()))),
            tx,
        )
    }

    const RUNNING: ComponentState = ComponentState::Running;

    fn hk() -> AiTarget {
        AiTarget::Node { node: NodeRef::Subscription { subscription_id: SubscriptionId("s1".into()), name: "HK".into() } }
    }

    /// Runtime with one subscription node `HK` and a service on the bundled catalog.
    async fn setup(td: &tempfile::TempDir) -> (Runtime, AiAppsService) {
        let rt = runtime(td);
        rt.mutate(|m| {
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
            })
        })
        .await
        .unwrap();
        let svc = AiAppsService::new(&td.path().join("svc"));
        (rt, svc)
    }

    async fn user_rule(rt: &Runtime, name: &str, processes: &[&str]) -> ProcessRuleId {
        let l = Listener::new_default(format!("{name}入口"), 7891 + rt.model().listeners.len() as u16);
        let lid = l.id.clone();
        rt.mutate(|m| m.listeners.push(l)).await.unwrap();
        let rule = ProcessRule {
            name: name.into(),
            processes: processes.iter().map(|p| p.to_string()).collect(),
            listener: lid,
            ..ProcessRule::default()
        };
        let id = rule.id.clone();
        rt.mutate_process_routing(|p| p.rules.push(rule)).await.unwrap();
        id
    }

    fn cfg<'a>(m: &'a Model, id: &str) -> &'a AiAppConfig {
        m.ai_apps.apps.iter().find(|a| a.id == id).unwrap()
    }

    fn ai_objects(m: &Model, app: &str) -> (Option<Listener>, Option<Exit>, Option<ProcessRule>) {
        let (lid, eid, rid) = managed_ids(app);
        (
            m.listeners.iter().find(|l| l.id == lid).cloned(),
            m.exits.iter().find(|e| e.id == eid).cloned(),
            m.process_routing.rules.iter().find(|r| r.id == rid).cloned(),
        )
    }

    #[tokio::test]
    async fn enable_needs_target_then_materializes() {
        let td = tempfile::tempdir().unwrap();
        let (rt, svc) = setup(&td).await;
        let r = set_enabled(&rt, &svc, "cursor", true, None, vec![], &RUNNING).await;
        assert_eq!(r, Err(AiAppError::NeedsTarget));
        set_enabled(&rt, &svc, "cursor", true, Some(hk()), vec![], &RUNNING).await.unwrap();
        let m = rt.model();
        let (l, e, r) = ai_objects(&m, "cursor");
        assert!(l.is_some() && e.is_some() && r.is_some());
        assert_eq!(r.unwrap().processes, ["Cursor.exe"]);
        assert!(m.process_routing.enabled);
    }

    #[tokio::test]
    async fn enable_without_component_is_rejected() {
        let td = tempfile::tempdir().unwrap();
        let (rt, svc) = setup(&td).await;
        let r = set_enabled(&rt, &svc, "cursor", true, Some(hk()), vec![], &ComponentState::NotInstalled).await;
        assert_eq!(r, Err(AiAppError::ComponentMissing));
        assert!(rt.model().ai_apps.apps.is_empty());
        // Any installed state is fine (Stopped: the service is not running yet).
        set_enabled(&rt, &svc, "cursor", true, Some(hk()), vec![], &ComponentState::Stopped).await.unwrap();
        assert!(rt.model().process_routing.enabled);
    }

    #[tokio::test]
    async fn enable_reports_conflict_until_rule_is_disabled() {
        let td = tempfile::tempdir().unwrap();
        let (rt, svc) = setup(&td).await;
        let rid = user_rule(&rt, "开发工具", &["Code.exe", "git.exe"]).await;
        let before = rt.model();
        let r = set_enabled(&rt, &svc, "vscode", true, Some(hk()), vec![], &RUNNING).await;
        assert_eq!(
            r,
            Err(AiAppError::Conflict {
                rules: vec![AiConflict {
                    rule_id: rid.clone(),
                    rule_name: "开发工具".into(),
                    processes: vec!["Code.exe".into()],
                    others: vec!["git.exe".into()],
                }]
            })
        );
        assert_eq!(rt.model(), before, "a conflict changes nothing");
        set_enabled(&rt, &svc, "vscode", true, Some(hk()), vec![rid.clone()], &RUNNING).await.unwrap();
        let m = rt.model();
        assert!(!m.process_routing.rules.iter().find(|r| r.id == rid).unwrap().user_enabled);
        assert!(ai_objects(&m, "vscode").2.is_some());
    }

    #[tokio::test]
    async fn disable_keeps_target_and_port() {
        let td = tempfile::tempdir().unwrap();
        let (rt, svc) = setup(&td).await;
        set_enabled(&rt, &svc, "cursor", true, Some(hk()), vec![], &RUNNING).await.unwrap();
        let port = cfg(&rt.model(), "cursor").port;
        assert!(port.is_some());
        set_enabled(&rt, &svc, "cursor", false, None, vec![], &RUNNING).await.unwrap();
        let m = rt.model();
        assert_eq!(ai_objects(&m, "cursor"), (None, None, None));
        let c = cfg(&m, "cursor");
        assert_eq!((c.enabled, c.target.clone(), c.port), (false, Some(hk()), port));
        set_enabled(&rt, &svc, "cursor", true, None, vec![], &RUNNING).await.unwrap();
        let m = rt.model();
        assert_eq!(cfg(&m, "cursor").port, port);
        assert_eq!(ai_objects(&m, "cursor").0.unwrap().port, port.unwrap());
    }

    /// The service rule specs of `rule` as if the core were running with every listener up.
    fn specs_of(rt: &Runtime, m: &Model, rule: &ProcessRuleId) -> Vec<routa_procsvc_proto::RuleSpec> {
        let mut status = rt.status();
        status.core = CoreState::Running;
        status.effective_listeners = m.listeners.iter().map(|l| l.id.clone()).collect();
        status.health = crate::model::health::evaluate(m, &[]);
        let prefix = format!("{}|", rule.0);
        crate::procroute::decide::decide(m, &status, 1).rules.into_iter().filter(|s| s.id.starts_with(&prefix)).collect()
    }

    #[tokio::test]
    async fn toggling_one_app_does_not_affect_another() {
        let td = tempfile::tempdir().unwrap();
        let (rt, svc) = setup(&td).await;
        set_enabled(&rt, &svc, "cursor", true, Some(hk()), vec![], &RUNNING).await.unwrap();
        set_enabled(&rt, &svc, "windsurf", true, Some(hk()), vec![], &RUNNING).await.unwrap();
        let (_, _, rid_a) = managed_ids("cursor");
        let before = rt.model();
        let a_before = ai_objects(&before, "cursor");
        let specs_before = specs_of(&rt, &before, &rid_a);
        assert!(!specs_before.is_empty());

        set_enabled(&rt, &svc, "windsurf", false, None, vec![], &RUNNING).await.unwrap();
        assert_eq!(ai_objects(&rt.model(), "cursor"), a_before);
        assert_eq!(specs_of(&rt, &rt.model(), &rid_a), specs_before);
        set_enabled(&rt, &svc, "windsurf", true, None, vec![], &RUNNING).await.unwrap();
        let after = rt.model();
        assert_eq!(ai_objects(&after, "cursor"), a_before);
        assert_eq!(specs_of(&rt, &after, &rid_a), specs_before);
        assert_eq!(after, before, "enable after disable restores the exact model");
    }

    #[tokio::test]
    async fn unchanged_save_does_not_reload() {
        let td = tempfile::tempdir().unwrap();
        let (rt, svc) = setup(&td).await;
        set_enabled(&rt, &svc, "cursor", true, Some(hk()), vec![], &RUNNING).await.unwrap();
        let c = cfg(&rt.model(), "cursor").clone();
        let commits = rt.commit_count();
        save(&rt, &svc, "cursor", None, c.processes.clone(), c.on_node_failure, None).await.unwrap();
        set_target(&rt, &svc, "cursor", hk()).await.unwrap();
        set_enabled(&rt, &svc, "cursor", true, None, vec![], &RUNNING).await.unwrap();
        assert_eq!(rt.commit_count(), commits, "no-op changes must not save or reload");
        // A real change does commit.
        set_enabled(&rt, &svc, "cursor", false, None, vec![], &RUNNING).await.unwrap();
        assert_eq!(rt.commit_count(), commits + 1);
    }

    #[tokio::test]
    async fn enable_over_process_limit_leaves_model_unchanged() {
        let td = tempfile::tempdir().unwrap();
        let (rt, svc) = setup(&td).await;
        let names: Vec<String> = (0..32).map(|i| format!("p{i}.exe")).collect();
        let names: Vec<&str> = names.iter().map(String::as_str).collect();
        user_rule(&rt, "很多", &names).await;
        let before = rt.model();
        let r = set_enabled(&rt, &svc, "cursor", true, Some(hk()), vec![], &RUNNING).await;
        assert_eq!(
            r,
            Err(AiAppError::Invalid { message: "已启用的分流进程超过 32 个，请先关闭一些应用或规则".into() })
        );
        assert_eq!(rt.model(), before);
    }

    #[tokio::test]
    async fn save_marks_customized_and_reset_restores() {
        let td = tempfile::tempdir().unwrap();
        let (rt, svc) = setup(&td).await;
        let entry = svc.catalog().apps.into_iter().find(|a| a.id == "lm-studio").unwrap();
        // The bundled default is ["LM Studio.exe", "lms.exe"]: drop one to customize.
        save(&rt, &svc, "lm-studio", None, vec!["LM Studio.exe".into()], NodeFailurePolicy::Block, None)
            .await
            .unwrap();
        let m = rt.model();
        let c = cfg(&m, "lm-studio");
        assert_eq!(c.processes, ["LM Studio.exe"]);
        assert_eq!(c.on_node_failure, NodeFailurePolicy::Block);
        assert!(c.processes_customized && c.failure_customized);

        reset(&rt, &svc, "lm-studio").await.unwrap();
        let m = rt.model();
        let c = cfg(&m, "lm-studio");
        assert_eq!(c.processes, entry.processes);
        assert_eq!(c.on_node_failure, entry.on_node_failure);
        assert!(!c.processes_customized && !c.failure_customized);

        // Saving the defaults back is not "customized".
        save(&rt, &svc, "lm-studio", None, entry.processes.clone(), entry.on_node_failure, None).await.unwrap();
        let c = cfg(&rt.model(), "lm-studio").clone();
        assert!(!c.processes_customized && !c.failure_customized);
    }

    #[tokio::test]
    async fn catalog_update_follows_only_uncustomized_fields() {
        let td = tempfile::tempdir().unwrap();
        let (rt, svc) = setup(&td).await;
        let entry = svc.catalog().apps.into_iter().find(|a| a.id == "cursor").unwrap();
        save(&rt, &svc, "cursor", None, entry.processes.clone(), NodeFailurePolicy::Block, None).await.unwrap();
        let c = cfg(&rt.model(), "cursor").clone();
        assert!(!c.processes_customized && c.failure_customized);

        let mut next: Catalog = svc.catalog();
        let e = next.apps.iter_mut().find(|a| a.id == "cursor").unwrap();
        e.processes = vec!["Cursor.exe".into(), "cursor-agent.exe".into()];
        e.on_node_failure = NodeFailurePolicy::Direct;
        e.description = "changed".into();
        svc.apply_catalog(&rt, next).await;
        let c = cfg(&rt.model(), "cursor").clone();
        assert_eq!(c.processes, ["Cursor.exe", "cursor-agent.exe"]);
        assert_eq!(c.on_node_failure, NodeFailurePolicy::Block);
        assert_eq!(svc.catalog().apps.iter().find(|a| a.id == "cursor").unwrap().description, "changed");

        // Refreshing with an unchanged catalog is a no-op: no save, no reload.
        let commits = rt.commit_count();
        svc.apply_catalog(&rt, svc.catalog()).await;
        assert_eq!(rt.commit_count(), commits, "an unchanged catalog must not commit");
    }

    #[tokio::test]
    async fn catalog_sync_skips_forbidden_processes_and_keeps_going_per_app() {
        let td = tempfile::tempdir().unwrap();
        let (rt, svc) = setup(&td).await;
        for id in ["cursor", "lm-studio"] {
            set_enabled(&rt, &svc, id, true, Some(hk()), vec![], &RUNNING).await.unwrap();
        }
        let own = std::env::current_exe().unwrap().file_name().unwrap().to_string_lossy().into_owned();
        // A user rule (disabled for now) will own `newproc.exe`.
        let uid = user_rule(&rt, "u", &["newproc.exe"]).await;
        rt.mutate_process_routing(|p| p.rules.iter_mut().filter(|r| r.id == uid).for_each(|r| r.user_enabled = false)).await.unwrap();
        let mut next = svc.catalog();
        next.apps.iter_mut().find(|a| a.id == "lm-studio").unwrap().processes = vec!["LM Studio.exe".into(), own.clone()];
        svc.apply_catalog(&rt, next).await;
        // The forbidden exe is skipped, the rest follows the catalog.
        assert_eq!(cfg(&rt.model(), "lm-studio").processes, ["LM Studio.exe"]);

        // Enable the user rule: cursor's new process clashes with it, lm-studio must still follow.
        rt.mutate_process_routing(|p| p.rules.iter_mut().filter(|r| r.id == uid).for_each(|r| r.user_enabled = true)).await.unwrap();
        let before_cursor = cfg(&rt.model(), "cursor").processes.clone();
        let mut next = svc.catalog();
        next.apps.iter_mut().find(|a| a.id == "cursor").unwrap().processes = vec!["Cursor.exe".into(), "newproc.exe".into()];
        next.apps.iter_mut().find(|a| a.id == "lm-studio").unwrap().processes = vec!["LM Studio.exe".into(), "lms.exe".into()];
        svc.apply_catalog(&rt, next).await;
        assert_eq!(cfg(&rt.model(), "cursor").processes, before_cursor);
        assert_eq!(cfg(&rt.model(), "lm-studio").processes, ["LM Studio.exe", "lms.exe"]);
    }

    #[test]
    fn failed_outcomes_become_errors() {
        let kept = ApplyOutcome::FailedKeptPrevious { error: "x".into() };
        assert_eq!(outcome_error(&kept).unwrap(), "已保存，但未生效，目前仍使用原配置");
        assert!(outcome_error(&ApplyOutcome::FailedClosed { error: "x".into(), uncut: 0 }).unwrap().contains("代理端口已关闭"));
        assert!(outcome_error(&ApplyOutcome::FailedCoreStopped { error: "x".into() }).unwrap().contains("内核已停止"));
        let reloaded = ApplyOutcome::Reloaded {
            cut: 0,
            uncut: 0,
            failed_listeners: vec![crate::core::apply::FailedListener { id: ListenerId("l".into()), name: "a".into(), port: 1 }],
        };
        assert_eq!(outcome_error(&reloaded), None);
        assert_eq!(outcome_error(&ApplyOutcome::NotRunning { error: "x".into() }), None);
    }

    #[tokio::test]
    async fn processes_customized_ignores_order_and_case() {
        let td = tempfile::tempdir().unwrap();
        let (rt, svc) = setup(&td).await;
        let mut shuffled: Vec<String> = svc.entry("lm-studio").unwrap().processes.iter().rev().map(|p| p.to_uppercase()).collect();
        shuffled.dedup();
        save(&rt, &svc, "lm-studio", None, shuffled, NodeFailurePolicy::Block, None).await.unwrap();
        assert!(!cfg(&rt.model(), "lm-studio").processes_customized);
    }

    #[tokio::test(start_paused = true)]
    async fn launch_refuses_when_not_proxied() {
        let td = tempfile::tempdir().unwrap();
        let (rt, svc) = setup(&td).await;
        // Not switched on.
        assert_eq!(ensure_proxied(&rt, "cursor", || true).await.unwrap_err(), "请先开启代理");
        set_enabled(&rt, &svc, "cursor", true, Some(hk()), vec![], &RUNNING).await.unwrap();
        // Switched on, but the service never reports the rule as proxying.
        let polls = std::cell::Cell::new(0);
        let started = tokio::time::Instant::now();
        let err = ensure_proxied(&rt, "cursor", || {
            polls.set(polls.get() + 1);
            false
        })
        .await
        .unwrap_err();
        assert_eq!(err, "代理未确认生效，已取消启动");
        assert_eq!(polls.get(), 50);
        assert!(started.elapsed() <= std::time::Duration::from_secs(6));
        // Confirmed on the third poll.
        let n = std::cell::Cell::new(0);
        ensure_proxied(&rt, "cursor", || {
            n.set(n.get() + 1);
            n.get() == 3
        })
        .await
        .unwrap();
    }

    #[tokio::test]
    async fn save_and_add_reject_forbidden_and_bad_processes() {
        let td = tempfile::tempdir().unwrap();
        let (rt, svc) = setup(&td).await;
        let own = std::env::current_exe().unwrap().file_name().unwrap().to_string_lossy().into_owned();
        let err = save(&rt, &svc, "cursor", None, vec![own.clone()], NodeFailurePolicy::Direct, None).await.unwrap_err();
        assert!(err.contains("不能对 Routa 自身或 mihomo 内核做进程分流"), "{err}");
        let err = add_custom(&rt, &svc, "", "我的", vec![own]).await.unwrap_err();
        assert!(err.contains("不能对 Routa 自身或 mihomo 内核做进程分流"), "{err}");
        assert!(save(&rt, &svc, "cursor", None, vec!["notes.txt".into()], NodeFailurePolicy::Direct, None).await.is_err());
        assert!(save(&rt, &svc, "cursor", None, vec![], NodeFailurePolicy::Direct, None).await.is_err());
        assert!(rt.model().ai_apps.apps.is_empty());
        // Full paths are reduced to file names.
        save(&rt, &svc, "cursor", None, vec![r" C:\x\Cursor.exe ".into()], NodeFailurePolicy::Direct, None).await.unwrap();
        assert_eq!(cfg(&rt.model(), "cursor").processes, ["Cursor.exe"]);
    }

    #[tokio::test]
    async fn custom_app_names_are_checked() {
        let td = tempfile::tempdir().unwrap();
        let (rt, svc) = setup(&td).await;
        assert!(add_custom(&rt, &svc, "", "   ", vec!["a.exe".into()]).await.is_err());
        // A slash is fine (sanitized in the internal name) but collides with its fullwidth twin.
        let ab = add_custom(&rt, &svc, "", "a/b", vec!["a.exe".into()]).await.unwrap();
        assert!(add_custom(&rt, &svc, "", "a／b", vec!["a2.exe".into()]).await.is_err());
        remove(&rt, &ab).await.unwrap();
        // The managed listener would be named "AI 应用 · X": a user listener already is.
        let l = Listener::new_default("AI 应用 · X".into(), 7900);
        rt.mutate(|m| m.listeners.push(l)).await.unwrap();
        let err = add_custom(&rt, &svc, "", "X", vec!["a.exe".into()]).await.unwrap_err();
        assert!(err.contains("重名"), "{err}");
        // Same name as a catalog app.
        assert!(add_custom(&rt, &svc, "", "Cursor", vec!["a.exe".into()]).await.is_err());

        let mine = td.path().join("mine.exe");
        std::fs::write(&mine, b"x").unwrap();
        let mine = mine.to_string_lossy().into_owned();
        let id = add_custom(&rt, &svc, &mine, "  我的工具 ", vec!["mine.exe".into()]).await.unwrap();
        assert!(id.starts_with("custom-"));
        let c = cfg(&rt.model(), &id).clone();
        assert_eq!((c.name.as_str(), c.custom, c.location.as_deref()), ("我的工具", true, Some(mine.as_str())));
        assert!(save(&rt, &svc, &id, Some("  ".into()), vec!["mine.exe".into()], NodeFailurePolicy::Direct, None).await.is_err());
        save(&rt, &svc, &id, Some("新名字".into()), vec!["mine.exe".into()], NodeFailurePolicy::Direct, None).await.unwrap();
        assert_eq!(cfg(&rt.model(), &id).name, "新名字");

        let views = svc.views_with(&rt.model(), &[]);
        let v = views.iter().find(|v| v.id == id).unwrap();
        assert!(v.custom && v.installed && v.default_processes.is_empty());

        remove(&rt, &id).await.unwrap();
        assert!(rt.model().ai_apps.apps.iter().all(|a| a.id != id));
    }

    #[tokio::test]
    async fn remove_builtin_clears_manual_location_and_disables() {
        let td = tempfile::tempdir().unwrap();
        let (rt, svc) = setup(&td).await;
        let entry = svc.catalog().apps.into_iter().find(|a| a.id == "cursor").unwrap();
        let dir = td.path().to_string_lossy().into_owned();
        save(&rt, &svc, "cursor", None, entry.processes.clone(), entry.on_node_failure, Some(dir))
            .await
            .unwrap();
        set_enabled(&rt, &svc, "cursor", true, Some(hk()), vec![], &RUNNING).await.unwrap();
        let v = svc.views_with(&rt.model(), &[]).into_iter().find(|v| v.id == "cursor").unwrap();
        assert!(v.installed && v.location_manual && v.enabled && v.target_valid);
        remove(&rt, "cursor").await.unwrap();
        let m = rt.model();
        let c = cfg(&m, "cursor");
        assert_eq!((c.location.clone(), c.enabled), (None, false));
        assert!(m.process_routing.rules.iter().all(|r| !is_ai_managed(&r.id.0)));
    }

    #[test]
    fn probe_suggests_name_and_process() {
        let td = tempfile::tempdir().unwrap();
        let exe = td.path().join("My Tool.exe");
        std::fs::write(&exe, b"x").unwrap();
        let p = probe(&exe.to_string_lossy()).unwrap();
        assert_eq!((p.name.as_str(), p.processes.clone()), ("My Tool", vec!["My Tool.exe".to_string()]));
        assert!(probe(&td.path().join("missing.exe").to_string_lossy()).is_err());
        assert!(probe(&td.path().to_string_lossy()).is_err());
    }

    #[test]
    fn validation_messages() {
        let mut m = Model::default();
        for (id, name, process) in [("a", "Cursor", "Cursor.exe"), ("b", "Windsurf", "windsurf.exe")] {
            m.ai_apps.apps.push(AiAppConfig {
                id: id.into(),
                name: name.into(),
                processes: vec![process.into()],
                enabled: true,
                ..AiAppConfig::default()
            });
        }
        let msg = |e: ValidationError, self_id: &str| validation_message(&e, &m, self_id);
        assert_eq!(
            msg(ValidationError::TooManyProcessRules { max: 32 }, ""),
            "已启用的分流进程超过 32 个，请先关闭一些应用或规则"
        );
        assert_eq!(msg(ValidationError::DuplicateProcessRule { exe_path: "a.exe".into() }, "b"), "a.exe 已在其他规则中");
        // Between two AI apps: the other app is named.
        assert_eq!(
            msg(ValidationError::DuplicateProcessRule { exe_path: "CURSOR.exe".into() }, "b"),
            "CURSOR.exe 已由 AI 应用「Cursor」代理"
        );
        assert_eq!(
            msg(ValidationError::ProcessUsedByAiApp { exe_path: "b.exe".into(), app: "X".into() }, ""),
            "b.exe 已在其他规则中"
        );
        assert_eq!(
            msg(ValidationError::PortConflict { port: 41000, with: "AI 应用 · Cursor".into() }, "b"),
            "端口 41000 已被 AI 应用「Cursor」使用"
        );
        assert_eq!(
            msg(ValidationError::PortConflict { port: 41000, with: "AI 应用 · Cursor".into() }, "a"),
            "内部端口 41000 已被占用，请重试"
        );
        assert_eq!(msg(ValidationError::PortConflict { port: 7890, with: "家里".into() }, "a"), "端口 7890 已被「家里」占用");
        assert_eq!(msg(ValidationError::PortConflict { port: 9090, with: "控制端口".into() }, "a"), "端口 9090 与控制端口冲突");
        assert_eq!(
            msg(ValidationError::DanglingRef { what: "x".into() }, ""),
            "引用的监听器、出口或节点已不存在，请重新选择"
        );
        assert_eq!(msg(ValidationError::CoreRejected { message: "bad".into() }, ""), "内核未接受配置：bad");
    }

    #[tokio::test]
    async fn reenable_repicks_a_port_taken_meanwhile() {
        let td = tempfile::tempdir().unwrap();
        let (rt, svc) = setup(&td).await;
        set_enabled(&rt, &svc, "cursor", true, Some(hk()), vec![], &RUNNING).await.unwrap();
        let kept = cfg(&rt.model(), "cursor").port.unwrap();
        set_enabled(&rt, &svc, "cursor", false, None, vec![], &RUNNING).await.unwrap();
        // A user listener takes the kept port while the app is off.
        let l = Listener::new_default("用户入口".into(), kept);
        rt.mutate(|m| m.listeners.push(l)).await.unwrap();
        set_enabled(&rt, &svc, "cursor", true, None, vec![], &RUNNING).await.unwrap();
        let m = rt.model();
        let port = cfg(&m, "cursor").port.unwrap();
        assert_ne!(port, kept);
        assert_eq!(ai_objects(&m, "cursor").0.unwrap().port, port);

        // Another program holds the kept port while the app is off: re-picked as well.
        // An OS-assigned port (outside the AI range) so parallel tests never see it busy.
        set_enabled(&rt, &svc, "cursor", false, None, vec![], &RUNNING).await.unwrap();
        let busy = std::net::TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let held = busy.local_addr().unwrap().port();
        rt.mutate(|m| m.ai_apps.apps.iter_mut().filter(|a| a.id == "cursor").for_each(|a| a.port = Some(held)))
            .await
            .unwrap();
        set_enabled(&rt, &svc, "cursor", true, None, vec![], &RUNNING).await.unwrap();
        let again = cfg(&rt.model(), "cursor").port.unwrap();
        assert!(again != held && again != kept, "{again}");
        drop(busy);
    }

    #[tokio::test]
    async fn concurrent_enables_get_distinct_ports() {
        let td = tempfile::tempdir().unwrap();
        let (rt, svc) = setup(&td).await;
        let (a, b) = tokio::join!(
            set_enabled(&rt, &svc, "cursor", true, Some(hk()), vec![], &RUNNING),
            set_enabled(&rt, &svc, "windsurf", true, Some(hk()), vec![], &RUNNING),
        );
        a.unwrap();
        b.unwrap();
        let m = rt.model();
        let (pa, pb) = (cfg(&m, "cursor").port.unwrap(), cfg(&m, "windsurf").port.unwrap());
        assert_ne!(pa, pb);
        assert!(ai_objects(&m, "cursor").0.is_some() && ai_objects(&m, "windsurf").0.is_some());
    }

    #[tokio::test]
    async fn typed_locations_must_exist() {
        let td = tempfile::tempdir().unwrap();
        let (rt, svc) = setup(&td).await;
        let entry = svc.entry("cursor").unwrap();
        let missing = td.path().join("nope").to_string_lossy().into_owned();
        let save_at = |loc: Option<String>| save(&rt, &svc, "cursor", None, entry.processes.clone(), entry.on_node_failure, loc);
        assert_eq!(save_at(Some(missing.clone())).await.unwrap_err(), "程序位置不存在");
        assert_eq!(add_custom(&rt, &svc, &missing, "我的", vec!["a.exe".into()]).await.unwrap_err(), "程序位置不存在");
        assert!(rt.model().ai_apps.apps.is_empty());
        // A directory or a file is fine; empty returns to automatic detection.
        let dir = td.path().to_string_lossy().into_owned();
        save_at(Some(dir.clone())).await.unwrap();
        assert_eq!(cfg(&rt.model(), "cursor").location.as_deref(), Some(dir.as_str()));
        save_at(Some("  ".into())).await.unwrap();
        assert_eq!(cfg(&rt.model(), "cursor").location, None);
        let exe = td.path().join("a.exe");
        std::fs::write(&exe, b"x").unwrap();
        add_custom(&rt, &svc, &exe.to_string_lossy(), "我的", vec!["a.exe".into()]).await.unwrap();
    }
}

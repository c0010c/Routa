//! AI 应用页的命令：列表视图、冲突预览、按应用测延迟、启动、打开下载页、用户自定义/覆盖层管理，以及规则与列表同步。

use std::path::PathBuf;
use std::sync::Arc;

use routa_procsvc_proto::FaultPolicy;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, State};

use super::catalog::{Catalog, CatalogApp};
use super::launch::LaunchOutcome;
use super::rules::{self, AiAppConflict};
use super::{detect, AiApps, BuiltinAppOverride, CustomAppEntry, EffectiveApp};
use crate::desktop::Desktop;
use crate::model::{InterfaceGuid, Model, NodeRef, ProcessEntry, ProcessRuleId};
use crate::runtime::Runtime;
use crate::stats::delay::DelayResult;

type Apps<'a> = State<'a, Arc<AiApps>>;
type Dt<'a> = State<'a, Arc<Desktop>>;
type Rt<'a> = State<'a, Arc<Runtime>>;

#[derive(Serialize, Clone, Debug, PartialEq, specta::Type)]
pub struct AiAppView {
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
    pub held: Vec<AiAppConflict>,
    pub source: String,
    pub hidden: bool,
    pub customized: bool,
    pub can_launch: bool,
    pub launch_path: Option<String>,
    pub processes: Vec<String>,
    pub test_url: String,
    pub on_fault: FaultPolicy,
    pub reset_on_change: bool,
    pub interface: Option<InterfaceGuid>,
}

#[derive(Deserialize, Clone, Debug, specta::Type)]
pub struct AiAppConfigDraft {
    pub id: Option<String>,
    pub name: String,
    pub launch_path: Option<String>,
    pub processes: Vec<String>,
    pub test_url: Option<String>,
    pub on_fault: FaultPolicy,
    pub reset_on_change: bool,
    pub interface: Option<InterfaceGuid>,
    /// 若提供，则在单事务中将对应手动进程分流规则原子转换为该应用并移除原手动规则。
    pub from_rule_id: Option<ProcessRuleId>,
}

#[derive(Serialize, Clone, Debug, specta::Type)]
pub struct PickedExe {
    pub path: String,
    pub name: String,
    pub icon: Option<String>,
}

fn effective_launch_target(eff: &EffectiveApp) -> Option<detect::LaunchTarget> {
    if let Some(ref lp) = eff.launch_path {
        let p = PathBuf::from(lp.trim());
        if p.is_file() {
            return Some(detect::LaunchTarget::Exe(p));
        }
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
    running: impl Fn(&CatalogApp) -> bool,
    local_icon: impl Fn(&detect::LaunchTarget) -> Option<String>,
) -> Vec<AiAppView> {
    apps.iter()
        .map(|eff| {
            let a = &eff.catalog;
            let rule = rules::ai_rule(&model.process_routing, &a.id);
            let enabled = rule.is_some_and(|r| r.user_enabled);
            let target = target_for(eff);
            let can_launch = target.is_some();
            let installed = eff.is_custom || can_launch;
            let icon = target
                .as_ref()
                .and_then(&local_icon)
                .unwrap_or_else(|| a.icon.clone());
            AiAppView {
                id: a.id.clone(),
                name: a.name.clone(),
                icon,
                download_url: a.download_url.clone(),
                installed,
                running: running(a),
                rule_id: rule.map(|r| r.id.clone()),
                enabled,
                node: rule.and_then(|r| r.node.clone()),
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
                test_url: a.test_url.clone(),
                on_fault: a.on_fault.clone(),
                reset_on_change: rule.map(|r| r.reset_on_change).unwrap_or(eff.reset_on_change),
                interface: rule.and_then(|r| r.interface.clone()).or_else(|| eff.interface.clone()),
            }
        })
        .collect()
}

pub(crate) fn find_effective_app(apps: &AiApps, app_id: &str) -> Result<EffectiveApp, String> {
    apps.effective_apps()
        .into_iter()
        .find(|a| a.catalog.id == app_id)
        .ok_or_else(|| "应用不存在".to_string())
}

pub(crate) fn find_app(apps: &AiApps, app_id: &str) -> Result<CatalogApp, String> {
    Ok(find_effective_app(apps, app_id)?.catalog)
}

/// 让 AI 规则跟上合并后的有效应用列表。先在副本上试跑，有改动才写入模型。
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
            "aiapps: syncing rules with catalog failed: {}",
            crate::desktop::validation(e)
        );
    }
}

#[tauri::command]
#[specta::specta]
pub async fn ai_apps_list(app: AppHandle) -> Vec<AiAppView> {
    let effective = app.state::<Arc<AiApps>>().effective_apps();
    let model = app.state::<Arc<Runtime>>().model();
    tauri::async_runtime::spawn_blocking(move || {
        let procs = crate::procroute::processes::running_processes();
        build_effective_views(
            &effective,
            &model,
            effective_launch_target,
            |a| detect::running(a, &procs),
            super::icon::local_icon,
        )
    })
    .await
    .unwrap_or_else(|e| {
        eprintln!("aiapps: listing apps failed: {e}");
        Vec::new()
    })
}

#[tauri::command]
#[specta::specta]
pub fn ai_app_conflicts(
    apps: Apps<'_>,
    rt: Rt<'_>,
    app_id: String,
) -> Result<Vec<AiAppConflict>, String> {
    let app = find_app(&apps, &app_id)?;
    Ok(rules::conflicts(&rt.model().process_routing, &app))
}

/// 用该应用的 test_url 测 `proxy_name` 的延迟；留空时回退全局 `settings.delay_test_url`。
#[tauri::command]
#[specta::specta]
pub async fn test_ai_app_delay(
    apps: Apps<'_>,
    rt: Rt<'_>,
    app_id: String,
    proxy_name: String,
) -> Result<DelayResult, String> {
    let app = find_app(&apps, &app_id)?;
    let url = if app.test_url.trim().is_empty() {
        rt.model().settings.delay_test_url
    } else {
        app.test_url
    };
    Ok(rt.test_delay_at(proxy_name, url).await)
}

pub(crate) fn needs_prepare(running: bool, ai_enabled: bool) -> bool {
    !running || ai_enabled
}

#[tauri::command]
#[specta::specta]
pub async fn launch_ai_app(
    apps: Apps<'_>,
    dt: Dt<'_>,
    rt: Rt<'_>,
    app_id: String,
) -> Result<LaunchOutcome, String> {
    let eff = find_effective_app(&apps, &app_id)?;
    let probe = eff.clone();
    let (target, running) = tauri::async_runtime::spawn_blocking(move || {
        let procs = crate::procroute::processes::running_processes();
        (effective_launch_target(&probe), detect::running(&probe.catalog, &procs))
    })
    .await
    .map_err(|e| format!("检测安装失败：{e}"))?;
    let target = target.ok_or("未绑定启动程序或应用未安装")?;
    let ai_enabled =
        rules::ai_rule(&rt.model().process_routing, &app_id).is_some_and(|r| r.user_enabled);
    if needs_prepare(running, ai_enabled) {
        dt.prepare_ai_app(&rt, &app_id).await?;
    }
    let catalog_app = eff.catalog;
    tauri::async_runtime::spawn_blocking(move || super::launch::focus_or_launch(&catalog_app, &target))
        .await
        .map_err(|e| format!("启动失败：{e}"))?
}

#[tauri::command]
#[specta::specta]
pub fn open_ai_app_download(apps: Apps<'_>, app_id: String) -> Result<(), String> {
    let app = find_app(&apps, &app_id)?;
    let url = url::Url::parse(&app.download_url).map_err(|e| format!("下载地址无效: {e}"))?;
    std::process::Command::new("explorer.exe")
        .arg(url.as_str())
        .spawn()
        .map(|_| ())
        .map_err(|e| format!("无法打开浏览器: {e}"))
}

#[tauri::command]
#[specta::specta]
pub async fn save_ai_app_config(
    apps: Apps<'_>,
    rt: Rt<'_>,
    draft: AiAppConfigDraft,
) -> Result<String, String> {
    let name = draft.name.trim().to_string();
    if name.is_empty() {
        return Err("请输入应用名称".into());
    }
    let processes: Vec<String> = draft
        .processes
        .into_iter()
        .map(|p| p.trim().to_string())
        .filter(|p| !p.is_empty())
        .collect();
    if processes.is_empty() {
        return Err("请至少配置一个进程名".into());
    }
    let launch_path = draft
        .launch_path
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let test_url = draft
        .test_url
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());

    let builtin_ids: Vec<String> = apps.catalog().apps.into_iter().map(|a| a.id).collect();
    let app_id = draft.id.unwrap_or_else(|| {
        format!(
            "custom-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_millis())
                .unwrap_or(0)
        )
    });
    let is_builtin = builtin_ids.iter().any(|id| id == &app_id);

    apps.mutate_user_config(|cfg| {
        if is_builtin {
            let entry = cfg.builtin_overrides.entry(app_id.clone()).or_default();
            entry.name = Some(name.clone());
            entry.launch_path = launch_path.clone();
            entry.processes = Some(processes.clone());
            entry.test_url = test_url.clone();
            entry.on_fault = Some(draft.on_fault.clone());
            entry.reset_on_change = Some(draft.reset_on_change);
            entry.interface = Some(draft.interface.clone());
            entry.hidden = false;
        } else {
            let item = CustomAppEntry {
                id: app_id.clone(),
                name: name.clone(),
                launch_path: launch_path.clone(),
                processes: processes.clone(),
                test_url: test_url.clone(),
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

    let effective_cat = apps.effective_catalog();
    let from_rule_id = draft.from_rule_id;
    let on_fault = draft.on_fault;
    let reset_on_change = draft.reset_on_change;
    let interface = draft.interface;
    let target_id = app_id.clone();

    rt.mutate_process_routing(|pr| {
        if let Some(ref src_id) = from_rule_id {
            if let Some(pos) = pr.rules.iter().position(|r| &r.id == src_id && r.ai_app.is_none()) {
                let mut moved = pr.rules.remove(pos);
                moved.ai_app = Some(target_id.clone());
                moved.name = name.clone();
                moved.processes = processes.iter().cloned().map(ProcessEntry::name).collect();
                moved.on_fault = on_fault.clone();
                moved.reset_on_change = reset_on_change;
                moved.interface = interface.clone();
                pr.rules.push(moved);
            }
        } else if let Some(rule) = pr.rules.iter_mut().find(|r| r.ai_app.as_deref() == Some(target_id.as_str())) {
            rule.name = name.clone();
            rule.processes = processes.iter().cloned().map(ProcessEntry::name).collect();
            rule.on_fault = on_fault.clone();
            rule.reset_on_change = reset_on_change;
            rule.interface = interface.clone();
        }
        rules::sync_with_catalog(pr, &effective_cat);
    })
    .await
    .map_err(crate::desktop::validation)?;

    Ok(app_id)
}

#[tauri::command]
#[specta::specta]
pub async fn delete_or_hide_ai_app(
    apps: Apps<'_>,
    rt: Rt<'_>,
    app_id: String,
) -> Result<(), String> {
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
            pr.rules.retain(|r| r.ai_app.as_deref() != Some(app_id.as_str()));
        }
    })
    .await
    .map_err(crate::desktop::validation)?;

    Ok(())
}

#[tauri::command]
#[specta::specta]
pub async fn restore_hidden_ai_app(apps: Apps<'_>, app_id: String) -> Result<(), String> {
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
pub async fn reset_builtin_ai_app(
    apps: Apps<'_>,
    rt: Rt<'_>,
    app_id: String,
) -> Result<(), String> {
    apps.mutate_user_config(|cfg| {
        cfg.builtin_overrides.remove(&app_id);
        Ok(())
    })?;
    let eff = apps.effective_catalog();
    sync_rules(&rt, &eff).await;
    Ok(())
}

#[tauri::command]
#[specta::specta]
pub async fn pick_exe_file() -> Result<Option<PickedExe>, String> {
    #[cfg(windows)]
    {
        tauri::async_runtime::spawn_blocking(|| {
            let ps = r#"
Add-Type -AssemblyName System.Windows.Forms
$d = New-Object System.Windows.Forms.OpenFileDialog
$d.Filter = 'Executable (*.exe)|*.exe|All files (*.*)|*.*'
$d.Title = '选择应用程序 (.exe)'
if ($d.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) {
    Write-Output $d.FileName
}
"#;
            let output = std::process::Command::new("powershell")
                .args(["-NoProfile", "-STA", "-Command", ps])
                .output()
                .map_err(|e| format!("打开文件选择器失败：{e}"))?;
            let path = String::from_utf8_lossy(&output.stdout).trim().to_string();
            if path.is_empty() {
                return Ok(None);
            }
            let p = PathBuf::from(&path);
            let name = p
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or("")
                .to_string();
            let icon = super::icon::local_icon(&detect::LaunchTarget::Exe(p));
            Ok(Some(PickedExe { path, name, icon }))
        })
        .await
        .map_err(|e| format!("选择文件失败：{e}"))?
    }
    #[cfg(not(windows))]
    {
        Ok(None)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn find_app_rejects_unknown_ids() {
        let apps =
            crate::aiapps::AiApps::new(std::env::temp_dir().join("routa-aiapps-cmd-missing.json"));
        assert_eq!(find_app(&apps, "chatgpt").unwrap().id, "chatgpt");
        assert!(find_app(&apps, "nope").is_err());
    }
}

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
use crate::model::{InterfaceGuid, Model, NodeRef, RuleTarget, ProcessRuleId};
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

#[derive(Serialize, Clone, Debug, specta::Type)]
pub struct PickedExe {
    pub path: String,
    pub name: String,
    pub icon: Option<String>,
}

fn effective_launch_target(eff: &EffectiveApp) -> Option<detect::LaunchTarget> {
    if let Some(ref lp) = eff.launch_path {
        let p = PathBuf::from(lp.trim());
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

pub(crate) fn find_effective_app(apps: &ManagedApps, app_id: &str) -> Result<EffectiveApp, String> {
    apps.effective_apps()
        .into_iter()
        .find(|a| a.catalog.id == app_id)
        .ok_or_else(|| "应用不存在".to_string())
}

pub(crate) fn find_app(apps: &ManagedApps, app_id: &str) -> Result<CatalogApp, String> {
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
) -> Result<Vec<AppConflict>, String> {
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
) -> Result<LaunchOutcome, String> {
    let eff = find_effective_app(&apps, &app_id)?;
    let target = tauri::async_runtime::spawn_blocking(move || effective_launch_target(&eff))
        .await
        .map_err(|e| format!("检测安装失败：{e}"))?
        .ok_or("未绑定启动程序或应用未安装")?;
    let routing = rt.model().process_routing;
    let rule = rules::app_rule(&routing, &app_id).filter(|r| r.user_enabled);
    if rule.is_some() {
        dt.prepare_app(&rt, &pr, &app_id).await?;
    }
    tauri::async_runtime::spawn_blocking(move || super::launch::focus_or_launch(&target))
        .await
        .map_err(|e| format!("启动失败：{e}"))?
}

#[tauri::command]
#[specta::specta]
pub fn open_app_download(apps: Apps<'_>, app_id: String) -> Result<(), String> {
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
pub async fn save_app_config(
    apps: Apps<'_>,
    rt: Rt<'_>,
    draft: AppConfigDraft,
    dt: Dt<'_>,
    pr_manager: State<'_, Arc<crate::procroute::ProcRouteManager>>,
) -> Result<String, String> {
    let _operation = dt.operation.lock().await;
    let mut draft = draft;
    if draft.target == Some(RuleTarget::Direct) || !cfg!(windows) {
        draft.on_fault = FaultPolicy::Direct;
    }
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
    for process in &processes {
        let entry = rules::entry_from_str(process);
        if let Some(reason) = crate::model::validate::process_entry_problem(entry.kind, &entry.value) {
            return Err(format!("进程「{process}」无效：{reason}"));
        }
    }
    let model = rt.model();
    if let Some(source) = &draft.from_rule_id {
        if !model.process_routing.rules.iter().any(|r| &r.id == source && r.app_id.is_none()) {
            return Err("原进程规则已发生变化，请重新选择".into());
        }
    }
    if let Some(RuleTarget::Node(target)) = &draft.target {
        if let Some(crate::model::Resolved::Tailscale { node, opts }) = crate::model::resolve(&model, target) {
            if !opts.permits_rule_interface(draft.interface.as_ref()) {
                return Err(format!("应用的网卡需要与 Tailscale 节点「{}」一致", node.name));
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
            let entry = cfg.builtin_overrides.entry(app_id.clone()).or_default();
            entry.name = (name != base.name).then(|| name.clone());
            entry.launch_path = launch_path.clone();
            entry.processes = (processes != base.processes).then(|| processes.clone());
            entry.target = draft.target.clone();
            entry.on_fault = (draft.on_fault != base.on_fault).then(|| draft.on_fault.clone());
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
    }, "应用配置").await;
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
            pr.rules.retain(|r| r.app_id.as_deref() != Some(app_id.as_str()));
        }
    })
    .await
    .map_err(crate::desktop::validation)?;

    Ok(())
}

#[tauri::command]
#[specta::specta]
pub async fn restore_hidden_app(apps: Apps<'_>, app_id: String) -> Result<(), String> {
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
) -> Result<(), String> {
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
pub async fn pick_exe_file() -> Result<Option<PickedExe>, String> {
    let lang = crate::i18n::current_lang();
    #[cfg(windows)]
    {
        use crate::i18n::{t_in, Localized, ResolvedLanguage::*};
        let esc = |s: &str| s.replace('\'', "''");
        let title = esc(t_in(lang, Localized {
            zh_cn: "选择应用程序 (.exe)",
            zh_tw: "選擇應用程式 (.exe)",
            en_us: "Select Application (.exe)",
            ru_ru: "Выберите приложение (.exe)",
            fa_ir: "انتخاب برنامه (.exe)",
            tt_ru: "Кушымтаны сайлагыз (.exe)",
            id_id: "Pilih Aplikasi (.exe)",
            ar: "اختر تطبيقًا (.exe)",
            ko_kr: "애플리케이션 선택 (.exe)",
            tr_tr: "Uygulama Seç (.exe)",
            de_de: "Anwendung auswählen (.exe)",
            es_es: "Seleccionar aplicación (.exe)",
            ja_jp: "アプリケーションを選択 (.exe)",
            pt_br: "Selecionar aplicativo (.exe)",
        }));
        let filter = esc(t_in(lang, Localized {
            zh_cn: "可执行文件 (*.exe)|*.exe|所有文件 (*.*)|*.*",
            zh_tw: "可執行檔 (*.exe)|*.exe|所有檔案 (*.*)|*.*",
            en_us: "Executable (*.exe)|*.exe|All files (*.*)|*.*",
            ru_ru: "Исполняемый файл (*.exe)|*.exe|Все файлы (*.*)|*.*",
            fa_ir: "فایل اجرایی (*.exe)|*.exe|همه فایل‌ها (*.*)|*.*",
            tt_ru: "Башкарыла торган файл (*.exe)|*.exe|Барлык файллар (*.*)|*.*",
            id_id: "Berkas eksekusi (*.exe)|*.exe|Semua berkas (*.*)|*.*",
            ar: "ملف تنفيذي (*.exe)|*.exe|كل الملفات (*.*)|*.*",
            ko_kr: "실행 파일 (*.exe)|*.exe|모든 파일 (*.*)|*.*",
            tr_tr: "Yürütülebilir dosya (*.exe)|*.exe|Tüm dosyalar (*.*)|*.*",
            de_de: "Ausführbare Datei (*.exe)|*.exe|Alle Dateien (*.*)|*.*",
            es_es: "Archivo ejecutable (*.exe)|*.exe|Todos los archivos (*.*)|*.*",
            ja_jp: "実行ファイル (*.exe)|*.exe|すべてのファイル (*.*)|*.*",
            pt_br: "Executável (*.exe)|*.exe|Todos os arquivos (*.*)|*.*",
        }));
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
                .map_err(|e| match lang {
                    ZhCn => format!("打开文件选择器失败：{e}"),
                    ZhTw => format!("開啟檔案選擇器失敗：{e}"),
                    EnUs => format!("Failed to open file picker: {e}"),
                    RuRu => format!("Не удалось открыть окно выбора файла: {e}"),
                    FaIr => format!("باز کردن انتخاب‌گر فایل ناموفق بود: {e}"),
                    TtRu => format!("Файл сайлагычны ачып булмады: {e}"),
                    IdId => format!("Gagal membuka pemilih berkas: {e}"),
                    Ar => format!("تعذر فتح منتقي الملفات: {e}"),
                    KoKr => format!("파일 선택기를 열지 못했습니다: {e}"),
                    TrTr => format!("Dosya seçici açılamadı: {e}"),
                    DeDe => format!("Dateiauswahl konnte nicht geöffnet werden: {e}"),
                    EsEs => format!("No se pudo abrir el selector de archivos: {e}"),
                    JaJp => format!("ファイル選択ダイアログを開けませんでした: {e}"),
                    PtBr => format!("Falha ao abrir o seletor de arquivos: {e}"),
                })?;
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
        .map_err(|e| match lang {
            ZhCn => format!("选择文件失败：{e}"),
            ZhTw => format!("選擇檔案失敗：{e}"),
            EnUs => format!("Failed to pick file: {e}"),
            RuRu => format!("Не удалось выбрать файл: {e}"),
            FaIr => format!("انتخاب فایل ناموفق بود: {e}"),
            TtRu => format!("Файлны сайлап булмады: {e}"),
            IdId => format!("Gagal memilih berkas: {e}"),
            Ar => format!("تعذر اختيار الملف: {e}"),
            KoKr => format!("파일 선택에 실패했습니다: {e}"),
            TrTr => format!("Dosya seçilemedi: {e}"),
            DeDe => format!("Dateiauswahl fehlgeschlagen: {e}"),
            EsEs => format!("Error al seleccionar archivo: {e}"),
            JaJp => format!("ファイルの選択に失敗しました: {e}"),
            PtBr => format!("Falha ao selecionar arquivo: {e}"),
        })?
    }
    #[cfg(not(windows))]
    {
        let _ = lang;
        Ok(None)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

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
}

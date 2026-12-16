//! 应用列表：内置兜底、远程镜像拉取、本地缓存，以及独立的用户自定义/覆盖层。

pub mod catalog;
pub mod commands;
pub mod detect;
pub mod fetch;
pub mod icon;
pub mod launch;
pub mod platform;
pub mod rules;

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::RwLock;

use routa_procsvc_proto::FaultPolicy;
use serde::{Deserialize, Serialize};

pub use catalog::{bundled, parse_catalog, Catalog, CatalogApp, InstallSource};
use crate::error::{BackendError, ErrorCode};
use crate::model::{InterfaceGuid, RuleTarget};
use crate::store::{read_json, write_json_atomic};

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct CustomAppEntry {
    pub id: String,
    pub name: String,
    pub launch_path: Option<String>,
    pub processes: Vec<String>,
    pub on_fault: FaultPolicy,
    pub reset_on_change: bool,
    pub interface: Option<InterfaceGuid>,
    pub target: Option<RuleTarget>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct BuiltinAppOverride {
    pub name: Option<String>,
    pub launch_path: Option<String>,
    pub processes: Option<Vec<String>>,
    pub on_fault: Option<FaultPolicy>,
    pub reset_on_change: Option<bool>,
    pub interface: Option<Option<InterfaceGuid>>,
    pub target: Option<RuleTarget>,
    pub hidden: bool,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct UserAppsConfig {
    pub custom_apps: Vec<CustomAppEntry>,
    pub builtin_overrides: HashMap<String, BuiltinAppOverride>,
}

#[derive(Clone, Debug)]
pub struct EffectiveApp {
    pub catalog: CatalogApp,
    pub is_custom: bool,
    pub hidden: bool,
    pub customized: bool,
    pub launch_path: Option<String>,
    pub reset_on_change: bool,
    pub interface: Option<InterfaceGuid>,
    pub target: Option<RuleTarget>,
}

pub struct ManagedApps {
    catalog: RwLock<Catalog>,
    cache_path: PathBuf,
    user_config: RwLock<UserAppsConfig>,
    user_config_path: PathBuf,
}

impl ManagedApps {
    /// 初始值 = choose(None, 缓存文件内容)，同时加载用户自定义应用配置。
    pub fn new(cache_path: PathBuf) -> Self {
        let cached = std::fs::read_to_string(&cache_path).ok();
        let (c, _) = fetch::choose(None, cached.as_deref());
        let user_config_path = cache_path.with_file_name("app-user-config.json");
        let user_config = read_json::<UserAppsConfig>(&user_config_path)
            .ok()
            .flatten()
            .unwrap_or_default();
        Self {
            catalog: RwLock::new(c),
            cache_path,
            user_config: RwLock::new(user_config),
            user_config_path,
        }
    }

    pub fn catalog(&self) -> Catalog {
        self.catalog.read().unwrap_or_else(|e| e.into_inner()).clone()
    }

    pub fn set(&self, c: Catalog) {
        *self.catalog.write().unwrap_or_else(|e| e.into_inner()) = c;
    }

    pub fn cache_path(&self) -> &Path {
        &self.cache_path
    }

    pub fn user_config(&self) -> UserAppsConfig {
        self.user_config.read().unwrap_or_else(|e| e.into_inner()).clone()
    }

    pub fn mutate_user_config<F, R>(&self, f: F) -> Result<R, BackendError>
    where
        F: FnOnce(&mut UserAppsConfig) -> Result<R, BackendError>,
    {
        let mut guard = self.user_config.write().unwrap_or_else(|e| e.into_inner());
        let mut next = guard.clone();
        let out = f(&mut next)?;
        write_json_atomic(&self.user_config_path, &next)
            .map_err(|e| BackendError::detail(ErrorCode::AppSaveConfigFailed, e.to_string()))?;
        *guard = next;
        Ok(out)
    }

    /// 合并只读内置 Catalog 与用户覆盖/自定义层。
    pub fn effective_apps(&self) -> Vec<EffectiveApp> {
        let base = self.catalog();
        let cfg = self.user_config();
        let mut out = Vec::with_capacity(base.apps.len() + cfg.custom_apps.len());

        #[cfg(unix)]
        let unix_home = std::env::var("HOME").ok();

        let guard_supported = crate::procroute::platform::supports_guard();
        for mut app in base.apps {
            app.install = app.effective_install().to_vec();
            app.processes = app.effective_processes().to_vec();
            if !guard_supported {
                app.on_fault = FaultPolicy::Direct;
            }
            if let Some(ov) = cfg.builtin_overrides.get(&app.id) {
                let customized = ov.name.is_some()
                    || ov.launch_path.is_some()
                    || ov.processes.is_some()
                    || ov.on_fault.is_some()
                    || ov.reset_on_change.is_some()
                    || ov.interface.is_some();
                let mut merged = app;
                if let Some(ref name) = ov.name {
                    merged.name = name.clone();
                }
                if let Some(ref procs) = ov.processes {
                    merged.processes = procs.clone();
                } else {
                    #[cfg(unix)]
                    append_unix_versioned_bin_targets(
                        &merged.install,
                        unix_home.as_deref(),
                        &mut merged.processes,
                    );
                }
                if guard_supported {
                    if let Some(ref fault) = ov.on_fault {
                        merged.on_fault = fault.clone();
                    }
                }
                out.push(EffectiveApp {
                    catalog: merged,
                    is_custom: false,
                    hidden: ov.hidden,
                    customized,
                    launch_path: ov.launch_path.clone(),
                    reset_on_change: ov.reset_on_change.unwrap_or(true),
                    interface: ov.interface.clone().flatten(),
                    target: ov.target.clone(),
                });
            } else {
                if app.install.is_empty() && app.processes.is_empty() {
                    continue;
                }
                #[cfg(unix)]
                append_unix_versioned_bin_targets(
                    &app.install,
                    unix_home.as_deref(),
                    &mut app.processes,
                );
                out.push(EffectiveApp {
                    catalog: app,
                    is_custom: false,
                    hidden: false,
                    customized: false,
                    launch_path: None,
                    reset_on_change: true,
                    target: None,
                    interface: None,
                });
            }
        }

        for custom in cfg.custom_apps {
            let on_fault = if guard_supported {
                custom.on_fault.clone()
            } else {
                FaultPolicy::Direct
            };
            out.push(EffectiveApp {
                catalog: CatalogApp {
                    id: custom.id.clone(),
                    name: custom.name.clone(),
                    icon: String::new(),
                    download_url: String::new(),
                    on_fault,
                    install: vec![],
                    processes: custom.processes.clone(),
                    macos: None,
                    linux: None,
                },
                is_custom: true,
                hidden: false,
                customized: true,
                launch_path: custom.launch_path.clone(),
                reset_on_change: custom.reset_on_change,
                interface: custom.interface.clone(),
                target: custom.target.clone(),
            });
        }

        out
    }

    /// 供规则同步与冲突检查使用的合并后 Catalog。
    pub fn effective_catalog(&self) -> Catalog {
        let base = self.catalog();
        Catalog {
            schema_version: base.schema_version,
            revision: base.revision,
            apps: self.effective_apps().into_iter().map(|e| e.catalog).collect(),
        }
    }
}

/// Returns the full default effective process list for a builtin catalog app, including any
/// Unix versioned-symlink `InstallSource::Bin` target paths automatically merged by `effective_apps`.
pub(crate) fn default_effective_processes_for(base: &CatalogApp) -> Vec<String> {
    let mut procs = base.effective_processes().to_vec();
    #[cfg(unix)]
    {
        let unix_home = std::env::var("HOME").ok();
        append_unix_versioned_bin_targets(
            base.effective_install(),
            unix_home.as_deref(),
            &mut procs,
        );
    }
    procs
}

/// On Unix, native CLI installers like Claude Code create a symlink whose target basename is a
/// bare version string (`~/.local/bin/claude -> ~/.local/share/claude/versions/2.1.85`), causing
/// XNU/Linux kernels to report `"2.1.85"` rather than `"claude"`. Automatically merges any
/// non-script versioned `InstallSource::Bin` target path into the app's effective processes.
#[cfg(unix)]
fn append_unix_versioned_bin_targets(
    install: &[catalog::InstallSource],
    home: Option<&str>,
    processes: &mut Vec<String>,
) {
    use crate::model::{normalize::fold_exe_key, types::ProcessKind, validate::process_entry_problem};

    for src in install {
        let catalog::InstallSource::Bin { path } = src else {
            continue;
        };
        let Some(expanded) = platform::expand_tilde_with(path, home) else {
            continue;
        };
        if !expanded.exists() || platform::is_shebang_script(&expanded) {
            continue;
        }
        let (app_entry, _, _) = platform::normalize_unix_binary_entries(&expanded, true);
        if app_entry.kind == ProcessKind::Path
            && process_entry_problem(ProcessKind::Path, &app_entry.value).is_none()
        {
            let folded = fold_exe_key(&app_entry.value);
            if !processes.iter().any(|existing| fold_exe_key(existing) == folded) {
                processes.push(app_entry.value);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn missing() -> PathBuf {
        std::env::temp_dir().join("routa-apps-no-such-file.json")
    }

    #[test]
    fn new_falls_back_to_bundled_without_cache() {
        assert_eq!(ManagedApps::new(missing()).catalog(), bundled());
    }

    #[test]
    fn set_replaces_catalog() {
        let a = ManagedApps::new(missing());
        let mut c = bundled();
        c.apps.truncate(1);
        a.set(c.clone());
        assert_eq!(a.catalog(), c);
    }

    #[test]
    fn effective_catalog_preserves_custom_apps_and_overrides_across_refresh() {
        let td = tempfile::tempdir().unwrap();
        let apps = ManagedApps::new(td.path().join("ai-apps.json"));
        apps.mutate_user_config(|cfg| {
            cfg.custom_apps.push(CustomAppEntry {
                id: "custom-1".into(),
                name: "My App".into(),
                launch_path: Some(r"C:\Apps\my.exe".into()),
                processes: vec!["my.exe".into()],
                on_fault: FaultPolicy::Direct,
                reset_on_change: true,
                target: None,
                interface: None,
            });
            cfg.builtin_overrides.insert(
                "chatgpt".into(),
                BuiltinAppOverride {
                    name: Some("ChatGPT Custom".into()),
                    hidden: true,
                    ..Default::default()
                },
            );
            Ok(())
        })
        .unwrap();

        // Simulate remote catalog refresh
        apps.set(bundled());

        let eff = apps.effective_apps();
        assert!(eff.iter().any(|e| e.catalog.id == "custom-1" && e.is_custom));
        let gpt = eff.iter().find(|e| e.catalog.id == "chatgpt").unwrap();
        assert_eq!(gpt.catalog.name, "ChatGPT Custom");
        assert!(gpt.hidden);
        assert!(gpt.customized);
    }

    #[cfg(not(windows))]
    #[test]
    fn unix_effective_apps_respects_guard_capability_and_skips_windows_only() {
        let td = tempfile::tempdir().unwrap();
        let apps = ManagedApps::new(td.path().join("ai-apps.json"));
        let mut cat = bundled();
        let mut win_only = cat.apps[0].clone();
        win_only.id = "win-only".into();
        win_only.macos = None;
        win_only.linux = None;
        cat.apps.push(win_only);
        apps.set(cat);

        let eff = apps.effective_apps();
        assert!(!eff.iter().any(|e| e.catalog.id == "win-only"));
        if crate::procroute::platform::supports_guard() {
            assert!(eff.iter().any(|e| e.catalog.on_fault == FaultPolicy::Block));
        } else {
            assert!(eff.iter().all(|e| e.catalog.on_fault == FaultPolicy::Direct));
        }
    }
}

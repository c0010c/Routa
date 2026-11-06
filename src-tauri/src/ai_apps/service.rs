//! In-memory state behind the AI apps page: the catalog (remote → cache → bundled),
//! the last installation scan, icon caches, and the per-app views the UI lists.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::Serialize;

use super::catalog::{Catalog, CatalogEntry};
use super::commands::update;
use super::detect::{detect, system_env};
use super::fetch::CatalogStore;
use super::icon::{exe_icon_png, icon_data_url};
use super::materialize::{is_ai_managed, target_valid};
use crate::model::validate::validate_forbidden_exes;
use crate::model::*;
use crate::procroute::processes::{running_processes, RunningProcess};
use crate::runtime::Runtime;

/// One card on the AI apps page.
#[derive(Serialize, Clone, Debug, PartialEq, specta::Type)]
pub struct AiAppView {
    pub id: String,
    pub name: String,
    pub description: String,
    /// `data:image/png;base64,...`
    pub icon: Option<String>,
    pub processes: Vec<String>,
    /// The catalog's processes (empty for custom apps).
    pub default_processes: Vec<String>,
    pub processes_customized: bool,
    pub on_node_failure: NodeFailurePolicy,
    pub default_on_node_failure: NodeFailurePolicy,
    pub failure_customized: bool,
    pub custom: bool,
    pub installed: bool,
    /// The location the user picked, else the detected one.
    pub location: Option<String>,
    /// `location` was picked by the user (always the case for custom apps with a path).
    pub location_manual: bool,
    pub running: bool,
    pub enabled: bool,
    pub target: Option<AiTarget>,
    /// `target` is set and still resolves to a node, group or subscription.
    pub target_valid: bool,
    pub launchable: bool,
}

pub struct AiAppsService {
    store: CatalogStore,
    catalog: Mutex<Catalog>,
    /// Install locations found by the last scan (app id → location).
    located: Mutex<HashMap<String, String>>,
    /// Cached remote icons as data URLs (app id → icon); cleared when the catalog changes.
    remote_icons: Mutex<HashMap<String, Option<String>>>,
    /// Icons extracted from exes (exe path → icon).
    exe_icons: Mutex<HashMap<String, Option<String>>>,
    /// Held for a whole refresh: the catalog cache writes fixed temp file names.
    refreshing: tokio::sync::Mutex<()>,
}

/// Install locations of every catalog app (file system checks only).
fn scan(catalog: &Catalog) -> HashMap<String, String> {
    catalog
        .apps
        .iter()
        .filter_map(|e| detect(e, &[], &system_env).location.map(|l| (e.id.clone(), l)))
        .collect()
}

/// The exe a location stands for: the location itself when it is a file, else the
/// first of `processes` inside it when it is a directory.
pub fn exe_at(location: &str, processes: &[String]) -> Option<PathBuf> {
    let path = Path::new(location);
    if path.is_file() {
        return Some(path.to_path_buf());
    }
    if path.is_dir() {
        return processes.iter().map(|p| path.join(p)).find(|p| p.is_file());
    }
    None
}

fn is_loopback(listen: &str) -> bool {
    let t = listen.trim();
    let t = t.strip_prefix('[').and_then(|s| s.strip_suffix(']')).unwrap_or(t);
    t.eq_ignore_ascii_case("localhost") || t.parse::<std::net::IpAddr>().is_ok_and(|ip| ip.is_loopback())
}

/// The local proxy port to retry a catalog download through: the first AI app listener in
/// effect, else the first user mixed/HTTP listener in effect on a loopback address (without auth).
pub fn proxy_port(m: &Model, effective: &[ListenerId]) -> Option<u16> {
    let live = || m.listeners.iter().filter(|l| effective.contains(&l.id));
    live().find(|l| is_ai_managed(&l.id.0)).map(|l| l.port).or_else(|| {
        live()
            .find(|l| {
                matches!(l.listener_type, ListenerType::Mixed | ListenerType::Http)
                    && l.auth.is_none()
                    && is_loopback(&l.listen)
            })
            .map(|l| l.port)
    })
}

/// Catalog app `id` follows the catalog's processes / node-failure policy unless the user
/// customized them. Catalog processes that may never be proxied (`forbidden`) are skipped.
pub fn sync_app(m: &mut Model, catalog: &Catalog, id: &str, forbidden: &[PathBuf]) {
    let Some(e) = catalog.apps.iter().find(|e| e.id == id) else { return };
    let Some(app) = m.ai_apps.apps.iter_mut().find(|a| a.id == id && !a.custom) else { return };
    if !app.processes_customized {
        let allowed: Vec<String> = e
            .processes
            .iter()
            .filter(|p| {
                let pr = ProcessRouting {
                    rules: vec![ProcessRule { processes: vec![(*p).clone()], ..ProcessRule::default() }],
                    ..ProcessRouting::default()
                };
                validate_forbidden_exes(&pr, forbidden).is_ok()
            })
            .cloned()
            .collect();
        // Nothing usable left: keep what the app has.
        if !allowed.is_empty() {
            app.processes = allowed;
        }
    }
    if !app.failure_customized {
        app.on_node_failure = e.on_node_failure;
    }
}

/// `sync_app` for every catalog app in the model.
pub fn sync_with_catalog(m: &mut Model, catalog: &Catalog, forbidden: &[PathBuf]) {
    let ids: Vec<String> = m.ai_apps.apps.iter().filter(|a| !a.custom).map(|a| a.id.clone()).collect();
    for id in ids {
        sync_app(m, catalog, &id, forbidden);
    }
}

impl AiAppsService {
    /// Loads the cached (or bundled) catalog and scans install locations; no network.
    pub fn new(data_dir: &Path) -> Self {
        let store = CatalogStore::new(data_dir);
        let catalog = store.load();
        let located = scan(&catalog);
        Self {
            store,
            catalog: Mutex::new(catalog),
            located: Mutex::new(located),
            remote_icons: Mutex::new(HashMap::new()),
            exe_icons: Mutex::new(HashMap::new()),
            refreshing: tokio::sync::Mutex::new(()),
        }
    }

    pub fn catalog(&self) -> Catalog {
        self.catalog.lock().unwrap().clone()
    }

    pub fn entry(&self, id: &str) -> Option<CatalogEntry> {
        self.catalog.lock().unwrap().apps.iter().find(|e| e.id == id).cloned()
    }

    /// Downloads the catalog (directly, then once through a local proxy), rescans, and lets
    /// uncustomized settings follow it. Never fails: errors are logged and the cached or
    /// bundled catalog is used.
    pub async fn refresh(&self, rt: &Runtime) {
        let _guard = self.refreshing.lock().await;
        let fetched = match self.store.refresh(None).await {
            Ok(c) => Some(c),
            Err(e) => {
                eprintln!("ai-apps: catalog download failed: {e}");
                match proxy_port(&rt.model(), &rt.status().effective_listeners) {
                    Some(port) => match self.store.refresh(Some(port)).await {
                        Ok(c) => Some(c),
                        Err(e) => {
                            eprintln!("ai-apps: catalog download through port {port} failed: {e}");
                            None
                        }
                    },
                    None => None,
                }
            }
        };
        let catalog = fetched.unwrap_or_else(|| self.store.load());
        self.apply_catalog(rt, catalog).await;
    }

    /// Adopts `catalog`, rescans install locations and syncs uncustomized app settings.
    pub async fn apply_catalog(&self, rt: &Runtime, catalog: Catalog) {
        *self.located.lock().unwrap() = scan(&catalog);
        self.remote_icons.lock().unwrap().clear();
        *self.catalog.lock().unwrap() = catalog.clone();
        let forbidden = rt.forbidden_exes();
        if update(rt, |m| sync_with_catalog(m, &catalog, &forbidden)).await.is_ok() {
            return;
        }
        // One app's new settings may fail validation (e.g. a process a user rule now owns):
        // sync the others one by one and keep that app as it was.
        let ids: Vec<String> = rt.model().ai_apps.apps.iter().filter(|a| !a.custom).map(|a| a.id.clone()).collect();
        let mut failed: Vec<String> = Vec::new();
        for id in ids {
            if let Err(e) = update(rt, |m| sync_app(m, &catalog, &id, &forbidden)).await {
                failed.push(format!("{id}: {e}"));
            }
        }
        if !failed.is_empty() {
            eprintln!("ai-apps: following the catalog failed for {}", failed.join("; "));
        }
    }

    /// Views with the processes running right now (blocking: lists processes, may extract icons).
    pub fn views(&self, model: &Model) -> Vec<AiAppView> {
        self.views_with(model, &running_processes())
    }

    /// Catalog apps, then custom apps (and settings of apps the catalog no longer lists).
    pub fn views_with(&self, model: &Model, running: &[RunningProcess]) -> Vec<AiAppView> {
        let catalog = self.catalog();
        let located = self.located.lock().unwrap().clone();
        let mut out: Vec<AiAppView> = catalog
            .apps
            .iter()
            .map(|e| {
                let cfg = model.ai_apps.apps.iter().find(|a| a.id == e.id && !a.custom);
                self.view(model, Some(e), cfg, located.get(&e.id), running)
            })
            .collect();
        out.extend(
            model
                .ai_apps
                .apps
                .iter()
                .filter(|a| a.custom || !catalog.apps.iter().any(|e| e.id == a.id))
                .map(|a| self.view(model, None, Some(a), None, running)),
        );
        out
    }

    fn view(
        &self,
        model: &Model,
        entry: Option<&CatalogEntry>,
        cfg: Option<&AiAppConfig>,
        detected: Option<&String>,
        running: &[RunningProcess],
    ) -> AiAppView {
        let processes = cfg.map(|c| c.processes.clone()).or_else(|| entry.map(|e| e.processes.clone())).unwrap_or_default();
        let running_exe = running
            .iter()
            .find(|r| processes.iter().any(|p| p.eq_ignore_ascii_case(&r.name)))
            .map(|r| r.exe_path.clone());
        let custom = cfg.is_some_and(|c| c.custom);
        let manual = cfg.and_then(|c| c.location.clone());
        let location_manual = manual.is_some();
        let location = manual.or_else(|| detected.cloned());
        let installed = location.is_some() || running_exe.is_some() || custom;
        let target = cfg.and_then(|c| c.target.clone());
        let default_on_node_failure = entry.map(|e| e.on_node_failure).unwrap_or_default();
        AiAppView {
            id: entry.map(|e| e.id.clone()).or_else(|| cfg.map(|c| c.id.clone())).unwrap_or_default(),
            name: entry.map(|e| e.name.clone()).or_else(|| cfg.map(|c| c.name.clone())).unwrap_or_default(),
            description: entry.map(|e| e.description.clone()).unwrap_or_default(),
            icon: self.icon(entry.map(|e| e.id.as_str()), location.as_deref(), &processes, running_exe.as_deref()),
            default_processes: entry.map(|e| e.processes.clone()).unwrap_or_default(),
            processes_customized: cfg.is_some_and(|c| c.processes_customized),
            on_node_failure: cfg.map(|c| c.on_node_failure).unwrap_or(default_on_node_failure),
            default_on_node_failure,
            failure_customized: cfg.is_some_and(|c| c.failure_customized),
            custom,
            installed,
            launchable: installed
                && (entry.is_some_and(|e| e.launch.is_some()) || location.is_some() || running_exe.is_some()),
            location,
            location_manual,
            running: running_exe.is_some(),
            enabled: cfg.is_some_and(|c| c.enabled),
            target_valid: target.as_ref().is_some_and(|t| target_valid(model, t)),
            target,
            processes,
        }
    }

    /// Cached remote icon, else the icon of the app's exe (location or running process).
    fn icon(&self, catalog_id: Option<&str>, location: Option<&str>, processes: &[String], running_exe: Option<&str>) -> Option<String> {
        if let Some(id) = catalog_id {
            let remote = self
                .remote_icons
                .lock()
                .unwrap()
                .entry(id.to_string())
                .or_insert_with(|| self.store.icon(id).map(|png| icon_data_url(&png)))
                .clone();
            if remote.is_some() {
                return remote;
            }
        }
        let exe = location.and_then(|l| exe_at(l, processes)).or_else(|| running_exe.map(PathBuf::from))?;
        let key = exe.to_string_lossy().into_owned();
        if let Some(hit) = self.exe_icons.lock().unwrap().get(&key) {
            return hit.clone();
        }
        let icon = exe_icon_png(&exe).map(|png| icon_data_url(&png));
        self.exe_icons.lock().unwrap().insert(key, icon.clone());
        icon
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn proxy_port_prefers_live_ai_listener_then_loopback_user_listener() {
        let mut m = Model::default();
        let mut socks = Listener::new_default("S".into(), 7000);
        socks.listener_type = ListenerType::Socks;
        socks.listen = "127.0.0.1".into();
        let mut lan = Listener::new_default("LAN".into(), 7001);
        lan.listen = "192.168.1.2".into();
        let mut user = Listener::new_default("U".into(), 7002);
        user.listen = "127.0.0.1".into();
        let mut ai = Listener::new_default("AI".into(), 41000);
        ai.id = ListenerId("ai-app:cursor".into());
        m.listeners = vec![socks, lan, user.clone(), ai.clone()];
        let ids = |ls: &[&Listener]| ls.iter().map(|l| l.id.clone()).collect::<Vec<_>>();
        let all: Vec<ListenerId> = m.listeners.iter().map(|l| l.id.clone()).collect();
        assert_eq!(proxy_port(&m, &all), Some(41000));
        assert_eq!(proxy_port(&m, &all[..3]), Some(7002));
        assert_eq!(proxy_port(&m, &all[..2]), None);
        assert_eq!(proxy_port(&m, &ids(&[&ai])), Some(41000));
        assert_eq!(proxy_port(&m, &ids(&[&user])), Some(7002));
    }

    #[test]
    fn views_list_installed_state_and_running() {
        let td = tempfile::tempdir().unwrap();
        let svc = AiAppsService::new(td.path());
        let running = [RunningProcess { pid: 1, name: "WINDSURF.exe".into(), exe_path: r"Z:\nope\Windsurf.exe".into() }];
        let views = svc.views_with(&Model::default(), &running);
        assert_eq!(views.len(), svc.catalog().apps.len());
        let w = views.iter().find(|v| v.id == "windsurf").unwrap();
        assert!(w.running && w.installed && w.launchable && !w.enabled && !w.target_valid);
        assert_eq!(w.default_processes, w.processes);
    }

    #[test]
    fn exe_at_resolves_files_and_directories() {
        let td = tempfile::tempdir().unwrap();
        let exe = td.path().join("a.exe");
        std::fs::write(&exe, b"x").unwrap();
        let dir = td.path().to_string_lossy().into_owned();
        assert_eq!(exe_at(&exe.to_string_lossy(), &[]), Some(exe.clone()));
        assert_eq!(exe_at(&dir, &["b.exe".into(), "a.exe".into()]), Some(exe));
        assert_eq!(exe_at(&dir, &["b.exe".into()]), None);
        assert_eq!(exe_at(r"Z:\missing", &["a.exe".into()]), None);
    }
}

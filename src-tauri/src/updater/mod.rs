pub mod cache;
pub mod download;
pub mod install;
pub mod service;

#[cfg(any(unix, test))]
use std::path::Path;
use std::sync::Arc;

use tauri::{AppHandle, Manager, State};

use crate::error::{BackendError, ErrorCode};

pub use service::{UpdateState, UpdateView, Updater};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum InstallStrategy {
    /// Windows NSIS: exit first, then spawn passive installer with `/UPDATE /R`.
    ExitThenRun,
    /// macOS `.app.tar.gz` and Linux `.deb`/`.rpm`: install while alive, then
    /// explicitly release proxy + stop core + relaunch without `--autostart` + exit.
    InstallThenRestart,
}

/// Only release builds installed by NSIS update themselves on Windows (the installer
/// puts `uninstall.exe` next to `routa.exe`).
pub fn is_nsis_install() -> bool {
    !cfg!(debug_assertions)
        && std::env::current_exe()
            .ok()
            .and_then(|exe| exe.parent().map(|d| d.join("uninstall.exe")))
            .is_some_and(|p| p.is_file())
}

/// Determines the active in-app update strategy for the running installation.
pub fn install_strategy() -> Option<InstallStrategy> {
    if cfg!(debug_assertions) {
        return None;
    }
    #[cfg(windows)]
    {
        is_nsis_install().then_some(InstallStrategy::ExitThenRun)
    }
    #[cfg(target_os = "macos")]
    {
        if crate::desktop::is_app_translocated() {
            return None;
        }
        std::env::current_exe()
            .ok()
            .is_some_and(|p| p.to_string_lossy().contains(".app/Contents/MacOS/"))
            .then_some(InstallStrategy::InstallThenRestart)
    }
    #[cfg(target_os = "linux")]
    {
        let installed = std::env::current_exe()
            .ok()
            .is_some_and(|p| p.starts_with("/usr/bin/") || p.starts_with("/usr/local/bin/"));
        installed.then_some(InstallStrategy::InstallThenRestart)
    }
    #[cfg(not(any(windows, target_os = "macos", target_os = "linux")))]
    {
        None
    }
}

pub fn is_updater_supported() -> bool {
    install_strategy().is_some()
}

/// Filters `--autostart` from argv before relaunching after an in-app upgrade.
#[cfg(any(unix, test))]
pub(crate) fn relaunch_args(args: impl IntoIterator<Item = std::ffi::OsString>) -> Vec<std::ffi::OsString> {
    args.into_iter()
        .skip(1)
        .filter(|a| a != "--autostart")
        .collect()
}

/// Extracts `<...>/routa.app` from `<...>/routa.app/Contents/MacOS/routa`.
#[cfg(any(target_os = "macos", test))]
pub(crate) fn macos_bundle_root(exe: &Path) -> Option<std::path::PathBuf> {
    for ancestor in exe.ancestors() {
        if ancestor.extension().and_then(|e| e.to_str()) == Some("app") {
            return Some(ancestor.to_path_buf());
        }
    }
    None
}

/// Strips Linux's ` (deleted)` suffix from `/proc/self/exe` if a running binary
/// was already unlinked by an external package upgrade.
#[cfg(any(unix, test))]
pub(crate) fn sanitize_relaunch_exe(exe: std::path::PathBuf) -> std::path::PathBuf {
    if let Some(s) = exe.to_str() {
        if let Some(stripped) = s.strip_suffix(" (deleted)") {
            return std::path::PathBuf::from(stripped);
        }
    }
    exe
}

/// Resolves the executable path to relaunch, preferring the path captured before
/// `update.install(&bytes)` replaced the binary on disk.
#[cfg(any(unix, test))]
pub(crate) fn resolve_relaunch_exe(
    captured: Option<&Path>,
    fallback: impl FnOnce() -> std::io::Result<std::path::PathBuf>,
) -> std::io::Result<std::path::PathBuf> {
    let raw = match captured {
        Some(path) => path.to_path_buf(),
        None => fallback()?,
    };
    Ok(sanitize_relaunch_exe(raw))
}

/// Outer `Option`: whether a post-exit relaunch was requested.
/// Inner `Option`: executable path captured before `update.install(&bytes)`.
#[cfg(any(unix, test))]
static PENDING_RELAUNCH: std::sync::Mutex<Option<Option<std::path::PathBuf>>> =
    std::sync::Mutex::new(None);

#[cfg(any(unix, test))]
pub(crate) fn request_relaunch_on_exit(exe: Option<std::path::PathBuf>) {
    *PENDING_RELAUNCH.lock().unwrap() = Some(exe);
}

#[cfg(any(unix, test))]
pub(crate) fn take_relaunch_on_exit() -> Option<Option<std::path::PathBuf>> {
    PENDING_RELAUNCH.lock().unwrap().take()
}

#[cfg(unix)]
fn relaunch_self_without_autostart(captured_exe: Option<&Path>) -> std::io::Result<()> {
    let exe = resolve_relaunch_exe(captured_exe, std::env::current_exe)?;
    #[cfg(target_os = "macos")]
    {
        if let Some(bundle) = macos_bundle_root(&exe) {
            std::process::Command::new("/usr/bin/open")
                .arg("-n")
                .arg(bundle)
                .spawn()?;
            return Ok(());
        }
    }
    let args = relaunch_args(std::env::args_os());
    let mut cmd = std::process::Command::new(exe);
    cmd.args(args)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null());
    #[cfg(target_os = "linux")]
    {
        use std::os::unix::process::CommandExt;
        cmd.process_group(0);
    }
    cmd.spawn()?;
    Ok(())
}

/// Runs any deferred Unix relaunch after `RunEvent::Exit` has let
/// `tauri-plugin-single-instance` release its D-Bus name / Unix socket.
#[cfg(unix)]
pub fn run_pending_relaunch() {
    let Some(captured) = take_relaunch_on_exit() else {
        return;
    };
    if let Err(e) = relaunch_self_without_autostart(captured.as_deref()) {
        eprintln!("updater: relaunch failed after install: {e}");
    }
}

/// The minisign public key from `plugins.updater.pubkey` in tauri.conf.json,
/// so the cache checks against the same key as the plugin.
pub fn updater_pubkey(app: &AppHandle) -> Option<String> {
    app.config()
        .plugins
        .0
        .get("updater")?
        .get("pubkey")?
        .as_str()
        .map(str::to_owned)
}

#[tauri::command]
#[specta::specta]
pub fn update_status(state: State<'_, Arc<Updater>>) -> UpdateView {
    state.view()
}

#[tauri::command]
#[specta::specta]
pub async fn update_check(state: State<'_, Arc<Updater>>) -> Result<UpdateView, ()> {
    Ok(state.check_now().await)
}

/// Installs the ready update:
/// - Windows NSIS (`ExitThenRun`): re-verifies cache and exits through `lib.rs`
///   exit hook, which spawns the installer only after service Goodbye.
/// - macOS / Linux (`InstallThenRestart`): runs `update.install(&bytes)` while
///   alive (so cancelled auth or dpkg lock leaves proxy & core intact), then
///   explicitly awaits proxy release + core shutdown before relaunching without
///   `--autostart` and exiting cleanly.
#[tauri::command]
#[specta::specta]
pub async fn update_install(
    app: AppHandle,
    state: State<'_, Arc<Updater>>,
) -> Result<(), BackendError> {
    match install_strategy() {
        Some(InstallStrategy::ExitThenRun) => {
            let installer = state.prepare_install().await?;
            install::request_install_on_exit(install::InstallRequest::Cached(installer));
            app.exit(0);
            Ok(())
        }
        Some(InstallStrategy::InstallThenRestart) => {
            // Capture the installed executable path *before* deb/rpm/app replacement
            // unlinks the running binary (which makes Linux `/proc/self/exe` end with
            // ` (deleted)`).
            #[cfg(unix)]
            let relaunch_exe = std::env::current_exe().ok().map(sanitize_relaunch_exe);

            let (update, bytes) = state.take_update_and_bytes().await?;
            tokio::task::spawn_blocking(move || update.install(&bytes))
                .await
                .map_err(|e| BackendError::detail(ErrorCode::UpdateSaveFailed, e.to_string()))?
                .map_err(|e| BackendError::detail(ErrorCode::UpdateSaveFailed, e.to_string()))?;

            // Explicit ordered shutdown so `app.exit(0)` never skips core teardown or leaves orphans.
            if let Some(dt) = app.try_state::<Arc<crate::desktop::Desktop>>() {
                dt.release_system_proxy();
                if let Some(rt) = app.try_state::<Arc<crate::runtime::Runtime>>() {
                    dt.shutdown(&rt).await;
                }
            }
            if let Some(rt) = app.try_state::<Arc<crate::runtime::Runtime>>() {
                let rt = Arc::clone(&*rt);
                let job = tauri::async_runtime::spawn(async move { rt.shutdown().await });
                let _ = tokio::time::timeout(std::time::Duration::from_secs(10), job).await;
            }
            if let Some(gate) = app.try_state::<crate::ExitGate>() {
                gate.mark_done();
            }
            // Only register the relaunch *after* `update.install` succeeded, and execute
            // it in `RunEvent::Exit` once `tauri-plugin-single-instance` has released its lock.
            #[cfg(unix)]
            request_relaunch_on_exit(relaunch_exe);
            app.exit(0);
            Ok(())
        }
        None => Err(ErrorCode::UpdateNoneReady.into()),
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn plugin_config_parses_with_expected_endpoints() {
        let conf: serde_json::Value =
            serde_json::from_str(include_str!("../../tauri.conf.json")).unwrap();
        let raw = conf["plugins"]["updater"].clone();
        let config: tauri_plugin_updater::Config = serde_json::from_value(raw).unwrap();
        let path = "refs/heads/routa-updates/stable/%7B%7Btarget%7D%7D";
        let base = format!("https://github.com/c0010c/Routa/raw/{path}");
        let got: Vec<String> = config.endpoints.iter().map(|u| u.to_string()).collect();
        assert_eq!(got, vec![
            format!("https://gh-proxy.org/{base}/latest-proxy.json"),
            format!("https://ghfast.top/{base}/latest-proxy.json"),
            format!("https://raw.githubusercontent.com/c0010c/Routa/{path}/latest.json"),
        ]);
        assert!(!config.pubkey.is_empty());
    }

    #[test]
    fn relaunch_args_strips_autostart_and_finds_macos_bundle_root() {
        let filtered = super::relaunch_args([
            std::ffi::OsString::from("/usr/bin/routa"),
            std::ffi::OsString::from("--autostart"),
            std::ffi::OsString::from("--foo"),
        ]);
        assert_eq!(filtered, vec![std::ffi::OsString::from("--foo")]);
        assert_eq!(
            super::macos_bundle_root(std::path::Path::new("/Applications/routa.app/Contents/MacOS/routa")),
            Some(std::path::PathBuf::from("/Applications/routa.app"))
        );
        assert_eq!(
            super::macos_bundle_root(std::path::Path::new("/usr/bin/routa")),
            None
        );
    }

    #[test]
    fn relaunch_exe_prefers_pre_install_path_and_strips_deleted_suffix() {
        assert_eq!(
            super::sanitize_relaunch_exe(std::path::PathBuf::from("/usr/bin/routa (deleted)")),
            std::path::PathBuf::from("/usr/bin/routa")
        );
        assert_eq!(
            super::sanitize_relaunch_exe(std::path::PathBuf::from("/usr/bin/routa")),
            std::path::PathBuf::from("/usr/bin/routa")
        );

        // Pre-install captured path wins over a post-install fallback that has ` (deleted)`.
        let captured = std::path::PathBuf::from("/usr/bin/routa");
        let resolved = super::resolve_relaunch_exe(Some(&captured), || {
            Ok(std::path::PathBuf::from("/usr/bin/routa (deleted)"))
        })
        .unwrap();
        assert_eq!(resolved, std::path::PathBuf::from("/usr/bin/routa"));

        // Fallback path also strips ` (deleted)`.
        let fallback_resolved = super::resolve_relaunch_exe(None, || {
            Ok(std::path::PathBuf::from("/usr/bin/routa (deleted)"))
        })
        .unwrap();
        assert_eq!(fallback_resolved, std::path::PathBuf::from("/usr/bin/routa"));

        // Pending relaunch is taken once and cleared.
        super::request_relaunch_on_exit(Some(captured.clone()));
        assert_eq!(super::take_relaunch_on_exit(), Some(Some(captured)));
        assert_eq!(super::take_relaunch_on_exit(), None);
    }
}

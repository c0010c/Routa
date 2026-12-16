pub mod cache;
pub mod download;
pub mod install;
pub mod service;

#[cfg(any(unix, test))]
use std::path::{Path, PathBuf};
use std::sync::Arc;

#[cfg(any(target_os = "macos", target_os = "linux"))]
use tauri::Manager;
use tauri::{AppHandle, State};

use crate::error::{BackendError, ErrorCode};

pub use service::{UpdateState, UpdateView, Updater};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum InstallStrategy {
    /// Windows NSIS: exit first, then spawn passive installer with `/UPDATE /R`.
    ExitThenRun,
    /// macOS `.app.tar.gz` and Linux `.deb`/`.rpm`: install while alive, then
    /// explicitly send Goodbye + release proxy + stop core + relaunch without `--autostart` + exit.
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
            .is_some_and(|p| {
                let s = p.to_string_lossy();
                s.contains(".app/Contents/MacOS/") || s.contains(".APP/Contents/MacOS/")
            })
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
pub(crate) fn relaunch_args(
    args: impl IntoIterator<Item = std::ffi::OsString>,
) -> Vec<std::ffi::OsString> {
    args.into_iter()
        .skip(1)
        .filter(|a| a != "--autostart")
        .collect()
}

/// Extracts `<...>/Routa.app` (or `<...>/routa.app`) from `<...>/*.app/Contents/MacOS/routa`.
#[cfg(any(target_os = "macos", test))]
pub(crate) fn macos_bundle_root(exe: &Path) -> Option<PathBuf> {
    for ancestor in exe.ancestors() {
        if ancestor
            .extension()
            .is_some_and(|e| e.eq_ignore_ascii_case("app"))
        {
            return Some(ancestor.to_path_buf());
        }
    }
    None
}

/// Strips Linux's ` (deleted)` suffix from `/proc/self/exe` if a running binary
/// was already unlinked by an external package upgrade.
#[cfg(any(unix, test))]
pub(crate) fn sanitize_relaunch_exe(exe: PathBuf) -> PathBuf {
    if let Some(s) = exe.to_str() {
        if let Some(stripped) = s.strip_suffix(" (deleted)") {
            return PathBuf::from(stripped);
        }
    }
    exe
}

/// Resolves the executable path to relaunch, preferring the path captured/updated
/// during installation over `std::env::current_exe()`.
#[cfg(any(unix, test))]
pub(crate) fn resolve_relaunch_exe(
    captured: Option<&Path>,
    fallback: impl FnOnce() -> std::io::Result<PathBuf>,
) -> std::io::Result<PathBuf> {
    let raw = match captured {
        Some(path) => path.to_path_buf(),
        None => fallback()?,
    };
    Ok(sanitize_relaunch_exe(raw))
}

/// Outer `Option`: whether a post-exit relaunch was requested.
/// Inner `Option`: executable path to relaunch (new bundle exe on macOS, pre-install path on Linux).
#[cfg(any(unix, test))]
static PENDING_RELAUNCH: std::sync::Mutex<Option<Option<PathBuf>>> = std::sync::Mutex::new(None);

#[cfg(any(unix, test))]
pub(crate) fn request_relaunch_on_exit(exe: Option<PathBuf>) {
    *PENDING_RELAUNCH.lock().unwrap() = Some(exe);
}

#[cfg(any(unix, test))]
pub(crate) fn take_relaunch_on_exit() -> Option<Option<PathBuf>> {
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

/// Package format detected directly from verified update payload magic bytes on Linux.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum LinuxPackageFormat {
    Deb,
    Rpm,
}

impl LinuxPackageFormat {
    pub const fn extension(self) -> &'static str {
        match self {
            Self::Deb => "deb",
            Self::Rpm => "rpm",
        }
    }
}

/// Identifies a Linux installer payload from its verified in-memory magic header:
/// - `.deb`: Unix `ar` header `!<arch>\n` followed immediately by the `debian-binary` member.
/// - `.rpm`: RPM Lead magic `[0xed, 0xab, 0xee, 0xdb]`.
pub fn detect_linux_package_format(bytes: &[u8]) -> Option<LinuxPackageFormat> {
    if bytes.starts_with(b"!<arch>\n") && bytes.get(8..21) == Some(b"debian-binary") {
        return Some(LinuxPackageFormat::Deb);
    }
    if bytes.starts_with(&[0xed, 0xab, 0xee, 0xdb]) {
        return Some(LinuxPackageFormat::Rpm);
    }
    None
}

#[cfg(any(target_os = "macos", all(test, unix)))]
fn check_archive_symlink_stays_within_bundle(
    entry_rel: &Path,
    link_target: &Path,
) -> std::io::Result<()> {
    use std::path::Component;

    if link_target.is_absolute() {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            format!("archive symlink target is absolute: {}", link_target.display()),
        ));
    }
    // `<Bundle>.app` sits at depth 1 inside `stage_dir`, so relative symlinks inside the bundle
    // must never drop below depth 1 (depth 0 would escape `<Bundle>.app` into `stage_dir` / `/Applications`).
    let mut depth: isize = entry_rel
        .parent()
        .map(|p| {
            p.components()
                .filter(|c| matches!(c, Component::Normal(_)))
                .count() as isize
        })
        .unwrap_or(0);
    if depth < 1 {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            format!(
                "archive symlink cannot sit at staging root: {} -> {}",
                entry_rel.display(),
                link_target.display()
            ),
        ));
    }
    for comp in link_target.components() {
        match comp {
            Component::CurDir => {}
            Component::Normal(_) => depth += 1,
            Component::ParentDir => {
                depth -= 1;
                if depth < 1 {
                    return Err(std::io::Error::new(
                        std::io::ErrorKind::InvalidData,
                        format!(
                            "archive symlink escapes .app bundle root: {} -> {}",
                            entry_rel.display(),
                            link_target.display()
                        ),
                    ));
                }
            }
            Component::RootDir | Component::Prefix(_) => {
                return Err(std::io::Error::new(
                    std::io::ErrorKind::InvalidData,
                    format!("invalid archive symlink component: {}", link_target.display()),
                ));
            }
        }
    }
    Ok(())
}

#[cfg(any(target_os = "macos", all(test, unix)))]
fn check_archive_hardlink_stays_within_bundle(
    entry_rel: &Path,
    link_target: &Path,
) -> std::io::Result<()> {
    use std::path::Component;

    if link_target.is_absolute()
        || link_target.components().any(|c| {
            matches!(
                c,
                Component::ParentDir | Component::RootDir | Component::Prefix(_)
            )
        })
    {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            format!("unsafe archive hardlink target: {}", link_target.display()),
        ));
    }
    // `tar` hardlink targets are relative to the archive root (`stage_dir`): both `entry_rel` and
    // `link_target` must share the exact same top-level `<Bundle>.app` directory component.
    let entry_top = entry_rel
        .components()
        .find(|c| matches!(c, Component::Normal(_)));
    let target_top = link_target
        .components()
        .find(|c| matches!(c, Component::Normal(_)));
    if entry_top.is_none() || entry_top != target_top {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            format!(
                "archive hardlink crosses top-level .app boundary: {} -> {}",
                entry_rel.display(),
                link_target.display()
            ),
        ));
    }
    Ok(())
}

#[cfg(any(target_os = "macos", all(test, unix)))]
fn resolve_staged_macos_executable(bundle: &Path) -> std::io::Result<String> {
    #[cfg(any(target_os = "macos", test))]
    if let Some(exec) = crate::apps::platform::macos::read_bundle_plist_info(bundle).executable {
        if bundle.join("Contents").join("MacOS").join(&exec).is_file() {
            return Ok(exec);
        }
    }
    let macos_dir = bundle.join("Contents").join("MacOS");
    for candidate in ["routa", "Routa"] {
        if macos_dir.join(candidate).is_file() {
            return Ok(candidate.to_string());
        }
    }
    if let Ok(entries) = std::fs::read_dir(&macos_dir) {
        let files: Vec<String> = entries
            .flatten()
            .filter(|e| e.path().is_file())
            .filter_map(|e| e.file_name().into_string().ok())
            .filter(|n| n != "routa-mihomo" && n != "routa-procsvc")
            .collect();
        if files.len() == 1 {
            return Ok(files.into_iter().next().unwrap());
        }
    }
    Err(std::io::Error::new(
        std::io::ErrorKind::InvalidData,
        format!(
            "staged bundle {} is missing Contents/MacOS main executable",
            bundle.display()
        ),
    ))
}

/// Unified macOS `.app.tar.gz` atomic installer operating directly on verified in-memory `bytes`:
/// 1. Unpacks `.app.tar.gz` into a sibling staging directory `<parent>/.routa-stage-<pid>-<uuid>/`
///    (same mount point, rejecting path traversal / escaping links, preserving permissions & symlinks).
/// 2. Atomically swaps `<current_bundle>` (whether `routa.app` or `Routa.app`) out to a sibling backup
///    `.routa-old-*.app`, moves staged `<NewName>.app` into `<parent>/<NewName>.app` (rolling back the
///    backup on failure!), and removes the backup & staging directories.
/// 3. Returns the new main executable path `<parent>/<NewName>.app/Contents/MacOS/<exe>` so post-exit
///    relaunch opens the newly named bundle cleanly.
#[cfg(any(target_os = "macos", all(test, unix)))]
pub(crate) fn install_macos_app_tar_gz_with_mover(
    tar_gz_bytes: &[u8],
    current_bundle: &Path,
    move_staged_into_place: impl FnOnce(&Path, &Path) -> std::io::Result<()>,
) -> std::io::Result<PathBuf> {
    use std::fs;
    use std::io::{Error, ErrorKind};
    use std::path::Component;

    if !current_bundle
        .extension()
        .is_some_and(|e| e.eq_ignore_ascii_case("app"))
        || !current_bundle.is_dir()
    {
        return Err(Error::new(
            ErrorKind::InvalidInput,
            format!(
                "current bundle path is not an existing .app directory: {}",
                current_bundle.display()
            ),
        ));
    }
    let parent = current_bundle.parent().ok_or_else(|| {
        Error::new(
            ErrorKind::InvalidInput,
            format!("bundle has no parent directory: {}", current_bundle.display()),
        )
    })?;

    let pid = std::process::id();
    let tag = uuid::Uuid::new_v4().simple().to_string();
    let stage_dir = parent.join(format!(".routa-stage-{pid}-{tag}"));
    fs::create_dir(&stage_dir)?;

    struct StageGuard(PathBuf);
    impl Drop for StageGuard {
        fn drop(&mut self) {
            if self.0.exists() {
                let _ = std::fs::remove_dir_all(&self.0);
            }
        }
    }
    let _stage_cleanup = StageGuard(stage_dir.clone());

    let decoder = flate2::read::GzDecoder::new(tar_gz_bytes);
    let mut archive = tar::Archive::new(decoder);
    for entry_res in archive.entries()? {
        let mut entry = entry_res?;
        let rel = entry.path()?.into_owned();
        if rel.as_os_str().is_empty()
            || rel.components().any(|c| {
                matches!(
                    c,
                    Component::ParentDir | Component::RootDir | Component::Prefix(_)
                )
            })
        {
            return Err(Error::new(
                ErrorKind::InvalidData,
                format!("unsafe tar entry path: {}", rel.display()),
            ));
        }
        let kind = entry.header().entry_type();
        if kind.is_symlink() {
            let link = entry.link_name()?.ok_or_else(|| {
                Error::new(
                    ErrorKind::InvalidData,
                    format!("archive symlink missing target: {}", rel.display()),
                )
            })?;
            check_archive_symlink_stays_within_bundle(&rel, &link)?;
        } else if kind.is_hard_link() {
            let link = entry.link_name()?.ok_or_else(|| {
                Error::new(
                    ErrorKind::InvalidData,
                    format!("archive hardlink missing target: {}", rel.display()),
                )
            })?;
            check_archive_hardlink_stays_within_bundle(&rel, &link)?;
        }
        entry.set_preserve_permissions(true);
        if !entry.unpack_in(&stage_dir)? {
            return Err(Error::new(
                ErrorKind::InvalidData,
                format!("tar entry rejected during unpack: {}", rel.display()),
            ));
        }
    }

    let mut app_dirs: Vec<PathBuf> = fs::read_dir(&stage_dir)?
        .flatten()
        .map(|e| e.path())
        .filter(|p| {
            let Some(name) = p.file_name().and_then(|n| n.to_str()) else {
                return false;
            };
            !name.starts_with("._")
                && name != ".DS_Store"
                && name != "__MACOSX"
                && p.extension()
                    .is_some_and(|e| e.eq_ignore_ascii_case("app"))
                && p.is_dir()
        })
        .collect();
    if app_dirs.len() != 1 {
        return Err(Error::new(
            ErrorKind::InvalidData,
            format!(
                "expected exactly 1 top-level .app in archive, found {}",
                app_dirs.len()
            ),
        ));
    }
    let staged_bundle = app_dirs.pop().unwrap();
    if !staged_bundle.join("Contents").join("Info.plist").is_file() {
        return Err(Error::new(
            ErrorKind::InvalidData,
            "staged .app bundle is missing Contents/Info.plist",
        ));
    }
    let main_exe_name = resolve_staged_macos_executable(&staged_bundle)?;
    let new_bundle_name = staged_bundle
        .file_name()
        .ok_or_else(|| Error::new(ErrorKind::InvalidData, "invalid staged bundle name"))?
        .to_os_string();
    let dest_bundle = parent.join(&new_bundle_name);

    let backup_current = parent.join(format!(".routa-old-{pid}-{tag}.app"));
    // Step 1: Move running bundle (`routa.app` or `Routa.app`) to sibling backup.
    fs::rename(current_bundle, &backup_current)?;

    // On case-sensitive APFS, an older `Routa.app` (or dangling symlink) could coexist separately from `routa.app`.
    let mut backup_dest: Option<PathBuf> = None;
    if fs::symlink_metadata(&dest_bundle).is_ok() {
        let bd = parent.join(format!(".routa-dest-old-{pid}-{tag}.app"));
        if let Err(e) = fs::rename(&dest_bundle, &bd) {
            let _ = fs::rename(&backup_current, current_bundle);
            return Err(e);
        }
        backup_dest = Some(bd);
    }

    // Step 2: Move staged `<NewName>.app` into `<parent>/<NewName>.app`, rolling back on failure.
    if let Err(e) = move_staged_into_place(&staged_bundle, &dest_bundle) {
        if let Some(ref bd) = backup_dest {
            let _ = fs::rename(bd, &dest_bundle);
        }
        let _ = fs::rename(&backup_current, current_bundle);
        return Err(e);
    }

    // Step 3: Clean up backup(s) (staging dir is also cleaned up by `_stage_cleanup`).
    let _ = fs::remove_dir_all(&backup_current);
    if let Some(bd) = backup_dest {
        if fs::remove_dir_all(&bd).is_err() {
            let _ = fs::remove_file(&bd);
        }
    }

    Ok(dest_bundle.join("Contents").join("MacOS").join(main_exe_name))
}

#[cfg(any(target_os = "macos", all(test, unix)))]
pub(crate) fn install_macos_app_tar_gz(
    tar_gz_bytes: &[u8],
    current_bundle: &Path,
) -> std::io::Result<PathBuf> {
    install_macos_app_tar_gz_with_mover(tar_gz_bytes, current_bundle, |src, dst| {
        std::fs::rename(src, dst)
    })
}

#[cfg(target_os = "linux")]
fn install_linux_package_bytes(bytes: &[u8], raw_version: &str) -> std::io::Result<()> {
    use std::fs::{DirBuilder, OpenOptions};
    use std::io::{Error, ErrorKind, Write};
    use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt};
    use std::process::Command;

    let format = detect_linux_package_format(bytes).ok_or_else(|| {
        Error::new(
            ErrorKind::InvalidData,
            "unrecognized Linux update package header (expected .deb or .rpm)",
        )
    })?;
    let version = semver::Version::parse(raw_version)
        .map_err(|e| Error::new(ErrorKind::InvalidInput, format!("invalid semver: {e}")))?;

    let pid = std::process::id();
    let tag = uuid::Uuid::new_v4().simple().to_string();
    let stage_dir = std::env::temp_dir().join(format!("routa-pkg-{pid}-{tag}"));
    DirBuilder::new().mode(0o700).create(&stage_dir)?;

    struct DirCleanup(PathBuf);
    impl Drop for DirCleanup {
        fn drop(&mut self) {
            if self.0.exists() {
                let _ = std::fs::remove_dir_all(&self.0);
            }
        }
    }
    let _cleanup = DirCleanup(stage_dir.clone());

    let pkg_path = stage_dir.join(format!("routa-update-{version}.{}", format.extension()));
    {
        let mut f = OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(0o600)
            .open(&pkg_path)?;
        f.write_all(bytes)?;
        f.sync_all()?;
    }

    let output = match format {
        LinuxPackageFormat::Deb => Command::new("pkexec")
            .args(["/usr/bin/dpkg", "-i"])
            .arg(&pkg_path)
            .output()?,
        LinuxPackageFormat::Rpm => Command::new("pkexec")
            .args(["/usr/bin/rpm", "-U", "--replacepkgs"])
            .arg(&pkg_path)
            .output()?,
    };
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
        let stdout = String::from_utf8_lossy(&output.stdout).trim().to_string();
        let detail = if !stderr.is_empty() {
            stderr
        } else if !stdout.is_empty() {
            stdout
        } else {
            format!("pkexec exited with {}", output.status)
        };
        return Err(Error::other(detail));
    }
    Ok(())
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
/// - macOS / Linux (`InstallThenRestart`): re-verifies cached bytes in memory without
///   network dependency, installs atomically while alive (updating `relaunch_exe` to
///   the new `Routa.app` path on macOS and clearing `Cache`), sends explicit `Goodbye`
///   to `routa-procsvc`, releases system proxy, stops core, and relaunches cleanly.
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
            #[cfg(unix)]
            #[allow(unused_mut)]
            let mut relaunch_exe = std::env::current_exe().ok().map(sanitize_relaunch_exe);

            let (pending, bytes) = state.take_verified_bytes().await?;

            #[cfg(target_os = "macos")]
            {
                let _ = &pending;
                let current_exe = relaunch_exe.clone().ok_or_else(|| {
                    BackendError::detail(
                        ErrorCode::UpdateSaveFailed,
                        "cannot determine current macOS executable path".to_string(),
                    )
                })?;
                let current_bundle = macos_bundle_root(&current_exe).ok_or_else(|| {
                    BackendError::detail(
                        ErrorCode::UpdateSaveFailed,
                        format!(
                            "current executable is not inside an .app bundle: {}",
                            current_exe.display()
                        ),
                    )
                })?;
                let new_exe = tokio::task::spawn_blocking(move || {
                    install_macos_app_tar_gz(&bytes, &current_bundle)
                })
                .await
                .map_err(|e| BackendError::detail(ErrorCode::UpdateSaveFailed, e.to_string()))?
                .map_err(|e| BackendError::detail(ErrorCode::UpdateSaveFailed, e.to_string()))?;
                relaunch_exe = Some(new_exe);
            }

            #[cfg(target_os = "linux")]
            {
                let version = pending.version.clone();
                tokio::task::spawn_blocking(move || install_linux_package_bytes(&bytes, &version))
                    .await
                    .map_err(|e| BackendError::detail(ErrorCode::UpdateSaveFailed, e.to_string()))?
                    .map_err(|e| {
                        BackendError::detail(ErrorCode::UpdateSaveFailed, e.to_string())
                    })?;
            }

            #[cfg(not(any(target_os = "macos", target_os = "linux")))]
            {
                let _ = (app, state, pending, bytes);
                Err(ErrorCode::UnsupportedOnPlatform.into())
            }

            #[cfg(any(target_os = "macos", target_os = "linux"))]
            {
                state.clear_cache();
                request_relaunch_on_exit(relaunch_exe);

                // Explicit ordered shutdown: release system proxy, deliver Goodbye to routa-procsvc
                // (so the service records Graceful rather than RoutaCrashed), then stop core.
                if let Some(dt) = app.try_state::<Arc<crate::desktop::Desktop>>() {
                    dt.release_system_proxy();
                }
                if let Some(pr) = app.try_state::<Arc<crate::procroute::ProcRouteManager>>() {
                    let bye = pr.goodbye().await;
                    if bye != crate::procroute::GoodbyeOutcome::Delivered {
                        let _ = pr.settle_graceful(std::process::id()).await;
                    }
                }
                if let Some(dt) = app.try_state::<Arc<crate::desktop::Desktop>>() {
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
                app.exit(0);
                Ok(())
            }
        }
        None => Err(ErrorCode::UpdateNoneReady.into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn plugin_config_parses_with_expected_endpoints() {
        let conf: serde_json::Value =
            serde_json::from_str(include_str!("../../tauri.conf.json")).unwrap();
        let raw = conf["plugins"]["updater"].clone();
        let config: tauri_plugin_updater::Config = serde_json::from_value(raw).unwrap();
        let path = "refs/heads/routa-updates/stable/%7B%7Btarget%7D%7D";
        let base = format!("https://github.com/c0010c/Routa/raw/{path}");
        let got: Vec<String> = config.endpoints.iter().map(|u| u.to_string()).collect();
        assert_eq!(
            got,
            vec![
                format!("https://gh-proxy.org/{base}/latest-proxy.json"),
                format!("https://ghfast.top/{base}/latest-proxy.json"),
                format!("https://raw.githubusercontent.com/c0010c/Routa/{path}/latest.json"),
            ]
        );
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
            super::macos_bundle_root(Path::new("/Applications/routa.app/Contents/MacOS/routa")),
            Some(PathBuf::from("/Applications/routa.app"))
        );
        assert_eq!(
            super::macos_bundle_root(Path::new("/Applications/Routa.app/Contents/MacOS/routa")),
            Some(PathBuf::from("/Applications/Routa.app"))
        );
        assert_eq!(super::macos_bundle_root(Path::new("/usr/bin/routa")), None);
    }

    #[test]
    fn relaunch_exe_prefers_pre_install_path_and_strips_deleted_suffix() {
        assert_eq!(
            super::sanitize_relaunch_exe(PathBuf::from("/usr/bin/routa (deleted)")),
            PathBuf::from("/usr/bin/routa")
        );
        assert_eq!(
            super::sanitize_relaunch_exe(PathBuf::from("/usr/bin/routa")),
            PathBuf::from("/usr/bin/routa")
        );

        let captured = PathBuf::from("/usr/bin/routa");
        let resolved = super::resolve_relaunch_exe(Some(&captured), || {
            Ok(PathBuf::from("/usr/bin/routa (deleted)"))
        })
        .unwrap();
        assert_eq!(resolved, PathBuf::from("/usr/bin/routa"));

        let fallback_resolved =
            super::resolve_relaunch_exe(None, || Ok(PathBuf::from("/usr/bin/routa (deleted)")))
                .unwrap();
        assert_eq!(fallback_resolved, PathBuf::from("/usr/bin/routa"));

        super::request_relaunch_on_exit(Some(captured.clone()));
        assert_eq!(super::take_relaunch_on_exit(), Some(Some(captured)));
        assert_eq!(super::take_relaunch_on_exit(), None);
    }

    #[test]
    fn detects_linux_deb_and_rpm_magic_headers_and_rejects_unknown() {
        let mut deb = Vec::from(&b"!<arch>\ndebian-binary   1700000000  0     0     100644  4         `\n2.0\n"[..]);
        deb.extend_from_slice(&[0u8; 32]);
        assert_eq!(
            detect_linux_package_format(&deb),
            Some(LinuxPackageFormat::Deb)
        );

        let mut rpm = vec![0xed, 0xab, 0xee, 0xdb];
        rpm.extend_from_slice(&[0u8; 92]);
        assert_eq!(
            detect_linux_package_format(&rpm),
            Some(LinuxPackageFormat::Rpm)
        );

        assert_eq!(detect_linux_package_format(b"!<arch>\nother-file      "), None);
        assert_eq!(detect_linux_package_format(b"\x1f\x8b\x08\x00"), None);
        assert_eq!(detect_linux_package_format(b""), None);
    }

    #[cfg(unix)]
    fn build_sample_app_tar_gz(bundle_name: &str, exe_name: &str, payload: &[u8]) -> Vec<u8> {
        use flate2::write::GzEncoder;
        use flate2::Compression;

        let mut gz = GzEncoder::new(Vec::new(), Compression::default());
        {
            let mut tar = tar::Builder::new(&mut gz);

            let plist = format!(
                r#"<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
  <key>CFBundleIdentifier</key><string>com.routa.app</string>
  <key>CFBundleName</key><string>Routa</string>
  <key>CFBundleExecutable</key><string>{exe_name}</string>
</dict></plist>"#
            );
            let mut plist_hdr = tar::Header::new_gnu();
            plist_hdr.set_size(plist.len() as u64);
            plist_hdr.set_mode(0o644);
            plist_hdr.set_cksum();
            tar.append_data(
                &mut plist_hdr,
                format!("{bundle_name}/Contents/Info.plist"),
                plist.as_bytes(),
            )
            .unwrap();

            let mut exe_hdr = tar::Header::new_gnu();
            exe_hdr.set_size(payload.len() as u64);
            exe_hdr.set_mode(0o755);
            exe_hdr.set_cksum();
            tar.append_data(
                &mut exe_hdr,
                format!("{bundle_name}/Contents/MacOS/{exe_name}"),
                payload,
            )
            .unwrap();

            // Internal relative symlink inside Frameworks must be preserved
            let mut sym_hdr = tar::Header::new_gnu();
            sym_hdr.set_entry_type(tar::EntryType::Symlink);
            sym_hdr.set_size(0);
            sym_hdr.set_mode(0o777);
            sym_hdr.set_cksum();
            tar.append_link(
                &mut sym_hdr,
                format!("{bundle_name}/Contents/Frameworks/Current"),
                "A",
            )
            .unwrap();

            tar.finish().unwrap();
        }
        gz.finish().unwrap()
    }

    #[cfg(unix)]
    #[test]
    fn macos_atomic_installer_upgrades_lowercase_routa_app_to_uppercase_and_rolls_back_on_error() {
        use std::os::unix::fs::PermissionsExt;

        let dir = tempfile::tempdir().unwrap();
        let old_bundle = dir.path().join("routa.app");
        std::fs::create_dir_all(old_bundle.join("Contents/MacOS")).unwrap();
        std::fs::write(old_bundle.join("Contents/Info.plist"), b"<plist>old</plist>").unwrap();
        std::fs::write(old_bundle.join("Contents/MacOS/routa"), b"old-binary").unwrap();

        let archive = build_sample_app_tar_gz("Routa.app", "routa", b"new-v0.11-binary");

        // 1. Simulate mid-swap failure in Step 2 -> must roll back `routa.app` intact!
        let err = install_macos_app_tar_gz_with_mover(&archive, &old_bundle, |_src, _dst| {
            Err(std::io::Error::other("simulated disk error"))
        })
        .unwrap_err();
        assert!(err.to_string().contains("simulated disk error"));
        assert_eq!(
            std::fs::read(old_bundle.join("Contents/MacOS/routa")).unwrap(),
            b"old-binary"
        );

        // 2. Real atomic upgrade `routa.app` -> `Routa.app`
        let new_exe = install_macos_app_tar_gz(&archive, &old_bundle).unwrap();
        assert_eq!(
            new_exe,
            dir.path().join("Routa.app/Contents/MacOS/routa")
        );
        assert_eq!(std::fs::read(&new_exe).unwrap(), b"new-v0.11-binary");
        let mode = std::fs::metadata(&new_exe).unwrap().permissions().mode();
        assert_ne!(mode & 0o111, 0, "executable bit must be preserved");
        assert_eq!(
            std::fs::read_link(dir.path().join("Routa.app/Contents/Frameworks/Current")).unwrap(),
            PathBuf::from("A")
        );

        // Exact directory entry must be uppercase `Routa.app` with zero leftover staging/backup dirs!
        let entries: Vec<String> = std::fs::read_dir(dir.path())
            .unwrap()
            .flatten()
            .filter_map(|e| e.file_name().into_string().ok())
            .collect();
        assert_eq!(entries, vec!["Routa.app".to_string()]);
    }
}

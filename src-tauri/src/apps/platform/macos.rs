//! macOS `.app` bundle inspection & denoised helper expansion, AppleScript picker,
//! LaunchServices / Terminal.app launcher, and `NSWorkspace` / `sips` icon extraction.

use std::collections::HashSet;
use std::path::{Path, PathBuf};

use super::{is_shebang_script, trim_unix_trailing_slash};
use crate::model::types::ProcessEntry;

#[cfg(target_os = "macos")]
use crate::apps::detect::LaunchTarget;
#[cfg(target_os = "macos")]
use crate::apps::launch::{decide_focus, LaunchOutcome};
#[cfg(target_os = "macos")]
use crate::error::{BackendError, ErrorCode};

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct BundlePlistInfo {
    pub executable: Option<String>,
    pub identifier: Option<String>,
    pub display_name: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ExpandedAppBundle {
    pub bundle_path: PathBuf,
    pub display_name: String,
    pub main_exe_name: String,
    pub main_exe_path: PathBuf,
    pub app_processes: Vec<ProcessEntry>,
    pub rule_processes: Vec<ProcessEntry>,
    pub rejected_only_scripts: bool,
}

fn unescape_xml_entities(raw: &str) -> String {
    if !raw.contains('&') {
        return raw.to_string();
    }
    raw.replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&apos;", "'")
        .replace("&amp;", "&")
}

fn extract_xml_plist_string(xml: &str, key: &str) -> Option<String> {
    let needle = format!("<key>{key}</key>");
    let rest = xml.get(xml.find(&needle)? + needle.len()..)?;
    let trimmed = rest.trim_start();
    let inner = trimmed.strip_prefix("<string>")?;
    let end = inner.find("</string>")?;
    let val = unescape_xml_entities(inner[..end].trim());
    (!val.is_empty()).then_some(val)
}

fn parse_plist_xml_text(xml: &str) -> BundlePlistInfo {
    BundlePlistInfo {
        executable: extract_xml_plist_string(xml, "CFBundleExecutable"),
        identifier: extract_xml_plist_string(xml, "CFBundleIdentifier"),
        display_name: extract_xml_plist_string(xml, "CFBundleDisplayName")
            .or_else(|| extract_xml_plist_string(xml, "CFBundleName")),
    }
}

pub fn read_bundle_plist_info(bundle: &Path) -> BundlePlistInfo {
    let plist = bundle.join("Contents").join("Info.plist");
    if let Ok(bytes) = std::fs::read(&plist) {
        if !bytes.starts_with(b"bplist") {
            if let Ok(text) = std::str::from_utf8(&bytes) {
                let info = parse_plist_xml_text(text);
                if info.executable.is_some() || info.identifier.is_some() {
                    return info;
                }
            }
        }
    }
    #[cfg(target_os = "macos")]
    if plist.is_file() {
        if let Ok(out) = std::process::Command::new("/usr/bin/plutil")
            .args(["-convert", "xml1", "-o", "-"])
            .arg(&plist)
            .output()
        {
            if out.status.success() {
                if let Ok(xml) = std::str::from_utf8(&out.stdout) {
                    return parse_plist_xml_text(xml);
                }
            }
        }
    }
    BundlePlistInfo::default()
}

pub fn is_app_bundle_path_str(raw: &str) -> bool {
    let clean = trim_unix_trailing_slash(raw);
    clean.starts_with('/')
        && Path::new(clean)
            .extension()
            .is_some_and(|e| e.eq_ignore_ascii_case("app"))
}

/// Generic third-party updater / crash reporter executable blacklist (Ruling 2.2).
/// Prevents global `ProcessKind::Name` collisions across unrelated apps using Sparkle / Squirrel / Crashpad.
pub fn is_noisy_helper_executable(exe_name: &str) -> bool {
    let low = exe_name.trim().to_ascii_lowercase();
    if low.is_empty() {
        return true;
    }
    if matches!(
        low.as_str(),
        "updater"
            | "autoupdate"
            | "sparkle"
            | "shipit"
            | "crashpad"
            | "chrome_crashpad_handler"
            | "crashpad_handler"
            | "squirrel"
            | "ksinstall"
            | "ksadmin"
    ) {
        return true;
    }
    low.contains("crashpad") || low.contains("sparkle")
}

fn has_non_executable_extension(path: &Path) -> bool {
    let Some(ext) = path.extension().and_then(|e| e.to_str()) else {
        return false;
    };
    matches!(
        ext.to_ascii_lowercase().as_str(),
        "dylib"
            | "so"
            | "a"
            | "plist"
            | "icns"
            | "png"
            | "svg"
            | "jpg"
            | "jpeg"
            | "nib"
            | "strings"
            | "json"
            | "yaml"
            | "yml"
            | "txt"
            | "md"
            | "html"
            | "css"
            | "js"
            | "cjs"
            | "mjs"
            | "py"
            | "rb"
            | "sh"
            | "zsh"
            | "bash"
    )
}

fn is_regular_non_symlink_dir(path: &Path) -> bool {
    std::fs::symlink_metadata(path)
        .map(|m| !m.file_type().is_symlink() && m.is_dir())
        .unwrap_or(false)
}

fn is_candidate_aux_binary(path: &Path) -> bool {
    let Ok(meta) = std::fs::symlink_metadata(path) else {
        return false;
    };
    if meta.file_type().is_symlink() || !meta.is_file() {
        return false;
    }
    if has_non_executable_extension(path) {
        return false;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if meta.permissions().mode() & 0o111 == 0 {
            return false;
        }
    }
    true
}

fn sub_bundle_admitted(
    sub_bundle: &Path,
    sub_info: &BundlePlistInfo,
    sub_exe_name: &str,
    main_bundle_id: Option<&str>,
    main_exe_name: &str,
    main_bundle_stem: &str,
) -> bool {
    if is_noisy_helper_executable(sub_exe_name) {
        return false;
    }
    if let (Some(main_id), Some(sub_id)) = (main_bundle_id, sub_info.identifier.as_deref()) {
        let m_low = main_id.to_ascii_lowercase();
        let s_low = sub_id.to_ascii_lowercase();
        if !m_low.is_empty() && (s_low == m_low || s_low.starts_with(&format!("{m_low}."))) {
            return true;
        }
    }
    let exe_low = sub_exe_name.to_ascii_lowercase();
    let sub_stem_low = sub_bundle
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    for prefix in [main_exe_name, main_bundle_stem] {
        let p_low = prefix.trim().to_ascii_lowercase();
        if !p_low.is_empty()
            && (exe_low.starts_with(&p_low) || sub_stem_low.starts_with(&p_low))
        {
            return true;
        }
    }
    false
}

fn resolve_bundle_main_executable(bundle: &Path, info: &BundlePlistInfo, stem: &str) -> String {
    if let Some(ref exec) = info.executable {
        return exec.clone();
    }
    let macos_dir = bundle.join("Contents").join("MacOS");
    if is_regular_non_symlink_dir(&macos_dir) {
        let stem_candidate = macos_dir.join(stem);
        if stem_candidate.is_file() {
            return stem.to_string();
        }
        if let Ok(entries) = std::fs::read_dir(&macos_dir) {
            let files: Vec<String> = entries
                .flatten()
                .filter(|e| {
                    std::fs::symlink_metadata(e.path())
                        .map(|m| !m.file_type().is_symlink() && m.is_file())
                        .unwrap_or(false)
                })
                .filter_map(|e| e.file_name().into_string().ok())
                .collect();
            if files.len() == 1 {
                return files.into_iter().next().unwrap();
            }
        }
    }
    stem.to_string()
}

fn push_bundle_exe(
    found_exes: &mut Vec<(String, PathBuf)>,
    saw_script: &mut bool,
    name: String,
    path: PathBuf,
) {
    if name.trim().is_empty()
        || !routa_procsvc_proto::is_process_name(&name)
        || name.contains([',', ';', '*', '?', '"'])
        || name.chars().any(char::is_control)
    {
        return;
    }
    let path_str = path.to_string_lossy();
    if path_str.contains([',', ';']) {
        return;
    }
    if is_shebang_script(&path) {
        *saw_script = true;
        return;
    }
    found_exes.push((name, path));
}

fn inspect_sub_bundle_into(
    found_exes: &mut Vec<(String, PathBuf)>,
    saw_script: &mut bool,
    sub_bundle: &Path,
    main_bundle_id: Option<&str>,
    main_exe_name: &str,
    main_stem: &str,
) {
    if !is_regular_non_symlink_dir(sub_bundle) {
        return;
    }
    let sub_stem = sub_bundle
        .file_stem()
        .and_then(|s| s.to_str())
        .filter(|s| !s.is_empty())
        .unwrap_or("");
    if sub_stem.is_empty() {
        return;
    }
    let sub_info = read_bundle_plist_info(sub_bundle);
    let sub_exe_name = resolve_bundle_main_executable(sub_bundle, &sub_info, sub_stem);
    if !sub_bundle_admitted(
        sub_bundle,
        &sub_info,
        &sub_exe_name,
        main_bundle_id,
        main_exe_name,
        main_stem,
    ) {
        return;
    }
    let sub_exe_path = sub_bundle.join("Contents").join("MacOS").join(&sub_exe_name);
    if let Ok(meta) = std::fs::symlink_metadata(&sub_exe_path) {
        if !meta.file_type().is_symlink() && meta.is_file() {
            push_bundle_exe(found_exes, saw_script, sub_exe_name, sub_exe_path);
        }
    }
}

/// Expands a macOS `.app` bundle into denoised `app_processes` (`Name`) and `rule_processes` (`Path`).
///
/// Scan scope (Ruling 2, max depth 4, skipping all directory symlinks and `*.framework` subtrees):
/// - `Contents/MacOS/*`
/// - `Contents/Helpers/*` (regular executables and direct `*.app` / `*.xpc` sub-bundles)
/// - `Contents/XPCServices/*.xpc`
/// - `Contents/Library/LoginItems/*.app`
/// - `Contents/Frameworks/*.app` (direct `.app` sub-bundles ONLY; never enters `*.framework`)
pub fn expand_app_bundle(raw_bundle: &Path) -> ExpandedAppBundle {
    let clean_str = trim_unix_trailing_slash(&raw_bundle.to_string_lossy()).to_string();
    let raw_clean_bundle = PathBuf::from(&clean_str);
    // If the top-level `.app` entry itself is a symlink to a bundle directory (e.g. Nix /
    // Home Manager Applications), dereference the top-level symlink ONCE while still keeping
    // `is_regular_non_symlink_dir` on all internal subdirectories to prevent symlink cycles.
    let bundle = match std::fs::symlink_metadata(&raw_clean_bundle) {
        Ok(m) if m.file_type().is_symlink() => std::fs::canonicalize(&raw_clean_bundle)
            .ok()
            .filter(|p| is_regular_non_symlink_dir(p))
            .unwrap_or(raw_clean_bundle),
        _ => raw_clean_bundle,
    };
    let stem = bundle
        .file_stem()
        .and_then(|n| n.to_str())
        .filter(|s| !s.is_empty())
        .unwrap_or("App")
        .to_string();

    let info = read_bundle_plist_info(&bundle);
    let main_exe_name = resolve_bundle_main_executable(&bundle, &info, &stem);
    let main_exe_path = bundle.join("Contents").join("MacOS").join(&main_exe_name);

    let mut found_exes: Vec<(String, PathBuf)> = Vec::new();
    let mut saw_script = false;

    if is_regular_non_symlink_dir(&bundle) {
        // 1. Always evaluate the declared main executable first.
        if main_exe_path.is_file() {
            push_bundle_exe(
                &mut found_exes,
                &mut saw_script,
                main_exe_name.clone(),
                main_exe_path.clone(),
            );
        } else if !bundle.join("Contents").join("MacOS").exists() {
            // Bundle directory exists without Contents/MacOS populated yet
            push_bundle_exe(
                &mut found_exes,
                &mut saw_script,
                main_exe_name.clone(),
                main_exe_path.clone(),
            );
        }

        // 2. Remaining regular executables directly inside Contents/MacOS
        let macos_dir = bundle.join("Contents").join("MacOS");
        if is_regular_non_symlink_dir(&macos_dir) {
            if let Ok(entries) = std::fs::read_dir(&macos_dir) {
                let mut items: Vec<PathBuf> = entries.flatten().map(|e| e.path()).collect();
                items.sort();
                for item in items {
                    if item == main_exe_path {
                        continue;
                    }
                    let Some(fname) = item.file_name().and_then(|n| n.to_str()).map(str::to_owned) else {
                        continue;
                    };
                    if is_noisy_helper_executable(&fname) {
                        continue;
                    }
                    if is_shebang_script(&item) {
                        saw_script = true;
                        continue;
                    }
                    if is_candidate_aux_binary(&item) {
                        push_bundle_exe(&mut found_exes, &mut saw_script, fname, item);
                    }
                }
            }
        }

        // 3. Contents/Helpers: direct executables + direct *.app / *.xpc sub-bundles
        let helpers_dir = bundle.join("Contents").join("Helpers");
        if is_regular_non_symlink_dir(&helpers_dir) {
            if let Ok(entries) = std::fs::read_dir(&helpers_dir) {
                let mut items: Vec<PathBuf> = entries.flatten().map(|e| e.path()).collect();
                items.sort();
                for item in items {
                    let ext = item
                        .extension()
                        .and_then(|e| e.to_str())
                        .map(|s| s.to_ascii_lowercase());
                    if matches!(ext.as_deref(), Some("app" | "xpc")) {
                        inspect_sub_bundle_into(
                            &mut found_exes,
                            &mut saw_script,
                            &item,
                            info.identifier.as_deref(),
                            &main_exe_name,
                            &stem,
                        );
                    } else if let Some(fname) =
                        item.file_name().and_then(|n| n.to_str()).map(str::to_owned)
                    {
                        if is_noisy_helper_executable(&fname) {
                            continue;
                        }
                        if is_shebang_script(&item) {
                            saw_script = true;
                            continue;
                        }
                        if is_candidate_aux_binary(&item) {
                            push_bundle_exe(&mut found_exes, &mut saw_script, fname, item);
                        }
                    }
                }
            }
        }

        // 4. Contents/XPCServices/*.xpc
        let xpc_dir = bundle.join("Contents").join("XPCServices");
        if is_regular_non_symlink_dir(&xpc_dir) {
            if let Ok(entries) = std::fs::read_dir(&xpc_dir) {
                let mut items: Vec<PathBuf> = entries.flatten().map(|e| e.path()).collect();
                items.sort();
                for item in items {
                    if item
                        .extension()
                        .is_some_and(|e| e.eq_ignore_ascii_case("xpc"))
                    {
                        inspect_sub_bundle_into(
                            &mut found_exes,
                            &mut saw_script,
                            &item,
                            info.identifier.as_deref(),
                            &main_exe_name,
                            &stem,
                        );
                    }
                }
            }
        }

        // 5. Contents/Library/LoginItems/*.app
        let login_items_dir = bundle.join("Contents").join("Library").join("LoginItems");
        if is_regular_non_symlink_dir(&login_items_dir) {
            if let Ok(entries) = std::fs::read_dir(&login_items_dir) {
                let mut items: Vec<PathBuf> = entries.flatten().map(|e| e.path()).collect();
                items.sort();
                for item in items {
                    if item
                        .extension()
                        .is_some_and(|e| e.eq_ignore_ascii_case("app"))
                    {
                        inspect_sub_bundle_into(
                            &mut found_exes,
                            &mut saw_script,
                            &item,
                            info.identifier.as_deref(),
                            &main_exe_name,
                            &stem,
                        );
                    }
                }
            }
        }

        // 6. Contents/Frameworks/*.app ONLY (strictly skip *.framework subtrees!)
        let frameworks_dir = bundle.join("Contents").join("Frameworks");
        if is_regular_non_symlink_dir(&frameworks_dir) {
            if let Ok(entries) = std::fs::read_dir(&frameworks_dir) {
                let mut items: Vec<PathBuf> = entries.flatten().map(|e| e.path()).collect();
                items.sort();
                for item in items {
                    if item
                        .extension()
                        .is_some_and(|e| e.eq_ignore_ascii_case("app"))
                    {
                        inspect_sub_bundle_into(
                            &mut found_exes,
                            &mut saw_script,
                            &item,
                            info.identifier.as_deref(),
                            &main_exe_name,
                            &stem,
                        );
                    }
                }
            }
        }
    } else {
        // Offline / uninstalled `.app` path fallback: never emit raw `.app` directory as `Path`!
        found_exes.push((main_exe_name.clone(), main_exe_path.clone()));
    }

    let rejected_only_scripts = found_exes.is_empty() && saw_script;
    if found_exes.is_empty() && !rejected_only_scripts {
        found_exes.push((main_exe_name.clone(), main_exe_path.clone()));
    }

    let mut seen_names = HashSet::new();
    let mut app_processes = Vec::new();
    let mut seen_paths = HashSet::new();
    let mut rule_processes = Vec::new();

    for (exe_name, exe_path) in found_exes {
        if seen_names.insert(exe_name.to_lowercase()) {
            app_processes.push(ProcessEntry::name(&exe_name));
        }
        let p_str = exe_path.to_string_lossy().into_owned();
        if seen_paths.insert(p_str.to_lowercase()) {
            rule_processes.push(ProcessEntry::path(p_str));
        }
    }

    ExpandedAppBundle {
        bundle_path: bundle,
        display_name: stem,
        main_exe_name,
        main_exe_path,
        app_processes,
        rule_processes,
        rejected_only_scripts,
    }
}

#[cfg(target_os = "macos")]
pub fn pick_executable_dialog(title: &str) -> Result<Option<PathBuf>, BackendError> {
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
    let raw = String::from_utf8_lossy(&out.stdout);
    let clean = trim_unix_trailing_slash(&raw);
    Ok((!clean.is_empty()).then(|| PathBuf::from(clean)))
}

#[cfg(target_os = "macos")]
fn run_open_checked(args: &[&std::ffi::OsStr]) -> Result<(), BackendError> {
    let out = std::process::Command::new("/usr/bin/open")
        .args(args)
        .output()
        .map_err(|e| BackendError::detail(ErrorCode::AppLaunchFailed, e.to_string()))?;
    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
        let detail = if stderr.is_empty() {
            format!("/usr/bin/open exited with {}", out.status)
        } else {
            stderr
        };
        return Err(BackendError::detail(ErrorCode::AppLaunchFailed, detail));
    }
    Ok(())
}

#[cfg(target_os = "macos")]
fn enclosing_app_bundle(exe: &Path) -> Option<&Path> {
    let macos_dir = exe
        .parent()
        .filter(|d| d.file_name().and_then(|n| n.to_str()) == Some("MacOS"))?;
    let contents_dir = macos_dir
        .parent()
        .filter(|d| d.file_name().and_then(|n| n.to_str()) == Some("Contents"))?;
    contents_dir.parent().filter(|b| {
        b.extension()
            .is_some_and(|e| e.eq_ignore_ascii_case("app"))
            && b.is_dir()
    })
}

#[cfg(target_os = "macos")]
fn running_regular_gui_app_for_pid(
    pid: u32,
) -> Option<objc2::rc::Retained<objc2_app_kit::NSRunningApplication>> {
    use objc2::rc::Retained;
    use objc2_app_kit::{NSApplicationActivationPolicy, NSRunningApplication};

    let pid_i32 = i32::try_from(pid).ok().filter(|&p| p > 1)?;
    let app: Option<Retained<NSRunningApplication>> = unsafe {
        objc2::msg_send![
            objc2::class!(NSRunningApplication),
            runningApplicationWithProcessIdentifier: pid_i32 as libc::pid_t
        ]
    };
    app.filter(|a| !a.isTerminated() && a.activationPolicy() == NSApplicationActivationPolicy::Regular)
}

#[cfg(target_os = "macos")]
fn running_regular_gui_app_for_bundle_id(
    bundle_id: &str,
) -> Option<objc2::rc::Retained<objc2_app_kit::NSRunningApplication>> {
    use objc2_app_kit::{NSApplicationActivationPolicy, NSRunningApplication};
    use objc2_foundation::NSString;

    let trimmed = bundle_id.trim();
    if trimmed.is_empty() {
        return None;
    }
    let ns_id = NSString::from_str(trimmed);
    let apps = NSRunningApplication::runningApplicationsWithBundleIdentifier(&ns_id);
    apps.into_iter()
        .find(|a| !a.isTerminated() && a.activationPolicy() == NSApplicationActivationPolicy::Regular)
}

#[cfg(target_os = "macos")]
fn find_ancestor_regular_gui_app(
    mut pid: u32,
) -> Option<objc2::rc::Retained<objc2_app_kit::NSRunningApplication>> {
    use libproc::libproc::bsd_info::BSDInfo;
    use libproc::libproc::proc_pid::pidinfo;

    for _ in 0..8 {
        if pid <= 1 {
            break;
        }
        if let Some(app) = running_regular_gui_app_for_pid(pid) {
            return Some(app);
        }
        let Ok(info) = pidinfo::<BSDInfo>(pid as i32, 0) else {
            break;
        };
        if info.pbi_ppid <= 1 || info.pbi_ppid == pid {
            break;
        }
        pid = info.pbi_ppid;
    }
    None
}

#[cfg(target_os = "macos")]
fn activate_running_gui_app(app: &objc2_app_kit::NSRunningApplication) -> bool {
    use objc2_app_kit::NSApplicationActivationOptions;

    let _ = app.unhide();
    #[allow(deprecated)]
    let opts = NSApplicationActivationOptions::ActivateAllWindows
        | NSApplicationActivationOptions::ActivateIgnoringOtherApps;
    app.activateWithOptions(opts)
}

#[cfg(target_os = "macos")]
pub fn launch(t: &LaunchTarget) -> Result<(), BackendError> {
    match t {
        LaunchTarget::AppBundle(bundle) => {
            if !bundle.is_dir() {
                return Err(BackendError::detail(
                    ErrorCode::AppLaunchFailed,
                    format!("app bundle not found: {}", bundle.display()),
                ));
            }
            run_open_checked(&[std::ffi::OsStr::new("-a"), bundle.as_os_str()])
        }
        LaunchTarget::Exe(exe) => {
            // If `exe` is the main executable inside `<App>.app/Contents/MacOS/<Exe>`,
            // launch the enclosing `.app` bundle rather than spawning Terminal.app.
            if let Some(bundle) = enclosing_app_bundle(exe) {
                return run_open_checked(&[std::ffi::OsStr::new("-a"), bundle.as_os_str()]);
            }
            super::ensure_unix_executable_file(exe)
                .map_err(|e| BackendError::detail(ErrorCode::AppLaunchFailed, e))?;
            run_open_checked(&[
                std::ffi::OsStr::new("-a"),
                std::ffi::OsStr::new("Terminal"),
                exe.as_os_str(),
            ])
        }
        _ => Err(ErrorCode::UnsupportedOnPlatform.into()),
    }
}

#[cfg(target_os = "macos")]
pub fn focus_or_launch(t: &LaunchTarget) -> Result<LaunchOutcome, BackendError> {
    objc2::rc::autoreleasepool(|_| focus_or_launch_inner(t))
}

#[cfg(target_os = "macos")]
fn focus_or_launch_inner(t: &LaunchTarget) -> Result<LaunchOutcome, BackendError> {
    let processes = crate::procroute::processes::process_identities();
    let matched_pids: Vec<u32> = t.matching_pids(&processes).collect();

    let bundle_target: Option<&Path> = match t {
        LaunchTarget::AppBundle(b) => Some(b.as_path()),
        LaunchTarget::Exe(exe) => enclosing_app_bundle(exe),
        _ => None,
    };

    if let Some(bundle) = bundle_target {
        // Distinguish a live `Regular` GUI instance from background `Accessory`/`Prohibited`
        // XPC services or LoginItems so background helpers never fake `LaunchOutcome::Focused`.
        let gui_app = matched_pids
            .iter()
            .copied()
            .find_map(running_regular_gui_app_for_pid)
            .or_else(|| {
                read_bundle_plist_info(bundle)
                    .identifier
                    .as_deref()
                    .and_then(running_regular_gui_app_for_bundle_id)
            });

        if let Some(app) = gui_app {
            let _ = activate_running_gui_app(&app);
            // Also send LaunchServices reopen (`open -a`) so Dock-resident apps with 0 visible
            // windows reopen their main window cleanly.
            let _ = run_open_checked(&[std::ffi::OsStr::new("-a"), bundle.as_os_str()]);
            return Ok(decide_focus(true));
        }

        launch(t)?;
        return Ok(decide_focus(false));
    }

    // Standalone CLI executable: if already running, activate its hosting GUI terminal emulator
    // (iTerm2 / Ghostty / Warp / Terminal.app) or fallback to an active Terminal.app window.
    if !matched_pids.is_empty() {
        let host_terminal = matched_pids
            .iter()
            .copied()
            .find_map(find_ancestor_regular_gui_app)
            .or_else(|| running_regular_gui_app_for_bundle_id("com.apple.Terminal"));
        if let Some(term_app) = host_terminal {
            let _ = activate_running_gui_app(&term_app);
            if let Some(bid) = term_app.bundleIdentifier() {
                let bid_str = bid.to_string();
                if !bid_str.trim().is_empty() {
                    let _ = run_open_checked(&[
                        std::ffi::OsStr::new("-b"),
                        std::ffi::OsStr::new(bid_str.trim()),
                    ]);
                }
            }
            return Ok(decide_focus(true));
        }
    }

    launch(t)?;
    Ok(decide_focus(false))
}

#[cfg(target_os = "macos")]
fn extract_via_nsworkspace(path: &Path) -> Option<String> {
    const JXA: &str = r#"ObjC.import("AppKit");
function run(argv) {
  var img = $.NSWorkspace.sharedWorkspace.iconForFile(argv[0]);
  if (!img || img.isNil()) return "";
  img.setSize($.NSMakeSize(96, 96));
  var tiff = img.TIFFRepresentation;
  if (!tiff || tiff.isNil()) return "";
  var rep = $.NSBitmapImageRep.imageRepWithData(tiff);
  if (!rep || rep.isNil()) return "";
  var png = rep.representationUsingTypeProperties($.NSBitmapImageFileTypePNG, $());
  if (!png || png.isNil()) return "";
  return ObjC.unwrap(png.base64EncodedStringWithOptions(0));
}"#;
    let out = std::process::Command::new("/usr/bin/osascript")
        .args(["-l", "JavaScript", "-e", JXA, "--"])
        .arg(path)
        .output()
        .ok()?;
    if !out.status.success() {
        return None;
    }
    let b64 = String::from_utf8_lossy(&out.stdout).trim().to_string();
    (!b64.is_empty()).then(|| format!("data:image/png;base64,{b64}"))
}

#[cfg(target_os = "macos")]
pub fn extract_icon_data_uri(target: &LaunchTarget) -> Option<String> {
    use base64::Engine;

    let primary_path: &Path = match target {
        LaunchTarget::AppBundle(p) | LaunchTarget::Exe(p) => p.as_path(),
        _ => return None,
    };
    if let Some(uri) = extract_via_nsworkspace(primary_path) {
        return Some(uri);
    }

    let bundle: PathBuf = match target {
        LaunchTarget::AppBundle(p) => p.clone(),
        LaunchTarget::Exe(p) => p
            .ancestors()
            .find(|a| a.extension().is_some_and(|e| e.eq_ignore_ascii_case("app")))?
            .to_path_buf(),
        _ => return None,
    };
    let plist = bundle.join("Contents").join("Info.plist");
    let out = std::process::Command::new("/usr/bin/plutil")
        .args(["-extract", "CFBundleIconFile", "raw", "-o", "-"])
        .arg(&plist)
        .output()
        .ok()?;
    if !out.status.success() {
        return None;
    }
    let mut icon_name = String::from_utf8_lossy(&out.stdout).trim().to_string();
    if icon_name.is_empty()
        || icon_name.contains(['/', '\\'])
        || icon_name.contains("..")
        || icon_name.chars().any(char::is_control)
    {
        return None;
    }
    if !icon_name.contains('.') {
        icon_name.push_str(".icns");
    }
    let icns = bundle.join("Contents").join("Resources").join(&icon_name);
    if !icns.is_file() {
        return None;
    }
    let tmp = std::env::temp_dir().join(format!("routa-icon-{}.png", uuid::Uuid::new_v4()));
    let sips = std::process::Command::new("/usr/bin/sips")
        .args(["-s", "format", "png", "-z", "96", "96"])
        .arg(&icns)
        .arg("--out")
        .arg(&tmp)
        .output()
        .ok()?;
    let bytes = if sips.status.success() {
        std::fs::read(&tmp).ok()
    } else {
        None
    };
    let _ = std::fs::remove_file(&tmp);
    bytes.map(|png| {
        format!(
            "data:image/png;base64,{}",
            base64::engine::general_purpose::STANDARD.encode(png)
        )
    })
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;

    fn write_plist(bundle: &Path, bundle_id: &str, exe_name: &str) {
        let contents = bundle.join("Contents");
        std::fs::create_dir_all(contents.join("MacOS")).unwrap();
        std::fs::write(
            contents.join("Info.plist"),
            format!(
                r#"<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
  <key>CFBundleIdentifier</key><string>{bundle_id}</string>
  <key>CFBundleExecutable</key><string>{exe_name}</string>
</dict></plist>"#
            ),
        )
        .unwrap();
    }

    fn write_native_bin(path: &Path) {
        if let Some(p) = path.parent() {
            std::fs::create_dir_all(p).unwrap();
        }
        std::fs::write(path, [0xCF, 0xFA, 0xED, 0xFE, 0, 0, 0, 0]).unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o755)).unwrap();
        }
    }

    #[cfg(unix)]
    #[test]
    fn expands_electron_and_swift_helpers_while_filtering_sparkle_and_framework_noise() {
        let dir = tempfile::tempdir().unwrap();
        let app = dir.path().join("ChatGPT.app");
        write_plist(&app, "com.openai.chat", "ChatGPT");
        write_native_bin(&app.join("Contents/MacOS/ChatGPT"));
        // Crashpad noise in MacOS -> must be filtered out
        write_native_bin(&app.join("Contents/MacOS/chrome_crashpad_handler"));
        // Shebang helper script in MacOS -> must be skipped without failing the bundle
        let script = app.join("Contents/MacOS/env-wrapper");
        std::fs::write(&script, b"#!/bin/sh\nexit 0\n").unwrap();

        // Legitimate Electron-style helper app in Frameworks/*.app
        let helper_app = app.join("Contents/Frameworks/ChatGPT Helper (Renderer).app");
        write_plist(
            &helper_app,
            "com.openai.chat.helper.renderer",
            "ChatGPT Helper (Renderer)",
        );
        write_native_bin(&helper_app.join("Contents/MacOS/ChatGPT Helper (Renderer)"));

        // Sparkle.framework subtree -> must NEVER be traversed!
        let sparkle_updater =
            app.join("Contents/Frameworks/Sparkle.framework/Versions/B/Updater.app");
        write_plist(
            &sparkle_updater,
            "org.sparkle-project.Sparkle.Updater",
            "Updater",
        );
        write_native_bin(&sparkle_updater.join("Contents/MacOS/Updater"));

        // Unrelated third-partyUpdater.app placed directly in Frameworks -> rejected by blacklist & bundle ID
        let direct_updater = app.join("Contents/Frameworks/Autoupdate.app");
        write_plist(&direct_updater, "org.thirdparty.autoupdate", "Autoupdate");
        write_native_bin(&direct_updater.join("Contents/MacOS/Autoupdate"));

        // Swift XPC service with matching bundle-id prefix (even with different executable prefix!)
        let xpc = app.join("Contents/XPCServices/OpenAINetworkService.xpc");
        write_plist(&xpc, "com.openai.chat.network-xpc", "OpenAINetworkService");
        write_native_bin(&xpc.join("Contents/MacOS/OpenAINetworkService"));

        // LoginItem helper app
        let login = app.join("Contents/Library/LoginItems/ChatGPTLauncher.app");
        write_plist(&login, "com.openai.chat.launcher", "ChatGPTLauncher");
        write_native_bin(&login.join("Contents/MacOS/ChatGPTLauncher"));

        // Direct native helper in Contents/Helpers
        write_native_bin(&app.join("Contents/Helpers/codex-helper"));

        // Trailing slash input must also normalize cleanly
        let with_slash = PathBuf::from(format!("{}/", app.display()));
        let expanded = expand_app_bundle(&with_slash);

        assert!(!expanded.rejected_only_scripts);
        assert_eq!(expanded.bundle_path, app);
        assert_eq!(expanded.display_name, "ChatGPT");
        assert_eq!(expanded.main_exe_name, "ChatGPT");
        assert_eq!(
            expanded.app_processes,
            vec![
                ProcessEntry::name("ChatGPT"),
                ProcessEntry::name("codex-helper"),
                ProcessEntry::name("OpenAINetworkService"),
                ProcessEntry::name("ChatGPTLauncher"),
                ProcessEntry::name("ChatGPT Helper (Renderer)"),
            ]
        );
        assert_eq!(expanded.rule_processes.len(), 5);
        assert!(expanded
            .rule_processes
            .iter()
            .all(|e| e.kind == crate::model::types::ProcessKind::Path && !e.value.ends_with(".app")));
    }

    #[cfg(unix)]
    #[test]
    fn flags_bundle_whose_only_executable_is_a_shebang_script() {
        let dir = tempfile::tempdir().unwrap();
        let app = dir.path().join("ScriptOnly.app");
        write_plist(&app, "com.example.script", "ScriptOnly");
        std::fs::write(
            app.join("Contents/MacOS/ScriptOnly"),
            b"#!/usr/bin/env python3\nprint('hi')\n",
        )
        .unwrap();

        let expanded = expand_app_bundle(&app);
        assert!(expanded.rejected_only_scripts);
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn launch_propagates_non_zero_open_exit_and_non_executable_cli_errors() {
        let dir = tempfile::tempdir().unwrap();
        let missing_bundle = LaunchTarget::AppBundle(dir.path().join("NoSuchApp.app"));
        assert!(launch(&missing_bundle).is_err());

        let non_exec = dir.path().join("my-cli");
        std::fs::write(&non_exec, [0xCF, 0xFA, 0xED, 0xFE]).unwrap();
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&non_exec, std::fs::Permissions::from_mode(0o644)).unwrap();
        assert!(launch(&LaunchTarget::Exe(non_exec)).is_err());

        // Non-GUI / daemon / nonexistent PIDs must never report a `Regular` GUI NSRunningApplication.
        assert!(running_regular_gui_app_for_pid(0).is_none());
        assert!(running_regular_gui_app_for_pid(1).is_none());
        assert!(running_regular_gui_app_for_pid(i32::MAX as u32).is_none());
        assert!(running_regular_gui_app_for_bundle_id("com.routa.nonexistent.bundle.test").is_none());
    }
}

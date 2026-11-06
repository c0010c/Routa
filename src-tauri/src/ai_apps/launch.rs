//! Starting an AI app (or bringing its running window forward).

use std::path::{Path, PathBuf};

use super::catalog::{CatalogEntry, LaunchSpec};
use super::detect::{expand, Detected};
use super::service::exe_at;
use crate::model::AiAppConfig;

/// What to start: a plain exe or a packaged (UWP / MSIX) app.
#[derive(Clone, Debug, PartialEq)]
pub enum LaunchTarget {
    Exe(PathBuf),
    Aumid(String),
}

/// Where to start the app from. In order: the location the user picked (custom apps included),
/// the catalog's launch spec (an exe must exist; an AUMID only when its package was detected),
/// the detected install location, the running exe.
pub fn launch_target(entry: Option<&CatalogEntry>, cfg: Option<&AiAppConfig>, detected: &Detected) -> Option<LaunchTarget> {
    launch_target_with(entry, cfg, detected, &super::detect::system_env)
}

pub fn launch_target_with(
    entry: Option<&CatalogEntry>,
    cfg: Option<&AiAppConfig>,
    detected: &Detected,
    env: &dyn Fn(&str) -> Option<PathBuf>,
) -> Option<LaunchTarget> {
    let processes: &[String] = match (cfg, entry) {
        (Some(c), _) => &c.processes,
        (None, Some(e)) => &e.processes,
        _ => &[],
    };
    // Only an existing exe named like one of the app's processes: anything else would run unproxied.
    let proxied = |p: &Path| {
        p.file_name().is_some_and(|f| processes.iter().any(|n| n.eq_ignore_ascii_case(&f.to_string_lossy())))
    };
    let exe = |p: PathBuf| (p.is_file() && proxied(&p)).then_some(LaunchTarget::Exe(p));
    let at = |loc: &str| exe_at(loc, processes).and_then(exe);
    if let Some(t) = cfg.and_then(|c| c.location.as_deref()).and_then(at) {
        return Some(t);
    }
    match entry.and_then(|e| e.launch.as_ref()) {
        Some(LaunchSpec::Exe { exe: pattern }) => {
            if let Some(t) = expand(pattern, env).and_then(exe) {
                return Some(t);
            }
        }
        // The AUMID only when that very package is installed (not just a classic install),
        // whichever detect entry matched first.
        Some(LaunchSpec::Aumid { aumid }) => {
            if valid_aumid(aumid) && package_installed(aumid, env) {
                return Some(LaunchTarget::Aumid(aumid.clone()));
            }
        }
        None => {}
    }
    if let Some(t) = detected.location.as_deref().and_then(at) {
        return Some(t);
    }
    detected.running_exe.as_deref().map(PathBuf::from).and_then(exe)
}

/// `<name>_<publisher id>!<app id>`, i.e. `^[\w.-]+_[a-z0-9]+![\w.-]+$`.
fn valid_aumid(aumid: &str) -> bool {
    let word = |s: &str| !s.is_empty() && s.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '.' | '-'));
    let Some((family, app)) = aumid.split_once('!') else { return false };
    let Some((name, publisher)) = family.rsplit_once('_') else { return false };
    word(name)
        && word(app)
        && !publisher.is_empty()
        && publisher.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit())
}

/// Whether `%LOCALAPPDATA%\Packages\<package family>*` exists (the family is the AUMID's part
/// before `!`; matched as a case-insensitive prefix). `aumid` must be `valid_aumid`.
fn package_installed(aumid: &str, env: &dyn Fn(&str) -> Option<PathBuf>) -> bool {
    let Some((family, _)) = aumid.split_once('!') else { return false };
    expand(&format!(r"%LOCALAPPDATA%\Packages\{family}*"), env).is_some_and(|p| p.is_dir())
}

/// Starts the app without waiting for it.
pub fn start(spec: &LaunchTarget) -> Result<(), String> {
    let mut cmd = match spec {
        LaunchTarget::Exe(exe) => {
            let mut c = std::process::Command::new(exe);
            if let Some(dir) = exe.parent() {
                c.current_dir(dir);
            }
            #[cfg(windows)]
            {
                use std::os::windows::process::CommandExt;
                const DETACHED_PROCESS: u32 = 0x0000_0008;
                c.creation_flags(DETACHED_PROCESS);
            }
            c
        }
        LaunchTarget::Aumid(aumid) => {
            let mut c = std::process::Command::new("explorer.exe");
            c.arg(format!(r"shell:AppsFolder\{aumid}"));
            c
        }
    };
    cmd.spawn().map(|_| ()).map_err(|e| format!("无法启动应用: {e}"))
}

/// Brings the first visible top-level window of `pid` to the front. `false` if it has none.
#[cfg(windows)]
pub fn focus(pid: u32) -> bool {
    use windows_sys::Win32::Foundation::{HWND, LPARAM};
    use windows_sys::core::BOOL;
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        EnumWindows, GetWindow, GetWindowThreadProcessId, IsIconic, IsWindowVisible, SetForegroundWindow, ShowWindow,
        GW_OWNER, SW_RESTORE,
    };

    struct Search {
        pid: u32,
        found: HWND,
    }
    unsafe extern "system" fn visit(hwnd: HWND, lparam: LPARAM) -> BOOL {
        let s = unsafe { &mut *(lparam as *mut Search) };
        let mut owner = 0u32;
        unsafe { GetWindowThreadProcessId(hwnd, &mut owner) };
        // Owned windows are popups / tooltips, not the app's main window.
        if owner == s.pid && unsafe { IsWindowVisible(hwnd) } != 0 && unsafe { GetWindow(hwnd, GW_OWNER) }.is_null() {
            s.found = hwnd;
            return 0;
        }
        1
    }
    let mut s = Search { pid, found: std::ptr::null_mut() };
    unsafe { EnumWindows(Some(visit), &mut s as *mut Search as LPARAM) };
    if s.found.is_null() {
        return false;
    }
    unsafe {
        if IsIconic(s.found) != 0 {
            ShowWindow(s.found, SW_RESTORE);
        }
        SetForegroundWindow(s.found);
    }
    true
}

#[cfg(not(windows))]
pub fn focus(_pid: u32) -> bool {
    false
}

#[cfg(test)]
mod tests {
    use super::*;

    fn touch(p: &Path) -> PathBuf {
        std::fs::create_dir_all(p.parent().unwrap()).unwrap();
        std::fs::write(p, b"x").unwrap();
        p.to_path_buf()
    }

    fn entry(launch: Option<LaunchSpec>) -> CatalogEntry {
        CatalogEntry {
            id: "x".into(),
            name: "X".into(),
            description: String::new(),
            icon: None,
            processes: vec!["x.exe".into()],
            detect: vec![],
            launch,
            on_node_failure: Default::default(),
        }
    }

    #[test]
    fn launch_target_follows_source_priority() {
        let td = tempfile::tempdir().unwrap();
        let root = td.path();
        let manual = touch(&root.join("manual").join("x.exe"));
        let catalog = touch(&root.join("catalog").join("x.exe"));
        let unrelated = touch(&root.join("other").join("o.exe"));
        let detected_dir = root.join("detected");
        let detected = touch(&detected_dir.join("x.exe"));
        let running = touch(&root.join("running").join("x.exe"));
        let env = |v: &str| (v == "ROOT").then(|| root.to_path_buf());

        let e = entry(Some(LaunchSpec::Exe { exe: r"%ROOT%\catalog\x.exe".into() }));
        let cfg = AiAppConfig {
            id: "x".into(),
            processes: vec!["x.exe".into()],
            // A directory: joined with the first process.
            location: Some(root.join("manual").to_string_lossy().into_owned()),
            ..AiAppConfig::default()
        };
        let d = Detected {
            location: Some(detected_dir.to_string_lossy().into_owned()),
            running_exe: Some(running.to_string_lossy().into_owned()),
        };
        let pick = |e: Option<&CatalogEntry>, c: Option<&AiAppConfig>, d: &Detected| launch_target_with(e, c, d, &env);

        assert_eq!(pick(Some(&e), Some(&cfg), &d), Some(LaunchTarget::Exe(manual.clone())));
        // A manual location that is an exe file is used as is.
        let file_cfg = AiAppConfig { location: Some(manual.to_string_lossy().into_owned()), ..cfg.clone() };
        assert_eq!(pick(Some(&e), Some(&file_cfg), &d), Some(LaunchTarget::Exe(manual)));
        // A missing manual location falls through to the catalog.
        let gone = AiAppConfig { location: Some(r"Z:\missing".into()), ..cfg.clone() };
        assert_eq!(pick(Some(&e), Some(&gone), &d), Some(LaunchTarget::Exe(catalog)));
        // A catalog exe that does not exist falls through to the detected location.
        let e_missing = entry(Some(LaunchSpec::Exe { exe: r"%ROOT%\nope.exe".into() }));
        assert_eq!(pick(Some(&e_missing), None, &d), Some(LaunchTarget::Exe(detected)));
        // Then the running exe.
        let only_running = Detected { location: None, running_exe: d.running_exe.clone() };
        assert_eq!(pick(Some(&e_missing), None, &only_running), Some(LaunchTarget::Exe(running)));
        assert_eq!(pick(Some(&e_missing), None, &Detected::default()), None);
        // An exe that is not one of the app's processes is never started (it would not be proxied).
        let other = AiAppConfig { location: Some(unrelated.to_string_lossy().into_owned()), ..cfg.clone() };
        assert_eq!(pick(None, Some(&other), &Detected::default()), None);
        let stray = Detected { location: None, running_exe: Some(unrelated.to_string_lossy().into_owned()) };
        assert_eq!(pick(None, Some(&AiAppConfig { location: None, ..cfg.clone() }), &stray), None);
    }

    #[test]
    fn aumid_needs_its_own_package() {
        let td = tempfile::tempdir().unwrap();
        let local = td.path().join("local");
        let env = |v: &str| (v == "LOCALAPPDATA").then(|| local.clone());
        let packages = local.join("Packages");
        let pick = |e: &CatalogEntry, d: &Detected| launch_target_with(Some(e), None, d, &env);
        let at = |l: &Path| Detected { location: Some(l.to_string_lossy().into_owned()), running_exe: None };
        let with = |aumid: &str, processes: &[&str]| CatalogEntry {
            processes: processes.iter().map(|p| p.to_string()).collect(),
            ..entry(Some(LaunchSpec::Aumid { aumid: aumid.into() }))
        };

        // Both ChatGPT-Desktop and Codex packages: detection matches ChatGPT-Desktop first,
        // the Codex AUMID is still used because its own package exists (case-insensitively).
        let chatgpt = packages.join("OpenAI.ChatGPT-Desktop_2p2nqsd0c76g0");
        std::fs::create_dir_all(&chatgpt).unwrap();
        std::fs::create_dir_all(packages.join("openai.codex_2P2NQSD0C76G0")).unwrap();
        let openai = with("OpenAI.Codex_2p2nqsd0c76g0!App", &["ChatGPT.exe", "codex.exe"]);
        assert_eq!(pick(&openai, &at(&chatgpt)), Some(LaunchTarget::Aumid("OpenAI.Codex_2p2nqsd0c76g0!App".into())));

        // Only a classic Claude install (no package dir): its exe, not the AUMID.
        let classic_dir = local.join("AnthropicClaude");
        let classic = touch(&classic_dir.join("claude.exe"));
        let claude = with("Claude_pzs8sxrjxfjjc!Claude", &["claude.exe"]);
        assert_eq!(pick(&claude, &at(&classic_dir)), Some(LaunchTarget::Exe(classic.clone())));
        // Only running: the running exe.
        let running = Detected { location: None, running_exe: Some(classic.to_string_lossy().into_owned()) };
        assert_eq!(pick(&claude, &running), Some(LaunchTarget::Exe(classic)));
        assert_eq!(pick(&claude, &Detected::default()), None);

        // Package dir present but a malformed AUMID: never used.
        std::fs::create_dir_all(packages.join("Vendor.App_abc123")).unwrap();
        let bad = with("Vendor.App_abc123!App & calc", &["x.exe"]);
        assert_eq!(pick(&bad, &Detected::default()), None);
        assert!(package_installed("Vendor.App_abc123!App", &env));
        // A sibling package of the same vendor does not count.
        assert!(!package_installed("Vendor.Other_abc123!App", &env));
    }

    #[test]
    fn aumid_pattern() {
        for ok in ["OpenAI.Codex_2p2nqsd0c76g0!App", "Claude_pzs8sxrjxfjjc!Claude", "A-b.c_x_9z!a.b-c_d"] {
            assert!(valid_aumid(ok), "{ok}");
        }
        for bad in ["Pkg!App", "Pkg_ABC!App", "_abc!App", "Pkg_abc!", "Pkg_abc", "Pkg_abc!A!B", "Pkg_abc!A B", r"..\x_abc!A"] {
            assert!(!valid_aumid(bad), "{bad}");
        }
    }
}

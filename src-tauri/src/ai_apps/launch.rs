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
/// the catalog's launch spec (an exe must exist), the detected install location, the running exe.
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
    let at = |loc: &str| exe_at(loc, processes).map(LaunchTarget::Exe);
    if let Some(t) = cfg.and_then(|c| c.location.as_deref()).and_then(at) {
        return Some(t);
    }
    match entry.and_then(|e| e.launch.as_ref()) {
        Some(LaunchSpec::Exe { exe }) => {
            if let Some(p) = expand(exe, env).filter(|p| p.is_file()) {
                return Some(LaunchTarget::Exe(p));
            }
        }
        Some(LaunchSpec::Aumid { aumid }) => return Some(LaunchTarget::Aumid(aumid.clone())),
        None => {}
    }
    if let Some(t) = detected.location.as_deref().and_then(at) {
        return Some(t);
    }
    detected.running_exe.as_deref().filter(|p| Path::new(p).is_file()).map(|p| LaunchTarget::Exe(PathBuf::from(p)))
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
        let catalog = touch(&root.join("catalog").join("c.exe"));
        let detected_dir = root.join("detected");
        let detected = touch(&detected_dir.join("x.exe"));
        let running = touch(&root.join("running").join("r.exe"));
        let env = |v: &str| (v == "ROOT").then(|| root.to_path_buf());

        let e = entry(Some(LaunchSpec::Exe { exe: r"%ROOT%\catalog\c.exe".into() }));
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
        // An AUMID needs no file check and beats detection.
        let aumid = entry(Some(LaunchSpec::Aumid { aumid: "Pkg!App".into() }));
        assert_eq!(pick(Some(&aumid), None, &d), Some(LaunchTarget::Aumid("Pkg!App".into())));
    }
}

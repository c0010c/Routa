//! 启动 / 置前应用。经 explorer.exe 启动，使程序以普通用户权限运行（即使 Routa 以管理员运行）。

use serde::Serialize;

use super::detect::LaunchTarget;
use crate::error::{BackendError, ErrorCode};

#[derive(Serialize, Clone, Copy, Debug, PartialEq, specta::Type)]
pub enum LaunchOutcome {
    Launched,
    Focused,
}

/// 有可见窗口 → Focused；没有 → 需要启动。
pub(crate) fn decide_focus(found_window: bool) -> LaunchOutcome {
    if found_window {
        LaunchOutcome::Focused
    } else {
        LaunchOutcome::Launched
    }
}

/// 可置前的窗口：可见、无所有者、不是工具窗口（标了 WS_EX_APPWINDOW 的除外）、未被 DWM 隐藏（cloaked）。
/// 只剩托盘图标的应用因此找不到窗口，改为重新启动。
pub(crate) fn is_focus_target(visible: bool, owned: bool, ex_style: u32, cloaked: bool) -> bool {
    const WS_EX_TOOLWINDOW: u32 = 0x0000_0080;
    const WS_EX_APPWINDOW: u32 = 0x0004_0000;
    let tool = ex_style & WS_EX_TOOLWINDOW != 0 && ex_style & WS_EX_APPWINDOW == 0;
    visible && !owned && !tool && !cloaked
}

#[cfg(windows)]
pub fn launch(t: &LaunchTarget) -> Result<(), BackendError> {
    use std::os::windows::process::CommandExt;
    let arg = match t {
        LaunchTarget::Exe(p) => p.as_os_str().to_os_string(),
        LaunchTarget::Aumid(a) => format!("shell:AppsFolder\\{a}").into(),
        LaunchTarget::AppBundle(_) | LaunchTarget::Desktop { .. } => {
            return Err(ErrorCode::UnsupportedOnPlatform.into());
        }
    };
    std::process::Command::new("explorer.exe")
        .arg(arg)
        .creation_flags(0x0800_0000) // CREATE_NO_WINDOW
        .spawn()
        .map(|_| ())
        .map_err(|e| BackendError::detail(ErrorCode::AppLaunchFailed, e.to_string()))
}

#[cfg(unix)]
fn spawn_reaped(mut cmd: std::process::Command) -> std::io::Result<()> {
    let mut child = cmd.spawn()?;
    let _ = std::thread::Builder::new()
        .name("routa-app-reap".into())
        .spawn(move || {
            let _ = child.wait();
        });
    Ok(())
}

#[cfg(target_os = "macos")]
pub fn launch(t: &LaunchTarget) -> Result<(), BackendError> {
    let path = match t {
        LaunchTarget::AppBundle(p) | LaunchTarget::Exe(p) => p,
        _ => return Err(ErrorCode::UnsupportedOnPlatform.into()),
    };
    let mut cmd = std::process::Command::new("open");
    cmd.arg("-a").arg(path);
    spawn_reaped(cmd)
        .map_err(|e| BackendError::detail(ErrorCode::AppLaunchFailed, e.to_string()))
}

#[cfg(target_os = "linux")]
pub fn launch(t: &LaunchTarget) -> Result<(), BackendError> {
    use std::os::unix::process::CommandExt;
    use std::process::{Command, Stdio};

    if let LaunchTarget::Desktop { id, exec, .. } = t {
        let mut gtk = Command::new("gtk-launch");
        gtk.arg(id)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        if spawn_reaped(gtk).is_ok() {
            return Ok(());
        }
        let mut cmd = Command::new(exec);
        cmd.stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        unsafe {
            cmd.pre_exec(|| {
                libc::setsid();
                Ok(())
            });
        }
        return spawn_reaped(cmd)
            .map_err(|e| BackendError::detail(ErrorCode::AppLaunchFailed, e.to_string()));
    }
    let LaunchTarget::Exe(p) = t else {
        return Err(ErrorCode::UnsupportedOnPlatform.into());
    };
    let mut cmd = Command::new(p);
    cmd.stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    unsafe {
        cmd.pre_exec(|| {
            libc::setsid();
            Ok(())
        });
    }
    spawn_reaped(cmd)
        .map_err(|e| BackendError::detail(ErrorCode::AppLaunchFailed, e.to_string()))
}

#[cfg(not(any(windows, target_os = "macos", target_os = "linux")))]
pub fn launch(_t: &LaunchTarget) -> Result<(), BackendError> {
    Err(ErrorCode::UnsupportedOnPlatform.into())
}

/// 找到属于 pids 的顶层可见窗口并置前；找到返回 true。
#[cfg(windows)]
fn focus_window(pids: &std::collections::HashSet<u32>) -> bool {
    use windows_sys::Win32::Foundation::{HWND, LPARAM};
    use windows_sys::Win32::Graphics::Dwm::{DwmGetWindowAttribute, DWMWA_CLOAKED};
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        EnumWindows, GetWindow, GetWindowLongW, GetWindowThreadProcessId, IsIconic, IsWindowVisible,
        SetForegroundWindow, ShowWindow, GWL_EXSTYLE, GW_OWNER, SW_RESTORE,
    };

    struct Ctx<'a> {
        pids: &'a std::collections::HashSet<u32>,
        found: HWND,
    }

    unsafe extern "system" fn cb(hwnd: HWND, lparam: LPARAM) -> i32 {
        // SAFETY: lparam 是 focus_window 传入的 &mut Ctx，枚举期间有效。
        let ctx = unsafe { &mut *(lparam as *mut Ctx) };
        unsafe {
            let mut cloaked = 0u32;
            let cloaked = DwmGetWindowAttribute(
                hwnd,
                DWMWA_CLOAKED as _,
                &mut cloaked as *mut u32 as *mut core::ffi::c_void,
                std::mem::size_of::<u32>() as u32,
            ) == 0
                && cloaked != 0;
            let visible = IsWindowVisible(hwnd) != 0;
            let owned = !GetWindow(hwnd, GW_OWNER).is_null();
            if !is_focus_target(visible, owned, GetWindowLongW(hwnd, GWL_EXSTYLE) as u32, cloaked) {
                return 1;
            }
            let mut pid = 0u32;
            GetWindowThreadProcessId(hwnd, &mut pid);
            if ctx.pids.contains(&pid) {
                ctx.found = hwnd;
                return 0;
            }
        }
        1
    }

    let mut ctx = Ctx { pids, found: std::ptr::null_mut() };
    // SAFETY: ctx 在 EnumWindows 返回前一直存活。
    unsafe {
        EnumWindows(Some(cb), &mut ctx as *mut Ctx as LPARAM);
        if ctx.found.is_null() {
            return false;
        }
        if IsIconic(ctx.found) != 0 {
            ShowWindow(ctx.found, SW_RESTORE);
        }
        SetForegroundWindow(ctx.found);
    }
    true
}

#[cfg(windows)]
pub fn focus_or_launch(t: &LaunchTarget) -> Result<LaunchOutcome, BackendError> {
    let processes = crate::procroute::processes::process_identities();
    let pids: std::collections::HashSet<_> = t.matching_pids(&processes).collect();
    let outcome = decide_focus(!pids.is_empty() && focus_window(&pids));
    if outcome == LaunchOutcome::Launched {
        launch(t)?;
    }
    Ok(outcome)
}

#[cfg(target_os = "macos")]
pub fn focus_or_launch(t: &LaunchTarget) -> Result<LaunchOutcome, BackendError> {
    let processes = crate::procroute::processes::process_identities();
    let running = t.matching_pids(&processes).next().is_some();
    launch(t)?;
    Ok(decide_focus(running))
}

#[cfg(any(target_os = "linux", test))]
fn is_x11_focus_target(
    window_types: &[u32],
    states: &[u32],
    excluded_types: &[u32],
    skip_taskbar: u32,
) -> bool {
    if window_types.iter().any(|t| excluded_types.contains(t)) {
        return false;
    }
    if states.contains(&skip_taskbar) {
        return false;
    }
    true
}

#[cfg(any(target_os = "linux", test))]
fn find_sway_pid_in_tree(node: &serde_json::Value, pids: &std::collections::HashSet<u32>) -> Option<u32> {
    if let Some(pid) = node.get("pid").and_then(|v| v.as_u64()) {
        let pid = pid as u32;
        if pids.contains(&pid) {
            return Some(pid);
        }
    }
    for key in ["nodes", "floating_nodes"] {
        if let Some(children) = node.get(key).and_then(|v| v.as_array()) {
            for child in children {
                if let Some(found) = find_sway_pid_in_tree(child, pids) {
                    return Some(found);
                }
            }
        }
    }
    None
}

#[cfg(any(target_os = "linux", test))]
fn find_hyprland_target(clients: &serde_json::Value, pids: &std::collections::HashSet<u32>) -> Option<String> {
    let arr = clients.as_array()?;
    for item in arr {
        let pid = item.get("pid").and_then(|v| v.as_u64())? as u32;
        if pids.contains(&pid) {
            if let Some(addr) = item.get("address").and_then(|v| v.as_str()).filter(|s| !s.is_empty()) {
                return Some(format!("address:{addr}"));
            }
            return Some(format!("pid:{pid}"));
        }
    }
    None
}

#[cfg(any(target_os = "linux", test))]
fn find_niri_window_id(windows: &serde_json::Value, pids: &std::collections::HashSet<u32>) -> Option<u64> {
    let arr = windows.as_array()?;
    for item in arr {
        let Some(pid) = item.get("pid").and_then(|v| v.as_u64()) else {
            continue;
        };
        if pids.contains(&(pid as u32)) {
            if let Some(id) = item.get("id").and_then(|v| v.as_u64()) {
                return Some(id);
            }
        }
    }
    None
}

#[cfg(target_os = "linux")]
fn focus_x11_window(pids: &std::collections::HashSet<u32>, wm_class_hint: Option<&str>) -> bool {
    use x11rb::connection::Connection;
    use x11rb::protocol::xproto::{
        AtomEnum, ClientMessageEvent, ConfigureWindowAux, ConnectionExt, EventMask, StackMode,
        Window,
    };
    use x11rb::CURRENT_TIME;

    if std::env::var_os("DISPLAY").is_none() {
        return false;
    }
    let Ok((conn, screen_num)) = x11rb::connect(None) else {
        return false;
    };
    let root = conn.setup().roots[screen_num].root;

    let intern = |name: &[u8]| -> Option<u32> {
        conn.intern_atom(false, name).ok()?.reply().ok().map(|r| r.atom)
    };
    let Some(net_client_list) = intern(b"_NET_CLIENT_LIST") else { return false };
    let Some(net_wm_pid) = intern(b"_NET_WM_PID") else { return false };
    let Some(net_wm_window_type) = intern(b"_NET_WM_WINDOW_TYPE") else { return false };
    let Some(net_wm_state) = intern(b"_NET_WM_STATE") else { return false };
    let Some(net_wm_state_skip_taskbar) = intern(b"_NET_WM_STATE_SKIP_TASKBAR") else { return false };
    let Some(net_wm_desktop) = intern(b"_NET_WM_DESKTOP") else { return false };
    let Some(net_current_desktop) = intern(b"_NET_CURRENT_DESKTOP") else { return false };
    let Some(net_active_window) = intern(b"_NET_ACTIVE_WINDOW") else { return false };

    let excluded_types: Vec<u32> = [
        b"_NET_WM_WINDOW_TYPE_DESKTOP".as_slice(),
        b"_NET_WM_WINDOW_TYPE_DOCK",
        b"_NET_WM_WINDOW_TYPE_TOOLBAR",
        b"_NET_WM_WINDOW_TYPE_MENU",
        b"_NET_WM_WINDOW_TYPE_SPLASH",
        b"_NET_WM_WINDOW_TYPE_TOOLTIP",
        b"_NET_WM_WINDOW_TYPE_NOTIFICATION",
    ]
    .into_iter()
    .filter_map(intern)
    .collect();

    let Some(reply) = conn
        .get_property(false, root, net_client_list, AtomEnum::WINDOW, 0, u32::MAX)
        .ok()
        .and_then(|c| c.reply().ok())
    else {
        return false;
    };
    let Some(windows_iter) = reply.value32() else {
        return false;
    };
    let windows: Vec<Window> = windows_iter.collect();

    let is_target_window = |win: Window| -> bool {
        let types: Vec<u32> = conn
            .get_property(false, win, net_wm_window_type, AtomEnum::ATOM, 0, 16)
            .ok()
            .and_then(|c| c.reply().ok())
            .and_then(|r| r.value32().map(|it| it.collect()))
            .unwrap_or_default();
        let states: Vec<u32> = conn
            .get_property(false, win, net_wm_state, AtomEnum::ATOM, 0, 16)
            .ok()
            .and_then(|c| c.reply().ok())
            .and_then(|r| r.value32().map(|it| it.collect()))
            .unwrap_or_default();
        is_x11_focus_target(&types, &states, &excluded_types, net_wm_state_skip_taskbar)
    };

    let mut matched: Option<Window> = None;
    for &win in &windows {
        let pid = conn
            .get_property(false, win, net_wm_pid, AtomEnum::CARDINAL, 0, 1)
            .ok()
            .and_then(|c| c.reply().ok())
            .and_then(|r| r.value32().and_then(|mut it| it.next()));
        if pid.is_some_and(|p| pids.contains(&p)) && is_target_window(win) {
            matched = Some(win);
            break;
        }
    }

    if matched.is_none() {
        if let Some(hint) = wm_class_hint {
            for &win in &windows {
                let raw = conn
                    .get_property(false, win, AtomEnum::WM_CLASS, AtomEnum::STRING, 0, 64)
                    .ok()
                    .and_then(|c| c.reply().ok())
                    .map(|r| r.value)
                    .unwrap_or_default();
                let class_match = raw
                    .split(|&b| b == 0)
                    .filter(|s| !s.is_empty())
                    .any(|s| String::from_utf8_lossy(s).eq_ignore_ascii_case(hint));
                if class_match && is_target_window(win) {
                    matched = Some(win);
                    break;
                }
            }
        }
    }

    let Some(target_win) = matched else {
        return false;
    };

    let cur_desktop = conn
        .get_property(false, root, net_current_desktop, AtomEnum::CARDINAL, 0, 1)
        .ok()
        .and_then(|c| c.reply().ok())
        .and_then(|r| r.value32().and_then(|mut it| it.next()));
    let win_desktop = conn
        .get_property(false, target_win, net_wm_desktop, AtomEnum::CARDINAL, 0, 1)
        .ok()
        .and_then(|c| c.reply().ok())
        .and_then(|r| r.value32().and_then(|mut it| it.next()));

    let mask = EventMask::SUBSTRUCTURE_REDIRECT | EventMask::SUBSTRUCTURE_NOTIFY;
    if let (Some(cur), Some(wd)) = (cur_desktop, win_desktop) {
        if wd != 0xFFFF_FFFF && wd != cur {
            let ev = ClientMessageEvent::new(32, root, net_current_desktop, [wd, CURRENT_TIME, 0, 0, 0]);
            let _ = conn.send_event(false, root, mask, ev);
        }
    }

    let active_ev = ClientMessageEvent::new(32, target_win, net_active_window, [2, CURRENT_TIME, 0, 0, 0]);
    if conn.send_event(false, root, mask, active_ev).is_err() {
        return false;
    }
    let _ = conn.map_window(target_win);
    let _ = conn.configure_window(target_win, &ConfigureWindowAux::new().stack_mode(StackMode::ABOVE));
    conn.flush().is_ok()
}

#[cfg(target_os = "linux")]
fn focus_wayland_compositor(pids: &std::collections::HashSet<u32>) -> bool {
    use std::process::Command;

    if std::env::var_os("WAYLAND_DISPLAY").is_none() {
        return false;
    }

    if std::env::var_os("SWAYSOCK").is_some() {
        if let Ok(out) = Command::new("swaymsg").args(["-t", "get_tree"]).output() {
            if out.status.success() {
                if let Ok(tree) = serde_json::from_slice::<serde_json::Value>(&out.stdout) {
                    if let Some(pid) = find_sway_pid_in_tree(&tree, pids) {
                        let criteria = format!("[pid={pid}]");
                        if Command::new("swaymsg")
                            .args([criteria.as_str(), "focus"])
                            .status()
                            .is_ok_and(|s| s.success())
                        {
                            return true;
                        }
                    }
                }
            }
        }
    }

    if std::env::var_os("HYPRLAND_INSTANCE_SIGNATURE").is_some() {
        if let Ok(out) = Command::new("hyprctl").args(["clients", "-j"]).output() {
            if out.status.success() {
                if let Ok(clients) = serde_json::from_slice::<serde_json::Value>(&out.stdout) {
                    if let Some(selector) = find_hyprland_target(&clients, pids) {
                        if Command::new("hyprctl")
                            .args(["dispatch", "focuswindow", &selector])
                            .status()
                            .is_ok_and(|s| s.success())
                        {
                            return true;
                        }
                    }
                }
            }
        }
    }

    if std::env::var_os("NIRI_SOCKET").is_some() {
        if let Ok(out) = Command::new("niri").args(["msg", "--json", "windows"]).output() {
            if out.status.success() {
                if let Ok(windows) = serde_json::from_slice::<serde_json::Value>(&out.stdout) {
                    if let Some(id) = find_niri_window_id(&windows, pids) {
                        let id_str = id.to_string();
                        if Command::new("niri")
                            .args(["msg", "action", "focus-window", "--id", &id_str])
                            .status()
                            .is_ok_and(|s| s.success())
                        {
                            return true;
                        }
                    }
                }
            }
        }
    }

    false
}

#[cfg(target_os = "linux")]
fn dbus_activate_desktop(desktop_id: &str) -> bool {
    if !desktop_id.contains('.') {
        return false;
    }
    let obj_path = format!("/{}", desktop_id.replace('.', "/").replace('-', "_"));
    let Ok(handle) = tokio::runtime::Handle::try_current() else {
        return false;
    };
    let dest = desktop_id.to_string();
    let token = std::env::var("XDG_ACTIVATION_TOKEN").ok().filter(|s| !s.is_empty());
    handle.block_on(async move {
        let Ok(conn) = zbus::Connection::session().await else {
            return false;
        };
        let mut platform_data: std::collections::HashMap<&str, zbus::zvariant::Value<'_>> =
            std::collections::HashMap::new();
        if let Some(ref tok) = token {
            platform_data.insert("activation-token", zbus::zvariant::Value::from(tok.as_str()));
            platform_data.insert("desktop-startup-id", zbus::zvariant::Value::from(tok.as_str()));
        }
        let call = tokio::time::timeout(
            std::time::Duration::from_secs(2),
            conn.call_method(
                Some(dest.as_str()),
                obj_path.as_str(),
                Some("org.freedesktop.Application"),
                "Activate",
                &(platform_data,),
            ),
        )
        .await;
        matches!(call, Ok(Ok(_)))
    })
}

#[cfg(target_os = "linux")]
fn activate_desktop_entry(info: &super::detect::DesktopEntryInfo) -> bool {
    use std::process::{Command, Stdio};

    if info.dbus_activatable && dbus_activate_desktop(&info.id) {
        return true;
    }
    let mut gtk = Command::new("gtk-launch");
    gtk.arg(&info.id)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    if let Ok(tok) = std::env::var("XDG_ACTIVATION_TOKEN") {
        if !tok.is_empty() {
            gtk.env("XDG_ACTIVATION_TOKEN", &tok);
            gtk.env("DESKTOP_STARTUP_ID", &tok);
        }
    }
    spawn_reaped(gtk).is_ok()
}

#[cfg(target_os = "linux")]
pub fn focus_or_launch(t: &LaunchTarget) -> Result<LaunchOutcome, BackendError> {
    let processes = crate::procroute::processes::process_identities();
    let pids: std::collections::HashSet<u32> = t.matching_pids(&processes).collect();
    if !pids.is_empty() {
        let desktop_info = match t {
            LaunchTarget::Desktop { id, .. } => super::detect::find_desktop_by_id(id),
            LaunchTarget::Exe(p) => super::detect::find_desktop_for_exe(p),
            _ => None,
        };
        let wm_class = desktop_info
            .as_ref()
            .and_then(|d| d.startup_wm_class.as_deref());

        if focus_x11_window(&pids, wm_class) {
            return Ok(LaunchOutcome::Focused);
        }
        if focus_wayland_compositor(&pids) {
            return Ok(LaunchOutcome::Focused);
        }
        if let Some(ref info) = desktop_info {
            if activate_desktop_entry(info) {
                return Ok(LaunchOutcome::Focused);
            }
        }
    }
    launch(t)?;
    Ok(LaunchOutcome::Launched)
}

#[cfg(not(any(windows, target_os = "macos", target_os = "linux")))]
pub fn focus_or_launch(_t: &LaunchTarget) -> Result<LaunchOutcome, BackendError> {
    Err(ErrorCode::UnsupportedOnPlatform.into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn focus_falls_back_to_launch() {
        assert_eq!(decide_focus(false), LaunchOutcome::Launched);
        assert_eq!(decide_focus(true), LaunchOutcome::Focused);
    }

    #[test]
    fn tool_and_cloaked_windows_are_not_focus_targets() {
        const TOOL: u32 = 0x80;
        const APP: u32 = 0x4_0000;
        assert!(is_focus_target(true, false, 0, false));
        assert!(!is_focus_target(false, false, 0, false));
        assert!(!is_focus_target(true, true, 0, false));
        assert!(!is_focus_target(true, false, TOOL, false));
        assert!(is_focus_target(true, false, TOOL | APP, false));
        assert!(!is_focus_target(true, false, 0, true));
    }

    #[test]
    fn x11_and_wayland_ipc_window_matchers_work() {
        let excluded = [10u32, 11];
        assert!(is_x11_focus_target(&[1], &[], &excluded, 99));
        assert!(!is_x11_focus_target(&[10], &[], &excluded, 99));
        assert!(!is_x11_focus_target(&[1], &[99], &excluded, 99));

        let pids: std::collections::HashSet<u32> = [4242].into_iter().collect();
        let sway_tree = serde_json::json!({
            "nodes": [
                { "pid": 100, "nodes": [] },
                { "floating_nodes": [{ "pid": 4242 }] }
            ]
        });
        assert_eq!(find_sway_pid_in_tree(&sway_tree, &pids), Some(4242));

        let hypr = serde_json::json!([
            { "pid": 100, "address": "0x1" },
            { "pid": 4242, "address": "0xabc" }
        ]);
        assert_eq!(find_hyprland_target(&hypr, &pids).as_deref(), Some("address:0xabc"));

        let niri = serde_json::json!([
            { "id": 7, "pid": 4242 }
        ]);
        assert_eq!(find_niri_window_id(&niri, &pids), Some(7));
    }
}

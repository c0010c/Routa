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
    };
    std::process::Command::new("explorer.exe")
        .arg(arg)
        .creation_flags(0x0800_0000) // CREATE_NO_WINDOW
        .spawn()
        .map(|_| ())
        .map_err(|e| BackendError::detail(ErrorCode::AppLaunchFailed, e.to_string()))
}

#[cfg(not(windows))]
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

#[cfg(not(windows))]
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
}

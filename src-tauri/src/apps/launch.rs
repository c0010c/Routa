//! 启动 / 置前应用（具体系统调用按平台收敛于 `apps::platform::{windows, macos, linux}`）。

use serde::Serialize;

use super::detect::LaunchTarget;
use crate::error::BackendError;

#[derive(Serialize, Clone, Copy, Debug, PartialEq, specta::Type)]
pub enum LaunchOutcome {
    Launched,
    Focused,
}

/// 有可见窗口 → Focused；没有 → 需要启动。
#[cfg(any(windows, target_os = "macos", test))]
pub(crate) fn decide_focus(found_window: bool) -> LaunchOutcome {
    if found_window {
        LaunchOutcome::Focused
    } else {
        LaunchOutcome::Launched
    }
}

pub fn launch(t: &LaunchTarget) -> Result<(), BackendError> {
    #[cfg(windows)]
    {
        return super::platform::windows::launch(t);
    }
    #[cfg(target_os = "macos")]
    {
        return super::platform::macos::launch(t);
    }
    #[cfg(target_os = "linux")]
    {
        return super::platform::linux::launch(t);
    }
    #[cfg(not(any(windows, target_os = "macos", target_os = "linux")))]
    {
        let _ = t;
        Err(crate::error::ErrorCode::UnsupportedOnPlatform.into())
    }
}

pub fn focus_or_launch(t: &LaunchTarget) -> Result<LaunchOutcome, BackendError> {
    #[cfg(windows)]
    {
        return super::platform::windows::focus_or_launch(t);
    }
    #[cfg(target_os = "macos")]
    {
        return super::platform::macos::focus_or_launch(t);
    }
    #[cfg(target_os = "linux")]
    {
        return super::platform::linux::focus_or_launch(t);
    }
    #[cfg(not(any(windows, target_os = "macos", target_os = "linux")))]
    {
        let _ = t;
        Err(crate::error::ErrorCode::UnsupportedOnPlatform.into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::apps::platform::linux::{
        find_hyprland_target, find_niri_window_id, find_sway_pid_in_tree, is_x11_focus_target,
    };
    use crate::apps::platform::windows::is_focus_target;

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
        assert_eq!(
            find_hyprland_target(&hypr, &pids).as_deref(),
            Some("address:0xabc")
        );

        let niri = serde_json::json!([{ "id": 7, "pid": 4242 }]);
        assert_eq!(find_niri_window_id(&niri, &pids), Some(7));
    }
}

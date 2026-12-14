//! 正在运行的进程（新建规则时从中挑选 exe）。

#[cfg(any(windows, target_os = "linux", target_os = "macos"))]
use std::collections::HashSet;
#[cfg(any(windows, target_os = "linux", target_os = "macos"))]
use std::path::Path;

use serde::Serialize;

#[derive(Serialize, Clone, Debug, PartialEq, specta::Type)]
pub struct RunningProcess {
    pub pid: u32,
    /// exe 文件名。
    pub name: String,
    pub exe_path: String,
}

/// 保留每个 PID，以便从同一程序的多个进程中找到实际持有窗口的那个。
pub(crate) struct ProcessIdentity {
    pub pid: u32,
    pub exe_path: Option<String>,
    pub aumid: Option<String>,
}

/// 每个 exe 路径一项（不区分大小写，取先遇到的进程），按名称排序。打不开的进程（权限不够、已退出）跳过。
#[cfg(windows)]
pub fn running_processes() -> Vec<RunningProcess> {
    let mut seen = HashSet::new();
    let mut out: Vec<RunningProcess> = win::query_processes(|pid, handle| Some((pid, win::image_path(handle)?)))
        .into_iter()
        .filter(|(_, path)| seen.insert(path.to_lowercase()))
        .map(|(pid, exe_path)| RunningProcess {
            pid,
            name: Path::new(&exe_path).file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default(),
            exe_path,
        })
        .collect();
    out.sort_by_key(|p| (p.name.to_lowercase(), p.exe_path.to_lowercase()));
    out
}

#[cfg(target_os = "linux")]
pub fn running_processes() -> Vec<RunningProcess> {
    let mut seen = HashSet::new();
    let mut out: Vec<RunningProcess> = process_identities()
        .into_iter()
        .filter_map(|p| Some((p.pid, p.exe_path?)))
        .filter(|(_, path)| seen.insert(path.clone()))
        .map(|(pid, exe_path)| RunningProcess {
            pid,
            name: Path::new(&exe_path)
                .file_name()
                .map(|n| n.to_string_lossy().into_owned())
                .unwrap_or_default(),
            exe_path,
        })
        .collect();
    out.sort_by_key(|p| (p.name.to_lowercase(), p.exe_path.clone()));
    out
}

#[cfg(target_os = "macos")]
pub fn running_processes() -> Vec<RunningProcess> {
    let mut seen = HashSet::new();
    let mut out: Vec<RunningProcess> = process_identities()
        .into_iter()
        .filter_map(|p| Some((p.pid, p.exe_path?)))
        .filter(|(_, path)| seen.insert(path.to_lowercase()))
        .map(|(pid, exe_path)| RunningProcess {
            pid,
            name: Path::new(&exe_path)
                .file_name()
                .map(|n| n.to_string_lossy().into_owned())
                .unwrap_or_default(),
            exe_path,
        })
        .collect();
    out.sort_by_key(|p| (p.name.to_lowercase(), p.exe_path.to_lowercase()));
    out
}

#[cfg(not(any(windows, target_os = "linux", target_os = "macos")))]
pub fn running_processes() -> Vec<RunningProcess> {
    Vec::new()
}

#[cfg(windows)]
pub(crate) fn process_identities() -> Vec<ProcessIdentity> {
    win::query_processes(|pid, handle| Some(ProcessIdentity {
        pid,
        exe_path: win::image_path(handle),
        aumid: win::application_id(handle),
    }))
}

#[cfg(target_os = "linux")]
pub(crate) fn process_identities() -> Vec<ProcessIdentity> {
    let Ok(entries) = std::fs::read_dir("/proc") else {
        return Vec::new();
    };
    entries
        .flatten()
        .filter_map(|entry| {
            let pid: u32 = entry.file_name().to_str()?.parse().ok()?;
            let exe = std::fs::read_link(entry.path().join("exe")).ok()?;
            let raw = exe.to_string_lossy();
            let cleaned = raw.strip_suffix(" (deleted)").unwrap_or(&raw).to_string();
            if cleaned.is_empty() {
                return None;
            }
            Some(ProcessIdentity {
                pid,
                exe_path: Some(cleaned),
                aumid: None,
            })
        })
        .collect()
}

#[cfg(target_os = "macos")]
pub(crate) fn process_identities() -> Vec<ProcessIdentity> {
    use libproc::libproc::proc_pid::pidpath;
    use libproc::processes::{pids_by_type, ProcFilter};

    let Ok(pids) = pids_by_type(ProcFilter::All) else {
        return Vec::new();
    };
    pids.into_iter()
        .filter(|&pid| pid > 0)
        .filter_map(|pid| {
            let path = pidpath(pid as i32).ok()?;
            if path.is_empty() {
                return None;
            }
            Some(ProcessIdentity {
                pid,
                exe_path: Some(path),
                aumid: None,
            })
        })
        .collect()
}

#[cfg(not(any(windows, target_os = "linux", target_os = "macos")))]
pub(crate) fn process_identities() -> Vec<ProcessIdentity> {
    Vec::new()
}

#[cfg(windows)]
mod win {
    use windows_sys::Win32::Foundation::{CloseHandle, HANDLE, INVALID_HANDLE_VALUE};
    use windows_sys::Win32::Storage::Packaging::Appx::{
        GetApplicationUserModelId, APPLICATION_USER_MODEL_ID_MAX_LENGTH,
    };
    use windows_sys::Win32::System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W, TH32CS_SNAPPROCESS,
    };
    use windows_sys::Win32::System::Threading::{
        OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION,
    };

    pub(super) fn query_processes<T>(mut query: impl FnMut(u32, HANDLE) -> Option<T>) -> Vec<T> {
        process_ids().into_iter().filter_map(|pid| {
            // SAFETY: 句柄在查询期间有效，查询完成后关闭。
            unsafe {
                let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
                if handle.is_null() {
                    return None;
                }
                let result = query(pid, handle);
                CloseHandle(handle);
                result
            }
        }).collect()
    }

    pub(super) fn application_id(handle: HANDLE) -> Option<String> {
        let mut buf = [0u16; APPLICATION_USER_MODEL_ID_MAX_LENGTH as usize + 1];
        let mut len = buf.len() as u32;
        // SAFETY: len 是缓冲区容量。成功时返回的长度含末尾的 NUL。
        let status = unsafe { GetApplicationUserModelId(handle, &mut len, buf.as_mut_ptr()) };
        (status == 0 && len > 1).then(|| String::from_utf16_lossy(&buf[..len as usize - 1]))
    }

    fn process_ids() -> Vec<u32> {
        let mut pids = Vec::new();
        // SAFETY: 快照句柄在本函数内关闭；entry.dwSize 如实设置。
        unsafe {
            let snap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
            if snap == INVALID_HANDLE_VALUE {
                return pids;
            }
            let mut entry: PROCESSENTRY32W = std::mem::zeroed();
            entry.dwSize = std::mem::size_of::<PROCESSENTRY32W>() as u32;
            let mut ok = Process32FirstW(snap, &mut entry);
            while ok != 0 {
                pids.push(entry.th32ProcessID);
                ok = Process32NextW(snap, &mut entry);
            }
            CloseHandle(snap);
        }
        pids
    }

    /// 进程 exe 的完整路径；打不开或查不到时为 None。
    pub(super) fn image_path(handle: HANDLE) -> Option<String> {
        let mut buf = [0u16; 32768];
        let mut len = buf.len() as u32;
        // SAFETY: handle 来自 query_processes，len 是缓冲区容量。
        let ok = unsafe { QueryFullProcessImageNameW(handle, PROCESS_NAME_WIN32, buf.as_mut_ptr(), &mut len) };
        (ok != 0).then(|| String::from_utf16_lossy(&buf[..len as usize]))
    }
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;

    #[test]
    fn lists_this_process_once() {
        let me = std::env::current_exe().unwrap().to_string_lossy().to_lowercase();
        let list = running_processes();
        assert_eq!(list.iter().filter(|p| p.exe_path.to_lowercase() == me).count(), 1);
        assert!(list.iter().all(|p| !p.name.is_empty() && p.exe_path.ends_with(&p.name)));
    }
}

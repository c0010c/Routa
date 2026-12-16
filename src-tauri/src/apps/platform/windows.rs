//! Windows app detection (MSIX Store + `.exe`), PowerShell picker, Explorer launch, HWND focus, and Shell icon extraction.

#[cfg(windows)]
use std::path::PathBuf;

#[cfg(windows)]
use crate::apps::detect::LaunchTarget;
#[cfg(windows)]
use crate::apps::launch::{decide_focus, LaunchOutcome};
#[cfg(windows)]
use crate::error::{BackendError, ErrorCode};

///的可置前窗口判定：可见、无所有者、非工具窗口（标了 `WS_EX_APPWINDOW` 的除外）、未被 DWM 隐藏（cloaked）。
pub(crate) fn is_focus_target(visible: bool, owned: bool, ex_style: u32, cloaked: bool) -> bool {
    const WS_EX_TOOLWINDOW: u32 = 0x0000_0080;
    const WS_EX_APPWINDOW: u32 = 0x0004_0000;
    let tool = ex_style & WS_EX_TOOLWINDOW != 0 && ex_style & WS_EX_APPWINDOW == 0;
    visible && !owned && !tool && !cloaked
}

/// Shell 给出的 32 位位图是否为预乘 alpha：预乘时每个颜色分量都不超过 alpha。
pub(crate) fn premultiplied(bgra: &[u8]) -> bool {
    bgra.chunks_exact(4).all(|p| p[0] <= p[3] && p[1] <= p[3] && p[2] <= p[3])
}

/// BGRA（可能预乘、可能整张无 alpha）→ 直通 alpha 的 RGBA。
pub(crate) fn to_rgba(mut px: Vec<u8>) -> Vec<u8> {
    let no_alpha = px.chunks_exact(4).all(|p| p[3] == 0);
    let unpremultiply = !no_alpha && premultiplied(&px);
    for p in px.chunks_exact_mut(4) {
        p.swap(0, 2);
        if no_alpha {
            p[3] = 255;
        } else if unpremultiply && p[3] > 0 && p[3] < 255 {
            let a = u32::from(p[3]);
            for c in &mut p[..3] {
                *c = ((u32::from(*c) * 255 + a / 2) / a).min(255) as u8;
            }
        }
    }
    px
}

#[cfg(windows)]
pub fn has_store_package(family: &str) -> bool {
    use windows::core::HSTRING;
    use windows::Management::Deployment::PackageManager;
    let Ok(pm) = PackageManager::new() else {
        return false;
    };
    pm.FindPackagesByUserSecurityIdPackageFamilyName(&HSTRING::new(), &HSTRING::from(family))
        .ok()
        .and_then(|it| it.First().ok())
        .is_some_and(|it| it.HasCurrent().unwrap_or(false))
}

#[cfg(windows)]
pub fn pick_executable_dialog(
    dialog_title: &str,
    exe_filter: &str,
) -> Result<Option<PathBuf>, BackendError> {
    let esc = |s: &str| s.replace('\'', "''");
    let title = esc(dialog_title);
    let filter = esc(exe_filter);
    let ps = format!(
        "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8\n\
Add-Type -AssemblyName System.Windows.Forms\n\
$d = New-Object System.Windows.Forms.OpenFileDialog\n\
$d.Filter = '{filter}'\n\
$d.Title = '{title}'\n\
if ($d.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) {{\n\
    Write-Output $d.FileName\n\
}}\n"
    );
    let output = std::process::Command::new("powershell")
        .args(["-NoProfile", "-STA", "-Command", &ps])
        .output()
        .map_err(|e| BackendError::detail(ErrorCode::OpenFilePickerFailed, e.to_string()))?;
    let path = String::from_utf8_lossy(&output.stdout).trim().to_string();
    Ok((!path.is_empty()).then(|| PathBuf::from(path)))
}

#[cfg(windows)]
pub fn launch(t: &LaunchTarget) -> Result<(), BackendError> {
    use std::os::windows::process::CommandExt;
    let arg = match t {
        LaunchTarget::Exe(p) => p.as_os_str().to_os_string(),
        LaunchTarget::Aumid(a) => format!("shell:AppsFolder\\{a}").into(),
        _ => return Err(ErrorCode::UnsupportedOnPlatform.into()),
    };
    std::process::Command::new("explorer.exe")
        .arg(arg)
        .creation_flags(0x0800_0000) // CREATE_NO_WINDOW
        .spawn()
        .map(|_| ())
        .map_err(|e| BackendError::detail(ErrorCode::AppLaunchFailed, e.to_string()))
}

#[cfg(windows)]
fn focus_window(pids: &std::collections::HashSet<u32>) -> bool {
    use windows_sys::Win32::Foundation::{HWND, LPARAM};
    use windows_sys::Win32::Graphics::Dwm::{DwmGetWindowAttribute, DWMWA_CLOAKED};
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        EnumWindows, GetWindow, GetWindowLongW, GetWindowThreadProcessId, IsIconic,
        IsWindowVisible, SetForegroundWindow, ShowWindow, GWL_EXSTYLE, GW_OWNER, SW_RESTORE,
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
            if !is_focus_target(
                visible,
                owned,
                GetWindowLongW(hwnd, GWL_EXSTYLE) as u32,
                cloaked,
            ) {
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

    let mut ctx = Ctx {
        pids,
        found: std::ptr::null_mut(),
    };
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

#[cfg(windows)]
pub fn extract_icon_data_uri(key: &str, icon_px: i32) -> Option<String> {
    use base64::Engine;
    extract(key, icon_px).map(|png| {
        format!(
            "data:image/png;base64,{}",
            base64::engine::general_purpose::STANDARD.encode(png)
        )
    })
}

#[cfg(windows)]
fn extract(parsing_name: &str, icon_px: i32) -> Option<Vec<u8>> {
    use windows::core::HSTRING;
    use windows::Win32::Foundation::SIZE;
    use windows::Win32::Graphics::Gdi::{
        DeleteObject, GetDC, GetDIBits, GetObjectW, ReleaseDC, BITMAP, BITMAPINFO,
        BITMAPINFOHEADER, BI_RGB, DIB_RGB_COLORS,
    };
    use windows::Win32::System::Com::{
        CoInitializeEx, CoUninitialize, IBindCtx, COINIT_APARTMENTTHREADED,
    };
    use windows::Win32::UI::Shell::{
        IShellItemImageFactory, SHCreateItemFromParsingName, SIIGBF_ICONONLY,
    };

    unsafe {
        // 线程已是 MTA 时返回 RPC_E_CHANGED_MODE：照样能取图，只是不能配对反初始化。
        let com = CoInitializeEx(None, COINIT_APARTMENTTHREADED).is_ok();
        let result = (|| {
            let factory: IShellItemImageFactory =
                SHCreateItemFromParsingName(&HSTRING::from(parsing_name), None::<&IBindCtx>)
                    .ok()?;
            let bmp = factory
                .GetImage(
                    SIZE {
                        cx: icon_px,
                        cy: icon_px,
                    },
                    SIIGBF_ICONONLY,
                )
                .ok()?;
            let mut info = BITMAP::default();
            let got = GetObjectW(
                bmp.into(),
                std::mem::size_of::<BITMAP>() as i32,
                Some(&mut info as *mut _ as *mut _),
            );
            let (w, h) = (info.bmWidth, info.bmHeight.abs());
            let px = (got > 0 && w > 0 && h > 0).then(|| {
                let mut bi = BITMAPINFO {
                    bmiHeader: BITMAPINFOHEADER {
                        biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                        biWidth: w,
                        biHeight: -h, // 自上而下
                        biPlanes: 1,
                        biBitCount: 32,
                        biCompression: BI_RGB.0,
                        ..Default::default()
                    },
                    ..Default::default()
                };
                let mut buf = vec![0u8; (w * h * 4) as usize];
                let dc = GetDC(None);
                let lines = GetDIBits(
                    dc,
                    bmp,
                    0,
                    h as u32,
                    Some(buf.as_mut_ptr().cast()),
                    &mut bi,
                    DIB_RGB_COLORS,
                );
                ReleaseDC(None, dc);
                (lines == h).then_some(buf)
            });
            let _ = DeleteObject(bmp.into());
            crate::apps::icon::encode_png(w as u32, h as u32, &to_rgba(px.flatten()?))
        })();
        if com {
            CoUninitialize();
        }
        result
    }
}

//! 以管理员身份运行一次性的组件命令（`routa-procsvc.exe --install / --uninstall / --cleanup`），
//! 经 UAC 提权，等待其退出码。

use std::ffi::OsString;
use std::io;
use std::iter::repeat_n;
use std::os::windows::ffi::{OsStrExt, OsStringExt};
use std::path::{Path, PathBuf};

use windows_sys::Win32::Foundation::{CloseHandle, LocalFree, ERROR_CANCELLED, HANDLE};
use windows_sys::Win32::Security::Authorization::ConvertSidToStringSidW;
use windows_sys::Win32::Security::{GetTokenInformation, TokenUser, TOKEN_QUERY, TOKEN_USER};
use windows_sys::Win32::System::Threading::{
    GetCurrentProcess, GetExitCodeProcess, OpenProcessToken, WaitForSingleObject, INFINITE,
};
use windows_sys::core::PWSTR;
use windows_sys::Win32::System::Com::CoTaskMemFree;
use windows_sys::Win32::UI::Shell::{
    FOLDERID_ProgramFiles, SHGetKnownFolderPath, ShellExecuteExW, KF_FLAG_DEFAULT, SEE_MASK_NOASYNC,
    SEE_MASK_NOCLOSEPROCESS, SHELLEXECUTEINFOW,
};
use windows_sys::Win32::UI::WindowsAndMessaging::SW_HIDE;

use crate::error::{BackendError, ErrorCode};

const HELPER: &str = "routa-procsvc.exe";
/// 组件安装目录（相对 Program Files），与 routa-procsvc 的 `install_dir` 一致。
const INSTALLED_DIR: &str = r"Routa\ProcessRouting";

pub enum ElevatedCmd {
    Install,
    Uninstall,
    Cleanup,
}

/// 经 UAC 以管理员身份运行组件命令并等它结束。用户取消 UAC 时为 `Err(ErrorCode::UserCancelled)`。
pub async fn run_elevated(cmd: ElevatedCmd) -> Result<(), BackendError> {
    let exe_dir = std::env::current_exe().ok().and_then(|e| e.parent().map(Path::to_path_buf));
    let manifest = dev_manifest_dir();
    let helper = locate_helper(exe_dir.as_deref(), manifest)?;
    let args: Vec<String> = match cmd {
        ElevatedCmd::Install => {
            let source = locate_source(exe_dir.as_deref(), manifest)?;
            vec![
                "--install".into(),
                "--owner-sid".into(),
                current_user_sid()?,
                "--source".into(),
                source.to_string_lossy().into_owned(),
            ]
        }
        ElevatedCmd::Uninstall => vec!["--uninstall".into()],
        ElevatedCmd::Cleanup => vec!["--cleanup".into()],
    };
    // 提权后的进程没有可读的 stderr：让它把失败原因写进这个（尚不存在的）临时文件。
    let error_file = fresh_error_file();
    let params = command_line(&with_error_file(args, &error_file));
    let code = tokio::task::spawn_blocking(move || run_as_admin(&helper, &params))
        .await
        .map_err(|e| BackendError::detail(ErrorCode::ServiceElevateFailed, e.to_string()))?;
    let detail = take_error_detail(&error_file);
    exit_status(code?, detail.as_deref())
}

/// 临时目录里一个随机命名、尚不存在的文件路径（组件只会新建、不会覆盖）。
fn fresh_error_file() -> PathBuf {
    let mut buf = [0u8; 12];
    if getrandom::fill(&mut buf).is_err() {
        // 取不到随机数只影响文件名的唯一性；最坏是组件写不了错误文件、丢掉详情
        buf[..4].copy_from_slice(&std::process::id().to_le_bytes());
    }
    let name: String = buf.iter().map(|b| format!("{b:02x}")).collect();
    std::env::temp_dir().join(format!("routa-procsvc-error-{name}.txt"))
}

fn with_error_file(mut args: Vec<String>, error_file: &Path) -> Vec<String> {
    args.push("--error-file".into());
    args.push(error_file.to_string_lossy().into_owned());
    args
}

/// 读出组件写下的失败原因并删除文件；没有文件或内容为空时为 None。
fn take_error_detail(path: &Path) -> Option<String> {
    let text = std::fs::read_to_string(path).ok();
    let _ = std::fs::remove_file(path);
    text.map(|t| t.trim().to_string()).filter(|t| !t.is_empty())
}

/// 进程规则不能指向的组件 exe（spec 4）：Routa 旁边的 `routa-procsvc.exe`（debug 构建另含源码树里
/// 实际会用到的那个）以及安装后的副本 `<Program Files>\Routa\ProcessRouting\routa-procsvc.exe`。
pub fn component_exes() -> Vec<PathBuf> {
    let exe_dir = std::env::current_exe().ok().and_then(|e| e.parent().map(Path::to_path_buf));
    let program_files = program_files();
    if program_files.is_none() {
        eprintln!("procroute: cannot resolve Program Files for process rule checks");
    }
    component_exes_in(exe_dir.as_deref(), dev_manifest_dir(), program_files.as_deref())
}

fn component_exes_in(exe_dir: Option<&Path>, manifest: Option<&Path>, program_files: Option<&Path>) -> Vec<PathBuf> {
    let mut out: Vec<PathBuf> = exe_dir.map(|d| d.join(HELPER)).into_iter().collect();
    if let Ok(p) = locate_helper(exe_dir, manifest) {
        if !out.contains(&p) {
            out.push(p);
        }
    }
    if let Some(dir) = program_files.map(|p| p.join(INSTALLED_DIR)) {
        out.push(dir.join(HELPER));
        out.push(dir.join("mihomo.exe"));
    }
    out
}

/// `FOLDERID_ProgramFiles`（与服务取安装目录的方式相同）。
fn program_files() -> Option<PathBuf> {
    let mut p: PWSTR = std::ptr::null_mut();
    // SAFETY: 成功与否 p 都要用 CoTaskMemFree 释放（失败时为 null，释放 null 无害）；
    // 成功时 p 是以 NUL 结尾的宽字符串。
    unsafe {
        let hr = SHGetKnownFolderPath(&FOLDERID_ProgramFiles, KF_FLAG_DEFAULT as u32, std::ptr::null_mut(), &mut p);
        let path = (hr >= 0 && !p.is_null()).then(|| {
            let len = (0..).take_while(|&i| *p.add(i) != 0).count();
            PathBuf::from(OsString::from_wide(std::slice::from_raw_parts(p, len)))
        });
        CoTaskMemFree(p as *const _);
        path
    }
}

/// 组件命令的退出码（见 routa-procsvc 的用法说明）。
/// `detail` 是组件写进错误文件的原因，有则附在后面（参数错误只取第一行，后面是用法说明）。
fn exit_status(code: u32, detail: Option<&str>) -> Result<(), BackendError> {
    if code == 0 {
        return Ok(());
    }
    let detail = detail.map(|d| if code == 1 { d.lines().next().unwrap_or(d) } else { d });
    let with_opt_detail = |err_code: ErrorCode| match detail {
        Some(d) => BackendError::detail(err_code, d),
        None => BackendError::new(err_code),
    };
    Err(match code {
        1 => with_opt_detail(ErrorCode::ServiceCommandBadArgs),
        2 => with_opt_detail(ErrorCode::ServiceCommandAdminRequired),
        3 => with_opt_detail(ErrorCode::ServiceCommandFailed),
        c => match detail {
            Some(d) => BackendError::params_detail(
                ErrorCode::ServiceCommandExited,
                [("code", c.to_string())],
                d,
            ),
            None => BackendError::params(ErrorCode::ServiceCommandExited, [("code", c.to_string())]),
        },
    })
}

/// 源码树（只在 debug 构建里）：release 构建只认 exe 旁边的文件。否则组件文件缺失时，
/// 会从普通用户可写的路径（例如在盘符根目录下建出的同名目录）复制 DLL 进受保护目录、
/// 甚至以管理员身份运行那里的 exe（spec 6.5）。
#[cfg(debug_assertions)]
fn dev_manifest_dir() -> Option<&'static Path> {
    Some(Path::new(env!("CARGO_MANIFEST_DIR")))
}

#[cfg(not(debug_assertions))]
fn dev_manifest_dir() -> Option<&'static Path> {
    None
}

/// 与 Routa 同目录的 `routa-procsvc.exe`；有源码树（debug）时退回到 `target/{debug,release}` 里较新的那个。
fn locate_helper(exe_dir: Option<&Path>, manifest: Option<&Path>) -> Result<PathBuf, BackendError> {
    let missing = || BackendError::params(ErrorCode::ServiceHelperMissing, [("helper", HELPER)]);
    if let Some(p) = exe_dir.map(|d| d.join(HELPER)).filter(|p| p.is_file()) {
        return Ok(p);
    }
    let Some(manifest) = manifest else {
        return Err(missing());
    };
    ["debug", "release"]
        .iter()
        .map(|profile| manifest.join("target").join(profile).join(HELPER))
        .filter_map(|p| Some((p.metadata().ok()?.modified().ok()?, p)))
        .max_by_key(|(modified, _)| *modified)
        .map(|(_, p)| p)
        .ok_or_else(missing)
}

/// Release packages put the two sidecars next to the GUI; development builds may
/// use the target-suffixed binary under src-tauri/binaries.
fn locate_source(exe_dir: Option<&Path>, manifest: Option<&Path>) -> Result<PathBuf, BackendError> {
    exe_dir
        .filter(|d| d.join("mihomo.exe").is_file())
        .map(Path::to_owned)
        .or_else(|| {
            manifest
                .map(|m| m.join("binaries"))
                .filter(|d| d.join("mihomo-x86_64-pc-windows-msvc.exe").is_file())
        })
        .ok_or_else(|| ErrorCode::BundledCoreMissing.into())
}

/// 按 Windows 命令行的解析规则（CommandLineToArgvW / MSVC CRT）拼接参数。
fn command_line(args: &[String]) -> String {
    args.iter().map(|a| quote(a)).collect::<Vec<_>>().join(" ")
}

fn quote(arg: &str) -> String {
    if !arg.is_empty() && !arg.contains([' ', '\t', '\n', '\x0b', '"']) {
        return arg.to_string();
    }
    let mut out = String::from('"');
    let mut backslashes = 0;
    for c in arg.chars() {
        if c == '\\' {
            backslashes += 1;
            continue;
        }
        // 引号前的反斜杠要加倍，引号本身再转义一次；其余位置的反斜杠原样保留。
        let n = if c == '"' { backslashes * 2 + 1 } else { backslashes };
        out.extend(repeat_n('\\', n));
        out.push(c);
        backslashes = 0;
    }
    // 结尾的反斜杠后面紧跟收尾的引号，同样加倍。
    out.extend(repeat_n('\\', backslashes * 2));
    out.push('"');
    out
}

fn wide(s: &std::ffi::OsStr) -> Vec<u16> {
    s.encode_wide().chain(Some(0)).collect()
}

/// ShellExecuteExW("runas") 并等待进程退出，返回退出码。
fn run_as_admin(file: &Path, params: &str) -> Result<u32, BackendError> {
    let verb = wide("runas".as_ref());
    let file = wide(file.as_os_str());
    let params = wide(params.as_ref());
    // SAFETY: 各字符串以 NUL 结尾且在调用期间有效；返回的进程句柄在本函数内关闭。
    unsafe {
        let mut info: SHELLEXECUTEINFOW = std::mem::zeroed();
        info.cbSize = std::mem::size_of::<SHELLEXECUTEINFOW>() as u32;
        info.fMask = SEE_MASK_NOCLOSEPROCESS | SEE_MASK_NOASYNC;
        info.lpVerb = verb.as_ptr();
        info.lpFile = file.as_ptr();
        info.lpParameters = params.as_ptr();
        info.nShow = SW_HIDE;
        if ShellExecuteExW(&mut info) == 0 {
            let e = io::Error::last_os_error();
            if e.raw_os_error() == Some(ERROR_CANCELLED as i32) {
                return Err(ErrorCode::UserCancelled.into());
            }
            return Err(BackendError::detail(ErrorCode::ServiceElevateFailed, e.to_string()));
        }
        let process: HANDLE = info.hProcess;
        if process.is_null() {
            return Err(BackendError::detail(
                ErrorCode::ServiceElevateFailed,
                "elevated helper process handle was null",
            ));
        }
        WaitForSingleObject(process, INFINITE);
        let mut code = 0u32;
        let ok = GetExitCodeProcess(process, &mut code);
        CloseHandle(process);
        if ok == 0 {
            return Err(BackendError::detail(
                ErrorCode::ServiceElevateFailed,
                format!("failed to read helper exit code: {}", io::Error::last_os_error()),
            ));
        }
        Ok(code)
    }
}

/// 当前用户的 SID 字符串（`S-1-5-21-…`）。
fn current_user_sid() -> Result<String, BackendError> {
    let fail = |what: &str| {
        BackendError::detail(
            ErrorCode::ServiceElevateFailed,
            format!("failed to resolve current user SID ({what}): {}", io::Error::last_os_error()),
        )
    };
    // SAFETY: token 句柄在本函数内关闭；buf 按 8 字节对齐、大小如实传入；
    // ConvertSidToStringSidW 分配的字符串以 NUL 结尾，读完后 LocalFree。
    unsafe {
        let mut token: HANDLE = std::ptr::null_mut();
        if OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token) == 0 {
            return Err(fail("OpenProcessToken"));
        }
        let mut len = 0u32;
        GetTokenInformation(token, TokenUser, std::ptr::null_mut(), 0, &mut len);
        let mut buf = vec![0u64; (len as usize).div_ceil(8)];
        let ok = GetTokenInformation(token, TokenUser, buf.as_mut_ptr().cast(), len, &mut len);
        let err = (ok == 0).then(|| fail("GetTokenInformation"));
        CloseHandle(token);
        if let Some(e) = err {
            return Err(e);
        }
        let user = &*(buf.as_ptr() as *const TOKEN_USER);
        let mut s: *mut u16 = std::ptr::null_mut();
        if ConvertSidToStringSidW(user.User.Sid, &mut s) == 0 {
            return Err(fail("ConvertSidToStringSidW"));
        }
        let n = (0..).take_while(|&i| *s.add(i) != 0).count();
        let sid = String::from_utf16_lossy(std::slice::from_raw_parts(s, n));
        LocalFree(s.cast());
        Ok(sid)
    }
}

#[cfg(test)]
mod tests {
    use std::fs;
    use std::time::{Duration, SystemTime};

    use super::*;

    fn args(a: &[&str]) -> Vec<String> {
        a.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn command_line_quotes_like_argv() {
        assert_eq!(command_line(&args(&["--uninstall"])), "--uninstall");
        assert_eq!(
            command_line(&args(&["--install", "--owner-sid", "S-1-5-21-1-2-3-1001", "--source", r"C:\Program Files\Routa\procsvc"])),
            r#"--install --owner-sid S-1-5-21-1-2-3-1001 --source "C:\Program Files\Routa\procsvc""#
        );
        // 结尾的反斜杠在收尾引号前加倍，否则会把引号转义掉。
        assert_eq!(quote(r"C:\my dir\"), r#""C:\my dir\\""#);
        assert_eq!(quote(r#"a\"b"#), r#""a\\\"b""#);
        assert_eq!(quote(""), r#""""#);
        assert_eq!(quote(r"C:\无空格\路径"), r"C:\无空格\路径");
    }

    #[test]
    fn current_user_sid_looks_like_a_sid() {
        let sid = current_user_sid().unwrap();
        assert!(sid.starts_with("S-1-"), "{sid}");
    }

    #[test]
    fn exit_codes() {
        assert_eq!(exit_status(0, None), Ok(()));
        assert_eq!(exit_status(0, Some("x")), Ok(()));
        for c in [1, 2, 3, 7] {
            assert!(exit_status(c, None).is_err());
        }
        assert_eq!(exit_status(3, None), Err(BackendError::new(ErrorCode::ServiceCommandFailed)));
        assert_eq!(
            exit_status(3, Some("service did not stop within 10s")),
            Err(BackendError::detail(
                ErrorCode::ServiceCommandFailed,
                "service did not stop within 10s",
            ))
        );
        assert_eq!(
            exit_status(1, Some("unknown flag: --x\nusage:\n  routa-procsvc.exe --install")),
            Err(BackendError::detail(
                ErrorCode::ServiceCommandBadArgs,
                "unknown flag: --x",
            ))
        );
        assert_eq!(
            exit_status(7, Some("crash")),
            Err(BackendError::params_detail(
                ErrorCode::ServiceCommandExited,
                [("code", "7")],
                "crash",
            ))
        );
    }

    #[test]
    fn error_file_argument_and_detail() {
        let a = fresh_error_file();
        let b = fresh_error_file();
        assert_ne!(a, b);
        assert!(a.starts_with(std::env::temp_dir()) && !a.exists());
        let p = PathBuf::from(r"C:\Users\me\AppData\Local\Temp\routa-procsvc-error-1.txt");
        assert_eq!(
            command_line(&with_error_file(args(&["--uninstall"]), &p)),
            r"--uninstall --error-file C:\Users\me\AppData\Local\Temp\routa-procsvc-error-1.txt"
        );

        let td = tempfile::tempdir().unwrap();
        let f = td.path().join("e.txt");
        assert_eq!(take_error_detail(&f), None);
        fs::write(&f, "  删除服务失败：拒绝访问。\r\n").unwrap();
        assert_eq!(take_error_detail(&f).as_deref(), Some("删除服务失败：拒绝访问。"));
        assert!(!f.exists(), "detail file is removed after reading");
        fs::write(&f, "  ").unwrap();
        assert_eq!(take_error_detail(&f), None);
        assert!(!f.exists());
    }

    #[test]
    fn component_exes_cover_bundled_dev_and_installed_copies() {
        let td = tempfile::tempdir().unwrap();
        let (app, manifest) = (td.path().join("app"), td.path().join("src-tauri"));
        let pf = Path::new(r"C:\Program Files");
        let installed = PathBuf::from(r"C:\Program Files\Routa\ProcessRouting\routa-procsvc.exe");
        // 旁边的副本即使还不存在也要禁止；源码树里没有构建产物
        assert_eq!(component_exes_in(Some(&app), Some(&manifest), Some(pf)), [app.join(HELPER), installed.clone(), pf.join(INSTALLED_DIR).join("mihomo.exe")]);
        // debug 构建实际会用的源码树产物也禁止
        let debug = manifest.join("target/debug");
        fs::create_dir_all(&debug).unwrap();
        fs::write(debug.join(HELPER), b"").unwrap();
        assert_eq!(
            component_exes_in(Some(&app), Some(&manifest), Some(pf)),
            [app.join(HELPER), debug.join(HELPER), installed.clone(), pf.join(INSTALLED_DIR).join("mihomo.exe")]
        );
        assert_eq!(component_exes_in(None, None, None), Vec::<PathBuf>::new());
        let real = component_exes();
        assert!(real.iter().any(|p| p.ends_with(r"Routa\ProcessRouting\routa-procsvc.exe")), "{real:?}");
    }

    #[test]
    fn locates_next_to_exe_first() {
        let td = tempfile::tempdir().unwrap();
        let (app, manifest) = (td.path().join("app"), td.path().join("src-tauri"));
        fs::create_dir_all(&app).unwrap();
        fs::write(app.join("mihomo.exe"), b"").unwrap();
        fs::write(app.join(HELPER), b"").unwrap();
        fs::create_dir_all(manifest.join("target/debug")).unwrap();
        fs::write(manifest.join("target/debug").join(HELPER), b"").unwrap();
        fs::create_dir_all(manifest.join("binaries")).unwrap();
        fs::write(manifest.join("binaries/mihomo-x86_64-pc-windows-msvc.exe"), b"").unwrap();
        assert_eq!(locate_helper(Some(&app), Some(&manifest)), Ok(app.join(HELPER)));
        assert_eq!(locate_source(Some(&app), Some(&manifest)), Ok(app.clone()));
    }

    #[test]
    fn no_source_tree_fallback_without_manifest() {
        let td = tempfile::tempdir().unwrap();
        let (app, manifest) = (td.path().join("app"), td.path().join("src-tauri"));
        fs::create_dir_all(&app).unwrap();
        fs::create_dir_all(manifest.join("target/release")).unwrap();
        fs::write(manifest.join("target/release").join(HELPER), b"").unwrap();
        fs::create_dir_all(manifest.join("binaries")).unwrap();
        fs::write(manifest.join("binaries/mihomo-x86_64-pc-windows-msvc.exe"), b"").unwrap();
        assert!(locate_helper(Some(&app), Some(&manifest)).is_ok());
        assert!(locate_helper(Some(&app), None).is_err());
        assert!(locate_source(Some(&app), None).is_err());
    }

    #[test]
    #[cfg(not(debug_assertions))]
    fn release_build_has_no_source_tree() {
        assert_eq!(dev_manifest_dir(), None);
    }

    #[test]
    fn dev_fallback_prefers_newer_build() {
        let td = tempfile::tempdir().unwrap();
        let (app, manifest) = (td.path().join("app"), td.path().join("src-tauri"));
        fs::create_dir_all(&app).unwrap();
        assert!(locate_helper(Some(&app), Some(&manifest)).is_err());
        assert!(locate_source(Some(&app), Some(&manifest)).is_err());

        let (debug, release) = (manifest.join("target/debug"), manifest.join("target/release"));
        for d in [&debug, &release] {
            fs::create_dir_all(d).unwrap();
            fs::write(d.join(HELPER), b"").unwrap();
        }
        let old = SystemTime::now() - Duration::from_secs(3600);
        fs::File::options().write(true).open(debug.join(HELPER)).unwrap().set_modified(old).unwrap();
        assert_eq!(locate_helper(Some(&app), Some(&manifest)), Ok(release.join(HELPER)));
        fs::File::options().write(true).open(release.join(HELPER)).unwrap()
            .set_modified(old - Duration::from_secs(60)).unwrap();
        assert_eq!(locate_helper(None, Some(&manifest)), Ok(debug.join(HELPER)));

        fs::create_dir_all(manifest.join("binaries")).unwrap();
        fs::write(manifest.join("binaries/mihomo-x86_64-pc-windows-msvc.exe"), b"").unwrap();
        assert_eq!(locate_source(Some(&app), Some(&manifest)), Ok(manifest.join("binaries")));
    }
}

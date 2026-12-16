//! RoutaProcSvc：以 LocalSystem 运行的进程分流助手服务。
//!
//! 无参数且由 SCM 启动时进入服务模式；另有安装、卸载、清理三个一次性命令（均需管理员）。
//! 退出码：0 成功；1 参数错误；2 需要管理员；3 其他失败（stderr 写原因）。
//! 一次性命令可另带 `--error-file <路径>`：失败时把原因（中文）也写进这个新文件
//! （经 UAC 提权运行时调用方看不到 stderr）。

mod core_host;
mod engine;
mod fallback;
#[cfg(windows)]
mod install;
#[cfg(target_os = "linux")]
mod linux_bpf;
#[cfg(target_os = "linux")]
mod linux_btf;
#[cfg(target_os = "linux")]
mod linux_guard;
#[cfg(target_os = "linux")]
mod linux_tcpkill;
#[cfg(windows)]
mod localfile;
mod paths;
mod persist;
mod ports;
mod reconcile;
mod validate;
#[cfg(windows)]
mod server;
#[cfg(windows)]
mod service;
#[cfg(windows)]
mod tcpkill;
#[cfg(windows)]
mod wfp;
#[cfg(unix)]
mod unix_service;

use std::ffi::OsString;

use routa_procsvc_proto::ResolvedLanguage;
use serde::Deserialize;

/// 取出 `--lang <BCP-47 tag>`（可在任意位置，最多一次），其余参数原样返回。
pub(crate) fn take_lang(args: Vec<OsString>) -> (Vec<OsString>, ResolvedLanguage) {
    let mut rest = Vec::with_capacity(args.len());
    let mut lang = ResolvedLanguage::ZhCn;
    let mut iter = args.into_iter();
    while let Some(a) = iter.next() {
        if a == "--lang" {
            if let Some(val) = iter.next().and_then(|v| v.into_string().ok()) {
                if let Some(parsed) = ResolvedLanguage::from_tag(&val) {
                    lang = parsed;
                }
            }
        } else {
            rest.push(a);
        }
    }
    (rest, lang)
}

#[derive(Deserialize)]
struct ProcsvcLocale {
    admin_required: String,
}

/// 返回 14 种界面语言对应的「需要管理员权限」本地化提示。
pub(crate) fn admin_required_message(lang: ResolvedLanguage) -> String {
    let raw = match lang {
        ResolvedLanguage::ZhCn => include_str!("../../locales/zh-CN.json"),
        ResolvedLanguage::ZhTw => include_str!("../../locales/zh-TW.json"),
        ResolvedLanguage::EnUs => include_str!("../../locales/en-US.json"),
        ResolvedLanguage::RuRu => include_str!("../../locales/ru-RU.json"),
        ResolvedLanguage::FaIr => include_str!("../../locales/fa-IR.json"),
        ResolvedLanguage::TtRu => include_str!("../../locales/tt-RU.json"),
        ResolvedLanguage::IdId => include_str!("../../locales/id-ID.json"),
        ResolvedLanguage::Ar => include_str!("../../locales/ar.json"),
        ResolvedLanguage::KoKr => include_str!("../../locales/ko-KR.json"),
        ResolvedLanguage::TrTr => include_str!("../../locales/tr-TR.json"),
        ResolvedLanguage::DeDe => include_str!("../../locales/de-DE.json"),
        ResolvedLanguage::EsEs => include_str!("../../locales/es-ES.json"),
        ResolvedLanguage::JaJp => include_str!("../../locales/ja-JP.json"),
        ResolvedLanguage::PtBr => include_str!("../../locales/pt-BR.json"),
    };
    serde_json::from_str::<ProcsvcLocale>(raw)
        .map(|c| c.admin_required)
        .unwrap_or_else(|_| "Administrator privileges required".to_string())
}

#[cfg(test)]
mod common_tests {
    use super::*;

    #[test]
    fn take_lang_and_admin_required_cover_all_14_locales() {
        for lang in ResolvedLanguage::ALL {
            let (rest, parsed) = take_lang(vec![
                OsString::from("--lang"),
                OsString::from(lang.as_tag()),
                OsString::from("--cleanup"),
            ]);
            assert_eq!(rest, [OsString::from("--cleanup")]);
            assert_eq!(parsed, lang);
            assert!(
                !admin_required_message(lang).trim().is_empty(),
                "empty admin_required for {:?}",
                lang
            );
        }
    }
}

#[cfg(unix)]
fn main() -> std::process::ExitCode {
    unix_service::run()
}

#[cfg(not(any(windows, unix)))]
fn main() -> std::process::ExitCode {
    eprintln!("routa-procsvc is not supported on this platform");
    std::process::ExitCode::FAILURE
}

#[cfg(windows)]
fn main() -> std::process::ExitCode {
    win_main::run()
}

#[cfg(windows)]
mod win_main {
    use crate::{admin_required_message, install, localfile, service, take_lang};
    use std::ffi::OsString;
    use std::fs::OpenOptions;
    use std::io::Write;
    use std::os::windows::fs::OpenOptionsExt;
    use std::path::{Path, PathBuf};
    use std::process::ExitCode;

    use routa_procsvc_proto::ResolvedLanguage;
    use windows_sys::Win32::Storage::FileSystem::FILE_FLAG_OPEN_REPARSE_POINT;

const USAGE: &str = "Usage:
  routa-procsvc.exe --install --owner-sid <SID> --source <dir>
  routa-procsvc.exe --uninstall
  routa-procsvc.exe --cleanup
  routa-procsvc.exe --check-install --source <dir> --owner-sid <SID>
All commands accept --error-file <new-path> and --lang <tag>.
Without arguments, starts in Windows SCM service mode.";

#[derive(Debug, PartialEq, Eq)]
enum Command {
    Service,
    Install { owner_sid: String, source: PathBuf },
    Uninstall,
    Cleanup,
    CheckInstall { source: PathBuf, owner_sid: String },
}

/// 取出 `--error-file <路径>`（可在任意位置，最多一次），其余参数原样返回。
fn take_error_file(args: Vec<OsString>) -> (Vec<OsString>, Result<Option<PathBuf>, String>) {
    let mut rest = Vec::with_capacity(args.len());
    let mut file = Ok(None);
    let mut args = args.into_iter();
    while let Some(a) = args.next() {
        if a != "--error-file" {
            rest.push(a);
            continue;
        }
        file = match (file, args.next()) {
            (Ok(None), Some(p)) => Ok(Some(PathBuf::from(p))),
            (Ok(None), None) => Err("missing value for --error-file".to_string()),
            (Ok(Some(_)), _) => Err("duplicate argument: --error-file".to_string()),
            (Err(e), _) => Err(e),
        };
    }
    (rest, file)
}

/// 把失败原因写进 `--error-file` 指定的文件。以管理员身份运行，所以只新建文件、不覆盖已有文件，
/// 也不跟随重解析点（目录各层用 localfile 检查，文件本身 CREATE_NEW + 不跟随）。尽力而为。
fn write_error_file(path: &Path, msg: &str) -> Result<(), String> {
    let parent = path
        .parent()
        .ok_or_else(|| format!("invalid error-file path: {}", path.display()))?;
    let _held = localfile::hold(parent, localfile::Expect::Dir)?;
    let mut f = OpenOptions::new()
        .write(true)
        .create_new(true)
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
        .open(path)
        .map_err(|e| format!("failed to create {}: {e}", path.display()))?;
    f.write_all(msg.as_bytes())
        .map_err(|e| format!("failed to write {}: {e}", path.display()))
}

fn parse_check_install(mut args: impl Iterator<Item = OsString>) -> Result<Command, String> {
    let (mut owner_sid, mut source) = (None, None);
    while let Some(flag) = args.next() {
        let slot = match flag.to_str() {
            Some("--owner-sid") if owner_sid.is_none() => &mut owner_sid,
            Some("--source") if source.is_none() => &mut source,
            _ => return Err(format!("unknown or duplicate argument: {}", flag.to_string_lossy())),
        };
        *slot = Some(args.next().ok_or_else(|| format!("missing value for {}", flag.to_string_lossy()))?);
    }
    let owner_sid = owner_sid
        .ok_or("missing --owner-sid")?
        .into_string()
        .map_err(|a| format!("argument is not valid UTF-8: {a:?}"))?;
    if !install::valid_owner_sid(&owner_sid) {
        return Err(format!("invalid owner SID: {owner_sid}"));
    }
    Ok(Command::CheckInstall { source: PathBuf::from(source.ok_or("missing --source")?), owner_sid })
}

fn parse_args(args: Vec<OsString>) -> Result<Command, String> {
    let mut args = args.into_iter();
    let Some(first) = args.next() else {
        return Ok(Command::Service);
    };
    let text = |a: OsString| {
        a.into_string()
            .map_err(|a| format!("argument is not valid UTF-8: {a:?}"))
    };
    let first = text(first)?;
    let simple = match first.as_str() {
        "--uninstall" => Some(Command::Uninstall),
        "--cleanup" => Some(Command::Cleanup),
        "--install" => None,
        "--check-install" => return parse_check_install(args),
        _ => return Err(format!("unknown argument: {first}")),
    };
    if let Some(cmd) = simple {
        return match args.next() {
            None => Ok(cmd),
            Some(a) => Err(format!("unexpected extra argument: {}", a.to_string_lossy())),
        };
    }
    let (mut owner_sid, mut source) = (None, None);
    while let Some(flag) = args.next() {
        let flag = text(flag)?;
        let slot = match flag.as_str() {
            "--owner-sid" if owner_sid.is_none() => &mut owner_sid,
            "--source" if source.is_none() => &mut source,
            _ => return Err(format!("unknown or duplicate argument: {flag}")),
        };
        *slot = Some(args.next().ok_or_else(|| format!("missing value for {flag}"))?);
    }
    let owner_sid = text(owner_sid.ok_or("missing --owner-sid")?)?;
    if !install::valid_owner_sid(&owner_sid) {
        return Err(format!("invalid owner SID: {owner_sid}"));
    }
    let source = PathBuf::from(source.ok_or("missing --source")?);
    Ok(Command::Install { owner_sid, source })
}

pub(super) fn run() -> ExitCode {
    if std::env::args_os().skip(1).collect::<Vec<_>>() == [OsString::from("--build-info")] {
        println!("{}", serde_json::json!({ "format": "ROUTA_BUILD_INFO_V1", "protocolVersion": routa_procsvc_proto::PROTO_VERSION }));
        return ExitCode::SUCCESS;
    }
    let (args, lang) = take_lang(std::env::args_os().skip(1).collect());
    let (args, error_file) = take_error_file(args);
    let fail = |code: u8, msg: &str| {
        eprintln!("{msg}");
        if let Ok(Some(path)) = &error_file {
            if let Err(e) = write_error_file(path, msg) {
                eprintln!("{e}");
            }
        }
        ExitCode::from(code)
    };
    let parsed = error_file
        .clone()
        .and_then(|f| match (parse_args(args), f) {
            (Ok(Command::Service), Some(_)) => Err("--error-file is only valid for one-shot commands".into()),
            (r, _) => r,
        });
    let cmd = match parsed {
        Ok(c) => c,
        Err(e) => return fail(1, &format!("{e}\n{USAGE}")),
    };
    if cmd == Command::Service {
        return match service::run() {
            Ok(()) => ExitCode::SUCCESS,
            Err(_) => {
                eprintln!("{USAGE}");
                ExitCode::from(1)
            }
        };
    }
    if let Command::CheckInstall { source, owner_sid } = &cmd {
        // 只读检查，不需要管理员；任何错误都按“不一致”（退出码 1）处理。
        return match install::check_install(source, owner_sid) {
            Ok(true) => ExitCode::SUCCESS,
            Ok(false) => ExitCode::from(1),
            Err(e) => {
                eprintln!("{e}");
                ExitCode::from(1)
            }
        };
    }
    if !install::is_elevated() {
        return fail(2, &admin_required_message(lang));
    }
    let result = match cmd {
        Command::Install { owner_sid, source } => install::install(&owner_sid, &source),
        Command::Uninstall => install::uninstall(),
        Command::Cleanup => install::cleanup(),
        Command::Service | Command::CheckInstall { .. } => unreachable!(),
    };
    match result {
        Ok(()) => ExitCode::SUCCESS,
        Err(e) => fail(3, &e),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn parse(args: &[&str]) -> Result<Command, String> {
        parse_args(args.iter().map(OsString::from).collect())
    }

    const SID: &str = "S-1-5-21-1-2-3-1001";

    #[test]
    fn parses_commands() {
        assert_eq!(parse(&[]), Ok(Command::Service));
        assert_eq!(parse(&["--uninstall"]), Ok(Command::Uninstall));
        assert_eq!(parse(&["--cleanup"]), Ok(Command::Cleanup));
        let want = Ok(Command::Install {
            owner_sid: SID.into(),
            source: PathBuf::from(r"C:\src"),
        });
        assert_eq!(
            parse(&["--install", "--owner-sid", SID, "--source", r"C:\src"]),
            want
        );
        assert_eq!(
            parse(&["--install", "--source", r"C:\src", "--owner-sid", SID]),
            want
        );
    }

    #[test]
    fn parses_check_install() {
        assert_eq!(
            parse(&["--check-install", "--source", r"C:\src", "--owner-sid", SID]),
            Ok(Command::CheckInstall { source: PathBuf::from(r"C:\src"), owner_sid: SID.into() })
        );
        assert!(parse(&["--check-install", "--owner-sid", SID, "--source", "x"]).is_ok());
        for args in [
            &["--check-install"][..],
            &["--check-install", "--source"],
            &["--check-install", "--source", "x"],
            &["--check-install", "--owner-sid", SID],
            &["--check-install", "--source", "x", "--owner-sid", "S-1-5-18"],
            &["--check-install", "--source", "x", "--owner-sid", SID, "y"],
        ] {
            assert!(parse(args).is_err(), "{args:?}");
        }
    }

    fn split(args: &[&str]) -> (Vec<OsString>, Result<Option<PathBuf>, String>) {
        take_error_file(args.iter().map(OsString::from).collect())
    }

    #[test]
    fn takes_error_file_anywhere() {
        let (rest, f) = split(&["--error-file", r"C:\t\e.txt", "--uninstall"]);
        assert_eq!(rest, [OsString::from("--uninstall")]);
        assert_eq!(f, Ok(Some(PathBuf::from(r"C:\t\e.txt"))));
        let (rest, f) = split(&[
            "--install",
            "--owner-sid",
            SID,
            "--error-file",
            "e.txt",
            "--source",
            r"C:\src",
        ]);
        assert_eq!(f, Ok(Some(PathBuf::from("e.txt"))));
        assert!(parse_args(rest).is_ok());
        assert_eq!(split(&["--cleanup"]).1, Ok(None));
        assert!(split(&["--cleanup", "--error-file"]).1.is_err());
        assert!(split(&["--error-file", "a", "--error-file", "b"])
            .1
            .is_err());
    }

    #[test]
    fn error_file_is_created_new_only() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("e.txt");
        write_error_file(&p, "服务在 10 秒内没有停止").unwrap();
        assert_eq!(
            std::fs::read_to_string(&p).unwrap(),
            "服务在 10 秒内没有停止"
        );
        // 已存在：不覆盖
        assert!(write_error_file(&p, "x").is_err());
        assert_eq!(
            std::fs::read_to_string(&p).unwrap(),
            "服务在 10 秒内没有停止"
        );
        assert!(write_error_file(&dir.path().join("missing").join("e.txt"), "x").is_err());
    }

    #[test]
    fn rejects_bad_args() {
        for args in [
            &["--bogus"][..],
            &["--uninstall", "--cleanup"],
            &["--install"],
            &["--install", "--owner-sid", SID],
            &["--install", "--source", r"C:\src"],
            &["--install", "--owner-sid"],
            &[
                "--install",
                "--owner-sid",
                SID,
                "--owner-sid",
                SID,
                "--source",
                "x",
            ],
            &[
                "--install",
                "--owner-sid",
                "S-1-5-18",
                "--source",
                r"C:\src",
            ],
            &[
                "--install",
                "--owner-sid",
                SID,
                "--source",
                r"C:\src",
                "extra",
            ],
        ] {
            assert!(parse(args).is_err(), "{args:?}");
        }
    }

    #[test]
    fn take_lang_parses_all_14_tags() {
        for lang in ResolvedLanguage::ALL {
            let (rest, parsed) = take_lang(vec![
                OsString::from("--lang"),
                OsString::from(lang.as_tag()),
                OsString::from("--cleanup"),
            ]);
            assert_eq!(rest, [OsString::from("--cleanup")]);
            assert_eq!(parsed, lang);
            assert!(!admin_required_message(lang).trim().is_empty());
        }
    }
}
}

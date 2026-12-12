//! 本机检测：商店包 / exe 文件是否存在，以及应用当前是否在运行。

use std::path::{Path, PathBuf};

use super::catalog::{CatalogApp, InstallSource, EXE_ROOTS};
use crate::procroute::processes::ProcessIdentity;

#[derive(Clone, Debug, PartialEq)]
pub enum LaunchTarget {
    /// "<family>!<app_id>"
    Aumid(String),
    Exe(PathBuf),
    AppBundle(PathBuf),
    Desktop {
        id: String,
        exec: PathBuf,
        icon: Option<String>,
    },
}

fn expand_tilde(path: &str, env: &impl Fn(&str) -> Option<String>) -> Option<PathBuf> {
    if let Some(rest) = path.strip_prefix("~/") {
        let home = env("HOME")?;
        Some(PathBuf::from(home).join(rest))
    } else {
        Some(PathBuf::from(path))
    }
}

/// 解析 Freedesktop `.desktop` 文件中的 `Exec=` 命令行，剥离 `env` 包装器、引号与 `%U` 占位符，返回真实程序名或路径。
pub(crate) fn parse_desktop_exec_program(exec_line: &str) -> Option<String> {
    let mut tokens = Vec::new();
    let mut cur = String::new();
    let mut quote: Option<char> = None;
    let mut chars = exec_line.chars().peekable();
    while let Some(c) = chars.next() {
        match quote {
            Some(q) => {
                if c == '\\' && q == '"' {
                    if let Some(next) = chars.next() {
                        cur.push(next);
                    }
                } else if c == q {
                    quote = None;
                } else {
                    cur.push(c);
                }
            }
            None => {
                if c == '"' || c == '\'' {
                    quote = Some(c);
                } else if c == '\\' {
                    if let Some(next) = chars.next() {
                        cur.push(next);
                    }
                } else if c.is_whitespace() {
                    if !cur.is_empty() {
                        tokens.push(std::mem::take(&mut cur));
                    }
                } else {
                    cur.push(c);
                }
            }
        }
    }
    if !cur.is_empty() {
        tokens.push(cur);
    }

    let mut idx = 0;
    if tokens
        .first()
        .is_some_and(|t| t == "env" || t == "/usr/bin/env")
    {
        idx += 1;
        while let Some(tok) = tokens.get(idx) {
            if tok == "--" {
                idx += 1;
                break;
            }
            if matches!(tok.as_str(), "-u" | "--unset" | "-C" | "--chdir") {
                idx += 2;
                continue;
            }
            if tok.starts_with('-') {
                idx += 1;
                continue;
            }
            if let Some(eq) = tok.find('=') {
                if eq > 0 && !tok[..eq].contains('/') {
                    idx += 1;
                    continue;
                }
            }
            break;
        }
    }

    let prog = tokens.get(idx)?;
    (!prog.is_empty() && !prog.starts_with('%')).then(|| prog.clone())
}

#[cfg(target_os = "linux")]
fn resolve_command_on_path(bin: &str) -> Option<PathBuf> {
    if bin.contains('/') {
        let p = PathBuf::from(bin);
        return p.is_file().then_some(p);
    }
    let path_var = std::env::var_os("PATH")?;
    for dir in std::env::split_paths(&path_var) {
        let cand = dir.join(bin);
        if cand.is_file() {
            return Some(cand);
        }
    }
    None
}

#[cfg(target_os = "linux")]
fn parse_desktop_file(id: &str) -> Option<LaunchTarget> {
    let mut dirs = Vec::new();
    if let Ok(home) = std::env::var("HOME") {
        dirs.push(PathBuf::from(home).join(".local/share/applications"));
    }
    dirs.push(PathBuf::from("/usr/local/share/applications"));
    dirs.push(PathBuf::from("/usr/share/applications"));
    dirs.push(PathBuf::from("/var/lib/flatpak/exports/share/applications"));

    let filename = if id.ends_with(".desktop") {
        id.to_string()
    } else {
        format!("{id}.desktop")
    };
    let path = dirs.into_iter().map(|d| d.join(&filename)).find(|p| p.is_file())?;
    let content = std::fs::read_to_string(&path).ok()?;
    let mut in_entry = false;
    let mut exec_raw: Option<String> = None;
    let mut icon: Option<String> = None;
    for raw_line in content.lines() {
        let line = raw_line.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        if line.starts_with('[') && line.ends_with(']') {
            in_entry = line == "[Desktop Entry]";
            continue;
        }
        if !in_entry {
            continue;
        }
        if let Some(v) = line.strip_prefix("Exec=") {
            exec_raw = Some(v.trim().to_string());
        } else if let Some(v) = line.strip_prefix("Icon=") {
            let trimmed = v.trim();
            if !trimmed.is_empty() {
                icon = Some(trimmed.to_string());
            }
        }
    }
    let exec_line = exec_raw?;
    let first_token = parse_desktop_exec_program(&exec_line)?;
    let exec = resolve_command_on_path(&first_token)?;
    Some(LaunchTarget::Desktop {
        id: id.trim_end_matches(".desktop").to_string(),
        exec,
        icon,
    })
}

#[cfg(not(target_os = "linux"))]
fn parse_desktop_file(_id: &str) -> Option<LaunchTarget> {
    None
}

/// 路径根占位符 → 环境变量名。
fn env_name(root: &str) -> &'static str {
    match root {
        "%LOCALAPPDATA%" => "LOCALAPPDATA",
        "%PROGRAMFILES%" => "ProgramFiles",
        "%PROGRAMFILES(X86)%" => "ProgramFiles(x86)",
        _ => "APPDATA",
    }
}

fn expand(path: &str, env: &impl Fn(&str) -> Option<String>) -> Option<PathBuf> {
    let root = EXE_ROOTS.iter().find(|r| {
        path.len() > r.len() && path.is_char_boundary(r.len()) && path[..r.len()].eq_ignore_ascii_case(r)
    })?;
    let base = env(env_name(root))?;
    Some(PathBuf::from(format!("{}{}", base.trim_end_matches('\\'), &path[root.len()..])))
}

/// 按 install 顺序取第一个命中的来源。
pub fn resolve(
    sources: &[InstallSource],
    has_package: impl Fn(&str) -> bool,
    exists: impl Fn(&Path) -> bool,
    env: impl Fn(&str) -> Option<String>,
) -> Option<LaunchTarget> {
    sources.iter().find_map(|s| match s {
        InstallSource::Store { family, app_id } => {
            has_package(family).then(|| LaunchTarget::Aumid(format!("{family}!{app_id}")))
        }
        InstallSource::Exe { path } => expand(path, &env).filter(|p| exists(p)).map(LaunchTarget::Exe),
        InstallSource::AppBundle { path } => expand_tilde(path, &env)
            .filter(|p| p.is_dir())
            .map(LaunchTarget::AppBundle),
        InstallSource::Bin { path } => expand_tilde(path, &env)
            .filter(|p| exists(p))
            .map(LaunchTarget::Exe),
        InstallSource::Desktop { id } => parse_desktop_file(id),
    })
}

#[cfg(windows)]
fn has_store_package(family: &str) -> bool {
    use windows::core::HSTRING;
    use windows::Management::Deployment::PackageManager;
    let Ok(pm) = PackageManager::new() else { return false };
    pm.FindPackagesByUserSecurityIdPackageFamilyName(&HSTRING::new(), &HSTRING::from(family))
        .ok()
        .and_then(|it| it.First().ok())
        .is_some_and(|it| it.HasCurrent().unwrap_or(false))
}

#[cfg(not(windows))]
fn has_store_package(_family: &str) -> bool {
    false
}

pub fn detect(app: &CatalogApp) -> Option<LaunchTarget> {
    resolve(&app.install, has_store_package, |p| p.is_file(), |k| std::env::var(k).ok())
}

fn is_windows_style_path(s: &str) -> bool {
    let b = s.as_bytes();
    (b.len() >= 3 && b[0].is_ascii_alphabetic() && b[1] == b':' && matches!(b[2], b'\\' | b'/'))
        || s.starts_with(r"\\")
}

fn path_key(path: &Path) -> String {
    let raw = dunce::simplified(path).to_string_lossy();
    if is_windows_style_path(&raw) {
        return raw.replace('/', "\\").to_lowercase();
    }
    #[cfg(windows)]
    {
        raw.replace('/', "\\").to_lowercase()
    }
    #[cfg(target_os = "macos")]
    {
        raw.to_lowercase()
    }
    #[cfg(not(any(windows, target_os = "macos")))]
    {
        raw.into_owned()
    }
}

impl LaunchTarget {
    pub(crate) fn matching_pids<'a>(
        &'a self,
        processes: &'a [ProcessIdentity],
    ) -> impl Iterator<Item = u32> + 'a {
        let target_key = match self {
            Self::Exe(path) => path_key(&dunce::canonicalize(path).unwrap_or_else(|_| path.clone())),
            Self::AppBundle(path) => {
                let base = dunce::canonicalize(path)
                    .unwrap_or_else(|_| path.clone())
                    .to_string_lossy()
                    .to_lowercase();
                format!("{}/contents/", base.trim_end_matches('/'))
            }
            Self::Desktop { exec, .. } => {
                path_key(&dunce::canonicalize(exec).unwrap_or_else(|_| exec.clone()))
            }
            Self::Aumid(id) => id.clone(),
        };
        processes.iter().filter_map(move |process| {
            let matches = match self {
                Self::Exe(_) | Self::Desktop { .. } => process
                    .exe_path
                    .as_ref()
                    .is_some_and(|p| path_key(Path::new(p)) == target_key),
                Self::AppBundle(_) => process
                    .exe_path
                    .as_ref()
                    .is_some_and(|p| p.to_lowercase().starts_with(&target_key)),
                Self::Aumid(_) => process
                    .aumid
                    .as_ref()
                    .is_some_and(|id| id.eq_ignore_ascii_case(&target_key)),
            };
            matches.then_some(process.pid)
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::apps::bundled;

    fn app(id: &str) -> CatalogApp {
        bundled().apps.into_iter().find(|a| a.id == id).unwrap()
    }

    fn env(k: &str) -> Option<String> {
        (k == "LOCALAPPDATA").then(|| "C:\\U\\AppData\\Local".to_string())
    }

    #[test]
    fn resolve_prefers_first_matching_source() {
        let a = app("claude");
        let t = resolve(&a.install, |f| f == "Claude_pzs8sxrjxfjjc", |_| true, env);
        assert_eq!(t, Some(LaunchTarget::Aumid("Claude_pzs8sxrjxfjjc!Claude".into())));
    }

    #[test]
    fn resolve_falls_back_to_exe() {
        let a = app("cursor");
        let t = resolve(&a.install, |_| false, |_| true, env);
        assert!(matches!(t, Some(LaunchTarget::Exe(_))));
    }

    #[test]
    fn resolve_expands_only_known_roots() {
        let src = [InstallSource::Exe { path: "%LOCALAPPDATA%\\Programs\\cursor\\Cursor.exe".into() }];
        assert_eq!(
            resolve(&src, |_| false, |_| true, env),
            Some(LaunchTarget::Exe(PathBuf::from("C:\\U\\AppData\\Local\\Programs\\cursor\\Cursor.exe")))
        );
        let unknown = [InstallSource::Exe { path: "%TEMP%\\x.exe".into() }];
        assert_eq!(resolve(&unknown, |_| false, |_| true, |_| Some("C:\\T".into())), None);
    }

    #[test]
    fn resolve_none_when_nothing_found() {
        let a = app("claude");
        assert_eq!(resolve(&a.install, |_| false, |_| false, env), None);
        assert_eq!(resolve(&[], |_| true, |_| true, env), None);
    }

    #[test]
    fn matches_only_the_bound_program_and_keeps_all_its_pids() {
        let process = |pid, path: &str, aumid: Option<&str>| ProcessIdentity {
            pid, exe_path: Some(path.into()), aumid: aumid.map(str::to_owned),
        };
        let processes = [
            process(1, r"C:\Tools\amdow.exe", None),
            process(2, r"D:\Other\notepad++.exe", None),
            process(3, r"C:\Tools\NOTEPAD++.EXE", None),
            process(4, r"C:\Tools\notepad++.exe", None),
            process(5, r"C:\Store\App.exe", Some("Family!Main")),
            process(6, r"C:\Store\App.exe", Some("Family!Other")),
        ];
        let target = LaunchTarget::Exe(PathBuf::from("C:/Tools/notepad++.exe"));
        assert_eq!(target.matching_pids(&processes[..2]).next(), None);
        assert_eq!(target.matching_pids(&processes).collect::<Vec<_>>(), [3, 4]);
        let store = LaunchTarget::Aumid("Family!Main".into());
        assert_eq!(store.matching_pids(&processes).collect::<Vec<_>>(), [5]);
    }

    #[test]
    fn parse_desktop_exec_program_skips_env_assignments_and_unquotes_paths() {
        assert_eq!(
            parse_desktop_exec_program("env BAMF_DESKTOP_FILE_HINT=/var/a.desktop /opt/cursor/cursor %U"),
            Some("/opt/cursor/cursor".into())
        );
        assert_eq!(
            parse_desktop_exec_program("/usr/bin/env -i -u WAYLAND_DISPLAY FOO=1 \"/opt/My App/bin\" %F"),
            Some("/opt/My App/bin".into())
        );
        assert_eq!(
            parse_desktop_exec_program("\"/usr/share/code/code\" --unity-launch %F"),
            Some("/usr/share/code/code".into())
        );
        assert_eq!(parse_desktop_exec_program("env FOO=1"), None);
    }

    #[cfg(windows)]
    #[test]
    #[ignore]
    fn detect_real_machine() {
        for id in ["chatgpt", "claude"] {
            println!("{id}: {:?}", detect(&app(id)));
        }
    }
}

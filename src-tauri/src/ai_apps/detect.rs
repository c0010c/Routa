//! Local installation detection for catalog entries.

use std::path::{Path, PathBuf};

use super::catalog::CatalogEntry;
use crate::procroute::processes::RunningProcess;

/// Result of looking for one app on this machine.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Detected {
    /// First existing location from the entry's `detect` list.
    pub location: Option<String>,
    /// Exe path of the first running process whose name matches one of the entry's processes.
    pub running_exe: Option<String>,
}

pub fn detect(entry: &CatalogEntry, running: &[RunningProcess], env: &dyn Fn(&str) -> Option<PathBuf>) -> Detected {
    Detected {
        location: entry.detect.iter().find_map(|p| expand(p, env)).map(|p| p.to_string_lossy().into_owned()),
        running_exe: running
            .iter()
            .find(|r| entry.processes.iter().any(|n| n.eq_ignore_ascii_case(&r.name)))
            .map(|r| r.exe_path.clone()),
    }
}

/// Expands a leading `%VAR%`; a last segment ending in `*` matches the first entry of the parent
/// directory with that prefix (case-insensitive). Returns the path only if it exists.
/// Patterns not starting with `%` are literal paths.
pub fn expand(pattern: &str, env: &dyn Fn(&str) -> Option<PathBuf>) -> Option<PathBuf> {
    let path = match pattern.strip_prefix('%') {
        Some(rest) => {
            let (var, tail) = rest.split_once('%')?;
            let tail = tail.trim_start_matches(['\\', '/']);
            let base = env(var)?;
            if tail.is_empty() {
                base
            } else {
                base.join(tail)
            }
        }
        None => PathBuf::from(pattern),
    };
    let last = path.file_name()?.to_string_lossy().into_owned();
    match last.strip_suffix('*') {
        Some(prefix) => first_with_prefix(path.parent()?, prefix),
        None => path.exists().then_some(path),
    }
}

fn first_with_prefix(dir: &Path, prefix: &str) -> Option<PathBuf> {
    let prefix = prefix.to_lowercase();
    let mut hits: Vec<PathBuf> = std::fs::read_dir(dir)
        .ok()?
        .flatten()
        .filter(|e| e.file_name().to_string_lossy().to_lowercase().starts_with(&prefix))
        .map(|e| e.path())
        .collect();
    // read_dir order is unspecified; sort so the result is stable.
    hits.sort();
    hits.into_iter().next()
}

pub fn system_env(var: &str) -> Option<PathBuf> {
    std::env::var_os(var).map(PathBuf::from)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ai_apps::catalog::bundled;

    fn running(name: &str, path: &str) -> RunningProcess {
        RunningProcess { pid: 1, name: name.into(), exe_path: path.into() }
    }

    #[test]
    fn detects_install_locations_and_running_processes() {
        let dir = tempfile::tempdir().unwrap();
        let local = dir.path().join("local");
        std::fs::create_dir_all(local.join(r"Programs\cursor")).unwrap();
        std::fs::create_dir_all(local.join(r"Packages\OpenAI.ChatGPT-Desktop_2p2nqsd0c76g0")).unwrap();
        let env = |v: &str| (v == "LOCALAPPDATA").then(|| local.clone());
        let procs = [running("windsurf.EXE", r"D:\W\windsurf.EXE")];
        let catalog = bundled();
        let find = |id: &str| catalog.apps.iter().find(|a| a.id == id).unwrap();

        let openai = detect(find("openai"), &procs, &env);
        assert!(openai.location.unwrap().ends_with("OpenAI.ChatGPT-Desktop_2p2nqsd0c76g0"));

        let cursor = detect(find("cursor"), &procs, &env);
        assert!(cursor.location.is_some());
        assert_eq!(cursor.running_exe, None);

        let windsurf = detect(find("windsurf"), &procs, &env);
        assert_eq!(windsurf.location, None);
        assert_eq!(windsurf.running_exe.as_deref(), Some(r"D:\W\windsurf.EXE"));
    }

    #[test]
    fn expand_handles_unknown_vars_and_literal_paths() {
        assert_eq!(expand(r"%NOPE%\x", &|_| None), None);
        assert_eq!(expand(r"D:\abs\path\that\does\not\exist", &|_| None), None);
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().to_string_lossy().into_owned();
        assert_eq!(expand(&p, &|_| None), Some(dir.path().to_path_buf()));
    }
}

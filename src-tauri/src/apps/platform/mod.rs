//! Cross-platform app discovery, `.app` / `.desktop` inspection, launch, file picker, and icon extraction.

#[cfg(any(target_os = "linux", test))]
pub mod linux;
#[cfg(any(target_os = "macos", test))]
pub mod macos;
#[cfg(any(windows, test))]
pub mod windows;

use std::io::Read;
use std::path::{Path, PathBuf};

use crate::model::types::ProcessEntry;

/// Strips trailing `/` characters except when the entire path is `"/"`.
pub fn trim_unix_trailing_slash(raw: &str) -> &str {
    let trimmed = raw.trim();
    if trimmed == "/" {
        return "/";
    }
    let stripped = trimmed.trim_end_matches('/');
    if stripped.is_empty() && trimmed.starts_with('/') {
        "/"
    } else {
        stripped
    }
}

/// Expands leading `~/` against `home` (if available).
pub fn expand_tilde_with(path: &str, home: Option<&str>) -> Option<PathBuf> {
    if let Some(rest) = path.strip_prefix("~/") {
        let h = home?.trim();
        (!h.is_empty()).then(|| PathBuf::from(h).join(rest))
    } else {
        Some(PathBuf::from(path))
    }
}

/// Returns `true` when `path` exists as a regular file (following symlinks) and begins with `#!`.
///
/// XNU (`proc_pidpath`) and Linux (`/proc/<pid>/exe`) report the interpreter binary (e.g. `node`,
/// `python3`, `bash`) rather than the script file, so shebang scripts cannot be matched per-script.
pub fn is_shebang_script(path: &Path) -> bool {
    let Ok(mut file) = std::fs::File::open(path) else {
        return false;
    };
    let Ok(meta) = file.metadata() else {
        return false;
    };
    if !meta.is_file() {
        return false;
    }
    let mut magic = [0u8; 2];
    file.read_exact(&mut magic).is_ok() && &magic == b"#!"
}

/// Returns `true` when `name` looks like a bare version string rather than a stable program name
/// (e.g. `2.1.85`, `v1.4.2-beta.1`, `20260415` — such as `claude -> .../versions/2.1.85`),
/// while keeping real binary names like `v8`, `7z`, `python3.12`, or `codex-aarch64-apple-darwin` false.
pub fn is_version_like_filename(name: &str) -> bool {
    let trimmed = name.trim();
    if trimmed.is_empty() {
        return false;
    }
    if trimmed.bytes().all(|b| b.is_ascii_digit()) {
        return true;
    }
    let body = trimmed
        .strip_prefix('v')
        .or_else(|| trimmed.strip_prefix('V'))
        .unwrap_or(trimmed);
    if !body.as_bytes().first().is_some_and(u8::is_ascii_digit) {
        return false;
    }
    let core = body.split(['-', '+']).next().unwrap_or(body);
    core.contains('.')
        && !core.starts_with('.')
        && !core.ends_with('.')
        && core.bytes().all(|b| b.is_ascii_digit() || b == b'.')
}

/// Returns `true` when `canon_path` resides inside a versioned package manager tree where upgrades
/// change the directory path while keeping the executable basename stable.
pub fn is_versioned_package_path(canon_path: &str) -> bool {
    const MARKERS: &[&str] = &[
        "/Cellar/",
        "/Caskroom/",
        "/linuxbrew/",
        "/nix/store/",
        "/.nix-profile/",
        "/snap/",
        "/.asdf/installs/",
        "/.mise/installs/",
        "/.nvm/versions/",
        "/.volta/tools/",
        "/.pyenv/versions/",
        "/.rbenv/versions/",
    ];
    MARKERS.iter().any(|m| canon_path.contains(m))
}

/// Normalizes a Unix binary path (handling symlinks and version-named targets) into `(app_entry, rule_entry)`:
/// - `app_entry`: used by Apps (`AppConfigModal`) or `resolve_process_input(..., for_app: true)`.
///   - Version-named symlink target (e.g. `claude -> .../versions/2.1.85`): keeps `Path(canon)` so we never emit `Name("2.1.85")`.
///   - Otherwise: emits `Name(canon_basename)` when picked via file dialog (`prefer_name_for_app = true`),
///     or preserves explicit `Path(canon)` when the user typed a non-versioned path directly (`prefer_name_for_app = false`),
///     except versioned package symlinks (`/Cellar/` etc.) which normalize to `Name(canon_basename)`.
/// - `rule_entry`: used by manual Process Routing rules (`for_app: false`).
///   - Symlink into versioned package tree (`/Cellar/`, `/nix/store/`, etc.) with non-version basename:
///     normalizes to `Name(canon_basename)` so `brew upgrade` doesn't break the rule and symlink path isn't dead.
///   - Any other symlink (including version-named target like `.../versions/2.1.85`): resolves to `Path(canon)`
///     matching kernel `proc_pidpath` / `/proc/<pid>/exe`.
///   - Non-symlink path: keeps `Path(path)`.
pub fn normalize_unix_binary_entries(
    path: &Path,
    prefer_name_for_app: bool,
) -> (ProcessEntry, ProcessEntry, PathBuf) {
    let is_symlink = std::fs::symlink_metadata(path)
        .map(|m| m.file_type().is_symlink())
        .unwrap_or(false);
    let resolved = if is_symlink {
        std::fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf())
    } else {
        path.to_path_buf()
    };
    let resolved_str = resolved.to_string_lossy().into_owned();
    let orig_str = path.to_string_lossy().into_owned();
    let basename = resolved
        .file_name()
        .and_then(|n| n.to_str())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| {
            path.file_name()
                .and_then(|n| n.to_str())
                .unwrap_or("")
        });

    if is_symlink {
        if is_version_like_filename(basename) {
            let entry = ProcessEntry::path(&resolved_str);
            return (entry.clone(), entry, resolved);
        }
        if is_versioned_package_path(&resolved_str) {
            let name_entry = ProcessEntry::name(basename);
            return (name_entry.clone(), name_entry, resolved);
        }
        let app_entry = if prefer_name_for_app {
            ProcessEntry::name(basename)
        } else {
            ProcessEntry::path(&resolved_str)
        };
        let rule_entry = ProcessEntry::path(&resolved_str);
        return (app_entry, rule_entry, resolved);
    }

    let app_entry = if prefer_name_for_app && !is_version_like_filename(basename) && !basename.is_empty() {
        ProcessEntry::name(basename)
    } else {
        ProcessEntry::path(&orig_str)
    };
    let rule_entry = ProcessEntry::path(&orig_str);
    (app_entry, rule_entry, resolved)
}

#[cfg(unix)]
pub(crate) fn ensure_unix_executable_file(path: &Path) -> Result<(), String> {
    use std::os::unix::fs::PermissionsExt;
    let meta = std::fs::metadata(path)
        .map_err(|e| format!("{}: {e}", path.display()))?;
    if !meta.is_file() {
        return Err(format!("{} is not a regular executable file", path.display()));
    }
    if meta.permissions().mode() & 0o111 == 0 {
        return Err(format!("{} does not have executable permission", path.display()));
    }
    Ok(())
}

#[cfg(target_os = "linux")]
pub(crate) fn spawn_reaped(mut cmd: std::process::Command) -> std::io::Result<()> {
    let mut child = cmd.spawn()?;
    let _ = std::thread::Builder::new()
        .name("routa-app-reap".into())
        .spawn(move || {
            let _ = child.wait();
        });
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detects_shebang_scripts_and_allows_native_binaries() {
        let dir = tempfile::tempdir().unwrap();
        let script = dir.path().join("wrapper");
        std::fs::write(&script, b"#!/usr/bin/env node\nconsole.log(1);\n").unwrap();
        assert!(is_shebang_script(&script));

        let elf = dir.path().join("native-elf");
        std::fs::write(&elf, b"\x7fELF\x02\x01\x01\x00").unwrap();
        assert!(!is_shebang_script(&elf));

        let macho = dir.path().join("native-macho");
        std::fs::write(&macho, [0xCF, 0xFA, 0xED, 0xFE, 0, 0, 0, 0]).unwrap();
        assert!(!is_shebang_script(&macho));

        assert!(!is_shebang_script(dir.path()));
        assert!(!is_shebang_script(&dir.path().join("missing")));
    }

    #[test]
    fn classifies_version_like_filenames_accurately() {
        assert!(is_version_like_filename("2.1.85"));
        assert!(is_version_like_filename("v1.4.2-beta.1"));
        assert!(is_version_like_filename("20260415"));
        assert!(!is_version_like_filename("v8"));
        assert!(!is_version_like_filename("7z"));
        assert!(!is_version_like_filename("python3.12"));
        assert!(!is_version_like_filename("codex-aarch64-apple-darwin"));
        assert!(!is_version_like_filename("claude"));
    }

    #[cfg(unix)]
    #[test]
    fn normalizes_homebrew_and_version_target_symlinks_distinctly() {
        use std::os::unix::fs::symlink;

        let dir = tempfile::tempdir().unwrap();

        // 1. Homebrew Cellar symlink -> Name("rg") for both app and manual rule
        let cellar_bin = dir.path().join("opt/homebrew/Cellar/ripgrep/14.1.0/bin");
        let brew_bin = dir.path().join("opt/homebrew/bin");
        std::fs::create_dir_all(&cellar_bin).unwrap();
        std::fs::create_dir_all(&brew_bin).unwrap();
        let real_rg = cellar_bin.join("rg");
        std::fs::write(&real_rg, [0xCF, 0xFA, 0xED, 0xFE]).unwrap();
        let link_rg = brew_bin.join("rg");
        symlink(&real_rg, &link_rg).unwrap();

        let (app_e, rule_e, _) = normalize_unix_binary_entries(&link_rg, false);
        assert_eq!(app_e, ProcessEntry::name("rg"));
        assert_eq!(rule_e, ProcessEntry::name("rg"));

        // 2. Version-filename symlink (claude -> .../versions/2.1.85) -> Path(canonical) for both!
        let ver_dir = dir.path().join("share/claude/versions");
        let local_bin = dir.path().join("local/bin");
        std::fs::create_dir_all(&ver_dir).unwrap();
        std::fs::create_dir_all(&local_bin).unwrap();
        let real_claude = ver_dir.join("2.1.85");
        std::fs::write(&real_claude, [0xCF, 0xFA, 0xED, 0xFE]).unwrap();
        let link_claude = local_bin.join("claude");
        symlink(&real_claude, &link_claude).unwrap();

        let canon_claude = std::fs::canonicalize(&real_claude).unwrap();
        let (app_c, rule_c, _) = normalize_unix_binary_entries(&link_claude, true);
        assert_eq!(app_c, ProcessEntry::path(canon_claude.to_string_lossy()));
        assert_eq!(rule_c, ProcessEntry::path(canon_claude.to_string_lossy()));

        // 3. Symlink to shebang script is caught by is_shebang_script
        let real_js = dir.path().join("cli.js");
        std::fs::write(&real_js, b"#!/usr/bin/env node\n").unwrap();
        let link_js = local_bin.join("my-node-cli");
        symlink(&real_js, &link_js).unwrap();
        assert!(is_shebang_script(&link_js));
    }
}

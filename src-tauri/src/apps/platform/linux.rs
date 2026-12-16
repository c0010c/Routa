//! Linux `.desktop` parsing, XDG Portal / GTK / CLI file picker, X11 / Wayland / D-Bus focus,
//! terminal-aware CLI launch, and Freedesktop icon theme extraction.

use std::path::{Path, PathBuf};

#[cfg(target_os = "linux")]
use crate::apps::detect::LaunchTarget;
#[cfg(target_os = "linux")]
use crate::apps::launch::LaunchOutcome;
#[cfg(target_os = "linux")]
use crate::error::{BackendError, ErrorCode};
#[cfg(target_os = "linux")]
use tauri::{AppHandle, Manager};

#[derive(Clone, Debug, PartialEq)]
pub(crate) struct DesktopEntryInfo {
    pub id: String,
    pub path: PathBuf,
    pub name: Option<String>,
    pub exec: PathBuf,
    pub try_exec: Option<PathBuf>,
    pub icon: Option<String>,
    pub terminal: bool,
    pub dbus_activatable: bool,
    pub no_display: bool,
    pub startup_wm_class: Option<String>,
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

pub(crate) fn parse_desktop_content(
    content: &str,
    path: &Path,
    id: &str,
    resolve_bin: impl Fn(&str) -> Option<PathBuf>,
) -> Option<DesktopEntryInfo> {
    let mut in_entry = false;
    let mut entry_type: Option<String> = None;
    let mut name: Option<String> = None;
    let mut exec_raw: Option<String> = None;
    let mut try_exec_raw: Option<String> = None;
    let mut icon: Option<String> = None;
    let mut terminal = false;
    let mut dbus_activatable = false;
    let mut no_display = false;
    let mut hidden = false;
    let mut startup_wm_class: Option<String> = None;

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
        if let Some(v) = line.strip_prefix("Type=") {
            entry_type = Some(v.trim().to_string());
        } else if let Some(v) = line.strip_prefix("Name=") {
            let t = v.trim();
            if !t.is_empty() {
                name = Some(t.to_string());
            }
        } else if let Some(v) = line.strip_prefix("Exec=") {
            exec_raw = Some(v.trim().to_string());
        } else if let Some(v) = line.strip_prefix("TryExec=") {
            let t = v.trim();
            if !t.is_empty() {
                try_exec_raw = Some(t.to_string());
            }
        } else if let Some(v) = line.strip_prefix("Icon=") {
            let trimmed = v.trim();
            if !trimmed.is_empty() {
                icon = Some(trimmed.to_string());
            }
        } else if let Some(v) = line.strip_prefix("Terminal=") {
            terminal = v.trim().eq_ignore_ascii_case("true");
        } else if let Some(v) = line.strip_prefix("DBusActivatable=") {
            dbus_activatable = v.trim().eq_ignore_ascii_case("true");
        } else if let Some(v) = line.strip_prefix("NoDisplay=") {
            no_display = v.trim().eq_ignore_ascii_case("true");
        } else if let Some(v) = line.strip_prefix("Hidden=") {
            hidden = v.trim().eq_ignore_ascii_case("true");
        } else if let Some(v) = line.strip_prefix("StartupWMClass=") {
            let t = v.trim();
            if !t.is_empty() {
                startup_wm_class = Some(t.to_string());
            }
        }
    }

    if hidden {
        return None;
    }
    if let Some(ref ty) = entry_type {
        if ty != "Application" {
            return None;
        }
    }

    let exec_line = exec_raw?;
    let first_token = parse_desktop_exec_program(&exec_line)?;
    let exec = resolve_bin(&first_token)?;
    let try_exec = try_exec_raw.as_deref().and_then(&resolve_bin);

    Some(DesktopEntryInfo {
        id: id.trim_end_matches(".desktop").to_string(),
        path: path.to_path_buf(),
        name,
        exec,
        try_exec,
        icon,
        terminal,
        dbus_activatable,
        no_display,
        startup_wm_class,
    })
}

#[cfg(any(target_os = "linux", all(test, unix)))]
pub(crate) fn parse_portal_file_uri(uri: &str) -> Option<PathBuf> {
    let url = url::Url::parse(uri).ok()?;
    if url.scheme() != "file" {
        return None;
    }
    url.to_file_path().ok()
}

pub(crate) fn is_x11_focus_target(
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

pub(crate) fn find_sway_pid_in_tree(
    node: &serde_json::Value,
    pids: &std::collections::HashSet<u32>,
) -> Option<u32> {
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

pub(crate) fn find_hyprland_target(
    clients: &serde_json::Value,
    pids: &std::collections::HashSet<u32>,
) -> Option<String> {
    let arr = clients.as_array()?;
    for item in arr {
        let Some(pid) = item
            .get("pid")
            .and_then(|v| v.as_u64())
            .and_then(|v| u32::try_from(v).ok())
        else {
            continue;
        };
        if pids.contains(&pid) {
            if let Some(addr) = item
                .get("address")
                .and_then(|v| v.as_str())
                .filter(|s| !s.is_empty())
            {
                return Some(format!("address:{addr}"));
            }
            return Some(format!("pid:{pid}"));
        }
    }
    None
}

pub(crate) fn find_niri_window_id(
    windows: &serde_json::Value,
    pids: &std::collections::HashSet<u32>,
) -> Option<u64> {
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
pub(crate) fn xdg_data_dirs() -> Vec<PathBuf> {
    let mut dirs = Vec::new();
    let mut push_unique = |p: PathBuf| {
        if !p.as_os_str().is_empty() && !dirs.contains(&p) {
            dirs.push(p);
        }
    };

    if let Ok(xdg_home) = std::env::var("XDG_DATA_HOME") {
        if !xdg_home.trim().is_empty() {
            push_unique(PathBuf::from(xdg_home));
        }
    } else if let Ok(home) = std::env::var("HOME") {
        push_unique(PathBuf::from(&home).join(".local/share"));
    }

    if let Ok(xdg_dirs) = std::env::var("XDG_DATA_DIRS") {
        for part in std::env::split_paths(&xdg_dirs) {
            push_unique(part);
        }
    } else {
        push_unique(PathBuf::from("/usr/local/share"));
        push_unique(PathBuf::from("/usr/share"));
    }

    if let Ok(home) = std::env::var("HOME") {
        push_unique(PathBuf::from(&home).join(".local/share/flatpak/exports/share"));
    }
    push_unique(PathBuf::from("/var/lib/flatpak/exports/share"));
    push_unique(PathBuf::from("/var/lib/snapd/desktop"));

    dirs
}

#[cfg(target_os = "linux")]
pub(crate) fn desktop_application_dirs() -> Vec<PathBuf> {
    xdg_data_dirs()
        .into_iter()
        .map(|d| d.join("applications"))
        .collect()
}

#[cfg(target_os = "linux")]
pub(crate) fn resolve_command_on_path(bin: &str) -> Option<PathBuf> {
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
fn desktop_id_from_path(path: &Path, app_dirs: &[PathBuf]) -> String {
    for dir in app_dirs {
        if let Ok(rel) = path.strip_prefix(dir) {
            let rel_str = rel.to_string_lossy();
            let trimmed = rel_str.strip_suffix(".desktop").unwrap_or(&rel_str);
            return trimmed.replace('/', "-");
        }
    }
    path.file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_string()
}

#[cfg(target_os = "linux")]
pub(crate) fn parse_desktop_file_at(path: &Path) -> Option<DesktopEntryInfo> {
    let content = std::fs::read_to_string(path).ok()?;
    let app_dirs = desktop_application_dirs();
    let id = desktop_id_from_path(path, &app_dirs);
    parse_desktop_content(&content, path, &id, resolve_command_on_path)
}

#[cfg(target_os = "linux")]
pub(crate) fn find_desktop_by_id(id: &str) -> Option<DesktopEntryInfo> {
    let dirs = desktop_application_dirs();
    let filename = if id.ends_with(".desktop") {
        id.to_string()
    } else {
        format!("{id}.desktop")
    };
    let path = dirs
        .into_iter()
        .map(|d| d.join(&filename))
        .find(|p| p.is_file())?;
    let content = std::fs::read_to_string(&path).ok()?;
    parse_desktop_content(&content, &path, id, resolve_command_on_path)
}

#[cfg(target_os = "linux")]
pub(crate) fn find_desktop_for_exe(exe: &Path) -> Option<DesktopEntryInfo> {
    let target_canon = dunce::canonicalize(exe).unwrap_or_else(|_| exe.to_path_buf());
    let mut best: Option<(u8, DesktopEntryInfo)> = None;

    for dir in desktop_application_dirs() {
        let Ok(entries) = std::fs::read_dir(&dir) else {
            continue;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            if path.extension().and_then(|e| e.to_str()) != Some("desktop") || !path.is_file() {
                continue;
            }
            let Some(info) = parse_desktop_file_at(&path) else {
                continue;
            };
            let exec_canon = dunce::canonicalize(&info.exec).unwrap_or_else(|_| info.exec.clone());
            let try_match = info.try_exec.as_ref().is_some_and(|t| {
                dunce::canonicalize(t).unwrap_or_else(|_| t.clone()) == target_canon
            });
            if exec_canon != target_canon && !try_match {
                continue;
            }
            let score = match (!info.no_display, info.icon.is_some()) {
                (true, true) => 3,
                (true, false) => 2,
                (false, true) => 1,
                (false, false) => 0,
            };
            if score == 3 {
                return Some(info);
            }
            if best.as_ref().is_none_or(|(s, _)| score > *s) {
                best = Some((score, info));
            }
        }
    }

    best.map(|(_, info)| info)
}

#[cfg(target_os = "linux")]
enum PortalPickOutcome {
    Picked(PathBuf),
    Cancelled,
    Unavailable,
}

#[cfg(target_os = "linux")]
async fn pick_via_xdg_portal(title: &str) -> PortalPickOutcome {
    use futures_util::StreamExt;
    use std::collections::HashMap;
    use zbus::zvariant::{OwnedObjectPath, OwnedValue, Value};

    let Ok(conn) = zbus::Connection::session().await else {
        return PortalPickOutcome::Unavailable;
    };
    let Some(unique_name) = conn.unique_name() else {
        return PortalPickOutcome::Unavailable;
    };
    let sender = unique_name
        .as_str()
        .trim_start_matches(':')
        .replace('.', "_");
    let token = format!("routa_{}", uuid::Uuid::new_v4().simple());
    let expected_path = format!("/org/freedesktop/portal/desktop/request/{sender}/{token}");

    let Ok(rule) = zbus::MatchRule::builder()
        .msg_type(zbus::message::Type::Signal)
        .interface("org.freedesktop.portal.Request")
        .and_then(|b| b.member("Response"))
        .and_then(|b| b.path(expected_path.as_str()))
        .map(|b| b.build())
    else {
        return PortalPickOutcome::Unavailable;
    };

    let Ok(mut stream) = zbus::MessageStream::for_match_rule(rule, &conn, Some(4)).await else {
        return PortalPickOutcome::Unavailable;
    };

    let mut options: HashMap<&str, Value<'_>> = HashMap::new();
    options.insert("handle_token", Value::from(token.as_str()));
    options.insert("modal", Value::from(true));
    options.insert("multiple", Value::from(false));

    let reply = conn
        .call_method(
            Some("org.freedesktop.portal.Desktop"),
            "/org/freedesktop/portal/desktop",
            Some("org.freedesktop.portal.FileChooser"),
            "OpenFile",
            &("", title, options),
        )
        .await;

    let Ok(msg) = reply else {
        return PortalPickOutcome::Unavailable;
    };
    if let Ok(actual_path) = msg.body().deserialize::<OwnedObjectPath>() {
        if actual_path.as_str() != expected_path {
            return PortalPickOutcome::Unavailable;
        }
    }

    while let Some(Ok(sig)) = stream.next().await {
        let Ok((response, results)) = sig
            .body()
            .deserialize::<(u32, HashMap<String, OwnedValue>)>()
        else {
            continue;
        };
        if response == 0 {
            if let Some(uris_val) = results.get("uris") {
                if let Ok(uris) = Vec::<String>::try_from(uris_val.clone()) {
                    if let Some(path) = uris.first().and_then(|u| parse_portal_file_uri(u)) {
                        return PortalPickOutcome::Picked(path);
                    }
                }
            }
            return PortalPickOutcome::Cancelled;
        }
        return PortalPickOutcome::Cancelled;
    }

    PortalPickOutcome::Unavailable
}

#[cfg(target_os = "linux")]
async fn pick_via_gtk_dialog(app: &AppHandle, title: &str) -> Result<Option<PathBuf>, ()> {
    use gtk::prelude::*;

    let (tx, rx) = tokio::sync::oneshot::channel();
    let app_handle = app.clone();
    let title = title.to_string();
    let scheduled = app.run_on_main_thread(move || {
        let parent = app_handle
            .get_webview_window("main")
            .and_then(|w| w.gtk_window().ok());
        let dialog = gtk::FileChooserDialog::with_buttons(
            Some(&title),
            parent.as_ref(),
            gtk::FileChooserAction::Open,
            &[
                ("_Cancel", gtk::ResponseType::Cancel),
                ("_Open", gtk::ResponseType::Accept),
            ],
        );
        dialog.set_select_multiple(false);
        dialog.set_modal(true);
        let resp = dialog.run();
        let selected = (resp == gtk::ResponseType::Accept)
            .then(|| dialog.filename())
            .flatten();
        dialog.close();
        unsafe {
            dialog.destroy();
        }
        let _ = tx.send(selected);
    });
    if scheduled.is_err() {
        return Err(());
    }
    rx.await.map_err(|_| ())
}

#[cfg(target_os = "linux")]
pub async fn pick_executable_dialog(
    app: &AppHandle,
    title: &str,
) -> Result<Option<PathBuf>, BackendError> {
    match pick_via_xdg_portal(title).await {
        PortalPickOutcome::Picked(p) => return Ok(Some(p)),
        PortalPickOutcome::Cancelled => return Ok(None),
        PortalPickOutcome::Unavailable => {}
    }

    if let Ok(selected) = pick_via_gtk_dialog(app, title).await {
        return Ok(selected);
    }

    let title_owned = title.to_string();
    tauri::async_runtime::spawn_blocking(move || pick_cli_executable_dialog(&title_owned))
        .await
        .map_err(|e| BackendError::detail(ErrorCode::PickFileFailed, e.to_string()))?
}

#[cfg(all(unix, not(target_os = "macos")))]
pub(crate) fn pick_cli_executable_dialog(title: &str) -> Result<Option<PathBuf>, BackendError> {
    use std::io::ErrorKind;
    use std::process::Command;

    match Command::new("zenity")
        .args(["--file-selection", &format!("--title={title}")])
        .output()
    {
        Ok(out) => {
            if out.status.success() {
                let p = String::from_utf8_lossy(&out.stdout).trim().to_string();
                return Ok((!p.is_empty()).then(|| PathBuf::from(p)));
            }
            if matches!(out.status.code(), Some(1 | 5)) {
                return Ok(None);
            }
            return Err(BackendError::detail(
                ErrorCode::OpenFilePickerFailed,
                String::from_utf8_lossy(&out.stderr).trim().to_string(),
            ));
        }
        Err(e) if e.kind() == ErrorKind::NotFound => {}
        Err(e) => {
            return Err(BackendError::detail(
                ErrorCode::OpenFilePickerFailed,
                e.to_string(),
            ))
        }
    }

    let start_dir = std::env::var("HOME").unwrap_or_else(|_| "/usr/bin".into());
    match Command::new("kdialog")
        .args(["--getopenfilename", &start_dir, "--title", title])
        .output()
    {
        Ok(out) => {
            if out.status.success() {
                let p = String::from_utf8_lossy(&out.stdout).trim().to_string();
                return Ok((!p.is_empty()).then(|| PathBuf::from(p)));
            }
            if out.status.code() == Some(1) {
                return Ok(None);
            }
            return Err(BackendError::detail(
                ErrorCode::OpenFilePickerFailed,
                String::from_utf8_lossy(&out.stderr).trim().to_string(),
            ));
        }
        Err(e) if e.kind() == ErrorKind::NotFound => {}
        Err(e) => {
            return Err(BackendError::detail(
                ErrorCode::OpenFilePickerFailed,
                e.to_string(),
            ))
        }
    }

    Err(BackendError::detail(
        ErrorCode::OpenFilePickerFailed,
        "neither zenity nor kdialog is installed".to_string(),
    ))
}

#[cfg(target_os = "linux")]
fn spawn_detached(exe: &Path) -> std::io::Result<()> {
    use std::os::unix::process::CommandExt;
    use std::process::{Command, Stdio};

    let mut cmd = Command::new(exe);
    cmd.stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    unsafe {
        cmd.pre_exec(|| {
            libc::setsid();
            Ok(())
        });
    }
    super::spawn_reaped(cmd)
}

#[cfg(target_os = "linux")]
fn launch_in_terminal_emulator(exe: &Path) -> Result<(), BackendError> {
    use std::os::unix::process::CommandExt;
    use std::process::{Command, Stdio};

    const TERMINALS: &[(&str, &[&str])] = &[
        ("gnome-terminal", &["--"]),
        ("ptyxis", &["--"]),
        ("kgx", &["--"]),
        ("konsole", &["-e"]),
        ("xfce4-terminal", &["-x"]),
        ("kitty", &["--"]),
        ("alacritty", &["-e"]),
        ("wezterm", &["start", "--"]),
        ("x-terminal-emulator", &["-e"]),
        ("xterm", &["-e"]),
    ];

    for (term, prefix_args) in TERMINALS {
        let Some(term_bin) = resolve_command_on_path(term) else {
            continue;
        };
        let mut cmd = Command::new(term_bin);
        cmd.args(*prefix_args)
            .arg(exe)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        unsafe {
            cmd.pre_exec(|| {
                libc::setsid();
                Ok(())
            });
        }
        if super::spawn_reaped(cmd).is_ok() {
            return Ok(());
        }
    }

    Err(BackendError::detail(
        ErrorCode::AppLaunchFailed,
        "no desktop terminal emulator found to launch CLI program".to_string(),
    ))
}

#[cfg(target_os = "linux")]
pub fn launch(t: &LaunchTarget) -> Result<(), BackendError> {
    use std::process::{Command, Stdio};

    match t {
        LaunchTarget::Desktop {
            id,
            exec,
            terminal,
            ..
        } => {
            if *terminal {
                super::ensure_unix_executable_file(exec)
                    .map_err(|e| BackendError::detail(ErrorCode::AppLaunchFailed, e))?;
                return launch_in_terminal_emulator(exec);
            }
            if resolve_command_on_path("gtk-launch").is_some() {
                let mut gtk = Command::new("gtk-launch");
                gtk.arg(id)
                    .stdin(Stdio::null())
                    .stdout(Stdio::null())
                    .stderr(Stdio::null());
                if super::spawn_reaped(gtk).is_ok() {
                    return Ok(());
                }
            }
            super::ensure_unix_executable_file(exec)
                .map_err(|e| BackendError::detail(ErrorCode::AppLaunchFailed, e))?;
            spawn_detached(exec)
                .map_err(|e| BackendError::detail(ErrorCode::AppLaunchFailed, e.to_string()))
        }
        LaunchTarget::Exe(p) => {
            super::ensure_unix_executable_file(p)
                .map_err(|e| BackendError::detail(ErrorCode::AppLaunchFailed, e))?;
            if let Some(info) = find_desktop_for_exe(p) {
                if !info.terminal {
                    return spawn_detached(p).map_err(|e| {
                        BackendError::detail(ErrorCode::AppLaunchFailed, e.to_string())
                    });
                }
            }
            launch_in_terminal_emulator(p)
        }
        _ => Err(ErrorCode::UnsupportedOnPlatform.into()),
    }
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
        conn.intern_atom(false, name)
            .ok()?
            .reply()
            .ok()
            .map(|r| r.atom)
    };
    let Some(net_client_list) = intern(b"_NET_CLIENT_LIST") else {
        return false;
    };
    let Some(net_wm_pid) = intern(b"_NET_WM_PID") else {
        return false;
    };
    let Some(net_wm_window_type) = intern(b"_NET_WM_WINDOW_TYPE") else {
        return false;
    };
    let Some(net_wm_state) = intern(b"_NET_WM_STATE") else {
        return false;
    };
    let Some(net_wm_state_skip_taskbar) = intern(b"_NET_WM_STATE_SKIP_TASKBAR") else {
        return false;
    };
    let Some(net_wm_desktop) = intern(b"_NET_WM_DESKTOP") else {
        return false;
    };
    let Some(net_current_desktop) = intern(b"_NET_CURRENT_DESKTOP") else {
        return false;
    };
    let Some(net_active_window) = intern(b"_NET_ACTIVE_WINDOW") else {
        return false;
    };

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
            let ev =
                ClientMessageEvent::new(32, root, net_current_desktop, [wd, CURRENT_TIME, 0, 0, 0]);
            let _ = conn.send_event(false, root, mask, ev);
        }
    }

    let active_ev = ClientMessageEvent::new(
        32,
        target_win,
        net_active_window,
        [2, CURRENT_TIME, 0, 0, 0],
    );
    if conn.send_event(false, root, mask, active_ev).is_err() {
        return false;
    }
    let _ = conn.map_window(target_win);
    let _ = conn.configure_window(
        target_win,
        &ConfigureWindowAux::new().stack_mode(StackMode::ABOVE),
    );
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
    let token = std::env::var("XDG_ACTIVATION_TOKEN")
        .ok()
        .filter(|s| !s.is_empty());
    handle.block_on(async move {
        let Ok(conn) = zbus::Connection::session().await else {
            return false;
        };
        let mut platform_data: std::collections::HashMap<&str, zbus::zvariant::Value<'_>> =
            std::collections::HashMap::new();
        if let Some(ref tok) = token {
            platform_data.insert("activation-token", zbus::zvariant::Value::from(tok.as_str()));
            platform_data.insert(
                "desktop-startup-id",
                zbus::zvariant::Value::from(tok.as_str()),
            );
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
fn activate_desktop_entry(info: &DesktopEntryInfo) -> bool {
    use std::process::{Command, Stdio};

    if info.terminal {
        return false;
    }
    if info.dbus_activatable && dbus_activate_desktop(&info.id) {
        return true;
    }
    if resolve_command_on_path("gtk-launch").is_none() {
        return false;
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
    super::spawn_reaped(gtk).is_ok()
}

#[cfg(target_os = "linux")]
pub fn focus_or_launch(t: &LaunchTarget) -> Result<LaunchOutcome, BackendError> {
    let processes = crate::procroute::processes::process_identities();
    let pids: std::collections::HashSet<u32> = t.matching_pids(&processes).collect();
    if !pids.is_empty() {
        let desktop_info = match t {
            LaunchTarget::Desktop { id, .. } => find_desktop_by_id(id),
            LaunchTarget::Exe(p) => find_desktop_for_exe(p),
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

#[cfg(target_os = "linux")]
const MAX_SVG_BYTES: usize = 256 * 1024;
#[cfg(target_os = "linux")]
const MAX_RAW_PNG_BYTES: usize = 256 * 1024;

#[cfg(target_os = "linux")]
fn encode_icon_file(path: &Path) -> Option<String> {
    use base64::Engine;

    let bytes = std::fs::read(path).ok()?;
    if bytes.is_empty() {
        return None;
    }
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase());
    let is_png = ext.as_deref() == Some("png") || bytes.starts_with(b"\x89PNG\r\n\x1a\n");
    if is_png {
        if bytes.len() > 8 * 1024 * 1024 {
            return None;
        }
        let png = if bytes.len() <= MAX_RAW_PNG_BYTES {
            crate::apps::icon::normalize_png_bytes(&bytes).unwrap_or(bytes)
        } else {
            crate::apps::icon::normalize_png_bytes(&bytes)?
        };
        return Some(format!(
            "data:image/png;base64,{}",
            base64::engine::general_purpose::STANDARD.encode(png)
        ));
    }
    let is_svg = ext.as_deref() == Some("svg")
        || bytes.starts_with(b"<svg")
        || bytes.starts_with(b"<?xml");
    if is_svg && bytes.len() <= MAX_SVG_BYTES {
        return Some(format!(
            "data:image/svg+xml;base64,{}",
            base64::engine::general_purpose::STANDARD.encode(bytes)
        ));
    }
    None
}

#[cfg(target_os = "linux")]
fn active_icon_themes() -> Vec<String> {
    let mut themes = Vec::new();
    let mut push_theme = |t: String| {
        let t = t.trim().to_string();
        if !t.is_empty() && !themes.contains(&t) {
            themes.push(t);
        }
    };
    if let Ok(home) = std::env::var("HOME") {
        let home = PathBuf::from(home);
        for rel in [".config/gtk-3.0/settings.ini", ".config/gtk-4.0/settings.ini"] {
            if let Ok(text) = std::fs::read_to_string(home.join(rel)) {
                for line in text.lines() {
                    if let Some(val) = line.trim().strip_prefix("gtk-icon-theme-name") {
                        if let Some(name) = val.trim_start().strip_prefix('=') {
                            push_theme(name.trim().trim_matches('"').to_string());
                        }
                    }
                }
            }
        }
    }
    push_theme("hicolor".into());
    push_theme("Adwaita".into());
    push_theme("breeze".into());
    themes
}

#[cfg(target_os = "linux")]
fn resolve_icon_name(icon_name: &str) -> Option<String> {
    let direct = Path::new(icon_name);
    if direct.is_absolute() && direct.is_file() {
        return encode_icon_file(direct);
    }

    let stem = icon_name
        .strip_suffix(".png")
        .or_else(|| icon_name.strip_suffix(".svg"))
        .unwrap_or(icon_name);

    let data_dirs = xdg_data_dirs();
    let themes = active_icon_themes();
    let std_sizes = [
        "128x128", "96x96", "64x64", "256x256", "48x48", "512x512", "scalable",
    ];
    let alt_sizes = ["128", "96", "64", "48", "scalable"];

    for theme in &themes {
        for data_dir in &data_dirs {
            let theme_dir = data_dir.join("icons").join(theme);
            if !theme_dir.is_dir() {
                continue;
            }
            for size in std_sizes {
                for ext in ["png", "svg"] {
                    let cand = theme_dir
                        .join(size)
                        .join("apps")
                        .join(format!("{stem}.{ext}"));
                    if cand.is_file() {
                        if let Some(uri) = encode_icon_file(&cand) {
                            return Some(uri);
                        }
                    }
                }
            }
            for size in alt_sizes {
                for ext in ["png", "svg"] {
                    let cand = theme_dir
                        .join("apps")
                        .join(size)
                        .join(format!("{stem}.{ext}"));
                    if cand.is_file() {
                        if let Some(uri) = encode_icon_file(&cand) {
                            return Some(uri);
                        }
                    }
                }
            }
        }
    }

    for data_dir in &data_dirs {
        let pix = data_dir.join("pixmaps");
        for ext in ["png", "svg"] {
            let cand = pix.join(format!("{stem}.{ext}"));
            if cand.is_file() {
                if let Some(uri) = encode_icon_file(&cand) {
                    return Some(uri);
                }
            }
        }
    }
    for ext in ["png", "svg"] {
        let cand = PathBuf::from("/usr/share/pixmaps").join(format!("{stem}.{ext}"));
        if cand.is_file() {
            if let Some(uri) = encode_icon_file(&cand) {
                return Some(uri);
            }
        }
    }
    None
}

#[cfg(target_os = "linux")]
pub(crate) fn probe_adjacent_icons(exe_path: &Path) -> Option<String> {
    let canon = dunce::canonicalize(exe_path).unwrap_or_else(|_| exe_path.to_path_buf());
    let mut dirs = Vec::new();
    for p in [exe_path, canon.as_path()] {
        if let Some(dir) = p.parent() {
            let dir_buf = dir.to_path_buf();
            if !dirs.contains(&dir_buf) {
                dirs.push(dir_buf);
            }
        }
    }

    let mut stems = Vec::new();
    for p in [exe_path, canon.as_path()] {
        if let Some(s) = p
            .file_stem()
            .and_then(|n| n.to_str())
            .filter(|s| !s.is_empty())
        {
            let own = s.to_string();
            let low = s.to_ascii_lowercase();
            if !stems.contains(&own) {
                stems.push(own);
            }
            if !stems.contains(&low) {
                stems.push(low);
            }
        }
    }

    for dir in &dirs {
        let dir_icon = dir.join(".DirIcon");
        if dir_icon.is_file() {
            if let Some(uri) = encode_icon_file(&dir_icon) {
                return Some(uri);
            }
        }
        let search_dirs: [PathBuf; 5] = [
            dir.clone(),
            dir.join("resources/app"),
            dir.join("resources"),
            dir.join("icons"),
            dir.join("share"),
        ];
        for sd in &search_dirs {
            if !sd.is_dir() {
                continue;
            }
            for stem in &stems {
                for ext in ["png", "svg"] {
                    let cand = sd.join(format!("{stem}.{ext}"));
                    if cand.is_file() {
                        if let Some(uri) = encode_icon_file(&cand) {
                            return Some(uri);
                        }
                    }
                }
            }
            for generic in ["icon.png", "icon.svg", "app.png", "app.svg"] {
                let cand = sd.join(generic);
                if cand.is_file() {
                    if let Some(uri) = encode_icon_file(&cand) {
                        return Some(uri);
                    }
                }
            }
        }

        if dir.file_name().and_then(|n| n.to_str()) == Some("bin") {
            if let Some(prefix) = dir.parent() {
                let share = prefix.join("share");
                for stem in &stems {
                    for size in [
                        "128x128", "96x96", "64x64", "256x256", "48x48", "scalable",
                    ] {
                        for ext in ["png", "svg"] {
                            let cand = share
                                .join("icons/hicolor")
                                .join(size)
                                .join("apps")
                                .join(format!("{stem}.{ext}"));
                            if cand.is_file() {
                                if let Some(uri) = encode_icon_file(&cand) {
                                    return Some(uri);
                                }
                            }
                        }
                    }
                    for ext in ["png", "svg"] {
                        let cand = share.join("pixmaps").join(format!("{stem}.{ext}"));
                        if cand.is_file() {
                            if let Some(uri) = encode_icon_file(&cand) {
                                return Some(uri);
                            }
                        }
                    }
                }
            }
        }
    }

    None
}

#[cfg(target_os = "linux")]
fn is_generic_runtime_stem(stem: &str) -> bool {
    matches!(
        stem.to_ascii_lowercase().as_str(),
        "sh" | "bash"
            | "zsh"
            | "dash"
            | "fish"
            | "env"
            | "python"
            | "python3"
            | "node"
            | "java"
            | "ruby"
            | "perl"
            | "php"
    )
}

#[cfg(target_os = "linux")]
pub fn extract_icon_data_uri(target: &LaunchTarget) -> Option<String> {
    match target {
        LaunchTarget::Desktop {
            icon: Some(icon), ..
        } => resolve_icon_name(icon),
        LaunchTarget::Desktop { exec, .. } | LaunchTarget::Exe(exec) => {
            if let Some(info) = find_desktop_for_exe(exec) {
                if let Some(ref icon_name) = info.icon {
                    if let Some(uri) = resolve_icon_name(icon_name) {
                        return Some(uri);
                    }
                }
            }
            if let Some(uri) = probe_adjacent_icons(exec) {
                return Some(uri);
            }
            let stem = exec.file_stem().and_then(|n| n.to_str())?;
            if is_generic_runtime_stem(stem) {
                return None;
            }
            resolve_icon_name(stem).or_else(|| {
                let low = stem.to_ascii_lowercase();
                (low != stem).then(|| resolve_icon_name(&low)).flatten()
            })
        }
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_desktop_content_parses_terminal_flag_correctly() {
        let resolve = |bin: &str| Some(PathBuf::from(bin));
        let cli_desktop = "[Desktop Entry]\n\
Type=Application\n\
Name=Codex CLI\n\
Exec=/usr/local/bin/codex\n\
Terminal=true\n";
        let info = parse_desktop_content(
            cli_desktop,
            Path::new("/usr/share/applications/codex.desktop"),
            "codex",
            resolve,
        )
        .unwrap();
        assert!(info.terminal);
        assert_eq!(info.exec, PathBuf::from("/usr/local/bin/codex"));
    }
}

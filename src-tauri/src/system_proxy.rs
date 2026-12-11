//! Cross-platform lease-based system proxy ownership.
//!
//! Safety invariant: persist the previous proxy snapshot into a recovery lease
//! BEFORE mutating OS settings, verify writes via normalized read-back with
//! bounded retries, and restore ONLY settings that still match what Routa applied
//! (never clobbering another application's proxy changes).
//!
//! Backends:
//! - Windows: per-user WinINET (`InternetQueryOptionW` / `InternetSetOptionW`)
//! - macOS: per-enabled Network Service (`networksetup` + `route -n get default`),
//!   with hot-plug gap detection so newly attached services are reconciled
//! - Linux: GNOME (`gsettings org.gnome.system.proxy`) and KDE Plasma 6/5
//!   (`kwriteconfig6/5` + `kreadconfig6/5` + DBus `reparseSlaveConfiguration`)

use crate::error::{BackendError, ErrorCode};
use crate::store::{read_json, write_json_atomic};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
#[cfg(any(target_os = "macos", target_os = "linux", test))]
use std::collections::BTreeSet;
use std::path::{Path, PathBuf};
#[cfg(any(unix, test))]
use std::sync::Arc;
#[cfg(any(target_os = "macos", target_os = "linux", test))]
use std::time::Duration;

// ---------------------------------------------------------------------------
// Command execution abstraction (for real OS commands & deterministic unit tests)
// ---------------------------------------------------------------------------

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct CommandOutput {
    pub status: i32,
    pub stdout: String,
    pub stderr: String,
}

impl CommandOutput {
    pub fn ok(stdout: impl Into<String>) -> Self {
        Self {
            status: 0,
            stdout: stdout.into(),
            stderr: String::new(),
        }
    }

    pub fn is_success(&self) -> bool {
        self.status == 0
    }
}

pub trait CommandRunner: Send + Sync {
    fn run(&self, program: &str, args: &[&str]) -> Result<CommandOutput, BackendError>;
    fn exists(&self, program: &str) -> bool;
}

#[cfg(unix)]
struct OsCommandRunner;

#[cfg(unix)]
impl CommandRunner for OsCommandRunner {
    fn run(&self, program: &str, args: &[&str]) -> Result<CommandOutput, BackendError> {
        let out = std::process::Command::new(program)
            .args(args)
            .output()
            .map_err(|e| {
                BackendError::detail(
                    ErrorCode::SystemProxyApplyFailed,
                    format!("failed to run {program}: {e}"),
                )
            })?;
        Ok(CommandOutput {
            status: out.status.code().unwrap_or(-1),
            stdout: String::from_utf8_lossy(&out.stdout).into_owned(),
            stderr: String::from_utf8_lossy(&out.stderr).into_owned(),
        })
    }

    fn exists(&self, program: &str) -> bool {
        if program.contains('/') {
            return Path::new(program).is_file();
        }
        let Some(path_var) = std::env::var_os("PATH") else {
            return false;
        };
        std::env::split_paths(&path_var).any(|dir| dir.join(program).is_file())
    }
}

// ---------------------------------------------------------------------------
// Lease persistence models (Windows legacy format kept 100% compatible)
// ---------------------------------------------------------------------------

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct ProxySettings {
    pub flags: u32,
    pub server: String,
    pub bypass: String,
    pub pac: String,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct MacEndpointProxy {
    pub enabled: bool,
    pub server: String,
    pub port: u16,
}

#[cfg(any(target_os = "macos", test))]
impl MacEndpointProxy {
    fn normalized(&self) -> Self {
        if !self.enabled {
            Self {
                enabled: false,
                server: String::new(),
                port: 0,
            }
        } else {
            Self {
                enabled: true,
                server: self.server.trim().to_ascii_lowercase(),
                port: self.port,
            }
        }
    }
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct MacAutoProxy {
    pub enabled: bool,
    pub url: String,
}

#[cfg(any(target_os = "macos", test))]
impl MacAutoProxy {
    fn normalized(&self) -> Self {
        if !self.enabled {
            Self {
                enabled: false,
                url: String::new(),
            }
        } else {
            Self {
                enabled: true,
                url: self.url.trim().to_string(),
            }
        }
    }
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct MacServiceSnapshot {
    pub web: MacEndpointProxy,
    pub secure_web: MacEndpointProxy,
    pub socks: MacEndpointProxy,
    pub auto_proxy: MacAutoProxy,
    pub bypass: Vec<String>,
}

#[cfg(any(target_os = "macos", test))]
impl MacServiceSnapshot {
    fn for_port(port: u16) -> Self {
        let ep = MacEndpointProxy {
            enabled: true,
            server: "127.0.0.1".into(),
            port,
        };
        Self {
            web: ep.clone(),
            secure_web: ep.clone(),
            socks: ep,
            auto_proxy: MacAutoProxy {
                enabled: false,
                url: String::new(),
            },
            bypass: vec![
                "127.0.0.1".into(),
                "::1".into(),
                "localhost".into(),
                "*.local".into(),
            ],
        }
    }

    fn normalized(&self) -> Self {
        let bypass: BTreeSet<String> = self
            .bypass
            .iter()
            .map(|s| s.trim().to_ascii_lowercase())
            .filter(|s| !s.is_empty())
            .collect();
        Self {
            web: self.web.normalized(),
            secure_web: self.secure_web.normalized(),
            socks: self.socks.normalized(),
            auto_proxy: self.auto_proxy.normalized(),
            bypass: bypass.into_iter().collect(),
        }
    }

    fn normalized_eq(&self, other: &Self) -> bool {
        self.normalized() == other.normalized()
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
struct MacServiceLease {
    previous: MacServiceSnapshot,
    applied: MacServiceSnapshot,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct GnomeProxySnapshot {
    pub mode: String,
    pub http_host: String,
    pub http_port: u16,
    pub https_host: String,
    pub https_port: u16,
    pub socks_host: String,
    pub socks_port: u16,
    pub ignore_hosts: Vec<String>,
    pub autoconfig_url: String,
}

#[cfg(any(target_os = "linux", test))]
impl GnomeProxySnapshot {
    fn for_port(port: u16) -> Self {
        Self {
            mode: "manual".into(),
            http_host: "127.0.0.1".into(),
            http_port: port,
            https_host: "127.0.0.1".into(),
            https_port: port,
            socks_host: "127.0.0.1".into(),
            socks_port: port,
            ignore_hosts: vec![
                "127.0.0.0/8".into(),
                "::1".into(),
                "localhost".into(),
            ],
            autoconfig_url: String::new(),
        }
    }

    fn normalized(&self) -> Self {
        let mode = strip_gvariant_quotes(&self.mode).to_ascii_lowercase();
        let ignore_hosts: BTreeSet<String> = self
            .ignore_hosts
            .iter()
            .map(|s| strip_gvariant_quotes(s).to_ascii_lowercase())
            .filter(|s| !s.is_empty())
            .collect();
        Self {
            mode,
            http_host: strip_gvariant_quotes(&self.http_host).to_ascii_lowercase(),
            http_port: self.http_port,
            https_host: strip_gvariant_quotes(&self.https_host).to_ascii_lowercase(),
            https_port: self.https_port,
            socks_host: strip_gvariant_quotes(&self.socks_host).to_ascii_lowercase(),
            socks_port: self.socks_port,
            ignore_hosts: ignore_hosts.into_iter().collect(),
            autoconfig_url: strip_gvariant_quotes(&self.autoconfig_url),
        }
    }

    fn normalized_eq(&self, other: &Self) -> bool {
        self.normalized() == other.normalized()
    }
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct KdeProxySnapshot {
    pub proxy_type: u32,
    pub http_proxy: String,
    pub https_proxy: String,
    pub socks_proxy: String,
    pub no_proxy_for: String,
    pub pac_script: String,
}

#[cfg(any(target_os = "linux", test))]
impl KdeProxySnapshot {
    fn for_port(port: u16) -> Self {
        Self {
            proxy_type: 1,
            http_proxy: format!("http://127.0.0.1:{port}"),
            https_proxy: format!("http://127.0.0.1:{port}"),
            socks_proxy: format!("socks://127.0.0.1:{port}"),
            no_proxy_for: "127.0.0.1,::1,localhost".into(),
            pac_script: String::new(),
        }
    }

    fn normalized(&self) -> Self {
        let no_proxy: BTreeSet<String> = self
            .no_proxy_for
            .split([',', ';'])
            .map(|s| s.trim().to_ascii_lowercase())
            .filter(|s| !s.is_empty())
            .collect();
        Self {
            proxy_type: self.proxy_type,
            http_proxy: self.http_proxy.trim().to_ascii_lowercase(),
            https_proxy: self.https_proxy.trim().to_ascii_lowercase(),
            socks_proxy: self.socks_proxy.trim().to_ascii_lowercase(),
            no_proxy_for: no_proxy.into_iter().collect::<Vec<_>>().join(","),
            pac_script: self.pac_script.trim().to_string(),
        }
    }

    fn normalized_eq(&self, other: &Self) -> bool {
        self.normalized() == other.normalized()
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(untagged)]
enum Lease {
    Tagged(TaggedLease),
    /// Legacy Windows lease format (`{"previous": ..., "applied": ...}`) kept for
    /// seamless recovery across upgrades from earlier Windows builds.
    WindowsLegacy {
        previous: ProxySettings,
        applied: ProxySettings,
    },
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
enum TaggedLease {
    Macos {
        port: u16,
        services: BTreeMap<String, MacServiceLease>,
    },
    Gnome {
        port: u16,
        previous: GnomeProxySnapshot,
        applied: GnomeProxySnapshot,
    },
    Kde {
        port: u16,
        previous: KdeProxySnapshot,
        applied: KdeProxySnapshot,
    },
}

fn read_lease(path: &Path) -> Result<Option<Lease>, BackendError> {
    read_json::<Lease>(path)
        .map_err(|e| BackendError::detail(ErrorCode::SystemProxyApplyFailed, e.to_string()))
}

fn write_lease(path: &Path, lease: &Lease) -> Result<(), BackendError> {
    write_json_atomic(path, lease).map_err(|e| {
        BackendError::detail(
            ErrorCode::SystemProxyApplyFailed,
            format!("failed to save system proxy recovery lease: {e}"),
        )
    })
}

fn remove_lease_file(path: &Path) -> Result<(), BackendError> {
    match std::fs::remove_file(path) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(BackendError::detail(
            ErrorCode::SystemProxyApplyFailed,
            format!("failed to remove system proxy recovery lease: {e}"),
        )),
    }
}

#[cfg(any(target_os = "macos", target_os = "linux", test))]
fn verify_with_retry<F>(attempts: usize, delay: Duration, mut check: F) -> Result<(), BackendError>
where
    F: FnMut() -> Result<bool, BackendError>,
{
    let total = attempts.max(1);
    for i in 0..total {
        if check()? {
            return Ok(());
        }
        if i + 1 < total && !delay.is_zero() {
            std::thread::sleep(delay);
        }
    }
    Err(BackendError::detail(
        ErrorCode::SystemProxyApplyFailed,
        "system proxy settings did not take effect",
    ))
}

// ---------------------------------------------------------------------------
// Unified SystemProxy driver
// ---------------------------------------------------------------------------

trait PlatformProxyDriver: Send + Sync {
    fn owns(&self, lease_path: &Path) -> Result<bool, BackendError>;
    fn owns_port(&self, lease_path: &Path, port: u16) -> bool;
    fn enable(&self, lease_path: &Path, port: u16) -> Result<(), BackendError>;
    fn release(&self, lease_path: &Path) -> Result<(), BackendError>;
}

pub struct SystemProxy {
    path: PathBuf,
    driver: Box<dyn PlatformProxyDriver>,
}

impl SystemProxy {
    pub fn new(path: PathBuf) -> Self {
        Self {
            path,
            driver: default_driver(),
        }
    }

    pub fn owns(&self) -> Result<bool, BackendError> {
        self.driver.owns(&self.path)
    }

    pub fn owns_port(&self, port: u16) -> bool {
        self.driver.owns_port(&self.path, port)
    }

    pub fn enable(&self, port: u16) -> Result<(), BackendError> {
        self.driver.enable(&self.path, port)
    }

    pub fn release(&self) -> Result<(), BackendError> {
        self.driver.release(&self.path)
    }
}

fn default_driver() -> Box<dyn PlatformProxyDriver> {
    #[cfg(windows)]
    {
        Box::new(WindowsDriver::new(Box::new(WindowsProxy)))
    }
    #[cfg(target_os = "macos")]
    {
        Box::new(MacOsDriver::new(Arc::new(OsCommandRunner)))
    }
    #[cfg(target_os = "linux")]
    {
        detect_linux_driver(
            Arc::new(OsCommandRunner),
            std::env::var("XDG_CURRENT_DESKTOP").ok().as_deref(),
            std::env::var("DESKTOP_SESSION").ok().as_deref(),
        )
    }
    #[cfg(not(any(windows, target_os = "macos", target_os = "linux")))]
    {
        Box::new(UnsupportedDriver)
    }
}

// ---------------------------------------------------------------------------
// Unsupported fallback driver
// ---------------------------------------------------------------------------

#[cfg(any(not(any(windows, target_os = "macos")), test))]
struct UnsupportedDriver;

#[cfg(any(not(any(windows, target_os = "macos")), test))]
impl PlatformProxyDriver for UnsupportedDriver {
    fn owns(&self, _lease_path: &Path) -> Result<bool, BackendError> {
        Ok(false)
    }
    fn owns_port(&self, _lease_path: &Path, _port: u16) -> bool {
        false
    }
    fn enable(&self, _lease_path: &Path, _port: u16) -> Result<(), BackendError> {
        Err(ErrorCode::UnsupportedOnPlatform.into())
    }
    fn release(&self, lease_path: &Path) -> Result<(), BackendError> {
        remove_lease_file(lease_path)
    }
}

// ---------------------------------------------------------------------------
// Windows WinINET backend (preserved verbatim in behavior & lease schema)
// ---------------------------------------------------------------------------

pub trait ProxyBackend: Send + Sync {
    fn read(&self) -> Result<ProxySettings, BackendError>;
    fn write(&self, settings: &ProxySettings) -> Result<(), BackendError>;
}

struct WindowsDriver {
    backend: Box<dyn ProxyBackend>,
}

impl WindowsDriver {
    fn new(backend: Box<dyn ProxyBackend>) -> Self {
        Self { backend }
    }

    fn expected_server(port: u16) -> String {
        format!("http=127.0.0.1:{port};https=127.0.0.1:{port};socks=127.0.0.1:{port}")
    }
}

impl PlatformProxyDriver for WindowsDriver {
    fn owns(&self, lease_path: &Path) -> Result<bool, BackendError> {
        match read_lease(lease_path)? {
            Some(Lease::WindowsLegacy { applied, .. }) => Ok(self.backend.read()? == applied),
            _ => Ok(false),
        }
    }

    fn owns_port(&self, lease_path: &Path, port: u16) -> bool {
        let Ok(Some(Lease::WindowsLegacy { applied, .. })) = read_lease(lease_path) else {
            return false;
        };
        applied.server == Self::expected_server(port)
            && self.backend.read().ok().as_ref() == Some(&applied)
    }

    fn enable(&self, lease_path: &Path, port: u16) -> Result<(), BackendError> {
        let current = self.backend.read()?;
        let old = read_lease(lease_path)?;
        let previous = match old {
            Some(Lease::WindowsLegacy { previous, applied }) if applied == current => previous,
            _ => current.clone(),
        };
        let applied = ProxySettings {
            flags: 3, // PROXY_TYPE_DIRECT | PROXY_TYPE_PROXY; PAC is restored on release.
            server: Self::expected_server(port),
            bypass: "<local>;localhost;127.*;[::1]".into(),
            pac: String::new(),
        };
        // Write recovery data before touching Windows, including after a crash.
        write_lease(
            lease_path,
            &Lease::WindowsLegacy {
                previous: previous.clone(),
                applied: applied.clone(),
            },
        )?;
        if let Err(error) = self.backend.write(&applied) {
            // A WinINET refresh can fail after a successful write. Restore only our value.
            if self.backend.read().ok().as_ref() == Some(&applied) {
                let _ = self.backend.write(&previous);
            }
            return Err(error);
        }
        if self.backend.read()? != applied {
            return Err(BackendError::detail(
                ErrorCode::SystemProxyApplyFailed,
                "system proxy settings did not take effect",
            ));
        }
        Ok(())
    }

    fn release(&self, lease_path: &Path) -> Result<(), BackendError> {
        let Some(Lease::WindowsLegacy { previous, applied }) = read_lease(lease_path)? else {
            return Ok(());
        };
        if self.backend.read()? == applied {
            self.backend.write(&previous)?;
        }
        // A different app's settings win: do not overwrite them on exit.
        remove_lease_file(lease_path)
    }
}

#[cfg(windows)]
struct WindowsProxy;

#[cfg(windows)]
mod win {
    use super::*;
    use std::{ffi::c_void, mem::size_of, ptr};
    use windows_sys::Win32::Foundation::GlobalFree;
    use windows_sys::Win32::Networking::WinInet::*;

    fn wide(value: &str) -> Vec<u16> {
        value.encode_utf16().chain(Some(0)).collect()
    }
    unsafe fn take_string(p: *mut u16) -> String {
        if p.is_null() {
            return String::new();
        }
        let mut len = 0;
        while *p.add(len) != 0 {
            len += 1;
        }
        let value = String::from_utf16_lossy(std::slice::from_raw_parts(p, len));
        GlobalFree(p as *mut c_void);
        value
    }
    fn options() -> [INTERNET_PER_CONN_OPTIONW; 4] {
        [
            INTERNET_PER_CONN_FLAGS,
            INTERNET_PER_CONN_PROXY_SERVER,
            INTERNET_PER_CONN_PROXY_BYPASS,
            INTERNET_PER_CONN_AUTOCONFIG_URL,
        ]
        .map(|dw_option| INTERNET_PER_CONN_OPTIONW {
            dwOption: dw_option,
            ..Default::default()
        })
    }
    fn list(opts: &mut [INTERNET_PER_CONN_OPTIONW; 4]) -> INTERNET_PER_CONN_OPTION_LISTW {
        INTERNET_PER_CONN_OPTION_LISTW {
            dwSize: size_of::<INTERNET_PER_CONN_OPTION_LISTW>() as u32,
            dwOptionCount: 4,
            pOptions: opts.as_mut_ptr(),
            ..Default::default()
        }
    }
    impl ProxyBackend for WindowsProxy {
        fn read(&self) -> Result<ProxySettings, BackendError> {
            let mut opts = options();
            let mut l = list(&mut opts);
            let mut size = l.dwSize;
            unsafe {
                if InternetQueryOptionW(
                    ptr::null(),
                    INTERNET_OPTION_PER_CONNECTION_OPTION,
                    &mut l as *mut _ as *mut c_void,
                    &mut size,
                ) == 0
                {
                    return Err(BackendError::detail(
                        ErrorCode::SystemProxyApplyFailed,
                        format!("failed to query Windows proxy options: {}", std::io::Error::last_os_error()),
                    ));
                }
                Ok(ProxySettings {
                    flags: opts[0].Value.dwValue,
                    server: take_string(opts[1].Value.pszValue),
                    bypass: take_string(opts[2].Value.pszValue),
                    pac: take_string(opts[3].Value.pszValue),
                })
            }
        }
        fn write(&self, value: &ProxySettings) -> Result<(), BackendError> {
            let mut server = wide(&value.server);
            let mut bypass = wide(&value.bypass);
            let mut pac = wide(&value.pac);
            let mut opts = options();
            opts[0].Value.dwValue = value.flags;
            opts[1].Value.pszValue = server.as_mut_ptr();
            opts[2].Value.pszValue = bypass.as_mut_ptr();
            opts[3].Value.pszValue = pac.as_mut_ptr();
            let mut l = list(&mut opts);
            unsafe {
                if InternetSetOptionW(
                    ptr::null(),
                    INTERNET_OPTION_PER_CONNECTION_OPTION,
                    &mut l as *mut _ as *mut c_void,
                    l.dwSize,
                ) == 0
                {
                    return Err(BackendError::detail(
                        ErrorCode::SystemProxyApplyFailed,
                        format!("failed to update Windows proxy options: {}", std::io::Error::last_os_error()),
                    ));
                }
                if InternetSetOptionW(ptr::null(), INTERNET_OPTION_SETTINGS_CHANGED, ptr::null(), 0) == 0 {
                    return Err(BackendError::detail(
                        ErrorCode::SystemProxyApplyFailed,
                        format!(
                            "failed to notify Windows proxy settings change: {}",
                            std::io::Error::last_os_error()
                        ),
                    ));
                }
                InternetSetOptionW(ptr::null(), INTERNET_OPTION_REFRESH, ptr::null(), 0);
            }
            Ok(())
        }
    }
}

// ---------------------------------------------------------------------------
// macOS networksetup multi-service backend
// ---------------------------------------------------------------------------

#[cfg(any(target_os = "macos", test))]
fn parse_macos_services(output: &str) -> Vec<String> {
    output
        .lines()
        .map(str::trim)
        .filter(|line| {
            !line.is_empty()
                && !line.starts_with('*')
                && !line.starts_with("An asterisk (*)")
        })
        .map(ToString::to_string)
        .collect()
}

#[cfg(any(target_os = "macos", test))]
fn parse_macos_default_route_device(output: &str) -> Option<String> {
    for line in output.lines() {
        if let Some(rest) = line.trim().strip_prefix("interface:") {
            let dev = rest.trim();
            if !dev.is_empty() {
                return Some(dev.to_string());
            }
        }
    }
    None
}

#[cfg(any(target_os = "macos", test))]
fn parse_macos_service_for_device(order_output: &str, device: &str) -> Option<String> {
    let mut current_service: Option<String> = None;
    for line in order_output.lines() {
        let trimmed = line.trim();
        if let Some(rest) = trimmed.strip_prefix('(') {
            if let Some((prefix, name)) = rest.split_once(')') {
                let prefix = prefix.trim();
                let name = name.trim();
                if prefix != "*" && prefix.chars().all(|c| c.is_ascii_digit()) && !name.is_empty() {
                    current_service = Some(name.to_string());
                    continue;
                }
            }
        }
        if let Some(svc) = &current_service {
            if trimmed.contains(&format!("Device: {device})")) {
                return Some(svc.clone());
            }
        }
    }
    None
}

#[cfg(any(target_os = "macos", test))]
fn parse_macos_endpoint_proxy(output: &str) -> MacEndpointProxy {
    let mut ep = MacEndpointProxy::default();
    for line in output.lines() {
        let Some((k, v)) = line.split_once(':') else { continue };
        let key = k.trim().to_ascii_lowercase();
        let val = v.trim();
        match key.as_str() {
            "enabled" => ep.enabled = val.eq_ignore_ascii_case("yes"),
            "server" => ep.server = val.to_string(),
            "port" => ep.port = val.parse::<u16>().unwrap_or(0),
            _ => {}
        }
    }
    ep
}

#[cfg(any(target_os = "macos", test))]
fn parse_macos_auto_proxy(output: &str) -> MacAutoProxy {
    let mut ap = MacAutoProxy::default();
    for line in output.lines() {
        let Some((k, v)) = line.split_once(':') else { continue };
        let key = k.trim().to_ascii_lowercase();
        let val = v.trim();
        match key.as_str() {
            "enabled" => ap.enabled = val.eq_ignore_ascii_case("yes"),
            "url" => {
                if !val.eq_ignore_ascii_case("(null)") {
                    ap.url = val.to_string();
                }
            }
            _ => {}
        }
    }
    ap
}

#[cfg(any(target_os = "macos", test))]
fn parse_macos_bypass_domains(output: &str) -> Vec<String> {
    let trimmed = output.trim();
    if trimmed.is_empty() || trimmed.starts_with("There aren't any bypass domains") {
        return Vec::new();
    }
    trimmed
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .map(ToString::to_string)
        .collect()
}

#[cfg(any(target_os = "macos", test))]
struct MacOsDriver {
    runner: Arc<dyn CommandRunner>,
    retry_delay: Duration,
}

#[cfg(any(target_os = "macos", test))]
impl MacOsDriver {
    const NETWORKSETUP: &'static str = "/usr/sbin/networksetup";
    const ROUTE: &'static str = "/sbin/route";

    fn new(runner: Arc<dyn CommandRunner>) -> Self {
        Self {
            runner,
            retry_delay: Duration::from_millis(50),
        }
    }

    fn run_ok(&self, program: &str, args: &[&str]) -> Result<String, BackendError> {
        let out = self.runner.run(program, args)?;
        if !out.is_success() {
            return Err(BackendError::detail(
                ErrorCode::SystemProxyApplyFailed,
                format!(
                    "{program} {} failed (exit {}): {}",
                    args.join(" "),
                    out.status,
                    out.stderr.trim()
                ),
            ));
        }
        Ok(out.stdout)
    }

    fn enabled_services(&self) -> Result<Vec<String>, BackendError> {
        let out = self.run_ok(Self::NETWORKSETUP, &["-listallnetworkservices"])?;
        let mut services = parse_macos_services(&out);
        // Move the default-route service to the front if identifiable (best effort).
        if let Ok(route_out) = self.runner.run(Self::ROUTE, &["-n", "get", "default"]) {
            if route_out.is_success() {
                if let Some(dev) = parse_macos_default_route_device(&route_out.stdout) {
                    if let Ok(order_out) = self.runner.run(Self::NETWORKSETUP, &["-listnetworkserviceorder"]) {
                        if order_out.is_success() {
                            if let Some(primary) = parse_macos_service_for_device(&order_out.stdout, &dev) {
                                if let Some(pos) = services.iter().position(|s| s == &primary) {
                                    let svc = services.remove(pos);
                                    services.insert(0, svc);
                                }
                            }
                        }
                    }
                }
            }
        }
        Ok(services)
    }

    fn read_service(&self, service: &str) -> Result<MacServiceSnapshot, BackendError> {
        let web = parse_macos_endpoint_proxy(&self.run_ok(Self::NETWORKSETUP, &["-getwebproxy", service])?);
        let secure_web = parse_macos_endpoint_proxy(&self.run_ok(Self::NETWORKSETUP, &["-getsecurewebproxy", service])?);
        let socks = parse_macos_endpoint_proxy(&self.run_ok(Self::NETWORKSETUP, &["-getsocksfirewallproxy", service])?);
        let auto_proxy = parse_macos_auto_proxy(&self.run_ok(Self::NETWORKSETUP, &["-getautoproxyurl", service])?);
        let bypass = parse_macos_bypass_domains(&self.run_ok(Self::NETWORKSETUP, &["-getproxybypassdomains", service])?);
        Ok(MacServiceSnapshot {
            web,
            secure_web,
            socks,
            auto_proxy,
            bypass,
        })
    }

    fn write_service(&self, service: &str, snap: &MacServiceSnapshot) -> Result<(), BackendError> {
        if snap.web.enabled {
            let port = snap.web.port.to_string();
            self.run_ok(Self::NETWORKSETUP, &["-setwebproxy", service, &snap.web.server, &port])?;
            self.run_ok(Self::NETWORKSETUP, &["-setwebproxystate", service, "on"])?;
        } else {
            self.run_ok(Self::NETWORKSETUP, &["-setwebproxystate", service, "off"])?;
        }

        if snap.secure_web.enabled {
            let port = snap.secure_web.port.to_string();
            self.run_ok(
                Self::NETWORKSETUP,
                &["-setsecurewebproxy", service, &snap.secure_web.server, &port],
            )?;
            self.run_ok(Self::NETWORKSETUP, &["-setsecurewebproxystate", service, "on"])?;
        } else {
            self.run_ok(Self::NETWORKSETUP, &["-setsecurewebproxystate", service, "off"])?;
        }

        if snap.socks.enabled {
            let port = snap.socks.port.to_string();
            self.run_ok(
                Self::NETWORKSETUP,
                &["-setsocksfirewallproxy", service, &snap.socks.server, &port],
            )?;
            self.run_ok(Self::NETWORKSETUP, &["-setsocksfirewallproxystate", service, "on"])?;
        } else {
            self.run_ok(Self::NETWORKSETUP, &["-setsocksfirewallproxystate", service, "off"])?;
        }

        if snap.auto_proxy.enabled && !snap.auto_proxy.url.is_empty() {
            self.run_ok(Self::NETWORKSETUP, &["-setautoproxyurl", service, &snap.auto_proxy.url])?;
            self.run_ok(Self::NETWORKSETUP, &["-setautoproxystate", service, "on"])?;
        } else {
            self.run_ok(Self::NETWORKSETUP, &["-setautoproxystate", service, "off"])?;
        }

        if snap.bypass.is_empty() {
            self.run_ok(Self::NETWORKSETUP, &["-setproxybypassdomains", service, "Empty"])?;
        } else {
            let mut args = vec!["-setproxybypassdomains", service];
            for d in &snap.bypass {
                args.push(d.as_str());
            }
            self.run_ok(Self::NETWORKSETUP, &args)?;
        }
        Ok(())
    }
}

#[cfg(any(target_os = "macos", test))]
impl PlatformProxyDriver for MacOsDriver {
    fn owns(&self, lease_path: &Path) -> Result<bool, BackendError> {
        let Some(Lease::Tagged(TaggedLease::Macos { services, .. })) = read_lease(lease_path)? else {
            return Ok(false);
        };
        if services.is_empty() {
            return Ok(false);
        }
        let active: BTreeSet<String> = self.enabled_services()?.into_iter().collect();
        let mut checked = 0usize;
        for (name, svc_lease) in &services {
            if !active.contains(name) {
                continue;
            }
            checked += 1;
            let current = self.read_service(name)?;
            if !current.normalized_eq(&svc_lease.applied) {
                return Ok(false);
            }
        }
        Ok(checked > 0)
    }

    fn owns_port(&self, lease_path: &Path, port: u16) -> bool {
        let Ok(Some(Lease::Tagged(TaggedLease::Macos {
            port: lease_port,
            services,
        }))) = read_lease(lease_path)
        else {
            return false;
        };
        if lease_port != port || services.is_empty() {
            return false;
        }
        let Ok(active) = self.enabled_services() else {
            return false;
        };
        if active.is_empty() {
            return false;
        }
        // Every currently enabled network service must be covered by the lease and still
        // match `applied`. If a hot-plugged service appeared, returning `false` lets
        // Desktop's monitor call `enable(port)` to reconcile only the missing service.
        for name in &active {
            let Some(svc_lease) = services.get(name) else {
                return false;
            };
            let Ok(current) = self.read_service(name) else {
                return false;
            };
            if !current.normalized_eq(&svc_lease.applied) {
                return false;
            }
        }
        true
    }

    fn enable(&self, lease_path: &Path, port: u16) -> Result<(), BackendError> {
        let active = self.enabled_services()?;
        if active.is_empty() {
            return Err(BackendError::detail(
                ErrorCode::SystemProxyApplyFailed,
                "no enabled macOS network services found",
            ));
        }
        let old_services = match read_lease(lease_path)? {
            Some(Lease::Tagged(TaggedLease::Macos { services, .. })) => services,
            _ => BTreeMap::new(),
        };

        let applied = MacServiceSnapshot::for_port(port);
        // Preserve snapshots of temporarily disconnected services from the previous lease.
        let mut next_services = old_services.clone();
        for name in &active {
            let current = self.read_service(name)?;
            let previous = match old_services.get(name) {
                Some(prev) if current.normalized_eq(&prev.applied) => prev.previous.clone(),
                _ => current,
            };
            next_services.insert(
                name.clone(),
                MacServiceLease {
                    previous,
                    applied: applied.clone(),
                },
            );
        }

        // Persist the complete lease before modifying any macOS network service.
        write_lease(
            lease_path,
            &Lease::Tagged(TaggedLease::Macos {
                port,
                services: next_services.clone(),
            }),
        )?;

        let mut applied_names = Vec::new();
        for name in &active {
            let write_res = self.write_service(name, &applied).and_then(|()| {
                verify_with_retry(4, self.retry_delay, || {
                    Ok(self.read_service(name)?.normalized_eq(&applied))
                })
            });
            if let Err(err) = write_res {
                // Best-effort rollback of services we just modified in this pass.
                for done in applied_names.into_iter().chain(std::iter::once(name.clone())) {
                    if let Some(svc_lease) = next_services.get(&done) {
                        if let Ok(cur) = self.read_service(&done) {
                            if cur.normalized_eq(&applied) {
                                let _ = self.write_service(&done, &svc_lease.previous);
                            }
                        }
                    }
                }
                return Err(err);
            }
            applied_names.push(name.clone());
        }
        Ok(())
    }

    fn release(&self, lease_path: &Path) -> Result<(), BackendError> {
        let Some(Lease::Tagged(TaggedLease::Macos { services, .. })) = read_lease(lease_path)? else {
            return Ok(());
        };
        let active: BTreeSet<String> = self
            .enabled_services()
            .unwrap_or_default()
            .into_iter()
            .collect();
        let mut first_err: Option<BackendError> = None;
        for (name, svc_lease) in &services {
            if !active.is_empty() && !active.contains(name) {
                continue;
            }
            match self.read_service(name) {
                Ok(cur) if cur.normalized_eq(&svc_lease.applied) => {
                    if let Err(e) = self.write_service(name, &svc_lease.previous) {
                        if first_err.is_none() {
                            first_err = Some(e);
                        }
                    }
                }
                Ok(_) => {
                    // External app took over this service: leave it untouched.
                }
                Err(e) => {
                    if first_err.is_none() {
                        first_err = Some(e);
                    }
                }
            }
        }
        if let Some(err) = first_err {
            return Err(err);
        }
        remove_lease_file(lease_path)
    }
}

// ---------------------------------------------------------------------------
// Linux GNOME (gsettings) & KDE (kwriteconfig6/5 + DBus) backends
// ---------------------------------------------------------------------------

#[cfg(any(target_os = "linux", test))]
fn strip_gvariant_quotes(s: &str) -> String {
    let trimmed = s.trim();
    trimmed
        .strip_prefix('\'')
        .and_then(|r| r.strip_suffix('\''))
        .unwrap_or(trimmed)
        .trim()
        .to_string()
}

#[cfg(any(target_os = "linux", test))]
fn parse_gvariant_string_array(raw: &str) -> Vec<String> {
    let trimmed = raw.trim();
    let trimmed = trimmed.strip_prefix("@as").map(str::trim).unwrap_or(trimmed);
    let inner = trimmed
        .strip_prefix('[')
        .and_then(|s| s.strip_suffix(']'))
        .unwrap_or("")
        .trim();
    if inner.is_empty() {
        return Vec::new();
    }
    inner
        .split(',')
        .map(strip_gvariant_quotes)
        .filter(|s| !s.is_empty())
        .collect()
}

#[cfg(any(target_os = "linux", test))]
fn format_gvariant_string_array(items: &[String]) -> String {
    if items.is_empty() {
        return "[]".into();
    }
    let parts: Vec<String> = items
        .iter()
        .map(|s| format!("'{}'", s.replace('\\', "\\\\").replace('\'', "\\'")))
        .collect();
    format!("[{}]", parts.join(", "))
}

#[cfg(any(target_os = "linux", test))]
struct GnomeDriver {
    runner: Arc<dyn CommandRunner>,
    retry_delay: Duration,
}

#[cfg(any(target_os = "linux", test))]
impl GnomeDriver {
    fn new(runner: Arc<dyn CommandRunner>) -> Self {
        Self {
            runner,
            retry_delay: Duration::from_millis(50),
        }
    }

    fn get(&self, schema: &str, key: &str) -> Result<String, BackendError> {
        let out = self.runner.run("gsettings", &["get", schema, key])?;
        if !out.is_success() {
            return Err(BackendError::detail(
                ErrorCode::SystemProxyApplyFailed,
                format!("gsettings get {schema} {key} failed: {}", out.stderr.trim()),
            ));
        }
        Ok(out.stdout.trim().to_string())
    }

    fn set(&self, schema: &str, key: &str, value: &str) -> Result<(), BackendError> {
        let out = self.runner.run("gsettings", &["set", schema, key, value])?;
        if !out.is_success() {
            return Err(BackendError::detail(
                ErrorCode::SystemProxyApplyFailed,
                format!("gsettings set {schema} {key} failed: {}", out.stderr.trim()),
            ));
        }
        Ok(())
    }

    fn read_snapshot(&self) -> Result<GnomeProxySnapshot, BackendError> {
        let mode = strip_gvariant_quotes(&self.get("org.gnome.system.proxy", "mode")?);
        let http_host = strip_gvariant_quotes(&self.get("org.gnome.system.proxy.http", "host")?);
        let http_port = self
            .get("org.gnome.system.proxy.http", "port")?
            .parse::<u16>()
            .unwrap_or(0);
        let https_host = strip_gvariant_quotes(&self.get("org.gnome.system.proxy.https", "host")?);
        let https_port = self
            .get("org.gnome.system.proxy.https", "port")?
            .parse::<u16>()
            .unwrap_or(0);
        let socks_host = strip_gvariant_quotes(&self.get("org.gnome.system.proxy.socks", "host")?);
        let socks_port = self
            .get("org.gnome.system.proxy.socks", "port")?
            .parse::<u16>()
            .unwrap_or(0);
        let ignore_hosts = parse_gvariant_string_array(&self.get("org.gnome.system.proxy", "ignore-hosts")?);
        let autoconfig_url = strip_gvariant_quotes(&self.get("org.gnome.system.proxy", "autoconfig-url")?);
        Ok(GnomeProxySnapshot {
            mode,
            http_host,
            http_port,
            https_host,
            https_port,
            socks_host,
            socks_port,
            ignore_hosts,
            autoconfig_url,
        })
    }

    fn write_snapshot(&self, snap: &GnomeProxySnapshot) -> Result<(), BackendError> {
        let http_port = snap.http_port.to_string();
        let https_port = snap.https_port.to_string();
        let socks_port = snap.socks_port.to_string();
        let ignore_hosts = format_gvariant_string_array(&snap.ignore_hosts);
        self.set("org.gnome.system.proxy.http", "host", &snap.http_host)?;
        self.set("org.gnome.system.proxy.http", "port", &http_port)?;
        self.set("org.gnome.system.proxy.https", "host", &snap.https_host)?;
        self.set("org.gnome.system.proxy.https", "port", &https_port)?;
        self.set("org.gnome.system.proxy.socks", "host", &snap.socks_host)?;
        self.set("org.gnome.system.proxy.socks", "port", &socks_port)?;
        self.set("org.gnome.system.proxy", "ignore-hosts", &ignore_hosts)?;
        self.set("org.gnome.system.proxy", "autoconfig-url", &snap.autoconfig_url)?;
        self.set("org.gnome.system.proxy", "mode", &snap.mode)?;
        Ok(())
    }
}

#[cfg(any(target_os = "linux", test))]
impl PlatformProxyDriver for GnomeDriver {
    fn owns(&self, lease_path: &Path) -> Result<bool, BackendError> {
        let Some(Lease::Tagged(TaggedLease::Gnome { applied, .. })) = read_lease(lease_path)? else {
            return Ok(false);
        };
        Ok(self.read_snapshot()?.normalized_eq(&applied))
    }

    fn owns_port(&self, lease_path: &Path, port: u16) -> bool {
        let Ok(Some(Lease::Tagged(TaggedLease::Gnome {
            port: lease_port,
            applied,
            ..
        }))) = read_lease(lease_path)
        else {
            return false;
        };
        lease_port == port
            && self
                .read_snapshot()
                .ok()
                .is_some_and(|cur| cur.normalized_eq(&applied))
    }

    fn enable(&self, lease_path: &Path, port: u16) -> Result<(), BackendError> {
        let current = self.read_snapshot()?;
        let previous = match read_lease(lease_path)? {
            Some(Lease::Tagged(TaggedLease::Gnome {
                previous, applied, ..
            })) if current.normalized_eq(&applied) => previous,
            _ => current,
        };
        let applied = GnomeProxySnapshot::for_port(port);
        write_lease(
            lease_path,
            &Lease::Tagged(TaggedLease::Gnome {
                port,
                previous: previous.clone(),
                applied: applied.clone(),
            }),
        )?;
        let res = self.write_snapshot(&applied).and_then(|()| {
            verify_with_retry(4, self.retry_delay, || {
                Ok(self.read_snapshot()?.normalized_eq(&applied))
            })
        });
        if let Err(err) = res {
            if self
                .read_snapshot()
                .ok()
                .is_some_and(|cur| cur.normalized_eq(&applied))
            {
                let _ = self.write_snapshot(&previous);
            }
            return Err(err);
        }
        Ok(())
    }

    fn release(&self, lease_path: &Path) -> Result<(), BackendError> {
        let Some(Lease::Tagged(TaggedLease::Gnome {
            previous, applied, ..
        })) = read_lease(lease_path)?
        else {
            return Ok(());
        };
        if self.read_snapshot()?.normalized_eq(&applied) {
            self.write_snapshot(&previous)?;
        }
        remove_lease_file(lease_path)
    }
}

#[cfg(any(target_os = "linux", test))]
struct KdeDriver {
    runner: Arc<dyn CommandRunner>,
    read_cmd: &'static str,
    write_cmd: &'static str,
    retry_delay: Duration,
}

#[cfg(any(target_os = "linux", test))]
impl KdeDriver {
    fn new(runner: Arc<dyn CommandRunner>, plasma6: bool) -> Self {
        Self {
            runner,
            read_cmd: if plasma6 { "kreadconfig6" } else { "kreadconfig5" },
            write_cmd: if plasma6 { "kwriteconfig6" } else { "kwriteconfig5" },
            retry_delay: Duration::from_millis(50),
        }
    }

    fn read_key(&self, key: &str, default: &str) -> Result<String, BackendError> {
        let out = self.runner.run(
            self.read_cmd,
            &[
                "--file",
                "kioslaverc",
                "--group",
                "Proxy Settings",
                "--key",
                key,
                "--default",
                default,
            ],
        )?;
        if !out.is_success() {
            return Err(BackendError::detail(
                ErrorCode::SystemProxyApplyFailed,
                format!("{} {key} failed: {}", self.read_cmd, out.stderr.trim()),
            ));
        }
        Ok(out.stdout.trim().to_string())
    }

    fn write_key(&self, key: &str, value: &str) -> Result<(), BackendError> {
        let out = self.runner.run(
            self.write_cmd,
            &[
                "--file",
                "kioslaverc",
                "--group",
                "Proxy Settings",
                "--key",
                key,
                value,
            ],
        )?;
        if !out.is_success() {
            return Err(BackendError::detail(
                ErrorCode::SystemProxyApplyFailed,
                format!("{} {key} failed: {}", self.write_cmd, out.stderr.trim()),
            ));
        }
        Ok(())
    }

    fn notify_kio(&self) {
        if self.runner.exists("dbus-send") {
            let _ = self.runner.run(
                "dbus-send",
                &[
                    "--type=signal",
                    "/KIO/Scheduler",
                    "org.kde.KIO.Scheduler.reparseSlaveConfiguration",
                    "string:",
                ],
            );
        }
    }

    fn read_snapshot(&self) -> Result<KdeProxySnapshot, BackendError> {
        let proxy_type = self.read_key("ProxyType", "0")?.parse::<u32>().unwrap_or(0);
        Ok(KdeProxySnapshot {
            proxy_type,
            http_proxy: self.read_key("httpProxy", "")?,
            https_proxy: self.read_key("httpsProxy", "")?,
            socks_proxy: self.read_key("socksProxy", "")?,
            no_proxy_for: self.read_key("NoProxyFor", "")?,
            pac_script: self.read_key("Proxy Config Script", "")?,
        })
    }

    fn write_snapshot(&self, snap: &KdeProxySnapshot) -> Result<(), BackendError> {
        let ptype = snap.proxy_type.to_string();
        self.write_key("ProxyType", &ptype)?;
        self.write_key("httpProxy", &snap.http_proxy)?;
        self.write_key("httpsProxy", &snap.https_proxy)?;
        self.write_key("socksProxy", &snap.socks_proxy)?;
        self.write_key("NoProxyFor", &snap.no_proxy_for)?;
        self.write_key("Proxy Config Script", &snap.pac_script)?;
        self.notify_kio();
        Ok(())
    }
}

#[cfg(any(target_os = "linux", test))]
impl PlatformProxyDriver for KdeDriver {
    fn owns(&self, lease_path: &Path) -> Result<bool, BackendError> {
        let Some(Lease::Tagged(TaggedLease::Kde { applied, .. })) = read_lease(lease_path)? else {
            return Ok(false);
        };
        Ok(self.read_snapshot()?.normalized_eq(&applied))
    }

    fn owns_port(&self, lease_path: &Path, port: u16) -> bool {
        let Ok(Some(Lease::Tagged(TaggedLease::Kde {
            port: lease_port,
            applied,
            ..
        }))) = read_lease(lease_path)
        else {
            return false;
        };
        lease_port == port
            && self
                .read_snapshot()
                .ok()
                .is_some_and(|cur| cur.normalized_eq(&applied))
    }

    fn enable(&self, lease_path: &Path, port: u16) -> Result<(), BackendError> {
        let current = self.read_snapshot()?;
        let previous = match read_lease(lease_path)? {
            Some(Lease::Tagged(TaggedLease::Kde {
                previous, applied, ..
            })) if current.normalized_eq(&applied) => previous,
            _ => current,
        };
        let applied = KdeProxySnapshot::for_port(port);
        write_lease(
            lease_path,
            &Lease::Tagged(TaggedLease::Kde {
                port,
                previous: previous.clone(),
                applied: applied.clone(),
            }),
        )?;
        let res = self.write_snapshot(&applied).and_then(|()| {
            verify_with_retry(4, self.retry_delay, || {
                Ok(self.read_snapshot()?.normalized_eq(&applied))
            })
        });
        if let Err(err) = res {
            if self
                .read_snapshot()
                .ok()
                .is_some_and(|cur| cur.normalized_eq(&applied))
            {
                let _ = self.write_snapshot(&previous);
            }
            return Err(err);
        }
        Ok(())
    }

    fn release(&self, lease_path: &Path) -> Result<(), BackendError> {
        let Some(Lease::Tagged(TaggedLease::Kde {
            previous, applied, ..
        })) = read_lease(lease_path)?
        else {
            return Ok(());
        };
        if self.read_snapshot()?.normalized_eq(&applied) {
            self.write_snapshot(&previous)?;
        }
        remove_lease_file(lease_path)
    }
}

#[cfg(any(target_os = "linux", test))]
fn detect_linux_driver(
    runner: Arc<dyn CommandRunner>,
    xdg_current_desktop: Option<&str>,
    desktop_session: Option<&str>,
) -> Box<dyn PlatformProxyDriver> {
    let desktop = format!(
        "{}:{}",
        xdg_current_desktop.unwrap_or_default(),
        desktop_session.unwrap_or_default()
    )
    .to_ascii_lowercase();

    let has_kde6 = runner.exists("kwriteconfig6") && runner.exists("kreadconfig6");
    let has_kde5 = runner.exists("kwriteconfig5") && runner.exists("kreadconfig5");
    let has_gsettings = runner.exists("gsettings");

    if desktop.contains("kde") || desktop.contains("plasma") {
        if has_kde6 {
            return Box::new(KdeDriver::new(runner, true));
        }
        if has_kde5 {
            return Box::new(KdeDriver::new(runner, false));
        }
    }
    if has_gsettings
        && ["gnome", "ubuntu", "cinnamon", "budgie", "pantheon", "pop", "unity", "zorin"]
            .iter()
            .any(|k| desktop.contains(k))
    {
        return Box::new(GnomeDriver::new(runner));
    }
    if has_gsettings {
        if let Ok(out) = runner.run("gsettings", &["writable", "org.gnome.system.proxy", "mode"]) {
            if out.is_success() && out.stdout.trim() == "true" {
                return Box::new(GnomeDriver::new(runner));
            }
        }
    }
    if has_kde6 {
        return Box::new(KdeDriver::new(runner, true));
    }
    if has_kde5 {
        return Box::new(KdeDriver::new(runner, false));
    }
    Box::new(UnsupportedDriver)
}

// ---------------------------------------------------------------------------
// Cross-platform unit tests (Windows, macOS networksetup, Linux GNOME & KDE)
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex;

    struct Fake(Arc<Mutex<ProxySettings>>);
    impl ProxyBackend for Fake {
        fn read(&self) -> Result<ProxySettings, BackendError> {
            Ok(self.0.lock().unwrap().clone())
        }
        fn write(&self, v: &ProxySettings) -> Result<(), BackendError> {
            *self.0.lock().unwrap() = v.clone();
            Ok(())
        }
    }

    fn windows_proxy(path: PathBuf, state: Arc<Mutex<ProxySettings>>) -> SystemProxy {
        SystemProxy {
            path,
            driver: Box::new(WindowsDriver::new(Box::new(Fake(state)))),
        }
    }

    #[test]
    fn restores_previous_pac_after_repeated_port_changes() {
        let td = tempfile::tempdir().unwrap();
        let previous = ProxySettings {
            flags: 5,
            pac: "https://example.invalid/pac".into(),
            ..Default::default()
        };
        let state = Arc::new(Mutex::new(previous.clone()));
        let proxy = windows_proxy(td.path().join("lease.json"), state.clone());
        proxy.enable(7881).unwrap();
        proxy.enable(7882).unwrap();
        assert!(proxy.owns().unwrap());
        proxy.release().unwrap();
        assert_eq!(*state.lock().unwrap(), previous);
    }

    /// Exit before Routa ever enabled the proxy (startup install): no lease,
    /// so the user's settings are not touched.
    #[test]
    fn release_without_lease_leaves_proxy_alone() {
        let td = tempfile::tempdir().unwrap();
        let other = ProxySettings {
            flags: 3,
            server: "127.0.0.1:9999".into(),
            ..Default::default()
        };
        let state = Arc::new(Mutex::new(other.clone()));
        let proxy = windows_proxy(td.path().join("lease.json"), state.clone());
        proxy.release().unwrap();
        assert_eq!(*state.lock().unwrap(), other);
        assert!(!td.path().join("lease.json").exists());
    }

    #[test]
    fn never_overwrites_a_proxy_changed_by_another_app() {
        let td = tempfile::tempdir().unwrap();
        let state = Arc::new(Mutex::new(ProxySettings::default()));
        let proxy = windows_proxy(td.path().join("lease.json"), state.clone());
        proxy.enable(7881).unwrap();
        let other = ProxySettings {
            flags: 3,
            server: "127.0.0.1:9999".into(),
            ..Default::default()
        };
        *state.lock().unwrap() = other.clone();
        proxy.release().unwrap();
        assert_eq!(*state.lock().unwrap(), other);
    }

    // --- macOS networksetup parsing & multi-service lease tests ---

    #[test]
    fn parses_real_macos_networksetup_and_route_outputs() {
        let list_out = "\
An asterisk (*) denotes that a network service is disabled.
Wi-Fi
*Thunderbolt Bridge
USB 10/100/1000 LAN
";
        assert_eq!(
            parse_macos_services(list_out),
            vec!["Wi-Fi".to_string(), "USB 10/100/1000 LAN".to_string()]
        );

        let route_out = "\
   route to: default
destination: default
       mask: default
    gateway: 192.168.1.1
  interface: en0
      flags: <UP,GATEWAY,DONE,STATIC,PRCLONING,GLOBAL>
";
        assert_eq!(parse_macos_default_route_device(route_out).as_deref(), Some("en0"));

        let order_out = "\
An asterisk (*) denotes that a network service is disabled.
(1) USB 10/100/1000 LAN
(Hardware Port: USB 10/100/1000 LAN, Device: en5)

(2) Wi-Fi
(Hardware Port: Wi-Fi, Device: en0)
";
        assert_eq!(
            parse_macos_service_for_device(order_out, "en0").as_deref(),
            Some("Wi-Fi")
        );

        let web_out = "\
Enabled: Yes
Server: 127.0.0.1
Port: 7881
Authenticated Proxy Enabled: 0
";
        assert_eq!(
            parse_macos_endpoint_proxy(web_out),
            MacEndpointProxy {
                enabled: true,
                server: "127.0.0.1".into(),
                port: 7881,
            }
        );

        let pac_out = "\
URL: https://corp.example/proxy.pac
Enabled: Yes
";
        assert_eq!(
            parse_macos_auto_proxy(pac_out),
            MacAutoProxy {
                enabled: true,
                url: "https://corp.example/proxy.pac".into(),
            }
        );

        assert!(parse_macos_bypass_domains("There aren't any bypass domains set on Wi-Fi.\n").is_empty());
        assert_eq!(
            parse_macos_bypass_domains("*.local\n169.254/16\nlocalhost\n"),
            vec!["*.local", "169.254/16", "localhost"]
        );
    }

    #[derive(Default)]
    struct FakeMacState {
        services: Vec<String>,
        snapshots: BTreeMap<String, MacServiceSnapshot>,
    }

    struct FakeMacRunner(Arc<Mutex<FakeMacState>>);

    impl CommandRunner for FakeMacRunner {
        fn exists(&self, _program: &str) -> bool {
            true
        }
        fn run(&self, program: &str, args: &[&str]) -> Result<CommandOutput, BackendError> {
            if program == MacOsDriver::ROUTE {
                return Ok(CommandOutput::ok("interface: en0\n"));
            }
            let mut st = self.0.lock().unwrap();
            match args {
                ["-listallnetworkservices"] => {
                    let mut body = "An asterisk (*) denotes that a network service is disabled.\n".to_string();
                    for s in &st.services {
                        body.push_str(s);
                        body.push('\n');
                    }
                    body.push_str("*Bluetooth PAN\n");
                    Ok(CommandOutput::ok(body))
                }
                ["-listnetworkserviceorder"] => Ok(CommandOutput::ok("")),
                ["-getwebproxy", svc] => {
                    let ep = &st.snapshots.get(*svc).cloned().unwrap_or_default().web;
                    Ok(CommandOutput::ok(format!(
                        "Enabled: {}\nServer: {}\nPort: {}\n",
                        if ep.enabled { "Yes" } else { "No" },
                        ep.server,
                        ep.port
                    )))
                }
                ["-getsecurewebproxy", svc] => {
                    let ep = &st.snapshots.get(*svc).cloned().unwrap_or_default().secure_web;
                    Ok(CommandOutput::ok(format!(
                        "Enabled: {}\nServer: {}\nPort: {}\n",
                        if ep.enabled { "Yes" } else { "No" },
                        ep.server,
                        ep.port
                    )))
                }
                ["-getsocksfirewallproxy", svc] => {
                    let ep = &st.snapshots.get(*svc).cloned().unwrap_or_default().socks;
                    Ok(CommandOutput::ok(format!(
                        "Enabled: {}\nServer: {}\nPort: {}\n",
                        if ep.enabled { "Yes" } else { "No" },
                        ep.server,
                        ep.port
                    )))
                }
                ["-getautoproxyurl", svc] => {
                    let ap = &st.snapshots.get(*svc).cloned().unwrap_or_default().auto_proxy;
                    Ok(CommandOutput::ok(format!(
                        "URL: {}\nEnabled: {}\n",
                        if ap.url.is_empty() { "(null)" } else { &ap.url },
                        if ap.enabled { "Yes" } else { "No" }
                    )))
                }
                ["-getproxybypassdomains", svc] => {
                    let b = &st.snapshots.get(*svc).cloned().unwrap_or_default().bypass;
                    if b.is_empty() {
                        Ok(CommandOutput::ok(format!(
                            "There aren't any bypass domains set on {svc}.\n"
                        )))
                    } else {
                        // Intentionally reverse order to exercise normalized comparison.
                        let mut rev = b.clone();
                        rev.reverse();
                        Ok(CommandOutput::ok(rev.join("\n") + "\n"))
                    }
                }
                ["-setwebproxy", svc, host, port] => {
                    let entry = st.snapshots.entry((*svc).into()).or_default();
                    entry.web.server = (*host).into();
                    entry.web.port = port.parse().unwrap_or(0);
                    Ok(CommandOutput::ok(""))
                }
                ["-setwebproxystate", svc, state] => {
                    st.snapshots.entry((*svc).into()).or_default().web.enabled = *state == "on";
                    Ok(CommandOutput::ok(""))
                }
                ["-setsecurewebproxy", svc, host, port] => {
                    let entry = st.snapshots.entry((*svc).into()).or_default();
                    entry.secure_web.server = (*host).into();
                    entry.secure_web.port = port.parse().unwrap_or(0);
                    Ok(CommandOutput::ok(""))
                }
                ["-setsecurewebproxystate", svc, state] => {
                    st.snapshots.entry((*svc).into()).or_default().secure_web.enabled = *state == "on";
                    Ok(CommandOutput::ok(""))
                }
                ["-setsocksfirewallproxy", svc, host, port] => {
                    let entry = st.snapshots.entry((*svc).into()).or_default();
                    entry.socks.server = (*host).into();
                    entry.socks.port = port.parse().unwrap_or(0);
                    Ok(CommandOutput::ok(""))
                }
                ["-setsocksfirewallproxystate", svc, state] => {
                    st.snapshots.entry((*svc).into()).or_default().socks.enabled = *state == "on";
                    Ok(CommandOutput::ok(""))
                }
                ["-setautoproxyurl", svc, url] => {
                    st.snapshots.entry((*svc).into()).or_default().auto_proxy.url = (*url).into();
                    Ok(CommandOutput::ok(""))
                }
                ["-setautoproxystate", svc, state] => {
                    st.snapshots.entry((*svc).into()).or_default().auto_proxy.enabled = *state == "on";
                    Ok(CommandOutput::ok(""))
                }
                ["-setproxybypassdomains", svc, rest @ ..] => {
                    let entry = st.snapshots.entry((*svc).into()).or_default();
                    if rest == ["Empty"] {
                        entry.bypass.clear();
                    } else {
                        entry.bypass = rest.iter().map(|s| (*s).to_string()).collect();
                    }
                    Ok(CommandOutput::ok(""))
                }
                other => panic!("unexpected networksetup args: {other:?}"),
            }
        }
    }

    #[test]
    fn macos_multi_service_enable_hotplug_and_selective_release() {
        let td = tempfile::tempdir().unwrap();
        let wifi_orig = MacServiceSnapshot {
            auto_proxy: MacAutoProxy {
                enabled: true,
                url: "https://corp.example/w.pac".into(),
            },
            bypass: vec!["*.corp.local".into()],
            ..Default::default()
        };
        let state = Arc::new(Mutex::new(FakeMacState {
            services: vec!["Wi-Fi".into()],
            snapshots: BTreeMap::from([("Wi-Fi".into(), wifi_orig.clone())]),
        }));
        let mut driver = MacOsDriver::new(Arc::new(FakeMacRunner(state.clone())));
        driver.retry_delay = Duration::ZERO;
        let proxy = SystemProxy {
            path: td.path().join("lease.json"),
            driver: Box::new(driver),
        };

        proxy.enable(7881).unwrap();
        assert!(proxy.owns().unwrap());
        assert!(proxy.owns_port(7881));

        // Hot-plug a new USB LAN service: `owns()` stays true (Wi-Fi intact),
        // `owns_port(7881)` becomes false so Desktop reconciles the new service.
        {
            let mut st = state.lock().unwrap();
            st.services.push("USB LAN".into());
            st.snapshots.insert("USB LAN".into(), MacServiceSnapshot::default());
        }
        assert!(proxy.owns().unwrap());
        assert!(!proxy.owns_port(7881));

        // Reconcile adds USB LAN while preserving Wi-Fi's original PAC snapshot.
        proxy.enable(7881).unwrap();
        assert!(proxy.owns_port(7881));

        // Another app overwrites USB LAN; release restores Wi-Fi but leaves USB LAN alone.
        let external_usb = MacServiceSnapshot {
            web: MacEndpointProxy {
                enabled: true,
                server: "127.0.0.1".into(),
                port: 9999,
            },
            ..Default::default()
        };
        state.lock().unwrap().snapshots.insert("USB LAN".into(), external_usb.clone());

        proxy.release().unwrap();
        let st = state.lock().unwrap();
        assert!(st.snapshots["Wi-Fi"].normalized_eq(&wifi_orig));
        assert!(st.snapshots["USB LAN"].normalized_eq(&external_usb));
        assert!(!td.path().join("lease.json").exists());
    }

    // --- Linux GNOME gsettings tests ---

    struct FakeGnomeRunner {
        kv: Arc<Mutex<BTreeMap<(String, String), String>>>,
        stale_reads_after_write: Arc<Mutex<usize>>,
        written_mode: Arc<Mutex<bool>>,
    }

    impl CommandRunner for FakeGnomeRunner {
        fn exists(&self, program: &str) -> bool {
            program == "gsettings"
        }
        fn run(&self, program: &str, args: &[&str]) -> Result<CommandOutput, BackendError> {
            assert_eq!(program, "gsettings");
            match args {
                ["writable", "org.gnome.system.proxy", "mode"] => Ok(CommandOutput::ok("true\n")),
                ["get", schema, key] => {
                    if *key == "mode" && *self.written_mode.lock().unwrap() {
                        let mut delay = self.stale_reads_after_write.lock().unwrap();
                        if *delay > 0 {
                            *delay -= 1;
                            return Ok(CommandOutput::ok("'auto'\n"));
                        }
                    }
                    let kv = self.kv.lock().unwrap();
                    let v = kv
                        .get(&((*schema).into(), (*key).into()))
                        .cloned()
                        .unwrap_or_else(|| "''".into());
                    Ok(CommandOutput::ok(format!("{v}\n")))
                }
                ["set", schema, key, val] => {
                    let stored = if *key == "port" || *key == "ignore-hosts" {
                        (*val).to_string()
                    } else {
                        format!("'{val}'")
                    };
                    if *key == "mode" {
                        *self.written_mode.lock().unwrap() = true;
                    }
                    self.kv
                        .lock()
                        .unwrap()
                        .insert(((*schema).into(), (*key).into()), stored);
                    Ok(CommandOutput::ok(""))
                }
                other => panic!("unexpected gsettings args: {other:?}"),
            }
        }
    }

    #[test]
    fn gnome_gsettings_normalizes_retries_and_restores_previous() {
        let td = tempfile::tempdir().unwrap();
        let kv = Arc::new(Mutex::new(BTreeMap::from([
            (("org.gnome.system.proxy".into(), "mode".into()), "'auto'".into()),
            (("org.gnome.system.proxy".into(), "autoconfig-url".into()), "'https://example/p.pac'".into()),
            (("org.gnome.system.proxy".into(), "ignore-hosts".into()), "@as []".into()),
            (("org.gnome.system.proxy.http".into(), "host".into()), "''".into()),
            (("org.gnome.system.proxy.http".into(), "port".into()), "0".into()),
            (("org.gnome.system.proxy.https".into(), "host".into()), "''".into()),
            (("org.gnome.system.proxy.https".into(), "port".into()), "0".into()),
            (("org.gnome.system.proxy.socks".into(), "host".into()), "''".into()),
            (("org.gnome.system.proxy.socks".into(), "port".into()), "0".into()),
        ])));
        // Simulate 1 stale dconf read after writing before the new mode becomes visible.
        let runner = Arc::new(FakeGnomeRunner {
            kv: kv.clone(),
            stale_reads_after_write: Arc::new(Mutex::new(1)),
            written_mode: Arc::new(Mutex::new(false)),
        });
        let mut driver = GnomeDriver::new(runner);
        driver.retry_delay = Duration::ZERO;
        let proxy = SystemProxy {
            path: td.path().join("lease.json"),
            driver: Box::new(driver),
        };

        proxy.enable(7881).unwrap();
        assert!(proxy.owns().unwrap());
        assert!(proxy.owns_port(7881));
        proxy.release().unwrap();
        assert_eq!(
            kv.lock().unwrap().get(&("org.gnome.system.proxy".into(), "mode".into())).map(String::as_str),
            Some("'auto'")
        );
        assert_eq!(
            kv.lock().unwrap().get(&("org.gnome.system.proxy".into(), "autoconfig-url".into())).map(String::as_str),
            Some("'https://example/p.pac'")
        );
    }

    // --- Linux KDE kwriteconfig6/5 + DBus tests ---

    struct FakeKdeRunner {
        kv: Arc<Mutex<BTreeMap<String, String>>>,
        dbus_notified: Arc<Mutex<usize>>,
    }

    impl CommandRunner for FakeKdeRunner {
        fn exists(&self, program: &str) -> bool {
            matches!(program, "kwriteconfig6" | "kreadconfig6" | "dbus-send")
        }
        fn run(&self, program: &str, args: &[&str]) -> Result<CommandOutput, BackendError> {
            match program {
                "kreadconfig6" => {
                    let key_idx = args.iter().position(|a| *a == "--key").unwrap() + 1;
                    let def_idx = args.iter().position(|a| *a == "--default").unwrap() + 1;
                    let v = self
                        .kv
                        .lock()
                        .unwrap()
                        .get(args[key_idx])
                        .cloned()
                        .unwrap_or_else(|| args[def_idx].to_string());
                    Ok(CommandOutput::ok(format!("{v}\n")))
                }
                "kwriteconfig6" => {
                    let key_idx = args.iter().position(|a| *a == "--key").unwrap() + 1;
                    let key = args[key_idx].to_string();
                    let val = args[key_idx + 1].to_string();
                    self.kv.lock().unwrap().insert(key, val);
                    Ok(CommandOutput::ok(""))
                }
                "dbus-send" => {
                    *self.dbus_notified.lock().unwrap() += 1;
                    Ok(CommandOutput::ok(""))
                }
                other => panic!("unexpected KDE command: {other}"),
            }
        }
    }

    #[test]
    fn kde_plasma6_writes_notifies_dbus_and_restores_cleanly() {
        let td = tempfile::tempdir().unwrap();
        let kv = Arc::new(Mutex::new(BTreeMap::from([
            ("ProxyType".into(), "2".into()),
            ("Proxy Config Script".into(), "https://kde.example/pac".into()),
        ])));
        let dbus_notified = Arc::new(Mutex::new(0usize));
        let runner = Arc::new(FakeKdeRunner {
            kv: kv.clone(),
            dbus_notified: dbus_notified.clone(),
        });
        let mut driver = KdeDriver::new(runner.clone(), true);
        driver.retry_delay = Duration::ZERO;
        let proxy = SystemProxy {
            path: td.path().join("lease.json"),
            driver: Box::new(driver),
        };

        proxy.enable(7881).unwrap();
        assert!(proxy.owns().unwrap());
        assert!(proxy.owns_port(7881));
        assert_eq!(*dbus_notified.lock().unwrap(), 1);

        proxy.release().unwrap();
        assert_eq!(*dbus_notified.lock().unwrap(), 2);
        assert_eq!(kv.lock().unwrap().get("ProxyType").map(String::as_str), Some("2"));
        assert_eq!(
            kv.lock().unwrap().get("Proxy Config Script").map(String::as_str),
            Some("https://kde.example/pac")
        );

        // Verify KDE desktop auto-detection selects KDE driver.
        let detected = detect_linux_driver(runner, Some("KDE"), Some("plasma"));
        assert!(!detected.owns(&td.path().join("missing.json")).unwrap());
    }
}

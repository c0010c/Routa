//! Cross-platform lease-based system proxy ownership with atomic cached port snapshots.
//!
//! Safety invariant: persist the previous proxy snapshot into a recovery lease
//! BEFORE mutating OS settings, verify writes (or commit atomically via `SCPreferences`),
//! and restore ONLY settings that still match what Routa applied (never clobbering
//! another application's proxy changes).
//!
//! Backends:
//! - Windows: per-user WinINET (`InternetQueryOptionW` / `InternetSetOptionW`) +
//!   `HKCU\...\Internet Settings` registry change watcher.
//! - macOS: native `SystemConfiguration` (`SCPreferences` + `SCDynamicStore`) +
//!   `Security` (`AuthorizationCopyRights`) 3-tier authorization isolation, bidirectional
//!   `ServiceID (UUID) <-> DisplayName` lease compatibility, non-destructive dictionary merge,
//!   and `SCDynamicStore` `CFRunLoop` change watcher.
//! - Linux: GNOME (`gsettings org.gnome.system.proxy`) and KDE Plasma 6/5
//!   (`kwriteconfig6/5` + `kreadconfig6/5` + DBus `reparseSlaveConfiguration`).

#[cfg(target_os = "macos")]
mod macos_ffi;

use crate::error::{BackendError, ErrorCode};
use crate::store::{read_json, write_json_atomic};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
#[cfg(any(target_os = "macos", target_os = "linux", test))]
use std::collections::BTreeSet;
use std::path::{Path, PathBuf};
use std::sync::{
    atomic::{AtomicBool, AtomicU16, Ordering},
    Arc,
};
#[cfg(any(target_os = "linux", test))]
use std::time::Duration;

// ---------------------------------------------------------------------------
// Authorization tier contract (macOS P0-5, no-op on Windows & Linux)
// ---------------------------------------------------------------------------

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AuthMode {
    /// User-initiated toggle or port update: allows macOS authorization UI if needed.
    Interactive,
    /// Startup crash recovery, background patrol, and exit/signal cleanup:
    /// strictly forbids interactive authorization prompts (`-60007` suppressed).
    NonInteractive,
    /// Panic-hook cleanup: strictly non-interactive AND uses `try_lock` on all internal
    /// mutexes so a panic mid-operation never deadlocks or triggers `os_unfair_lock_recursive_abort`.
    PanicCleanup,
}

#[cfg(any(target_os = "macos", test))]
const AUTH_INTERACTION_REQUIRED_REASON: &str = "auth_interaction_required";

#[cfg(any(target_os = "macos", test))]
pub(crate) fn make_auth_interaction_required_error() -> BackendError {
    BackendError::params_detail(
        ErrorCode::SystemProxyApplyFailed,
        [("reason", AUTH_INTERACTION_REQUIRED_REASON)],
        "authorization interaction not allowed (-60007)",
    )
}

// ---------------------------------------------------------------------------
// Command execution abstraction (Linux desktop tools & deterministic unit tests)
// ---------------------------------------------------------------------------

#[cfg(any(target_os = "linux", test))]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct CommandOutput {
    pub status: i32,
    pub stdout: String,
    pub stderr: String,
}

#[cfg(any(target_os = "linux", test))]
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

#[cfg(any(target_os = "linux", test))]
pub trait CommandRunner: Send + Sync {
    fn run(&self, program: &str, args: &[&str]) -> Result<CommandOutput, BackendError>;
    fn exists(&self, program: &str) -> bool;
}

#[cfg(target_os = "linux")]
struct OsCommandRunner;

#[cfg(target_os = "linux")]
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
// Lease persistence models (Windows & legacy macOS formats kept 100% compatible)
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
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub exclude_simple_hostnames: Option<bool>,
}

#[cfg(any(target_os = "macos", test))]
impl MacServiceSnapshot {
    pub(crate) fn for_port(port: u16) -> Self {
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
                "169.254/16".into(),
            ],
            exclude_simple_hostnames: Some(true),
        }
    }

    pub(crate) fn normalized(&self) -> Self {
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
            // Excluded from equality normalization so legacy `networksetup` leases
            // (`exclude_simple_hostnames: None`) compare equal against live `SCPreferences`.
            exclude_simple_hostnames: None,
        }
    }

    pub(crate) fn normalized_eq(&self, other: &Self) -> bool {
        self.normalized() == other.normalized()
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
struct MacServiceLease {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    display_name: Option<String>,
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

fn expected_windows_server(port: u16) -> String {
    format!("http=127.0.0.1:{port};https=127.0.0.1:{port};socks=127.0.0.1:{port}")
}

fn parse_expected_windows_port(server: &str) -> Option<u16> {
    let port_str = server.strip_prefix("http=127.0.0.1:")?.split(';').next()?;
    let port: u16 = port_str.parse().ok()?;
    (port != 0 && server == expected_windows_server(port)).then_some(port)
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

fn read_leased_port(path: &Path) -> Option<u16> {
    if !path.exists() {
        return None;
    }
    let lease = read_lease(path).ok()??;
    let port = match lease {
        Lease::Tagged(TaggedLease::Macos { port, .. })
        | Lease::Tagged(TaggedLease::Gnome { port, .. })
        | Lease::Tagged(TaggedLease::Kde { port, .. }) => port,
        Lease::WindowsLegacy { applied, .. } => parse_expected_windows_port(&applied.server)?,
    };
    (port != 0).then_some(port)
}

#[cfg(any(target_os = "linux", test))]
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
// Unified SystemProxy driver + nanosecond atomic port cache
// ---------------------------------------------------------------------------

trait PlatformProxyDriver: Send + Sync {
    fn preflight(&self, auth: AuthMode) -> Result<(), BackendError> {
        let _ = auth;
        Ok(())
    }
    fn needs_release_auth(&self, _lease_path: &Path) -> bool {
        true
    }
    fn owns(&self, lease_path: &Path) -> Result<bool, BackendError>;
    fn owns_port(&self, lease_path: &Path, port: u16) -> bool;
    fn enable(&self, lease_path: &Path, port: u16, auth: AuthMode) -> Result<(), BackendError>;
    fn release(&self, lease_path: &Path, auth: AuthMode) -> Result<(), BackendError>;
}

fn compute_cached_port(driver: &dyn PlatformProxyDriver, lease_path: &Path) -> u16 {
    let Some(port) = read_leased_port(lease_path) else {
        return 0;
    };
    // `driver.owns()` remains true while Routa still owns its leased active services
    // (preventing UI switch flicker during macOS NIC hot-plug reconciliation), and drops
    // to false immediately upon external hijack on Windows, macOS, and Linux.
    if matches!(driver.owns(lease_path), Ok(true)) {
        port
    } else {
        0
    }
}

pub struct SystemProxy {
    path: PathBuf,
    driver: Arc<dyn PlatformProxyDriver>,
    op_lock: Arc<std::sync::Mutex<()>>,
    owned_port: Arc<AtomicU16>,
    change_notify: Arc<tokio::sync::Notify>,
    watcher_started: AtomicBool,
}

impl SystemProxy {
    pub fn new(path: PathBuf) -> Self {
        Self::with_driver(path, default_driver())
    }

    fn with_driver(path: PathBuf, driver: Arc<dyn PlatformProxyDriver>) -> Self {
        let initial_port = compute_cached_port(&*driver, &path);
        Self {
            path,
            driver,
            op_lock: Arc::new(std::sync::Mutex::new(())),
            owned_port: Arc::new(AtomicU16::new(initial_port)),
            change_notify: Arc::new(tokio::sync::Notify::new()),
            watcher_started: AtomicBool::new(false),
        }
    }

    fn lock_op(&self) -> std::sync::MutexGuard<'_, ()> {
        self.op_lock.lock().unwrap_or_else(|e| e.into_inner())
    }

    pub fn is_auth_interaction_required(err: &BackendError) -> bool {
        err.code == ErrorCode::SystemProxyApplyFailed
            && err.params.get("reason").map(String::as_str) == Some("auth_interaction_required")
    }

    /// Nanosecond lock-free check used by `Desktop::state()` / tray refreshes / IPC queries.
    pub fn owns_port_cached(&self, port: u16) -> bool {
        port != 0 && self.owned_port.load(Ordering::Acquire) == port
    }

    /// Re-evaluates live OS ownership and updates the atomic `owns_port_cached` snapshot.
    pub fn refresh_cached_port(&self) -> u16 {
        let _guard = self.lock_op();
        let next = compute_cached_port(&*self.driver, &self.path);
        self.owned_port.store(next, Ordering::Release);
        next
    }

    /// Starts the platform's event-driven system proxy watcher (idempotent).
    pub fn start_watcher(&self) {
        if self.watcher_started.swap(true, Ordering::AcqRel) {
            return;
        }
        #[cfg(target_os = "macos")]
        {
            let path = self.path.clone();
            let driver = Arc::clone(&self.driver);
            let op_lock = Arc::clone(&self.op_lock);
            let owned_port = Arc::clone(&self.owned_port);
            let notify = Arc::clone(&self.change_notify);
            macos_ffi::spawn_dynamic_store_watcher(Arc::new(move || {
                let _guard = op_lock.lock().unwrap_or_else(|e| e.into_inner());
                let next = compute_cached_port(&*driver, &path);
                owned_port.store(next, Ordering::Release);
                drop(_guard);
                notify.notify_one();
            }));
        }
        #[cfg(windows)]
        {
            let path = self.path.clone();
            let driver = Arc::clone(&self.driver);
            let op_lock = Arc::clone(&self.op_lock);
            let owned_port = Arc::clone(&self.owned_port);
            let notify = Arc::clone(&self.change_notify);
            win::spawn_registry_watcher(Arc::new(move || {
                let _guard = op_lock.lock().unwrap_or_else(|e| e.into_inner());
                let next = compute_cached_port(&*driver, &path);
                owned_port.store(next, Ordering::Release);
                drop(_guard);
                notify.notify_one();
            }));
        }
    }

    pub fn subscribe_changes(&self) -> Arc<tokio::sync::Notify> {
        Arc::clone(&self.change_notify)
    }

    pub fn owns(&self) -> Result<bool, BackendError> {
        let _guard = self.lock_op();
        let res = self.driver.owns(&self.path);
        match &res {
            Ok(true) => {
                if let Some(p) = read_leased_port(&self.path) {
                    self.owned_port.store(p, Ordering::Release);
                }
            }
            Ok(false) => {
                self.owned_port.store(0, Ordering::Release);
            }
            Err(_) => {}
        }
        res
    }

    pub fn owns_port(&self, port: u16) -> bool {
        let _guard = self.lock_op();
        let ok = self.driver.owns_port(&self.path, port);
        if ok {
            self.owned_port.store(port, Ordering::Release);
        } else {
            let next = compute_cached_port(&*self.driver, &self.path);
            self.owned_port.store(next, Ordering::Release);
        }
        ok
    }

    pub fn enable(&self, port: u16) -> Result<(), BackendError> {
        self.enable_with_auth(port, AuthMode::Interactive)
    }

    pub fn enable_non_interactive(&self, port: u16) -> Result<(), BackendError> {
        self.enable_with_auth(port, AuthMode::NonInteractive)
    }

    pub fn enable_with_auth(&self, port: u16, auth: AuthMode) -> Result<(), BackendError> {
        // Run interactive authorization outside `op_lock` so macOS password prompts never
        // stall exit cleanup or watcher threads; inside the lock always pass `NonInteractive`.
        let lock_auth = if auth == AuthMode::Interactive {
            self.driver.preflight(AuthMode::Interactive)?;
            AuthMode::NonInteractive
        } else {
            auth
        };
        let mut retried = false;
        loop {
            let guard = self.lock_op();
            match self.driver.enable(&self.path, port, lock_auth) {
                Ok(()) => {
                    self.owned_port.store(port, Ordering::Release);
                    return Ok(());
                }
                Err(e)
                    if auth == AuthMode::Interactive
                        && !retried
                        && Self::is_auth_interaction_required(&e) =>
                {
                    drop(guard);
                    retried = true;
                    self.driver.preflight(AuthMode::Interactive)?;
                }
                Err(e) => {
                    let next = compute_cached_port(&*self.driver, &self.path);
                    self.owned_port.store(next, Ordering::Release);
                    return Err(e);
                }
            }
        }
    }

    pub fn release(&self) -> Result<(), BackendError> {
        self.release_with_auth(AuthMode::Interactive)
    }

    pub fn release_non_interactive(&self) -> Result<(), BackendError> {
        self.release_with_auth(AuthMode::NonInteractive)
    }

    pub fn release_with_auth(&self, auth: AuthMode) -> Result<(), BackendError> {
        let lock_auth = if auth == AuthMode::Interactive {
            if self.driver.needs_release_auth(&self.path) {
                self.driver.preflight(AuthMode::Interactive)?;
            }
            AuthMode::NonInteractive
        } else {
            auth
        };
        let mut retried = false;
        loop {
            let guard = self.lock_op();
            match self.driver.release(&self.path, lock_auth) {
                Ok(()) => {
                    self.owned_port.store(0, Ordering::Release);
                    return Ok(());
                }
                Err(e)
                    if auth == AuthMode::Interactive
                        && !retried
                        && Self::is_auth_interaction_required(&e) =>
                {
                    drop(guard);
                    retried = true;
                    self.driver.preflight(AuthMode::Interactive)?;
                }
                Err(e) => {
                    let next = compute_cached_port(&*self.driver, &self.path);
                    self.owned_port.store(next, Ordering::Release);
                    return Err(e);
                }
            }
        }
    }

    /// Reentrancy-safe panic-hook cleanup: uses `try_lock` throughout so a panic inside an
    /// active proxy operation never aborts recursively on macOS `os_unfair_lock`.
    pub fn try_release_on_panic(&self) -> bool {
        let _guard = match self.op_lock.try_lock() {
            Ok(g) => g,
            Err(std::sync::TryLockError::Poisoned(p)) => p.into_inner(),
            Err(std::sync::TryLockError::WouldBlock) => return false,
        };
        if self.driver.release(&self.path, AuthMode::PanicCleanup).is_ok() {
            self.owned_port.store(0, Ordering::Release);
            true
        } else {
            false
        }
    }
}

fn default_driver() -> Arc<dyn PlatformProxyDriver> {
    #[cfg(windows)]
    {
        Arc::new(WindowsDriver::new(Box::new(WindowsProxy)))
    }
    #[cfg(target_os = "macos")]
    {
        Arc::new(MacScDriver::new(Arc::new(
            macos_ffi::NativeMacProxyStore::new(),
        )))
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
        Arc::new(UnsupportedDriver)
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
    fn enable(&self, _lease_path: &Path, _port: u16, _auth: AuthMode) -> Result<(), BackendError> {
        Err(ErrorCode::UnsupportedOnPlatform.into())
    }
    fn release(&self, lease_path: &Path, _auth: AuthMode) -> Result<(), BackendError> {
        remove_lease_file(lease_path)
    }
}

// ---------------------------------------------------------------------------
// Windows WinINET backend (preserved verbatim in behavior & lease schema)
// ---------------------------------------------------------------------------

#[cfg(any(windows, test))]
pub trait ProxyBackend: Send + Sync {
    fn read(&self) -> Result<ProxySettings, BackendError>;
    fn write(&self, settings: &ProxySettings) -> Result<(), BackendError>;
}

#[cfg(any(windows, test))]
struct WindowsDriver {
    backend: Box<dyn ProxyBackend>,
}

#[cfg(any(windows, test))]
impl WindowsDriver {
    fn new(backend: Box<dyn ProxyBackend>) -> Self {
        Self { backend }
    }
}

#[cfg(any(windows, test))]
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
        applied.server == expected_windows_server(port)
            && self.backend.read().ok().as_ref() == Some(&applied)
    }

    fn enable(&self, lease_path: &Path, port: u16, _auth: AuthMode) -> Result<(), BackendError> {
        let current = self.backend.read()?;
        let old = read_lease(lease_path)?;
        let previous = match old {
            Some(Lease::WindowsLegacy { previous, applied }) if applied == current => previous,
            _ => current.clone(),
        };
        let applied = ProxySettings {
            flags: 3, // PROXY_TYPE_DIRECT | PROXY_TYPE_PROXY; PAC is restored on release.
            server: expected_windows_server(port),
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

    fn release(&self, lease_path: &Path, _auth: AuthMode) -> Result<(), BackendError> {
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
    use windows_sys::Win32::Foundation::{GlobalFree, ERROR_SUCCESS};
    use windows_sys::Win32::Networking::WinInet::*;
    use windows_sys::Win32::System::Registry::{
        RegCloseKey, RegNotifyChangeKeyValue, RegOpenKeyExW, HKEY, HKEY_CURRENT_USER, KEY_NOTIFY,
        REG_NOTIFY_CHANGE_LAST_SET, REG_NOTIFY_CHANGE_NAME,
    };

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
                        format!(
                            "failed to query Windows proxy options: {}",
                            std::io::Error::last_os_error()
                        ),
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
                        format!(
                            "failed to update Windows proxy options: {}",
                            std::io::Error::last_os_error()
                        ),
                    ));
                }
                if InternetSetOptionW(ptr::null(), INTERNET_OPTION_SETTINGS_CHANGED, ptr::null(), 0)
                    == 0
                {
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

    pub(super) fn spawn_registry_watcher(on_change: Arc<dyn Fn() + Send + Sync>) {
        let _ = std::thread::Builder::new()
            .name("routa-winproxy-watch".into())
            .spawn(move || {
                let subkey =
                    wide("Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings");
                loop {
                    let mut key: HKEY = ptr::null_mut();
                    let rc = unsafe {
                        RegOpenKeyExW(
                            HKEY_CURRENT_USER,
                            subkey.as_ptr(),
                            0,
                            KEY_NOTIFY,
                            &mut key,
                        )
                    };
                    if rc != ERROR_SUCCESS || key.is_null() {
                        std::thread::sleep(std::time::Duration::from_secs(5));
                        continue;
                    }
                    let watch_rc = unsafe {
                        RegNotifyChangeKeyValue(
                            key,
                            1,
                            REG_NOTIFY_CHANGE_NAME | REG_NOTIFY_CHANGE_LAST_SET,
                            ptr::null_mut(),
                            0,
                        )
                    };
                    unsafe {
                        RegCloseKey(key);
                    }
                    if watch_rc != ERROR_SUCCESS {
                        std::thread::sleep(std::time::Duration::from_secs(2));
                        continue;
                    }
                    on_change();
                }
            });
    }
}

// ---------------------------------------------------------------------------
// macOS native SystemConfiguration (`SCPreferences` + `SCDynamicStore`) driver
// ---------------------------------------------------------------------------

#[cfg(any(target_os = "macos", test))]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct MacServiceDescriptor {
    /// Persistent `SCNetworkServiceGetServiceID` UUID (matches `SCDynamicStore` `PrimaryService`).
    pub id: String,
    /// User-visible `SCNetworkServiceGetName` display name (matches legacy `networksetup` leases).
    pub name: String,
    /// True when the network service itself is enabled (`SCNetworkServiceGetEnabled`).
    pub enabled: bool,
}

#[cfg(any(target_os = "macos", test))]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum MacServiceScope {
    CurrentSet,
    AllSets,
}

#[cfg(any(target_os = "macos", test))]
pub struct MacTransactError {
    pub error: BackendError,
    pub committed_to_disk: bool,
}

#[cfg(any(target_os = "macos", test))]
pub trait MacProxyStore: Send + Sync {
    fn preflight_auth(&self, auth: AuthMode) -> Result<(), BackendError> {
        let _ = auth;
        Ok(())
    }

    /// Unprivileged in-process read of proxy-capable network services and their snapshots.
    fn read_services(
        &self,
        scope: MacServiceScope,
    ) -> Result<(Vec<MacServiceDescriptor>, BTreeMap<String, MacServiceSnapshot>), BackendError>;

    fn read_all(
        &self,
    ) -> Result<(Vec<MacServiceDescriptor>, BTreeMap<String, MacServiceSnapshot>), BackendError>
    {
        self.read_services(MacServiceScope::CurrentSet)
    }

    /// Executes `plan` against synchronized `SCPreferences`, committing all returned service
    /// mutations (`service_id -> desired_snapshot`) in a single atomic transaction.
    fn transact(
        &self,
        auth: AuthMode,
        scope: MacServiceScope,
        plan: &mut dyn FnMut(
            &[MacServiceDescriptor],
            &BTreeMap<String, MacServiceSnapshot>,
        ) -> Result<BTreeMap<String, MacServiceSnapshot>, BackendError>,
    ) -> Result<(), MacTransactError>;

    /// Releases any retained `AuthorizationRef` once system proxy ownership ends.
    fn clear_retained_auth(&self, mode: AuthMode);
}

/// Bidirectional lookup matching `desc.id` (UUID) first, then legacy `desc.name` key.
#[cfg(any(target_os = "macos", test))]
fn find_mac_lease_for_descriptor<'a>(
    services: &'a BTreeMap<String, MacServiceLease>,
    desc: &MacServiceDescriptor,
) -> Option<(&'a str, &'a MacServiceLease)> {
    if let Some((k, v)) = services.get_key_value(&desc.id) {
        return Some((k.as_str(), v));
    }
    if let Some((k, v)) = services.get_key_value(&desc.name) {
        return Some((k.as_str(), v));
    }
    None
}

/// Resolves a persisted lease entry (`lease_key`, `svc_lease`) to a live `MacServiceDescriptor`
/// across UUID keys and legacy `networksetup` display-name keys (`display_name: None`).
///
/// Modern UUID leases (`display_name: Some(...)`) strictly match by UUID (`d.id == lease_key`)
/// so switching macOS Network Locations (`SCNetworkSet`) never collides with a different service
/// sharing the same display name (e.g. `"Wi-Fi"`).
#[cfg(any(target_os = "macos", test))]
fn find_mac_descriptor_for_lease<'a>(
    descriptors: &'a [MacServiceDescriptor],
    services: &BTreeMap<String, MacServiceLease>,
    lease_key: &str,
    svc_lease: &MacServiceLease,
) -> Option<&'a MacServiceDescriptor> {
    if let Some(d) = descriptors.iter().find(|d| d.id == lease_key) {
        return Some(d);
    }
    if svc_lease.display_name.is_none() {
        if let Some(d) = descriptors
            .iter()
            .find(|d| d.name == lease_key && !services.contains_key(&d.id))
        {
            return Some(d);
        }
    }
    None
}

#[cfg(any(target_os = "macos", test))]
struct MacScDriver {
    store: Arc<dyn MacProxyStore>,
}

#[cfg(any(target_os = "macos", test))]
impl MacScDriver {
    fn new(store: Arc<dyn MacProxyStore>) -> Self {
        Self { store }
    }
}

#[cfg(any(target_os = "macos", test))]
impl PlatformProxyDriver for MacScDriver {
    fn preflight(&self, auth: AuthMode) -> Result<(), BackendError> {
        self.store.preflight_auth(auth)
    }

    fn needs_release_auth(&self, lease_path: &Path) -> bool {
        let Ok(Some(Lease::Tagged(TaggedLease::Macos { services, .. }))) = read_lease(lease_path)
        else {
            return false;
        };
        let Ok((pre_descriptors, pre_snapshots)) =
            self.store.read_services(MacServiceScope::AllSets)
        else {
            return true;
        };
        services.iter().any(|(lease_key, svc_lease)| {
            find_mac_descriptor_for_lease(&pre_descriptors, &services, lease_key, svc_lease)
                .and_then(|desc| pre_snapshots.get(&desc.id))
                .is_some_and(|cur| cur.normalized_eq(&svc_lease.applied))
        })
    }

    fn owns(&self, lease_path: &Path) -> Result<bool, BackendError> {
        let Some(Lease::Tagged(TaggedLease::Macos { services, .. })) = read_lease(lease_path)?
        else {
            return Ok(false);
        };
        if services.is_empty() {
            return Ok(false);
        }
        let (descriptors, snapshots) = self.store.read_all()?;
        if !descriptors.iter().any(|d| d.enabled) {
            return Ok(false);
        }

        let mut checked_enabled = 0usize;
        let mut checked_any = 0usize;
        for desc in &descriptors {
            let Some((_, svc_lease)) = find_mac_lease_for_descriptor(&services, desc) else {
                continue;
            };
            let Some(current) = snapshots.get(&desc.id) else {
                return Ok(false);
            };
            if desc.enabled {
                checked_enabled += 1;
                if !current.normalized_eq(&svc_lease.applied) {
                    return Ok(false);
                }
            } else if current.normalized_eq(&svc_lease.applied) {
                checked_any += 1;
            }
        }
        // `checked_enabled > 0`: all active leased services still match Routa's settings.
        // `checked_enabled == 0 && checked_any > 0`: user switched from a disabled leased
        // interface (e.g. Ethernet) to a newly enabled interface (e.g. Wi-Fi) without any
        // external hijack; `owns()` stays true while `owns_port()` triggers reconciliation.
        Ok(checked_enabled > 0 || checked_any > 0)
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
        let Ok((descriptors, snapshots)) = self.store.read_all() else {
            return false;
        };
        let mut saw_enabled = false;
        for desc in descriptors.iter().filter(|d| d.enabled) {
            saw_enabled = true;
            let Some((_, svc_lease)) = find_mac_lease_for_descriptor(&services, desc) else {
                return false;
            };
            let Some(current) = snapshots.get(&desc.id) else {
                return false;
            };
            if !current.normalized_eq(&svc_lease.applied) {
                return false;
            }
        }
        saw_enabled
    }

    fn enable(&self, lease_path: &Path, port: u16, auth: AuthMode) -> Result<(), BackendError> {
        let old_lease = read_lease(lease_path)?;
        let old_services = match &old_lease {
            Some(Lease::Tagged(TaggedLease::Macos { services, .. })) => services.clone(),
            _ => BTreeMap::new(),
        };
        let applied = MacServiceSnapshot::for_port(port);
        let mut wrote_lease = false;

        let res =
            self.store
                .transact(auth, MacServiceScope::CurrentSet, &mut |descriptors, snapshots| {
                let active: Vec<&MacServiceDescriptor> =
                    descriptors.iter().filter(|d| d.enabled).collect();
                if active.is_empty() {
                    return Err(BackendError::detail(
                        ErrorCode::SystemProxyApplyFailed,
                        "no enabled macOS network services found",
                    ));
                }

                // Recompute from immutable `old_services` on each attempt so `kSCStatusStale`
                // retries never treat an uncommitted previous attempt as prior state.
                let mut next_services = old_services.clone();
                let mut mutations = BTreeMap::new();

                for desc in active {
                    let current = snapshots.get(&desc.id).cloned().unwrap_or_default();
                    let previous = match find_mac_lease_for_descriptor(&old_services, desc) {
                        Some((matched_key, prev)) => {
                            if matched_key != desc.id {
                                next_services.remove(matched_key);
                            }
                            if current.normalized_eq(&prev.applied) {
                                prev.previous.clone()
                            } else {
                                current.clone()
                            }
                        }
                        None => current.clone(),
                    };

                    next_services.insert(
                        desc.id.clone(),
                        MacServiceLease {
                            display_name: Some(desc.name.clone()),
                            previous,
                            applied: applied.clone(),
                        },
                    );

                    if !current.normalized_eq(&applied)
                        || current.exclude_simple_hostnames != applied.exclude_simple_hostnames
                    {
                        mutations.insert(desc.id.clone(), applied.clone());
                    }
                }

                // Persist recovery lease BEFORE `SCPreferencesCommitChanges` mutates OS state.
                write_lease(
                    lease_path,
                    &Lease::Tagged(TaggedLease::Macos {
                        port,
                        services: next_services,
                    }),
                )?;
                wrote_lease = true;
                Ok(mutations)
            });

        if let Err(tx_err) = res {
            if wrote_lease && !tx_err.committed_to_disk {
                match &old_lease {
                    Some(lease) => {
                        let _ = write_lease(lease_path, lease);
                    }
                    None => {
                        let _ = remove_lease_file(lease_path);
                    }
                }
            }
            return Err(tx_err.error);
        }
        Ok(())
    }

    fn release(&self, lease_path: &Path, auth: AuthMode) -> Result<(), BackendError> {
        let Some(Lease::Tagged(TaggedLease::Macos { services, .. })) = read_lease(lease_path)?
        else {
            self.store.clear_retained_auth(auth);
            return Ok(());
        };

        // Fast read-only pre-check across ALL Locations (`AllSets`): if every leased service was
        // already overwritten externally (or deleted), clean up the lease file immediately without
        // calling `AuthorizationCopyRights` (avoids `-60007` on expired standard-user rights).
        let (pre_descriptors, pre_snapshots) = self.store.read_services(MacServiceScope::AllSets)?;
        let needs_os_restore = services.iter().any(|(lease_key, svc_lease)| {
            find_mac_descriptor_for_lease(&pre_descriptors, &services, lease_key, svc_lease)
                .and_then(|desc| pre_snapshots.get(&desc.id))
                .is_some_and(|cur| cur.normalized_eq(&svc_lease.applied))
        });

        if !needs_os_restore {
            remove_lease_file(lease_path)?;
            self.store.clear_retained_auth(auth);
            return Ok(());
        }

        self.store
            .transact(auth, MacServiceScope::AllSets, &mut |descriptors, snapshots| {
                let mut mutations = BTreeMap::new();
                for (lease_key, svc_lease) in &services {
                    let Some(desc) =
                        find_mac_descriptor_for_lease(descriptors, &services, lease_key, svc_lease)
                    else {
                        continue;
                    };
                    let Some(cur) = snapshots.get(&desc.id) else {
                        continue;
                    };
                    if cur.normalized_eq(&svc_lease.applied) {
                        let mut target = svc_lease.previous.clone();
                        // Legacy `networksetup` leases did not record or touch `ExcludeSimpleHostnames`:
                        // preserve the live value when both `previous` and `applied` are `None`.
                        if target.exclude_simple_hostnames.is_none()
                            && svc_lease.applied.exclude_simple_hostnames.is_none()
                        {
                            target.exclude_simple_hostnames = cur.exclude_simple_hostnames;
                        }
                        mutations.insert(desc.id.clone(), target);
                    }
                }
                Ok(mutations)
            })
            .map_err(|e| e.error)?;

        remove_lease_file(lease_path)?;
        self.store.clear_retained_auth(auth);
        Ok(())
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
        let ignore_hosts =
            parse_gvariant_string_array(&self.get("org.gnome.system.proxy", "ignore-hosts")?);
        let autoconfig_url =
            strip_gvariant_quotes(&self.get("org.gnome.system.proxy", "autoconfig-url")?);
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

    fn write_snapshot_tracked(
        &self,
        snap: &GnomeProxySnapshot,
        written: &mut GnomeWrittenFields,
    ) -> Result<(), BackendError> {
        let http_port = snap.http_port.to_string();
        let https_port = snap.https_port.to_string();
        let socks_port = snap.socks_port.to_string();
        let ignore_hosts = format_gvariant_string_array(&snap.ignore_hosts);
        self.set("org.gnome.system.proxy.http", "host", &snap.http_host)?;
        written.http_host = true;
        self.set("org.gnome.system.proxy.http", "port", &http_port)?;
        written.http_port = true;
        self.set("org.gnome.system.proxy.https", "host", &snap.https_host)?;
        written.https_host = true;
        self.set("org.gnome.system.proxy.https", "port", &https_port)?;
        written.https_port = true;
        self.set("org.gnome.system.proxy.socks", "host", &snap.socks_host)?;
        written.socks_host = true;
        self.set("org.gnome.system.proxy.socks", "port", &socks_port)?;
        written.socks_port = true;
        self.set("org.gnome.system.proxy", "ignore-hosts", &ignore_hosts)?;
        written.ignore_hosts = true;
        self.set("org.gnome.system.proxy", "autoconfig-url", &snap.autoconfig_url)?;
        written.autoconfig_url = true;
        self.set("org.gnome.system.proxy", "mode", &snap.mode)?;
        written.mode = true;
        Ok(())
    }

    fn write_snapshot(&self, snap: &GnomeProxySnapshot) -> Result<(), BackendError> {
        let mut written = GnomeWrittenFields::default();
        self.write_snapshot_tracked(snap, &mut written)
    }

    fn rollback_snapshot(
        &self,
        written: &GnomeWrittenFields,
        applied: &GnomeProxySnapshot,
        before_call: &GnomeProxySnapshot,
    ) {
        let Ok(cur) = self.read_snapshot() else {
            return;
        };
        let cur_n = cur.normalized();
        let app_n = applied.normalized();
        if written.http_host && cur_n.http_host == app_n.http_host {
            let _ = self.set("org.gnome.system.proxy.http", "host", &before_call.http_host);
        }
        if written.http_port && cur_n.http_port == app_n.http_port {
            let port = before_call.http_port.to_string();
            let _ = self.set("org.gnome.system.proxy.http", "port", &port);
        }
        if written.https_host && cur_n.https_host == app_n.https_host {
            let _ = self.set("org.gnome.system.proxy.https", "host", &before_call.https_host);
        }
        if written.https_port && cur_n.https_port == app_n.https_port {
            let port = before_call.https_port.to_string();
            let _ = self.set("org.gnome.system.proxy.https", "port", &port);
        }
        if written.socks_host && cur_n.socks_host == app_n.socks_host {
            let _ = self.set("org.gnome.system.proxy.socks", "host", &before_call.socks_host);
        }
        if written.socks_port && cur_n.socks_port == app_n.socks_port {
            let port = before_call.socks_port.to_string();
            let _ = self.set("org.gnome.system.proxy.socks", "port", &port);
        }
        if written.ignore_hosts && cur_n.ignore_hosts == app_n.ignore_hosts {
            let ignore_hosts = format_gvariant_string_array(&before_call.ignore_hosts);
            let _ = self.set("org.gnome.system.proxy", "ignore-hosts", &ignore_hosts);
        }
        if written.autoconfig_url && cur_n.autoconfig_url == app_n.autoconfig_url {
            let _ = self.set(
                "org.gnome.system.proxy",
                "autoconfig-url",
                &before_call.autoconfig_url,
            );
        }
        if written.mode && cur_n.mode == app_n.mode {
            let _ = self.set("org.gnome.system.proxy", "mode", &before_call.mode);
        }
    }
}

#[cfg(any(target_os = "linux", test))]
#[derive(Default)]
struct GnomeWrittenFields {
    http_host: bool,
    http_port: bool,
    https_host: bool,
    https_port: bool,
    socks_host: bool,
    socks_port: bool,
    ignore_hosts: bool,
    autoconfig_url: bool,
    mode: bool,
}

#[cfg(any(target_os = "linux", test))]
impl PlatformProxyDriver for GnomeDriver {
    fn owns(&self, lease_path: &Path) -> Result<bool, BackendError> {
        let Some(Lease::Tagged(TaggedLease::Gnome { applied, .. })) = read_lease(lease_path)?
        else {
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

    fn enable(&self, lease_path: &Path, port: u16, _auth: AuthMode) -> Result<(), BackendError> {
        let current = self.read_snapshot()?;
        let old_lease = read_lease(lease_path)?;
        let previous = match &old_lease {
            Some(Lease::Tagged(TaggedLease::Gnome {
                previous, applied, ..
            })) if current.normalized_eq(applied) => previous.clone(),
            _ => current.clone(),
        };
        let applied = GnomeProxySnapshot::for_port(port);
        write_lease(
            lease_path,
            &Lease::Tagged(TaggedLease::Gnome {
                port,
                previous,
                applied: applied.clone(),
            }),
        )?;
        let mut written = GnomeWrittenFields::default();
        let res = self
            .write_snapshot_tracked(&applied, &mut written)
            .and_then(|()| {
                verify_with_retry(4, self.retry_delay, || {
                    Ok(self.read_snapshot()?.normalized_eq(&applied))
                })
            });
        if let Err(err) = res {
            self.rollback_snapshot(&written, &applied, &current);
            match &old_lease {
                Some(lease) => {
                    let _ = write_lease(lease_path, lease);
                }
                None => {
                    let _ = remove_lease_file(lease_path);
                }
            }
            return Err(err);
        }
        Ok(())
    }

    fn release(&self, lease_path: &Path, _auth: AuthMode) -> Result<(), BackendError> {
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

    fn write_snapshot_tracked(
        &self,
        snap: &KdeProxySnapshot,
        written: &mut KdeWrittenFields,
    ) -> Result<(), BackendError> {
        let ptype = snap.proxy_type.to_string();
        self.write_key("httpProxy", &snap.http_proxy)?;
        written.http_proxy = true;
        self.write_key("httpsProxy", &snap.https_proxy)?;
        written.https_proxy = true;
        self.write_key("socksProxy", &snap.socks_proxy)?;
        written.socks_proxy = true;
        self.write_key("NoProxyFor", &snap.no_proxy_for)?;
        written.no_proxy_for = true;
        self.write_key("Proxy Config Script", &snap.pac_script)?;
        written.pac_script = true;
        // Write ProxyType last (matching GNOME's `mode`) so partial failures do not activate half-written settings.
        self.write_key("ProxyType", &ptype)?;
        written.proxy_type = true;
        self.notify_kio();
        Ok(())
    }

    fn write_snapshot(&self, snap: &KdeProxySnapshot) -> Result<(), BackendError> {
        let mut written = KdeWrittenFields::default();
        self.write_snapshot_tracked(snap, &mut written)
    }

    fn rollback_snapshot(
        &self,
        written: &KdeWrittenFields,
        applied: &KdeProxySnapshot,
        before_call: &KdeProxySnapshot,
    ) {
        let Ok(cur) = self.read_snapshot() else {
            return;
        };
        let cur_n = cur.normalized();
        let app_n = applied.normalized();
        let mut restored_any = false;
        if written.http_proxy && cur_n.http_proxy == app_n.http_proxy {
            let _ = self.write_key("httpProxy", &before_call.http_proxy);
            restored_any = true;
        }
        if written.https_proxy && cur_n.https_proxy == app_n.https_proxy {
            let _ = self.write_key("httpsProxy", &before_call.https_proxy);
            restored_any = true;
        }
        if written.socks_proxy && cur_n.socks_proxy == app_n.socks_proxy {
            let _ = self.write_key("socksProxy", &before_call.socks_proxy);
            restored_any = true;
        }
        if written.no_proxy_for && cur_n.no_proxy_for == app_n.no_proxy_for {
            let _ = self.write_key("NoProxyFor", &before_call.no_proxy_for);
            restored_any = true;
        }
        if written.pac_script && cur_n.pac_script == app_n.pac_script {
            let _ = self.write_key("Proxy Config Script", &before_call.pac_script);
            restored_any = true;
        }
        if written.proxy_type && cur_n.proxy_type == app_n.proxy_type {
            let ptype = before_call.proxy_type.to_string();
            let _ = self.write_key("ProxyType", &ptype);
            restored_any = true;
        }
        if restored_any {
            self.notify_kio();
        }
    }
}

#[cfg(any(target_os = "linux", test))]
#[derive(Default)]
struct KdeWrittenFields {
    http_proxy: bool,
    https_proxy: bool,
    socks_proxy: bool,
    no_proxy_for: bool,
    pac_script: bool,
    proxy_type: bool,
}

#[cfg(any(target_os = "linux", test))]
impl PlatformProxyDriver for KdeDriver {
    fn owns(&self, lease_path: &Path) -> Result<bool, BackendError> {
        let Some(Lease::Tagged(TaggedLease::Kde { applied, .. })) = read_lease(lease_path)?
        else {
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

    fn enable(&self, lease_path: &Path, port: u16, _auth: AuthMode) -> Result<(), BackendError> {
        let current = self.read_snapshot()?;
        let old_lease = read_lease(lease_path)?;
        let previous = match &old_lease {
            Some(Lease::Tagged(TaggedLease::Kde {
                previous, applied, ..
            })) if current.normalized_eq(applied) => previous.clone(),
            _ => current.clone(),
        };
        let applied = KdeProxySnapshot::for_port(port);
        write_lease(
            lease_path,
            &Lease::Tagged(TaggedLease::Kde {
                port,
                previous,
                applied: applied.clone(),
            }),
        )?;
        let mut written = KdeWrittenFields::default();
        let res = self
            .write_snapshot_tracked(&applied, &mut written)
            .and_then(|()| {
                verify_with_retry(4, self.retry_delay, || {
                    Ok(self.read_snapshot()?.normalized_eq(&applied))
                })
            });
        if let Err(err) = res {
            self.rollback_snapshot(&written, &applied, &current);
            match &old_lease {
                Some(lease) => {
                    let _ = write_lease(lease_path, lease);
                }
                None => {
                    let _ = remove_lease_file(lease_path);
                }
            }
            return Err(err);
        }
        Ok(())
    }

    fn release(&self, lease_path: &Path, _auth: AuthMode) -> Result<(), BackendError> {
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
) -> Arc<dyn PlatformProxyDriver> {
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
            return Arc::new(KdeDriver::new(runner, true));
        }
        if has_kde5 {
            return Arc::new(KdeDriver::new(runner, false));
        }
    }
    if has_gsettings
        && [
            "gnome", "ubuntu", "cinnamon", "budgie", "pantheon", "pop", "unity", "zorin",
        ]
        .iter()
        .any(|k| desktop.contains(k))
    {
        return Arc::new(GnomeDriver::new(runner));
    }
    if has_gsettings {
        if let Ok(out) = runner.run("gsettings", &["writable", "org.gnome.system.proxy", "mode"]) {
            if out.is_success() && out.stdout.trim() == "true" {
                return Arc::new(GnomeDriver::new(runner));
            }
        }
    }
    if has_kde6 {
        return Arc::new(KdeDriver::new(runner, true));
    }
    if has_kde5 {
        return Arc::new(KdeDriver::new(runner, false));
    }
    Arc::new(UnsupportedDriver)
}

// ---------------------------------------------------------------------------
// Cross-platform unit tests (Windows, macOS SCPreferences, Linux GNOME & KDE)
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
        SystemProxy::with_driver(path, Arc::new(WindowsDriver::new(Box::new(Fake(state)))))
    }

    #[test]
    fn restores_previous_pac_after_repeated_port_changes_and_updates_cached_port() {
        let td = tempfile::tempdir().unwrap();
        let previous = ProxySettings {
            flags: 5,
            pac: "https://example.invalid/pac".into(),
            ..Default::default()
        };
        let state = Arc::new(Mutex::new(previous.clone()));
        let proxy = windows_proxy(td.path().join("lease.json"), state.clone());
        assert!(!proxy.owns_port_cached(7881));

        proxy.enable(7881).unwrap();
        assert!(proxy.owns_port_cached(7881));
        assert!(!proxy.owns_port_cached(7882));

        proxy.enable(7882).unwrap();
        assert!(!proxy.owns_port_cached(7881));
        assert!(proxy.owns_port_cached(7882));
        assert!(proxy.owns().unwrap());

        proxy.release().unwrap();
        assert!(!proxy.owns_port_cached(7882));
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
    fn never_overwrites_a_proxy_changed_by_another_app_and_clears_cached_port() {
        let td = tempfile::tempdir().unwrap();
        let state = Arc::new(Mutex::new(ProxySettings::default()));
        let proxy = windows_proxy(td.path().join("lease.json"), state.clone());
        proxy.enable(7881).unwrap();
        assert!(proxy.owns_port_cached(7881));

        let other = ProxySettings {
            flags: 3,
            server: "127.0.0.1:9999".into(),
            ..Default::default()
        };
        *state.lock().unwrap() = other.clone();
        assert_eq!(proxy.refresh_cached_port(), 0);
        assert!(!proxy.owns_port_cached(7881));

        proxy.release().unwrap();
        assert_eq!(*state.lock().unwrap(), other);
    }

    // --- macOS SCPreferences multi-service, AuthMode, Stale resync & UUID migration tests ---

    #[derive(Clone, Copy, Debug, PartialEq, Eq)]
    enum FakeAuthPolicy {
        /// Admin session or already authorized: both Interactive and NonInteractive succeed.
        AlwaysAllowed,
        /// Standard macOS account: Interactive prompts once and caches `retained = true`;
        /// NonInteractive succeeds only while `retained == true`, else fails with `-60007`.
        StandardAccount,
        /// User clicks "Cancel" on interactive authorization prompt (`-60006`).
        UserCancelsInteractive,
    }

    struct FakeMacScState {
        descriptors: Vec<MacServiceDescriptor>,
        other_location_descriptors: Vec<MacServiceDescriptor>,
        snapshots: BTreeMap<String, MacServiceSnapshot>,
        auth_policy: FakeAuthPolicy,
        retained_auth: bool,
        commit_error: Option<BackendError>,
        apply_error_after_commit: Option<BackendError>,
        /// Simulates concurrent modification (`kSCStatusStale`) on attempt 0 by mutating state
        /// and forcing `transact` to synchronize and re-run `plan`.
        stale_concurrent_mutation:
            Option<Box<dyn FnOnce(&mut Vec<MacServiceDescriptor>, &mut BTreeMap<String, MacServiceSnapshot>) + Send>>,
        transact_calls: usize,
    }

    impl Default for FakeMacScState {
        fn default() -> Self {
            Self {
                descriptors: Vec::new(),
                other_location_descriptors: Vec::new(),
                snapshots: BTreeMap::new(),
                auth_policy: FakeAuthPolicy::AlwaysAllowed,
                retained_auth: false,
                commit_error: None,
                apply_error_after_commit: None,
                stale_concurrent_mutation: None,
                transact_calls: 0,
            }
        }
    }

    struct FakeMacScStore(Arc<Mutex<FakeMacScState>>);

    impl FakeMacScStore {
        fn check_auth(st: &mut FakeMacScState, auth: AuthMode) -> Result<(), BackendError> {
            match (st.auth_policy, auth) {
                (FakeAuthPolicy::AlwaysAllowed, _) => {
                    st.retained_auth = true;
                    Ok(())
                }
                (FakeAuthPolicy::StandardAccount, AuthMode::Interactive) => {
                    st.retained_auth = true;
                    Ok(())
                }
                (
                    FakeAuthPolicy::StandardAccount,
                    AuthMode::NonInteractive | AuthMode::PanicCleanup,
                ) => {
                    if !st.retained_auth {
                        Err(make_auth_interaction_required_error())
                    } else {
                        Ok(())
                    }
                }
                (FakeAuthPolicy::UserCancelsInteractive, AuthMode::Interactive) => {
                    Err(BackendError::new(ErrorCode::UserCancelled))
                }
                (
                    FakeAuthPolicy::UserCancelsInteractive,
                    AuthMode::NonInteractive | AuthMode::PanicCleanup,
                ) => Err(make_auth_interaction_required_error()),
            }
        }

        fn descriptors_for_scope(
            st: &FakeMacScState,
            scope: MacServiceScope,
        ) -> Vec<MacServiceDescriptor> {
            let mut out = st.descriptors.clone();
            if scope == MacServiceScope::AllSets {
                for extra in &st.other_location_descriptors {
                    if !out.iter().any(|d| d.id == extra.id) {
                        out.push(extra.clone());
                    }
                }
            }
            out
        }
    }

    impl MacProxyStore for FakeMacScStore {
        fn preflight_auth(&self, auth: AuthMode) -> Result<(), BackendError> {
            let mut st = self.0.lock().unwrap();
            Self::check_auth(&mut st, auth)
        }

        fn read_services(
            &self,
            scope: MacServiceScope,
        ) -> Result<(Vec<MacServiceDescriptor>, BTreeMap<String, MacServiceSnapshot>), BackendError>
        {
            let st = self.0.lock().unwrap();
            Ok((Self::descriptors_for_scope(&st, scope), st.snapshots.clone()))
        }

        fn transact(
            &self,
            auth: AuthMode,
            scope: MacServiceScope,
            plan: &mut dyn FnMut(
                &[MacServiceDescriptor],
                &BTreeMap<String, MacServiceSnapshot>,
            ) -> Result<BTreeMap<String, MacServiceSnapshot>, BackendError>,
        ) -> Result<(), MacTransactError> {
            let mut st = self.0.lock().unwrap();
            st.transact_calls += 1;
            Self::check_auth(&mut st, auth).map_err(|error| MacTransactError {
                error,
                committed_to_disk: false,
            })?;

            // Attempt 0
            let desc_0 = Self::descriptors_for_scope(&st, scope);
            let snap_0 = st.snapshots.clone();
            let mut mutations = plan(&desc_0, &snap_0).map_err(|error| MacTransactError {
                error,
                committed_to_disk: false,
            })?;

            // Simulate `kSCStatusStale`: another process modified `SCPreferences` before commit,
            // so `SCPreferencesSynchronize` re-reads fresh state and re-runs `plan`.
            if let Some(concurrent) = st.stale_concurrent_mutation.take() {
                let st_ref = &mut *st;
                concurrent(&mut st_ref.descriptors, &mut st_ref.snapshots);
                let desc_1 = Self::descriptors_for_scope(st_ref, scope);
                let snap_1 = st_ref.snapshots.clone();
                mutations = plan(&desc_1, &snap_1).map_err(|error| MacTransactError {
                    error,
                    committed_to_disk: false,
                })?;
            }

            if let Some(error) = st.commit_error.clone() {
                return Err(MacTransactError {
                    error,
                    committed_to_disk: false,
                });
            }

            for (id, snap) in mutations {
                st.snapshots.insert(id, snap);
            }

            if let Some(error) = st.apply_error_after_commit.clone() {
                return Err(MacTransactError {
                    error,
                    committed_to_disk: true,
                });
            }
            Ok(())
        }

        fn clear_retained_auth(&self, _mode: AuthMode) {
            self.0.lock().unwrap().retained_auth = false;
        }
    }

    fn mac_proxy(path: PathBuf, state: Arc<Mutex<FakeMacScState>>) -> SystemProxy {
        SystemProxy::with_driver(
            path,
            Arc::new(MacScDriver::new(Arc::new(FakeMacScStore(state)))),
        )
    }

    #[test]
    fn macos_multi_service_enable_hotplug_zero_flicker_cache_and_selective_release() {
        let td = tempfile::tempdir().unwrap();
        let wifi_orig = MacServiceSnapshot {
            auto_proxy: MacAutoProxy {
                enabled: true,
                url: "https://corp.example/w.pac".into(),
            },
            bypass: vec!["*.corp.local".into()],
            exclude_simple_hostnames: Some(false),
            ..Default::default()
        };
        let state = Arc::new(Mutex::new(FakeMacScState {
            descriptors: vec![MacServiceDescriptor {
                id: "UUID-WIFI".into(),
                name: "Wi-Fi".into(),
                enabled: true,
            }],
            snapshots: BTreeMap::from([("UUID-WIFI".into(), wifi_orig.clone())]),
            ..Default::default()
        }));
        let proxy = mac_proxy(td.path().join("lease.json"), state.clone());

        proxy.enable(7881).unwrap();
        assert!(proxy.owns().unwrap());
        assert!(proxy.owns_port(7881));
        assert!(proxy.owns_port_cached(7881));

        // Hot-plug a new USB LAN service:
        // - `owns()` stays true (Wi-Fi intact),
        // - `owns_port_cached(7881)` stays true (zero UI switch flicker!),
        // - `owns_port(7881)` becomes false so `Desktop::spawn_monitor` reconciles the new NIC.
        {
            let mut st = state.lock().unwrap();
            st.descriptors.push(MacServiceDescriptor {
                id: "UUID-USB".into(),
                name: "USB LAN".into(),
                enabled: true,
            });
            st.snapshots
                .insert("UUID-USB".into(), MacServiceSnapshot::default());
        }
        assert!(proxy.owns().unwrap());
        assert!(!proxy.owns_port(7881));
        assert!(
            proxy.owns_port_cached(7881),
            "cached port must not flicker off while hot-plugged NIC awaits reconciliation"
        );

        // Background non-interactive reconcile adds USB LAN in a single transaction while
        // preserving Wi-Fi's original PAC snapshot.
        proxy.enable_non_interactive(7881).unwrap();
        assert!(proxy.owns_port(7881));
        assert!(proxy.owns_port_cached(7881));

        // Another app overwrites USB LAN; release restores Wi-Fi (including ExcludeSimpleHostnames=false)
        // while leaving USB LAN untouched.
        let external_usb = MacServiceSnapshot {
            web: MacEndpointProxy {
                enabled: true,
                server: "127.0.0.1".into(),
                port: 9999,
            },
            ..Default::default()
        };
        state
            .lock()
            .unwrap()
            .snapshots
            .insert("UUID-USB".into(), external_usb.clone());

        proxy.release_non_interactive().unwrap();
        assert!(!proxy.owns_port_cached(7881));
        let st = state.lock().unwrap();
        assert_eq!(st.snapshots["UUID-WIFI"], wifi_orig);
        assert_eq!(st.snapshots["UUID-USB"], external_usb);
        assert!(!td.path().join("lease.json").exists());
    }

    #[test]
    fn macos_migrates_legacy_display_name_lease_and_survives_service_rename_and_disable() {
        let td = tempfile::tempdir().unwrap();
        let lease_path = td.path().join("lease.json");

        let wifi_orig = MacServiceSnapshot {
            web: MacEndpointProxy {
                enabled: false,
                server: "corp-http.internal".into(),
                port: 8080,
            },
            bypass: vec!["*.corp.internal".into()],
            exclude_simple_hostnames: None,
            ..Default::default()
        };
        // Write a legacy `networksetup`-era lease keyed by display name `"Wi-Fi"` (no UUID,
        // `display_name: None`, 4-item bypass list, `exclude_simple_hostnames: None`).
        let legacy_applied = MacServiceSnapshot {
            web: MacEndpointProxy {
                enabled: true,
                server: "127.0.0.1".into(),
                port: 7881,
            },
            secure_web: MacEndpointProxy {
                enabled: true,
                server: "127.0.0.1".into(),
                port: 7881,
            },
            socks: MacEndpointProxy {
                enabled: true,
                server: "127.0.0.1".into(),
                port: 7881,
            },
            auto_proxy: MacAutoProxy::default(),
            bypass: vec![
                "127.0.0.1".into(),
                "::1".into(),
                "localhost".into(),
                "*.local".into(),
            ],
            exclude_simple_hostnames: None,
        };
        std::fs::write(
            &lease_path,
            serde_json::to_string(&Lease::Tagged(TaggedLease::Macos {
                port: 7881,
                services: BTreeMap::from([(
                    "Wi-Fi".to_string(),
                    MacServiceLease {
                        display_name: None,
                        previous: wifi_orig.clone(),
                        applied: legacy_applied.clone(),
                    },
                )]),
            }))
            .unwrap(),
        )
        .unwrap();

        let mut live_legacy = legacy_applied;
        // User had ExcludeSimpleHostnames=true set in System Settings before old Routa ran.
        live_legacy.exclude_simple_hostnames = Some(true);

        let state = Arc::new(Mutex::new(FakeMacScState {
            descriptors: vec![MacServiceDescriptor {
                id: "UUID-WIFI-1".into(),
                name: "Wi-Fi".into(),
                enabled: true,
            }],
            snapshots: BTreeMap::from([("UUID-WIFI-1".into(), live_legacy)]),
            ..Default::default()
        }));
        let proxy = mac_proxy(lease_path.clone(), state.clone());

        // Legacy display-name lease is recognized seamlessly on startup!
        assert!(proxy.owns().unwrap());
        assert!(proxy.owns_port(7881));
        assert!(proxy.owns_port_cached(7881));

        // Changing port to 7882 migrates the lease key in-place from `"Wi-Fi"` to `"UUID-WIFI-1"`,
        // preserving `wifi_orig` as `previous`.
        proxy.enable(7882).unwrap();
        let Lease::Tagged(TaggedLease::Macos { port, services }) =
            read_lease(&lease_path).unwrap().unwrap()
        else {
            panic!("expected macOS lease");
        };
        assert_eq!(port, 7882);
        assert!(!services.contains_key("Wi-Fi"));
        assert_eq!(
            services["UUID-WIFI-1"].display_name.as_deref(),
            Some("Wi-Fi")
        );
        assert_eq!(services["UUID-WIFI-1"].previous, wifi_orig);

        // User renames `"Wi-Fi"` -> `"Office Wi-Fi"` AND disables it before releasing:
        // UUID match still finds and restores it cleanly!
        {
            let mut st = state.lock().unwrap();
            st.descriptors[0].name = "Office Wi-Fi".into();
            st.descriptors[0].enabled = false;
        }
        proxy.release().unwrap();
        let st = state.lock().unwrap();
        assert_eq!(st.snapshots["UUID-WIFI-1"].web, wifi_orig.web);
        assert!(st.snapshots["UUID-WIFI-1"].normalized_eq(&wifi_orig));
        assert!(!lease_path.exists());
    }

    #[test]
    fn macos_three_tier_auth_isolation_prevents_background_prompt_storm_and_reuses_session_auth() {
        let td = tempfile::tempdir().unwrap();
        let lease_path = td.path().join("lease.json");
        let state = Arc::new(Mutex::new(FakeMacScState {
            descriptors: vec![MacServiceDescriptor {
                id: "UUID-WIFI".into(),
                name: "Wi-Fi".into(),
                enabled: true,
            }],
            snapshots: BTreeMap::from([("UUID-WIFI".into(), MacServiceSnapshot::default())]),
            auth_policy: FakeAuthPolicy::StandardAccount,
            ..Default::default()
        }));
        let proxy = mac_proxy(lease_path.clone(), state.clone());

        // 1. Background non-interactive enable before authorization fails immediately with
        //    `auth_interaction_required` (-60007) without writing a lease file.
        let err = proxy.enable_non_interactive(7881).unwrap_err();
        assert!(SystemProxy::is_auth_interaction_required(&err));
        assert!(!lease_path.exists());
        assert!(!proxy.owns_port_cached(7881));

        // 2. User cancels interactive prompt (-60006): returns `UserCancelled` and leaves no lease.
        state.lock().unwrap().auth_policy = FakeAuthPolicy::UserCancelsInteractive;
        let cancel_err = proxy.enable(7881).unwrap_err();
        assert_eq!(cancel_err.code, ErrorCode::UserCancelled);
        assert!(!lease_path.exists());

        // 3. User approves interactive prompt: `AuthorizationRef` is retained in memory, allowing
        //    both background hot-plug reconciliation and exit `release_non_interactive()` without re-prompting!
        state.lock().unwrap().auth_policy = FakeAuthPolicy::StandardAccount;
        proxy.enable(7881).unwrap();
        assert!(state.lock().unwrap().retained_auth);
        assert!(proxy.owns_port_cached(7881));

        // Hot-plug USB LAN -> non-interactive reconcile succeeds using retained `AuthorizationRef`!
        {
            let mut st = state.lock().unwrap();
            st.descriptors.push(MacServiceDescriptor {
                id: "UUID-USB".into(),
                name: "USB LAN".into(),
                enabled: true,
            });
            st.snapshots
                .insert("UUID-USB".into(), MacServiceSnapshot::default());
        }
        proxy.enable_non_interactive(7881).unwrap();
        assert!(proxy.owns_port(7881));

        // Exit cleanup succeeds non-interactively and clears retained `AuthorizationRef`.
        proxy.release_non_interactive().unwrap();
        assert!(!state.lock().unwrap().retained_auth);
        assert!(!lease_path.exists());

        // 4. Even if standard-account auth expires (`retained_auth = false`) and the user
        //    externally disables proxy in System Settings, `release_non_interactive()` detects
        //    via unprivileged `read_all()` that no OS writes are needed and removes `lease.json`!
        proxy.enable(7881).unwrap();
        {
            let mut st = state.lock().unwrap();
            st.retained_auth = false;
            st.snapshots
                .insert("UUID-WIFI".into(), MacServiceSnapshot::default());
            st.snapshots
                .insert("UUID-USB".into(), MacServiceSnapshot::default());
        }
        let calls_before = state.lock().unwrap().transact_calls;
        proxy.release_non_interactive().unwrap();
        assert_eq!(state.lock().unwrap().transact_calls, calls_before);
        assert!(!lease_path.exists());
    }

    #[test]
    fn macos_stale_commit_resyncs_and_failed_commit_restores_previous_lease() {
        let td = tempfile::tempdir().unwrap();
        let lease_path = td.path().join("lease.json");
        let wifi_orig = MacServiceSnapshot {
            bypass: vec!["*.home.arpa".into()],
            ..Default::default()
        };
        let usb_orig = MacServiceSnapshot {
            bypass: vec!["*.usb.arpa".into()],
            ..Default::default()
        };
        let state = Arc::new(Mutex::new(FakeMacScState {
            descriptors: vec![
                MacServiceDescriptor {
                    id: "UUID-WIFI".into(),
                    name: "Wi-Fi".into(),
                    enabled: true,
                },
                MacServiceDescriptor {
                    id: "UUID-USB".into(),
                    name: "USB LAN".into(),
                    enabled: false,
                },
            ],
            snapshots: BTreeMap::from([
                ("UUID-WIFI".into(), wifi_orig.clone()),
                ("UUID-USB".into(), usb_orig.clone()),
            ]),
            // Simulate `configd` enabling USB LAN concurrently right as attempt 0 commits (`kSCStatusStale`).
            stale_concurrent_mutation: Some(Box::new(|descs, _snaps| {
                descs[1].enabled = true;
            })),
            ..Default::default()
        }));
        let proxy = mac_proxy(lease_path.clone(), state.clone());

        proxy.enable(7881).unwrap();
        // Both Wi-Fi and the concurrently enabled USB LAN were captured & committed cleanly!
        assert!(proxy.owns_port(7881));

        // Now inject an atomic commit failure during port change `7881 -> 7882`:
        // OS state stays on `7881` and `lease.json` rolls back to `7881`!
        state.lock().unwrap().commit_error = Some(BackendError::detail(
            ErrorCode::SystemProxyApplyFailed,
            "simulated SCPreferencesCommitChanges error",
        ));
        assert!(proxy.enable(7882).is_err());
        assert!(proxy.owns_port(7881));
        assert!(proxy.owns_port_cached(7881));

        state.lock().unwrap().commit_error = None;
        proxy.release().unwrap();
        let st = state.lock().unwrap();
        assert_eq!(st.snapshots["UUID-WIFI"], wifi_orig);
        assert_eq!(st.snapshots["UUID-USB"], usb_orig);
    }

    #[test]
    fn macos_interface_switch_from_disabled_ethernet_to_enabled_wifi_keeps_ownership_alive() {
        let td = tempfile::tempdir().unwrap();
        let state = Arc::new(Mutex::new(FakeMacScState {
            descriptors: vec![
                MacServiceDescriptor {
                    id: "UUID-ETH".into(),
                    name: "Ethernet".into(),
                    enabled: true,
                },
                MacServiceDescriptor {
                    id: "UUID-WIFI".into(),
                    name: "Wi-Fi".into(),
                    enabled: false,
                },
            ],
            snapshots: BTreeMap::from([
                ("UUID-ETH".into(), MacServiceSnapshot::default()),
                ("UUID-WIFI".into(), MacServiceSnapshot::default()),
            ]),
            ..Default::default()
        }));
        let proxy = mac_proxy(td.path().join("lease.json"), state.clone());

        proxy.enable(7881).unwrap();
        assert!(proxy.owns_port(7881));

        // User undocks Ethernet (`enabled = false`) and turns on Wi-Fi (`enabled = true`):
        // `owns()` stays true (not an external hijack!) while `owns_port(7881)` returns false
        // so `Desktop::spawn_monitor` applies Routa's proxy to Wi-Fi.
        {
            let mut st = state.lock().unwrap();
            st.descriptors[0].enabled = false;
            st.descriptors[1].enabled = true;
        }
        assert!(proxy.owns().unwrap());
        assert!(!proxy.owns_port(7881));
        assert!(proxy.owns_port_cached(7881));

        proxy.enable_non_interactive(7881).unwrap();
        assert!(proxy.owns_port(7881));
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
            (
                ("org.gnome.system.proxy".into(), "autoconfig-url".into()),
                "'https://example/p.pac'".into(),
            ),
            (
                ("org.gnome.system.proxy".into(), "ignore-hosts".into()),
                "@as []".into(),
            ),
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
        let proxy = SystemProxy::with_driver(td.path().join("lease.json"), Arc::new(driver));

        proxy.enable(7881).unwrap();
        assert!(proxy.owns_port_cached(7881));
        assert!(proxy.owns().unwrap());
        assert!(proxy.owns_port(7881));
        proxy.release().unwrap();
        assert!(!proxy.owns_port_cached(7881));
        assert_eq!(
            kv.lock()
                .unwrap()
                .get(&("org.gnome.system.proxy".into(), "mode".into()))
                .map(String::as_str),
            Some("'auto'")
        );
        assert_eq!(
            kv.lock()
                .unwrap()
                .get(&("org.gnome.system.proxy".into(), "autoconfig-url".into()))
                .map(String::as_str),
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
        let proxy = SystemProxy::with_driver(td.path().join("lease.json"), Arc::new(driver));

        proxy.enable(7881).unwrap();
        assert!(proxy.owns_port_cached(7881));
        assert!(proxy.owns().unwrap());
        assert!(proxy.owns_port(7881));
        assert_eq!(*dbus_notified.lock().unwrap(), 1);

        proxy.release().unwrap();
        assert!(!proxy.owns_port_cached(7881));
        assert_eq!(*dbus_notified.lock().unwrap(), 2);
        assert_eq!(
            kv.lock().unwrap().get("ProxyType").map(String::as_str),
            Some("2")
        );
        assert_eq!(
            kv.lock()
                .unwrap()
                .get("Proxy Config Script")
                .map(String::as_str),
            Some("https://kde.example/pac")
        );

        // Verify KDE desktop auto-detection selects KDE driver.
        let detected = detect_linux_driver(runner, Some("KDE"), Some("plasma"));
        assert!(!detected.owns(&td.path().join("missing.json")).unwrap());
    }

    #[test]
    fn gnome_partial_write_failure_rolls_back_to_before_call_and_restores_old_lease() {
        struct FailGnomeRunner {
            kv: Arc<Mutex<BTreeMap<(String, String), String>>>,
            fail_key: Arc<Mutex<Option<String>>>,
        }
        impl CommandRunner for FailGnomeRunner {
            fn exists(&self, program: &str) -> bool {
                program == "gsettings"
            }
            fn run(&self, _program: &str, args: &[&str]) -> Result<CommandOutput, BackendError> {
                match args {
                    ["writable", "org.gnome.system.proxy", "mode"] => {
                        Ok(CommandOutput::ok("true\n"))
                    }
                    ["get", schema, key] => {
                        let v = self
                            .kv
                            .lock()
                            .unwrap()
                            .get(&((*schema).into(), (*key).into()))
                            .cloned()
                            .unwrap_or_else(|| "''".into());
                        Ok(CommandOutput::ok(format!("{v}\n")))
                    }
                    ["set", schema, key, val] => {
                        if self.fail_key.lock().unwrap().as_deref() == Some(*key) {
                            return Ok(CommandOutput {
                                status: 1,
                                stdout: String::new(),
                                stderr: format!("injected failure on {key}"),
                            });
                        }
                        let stored = if *key == "port" || *key == "ignore-hosts" {
                            (*val).to_string()
                        } else {
                            format!("'{val}'")
                        };
                        self.kv
                            .lock()
                            .unwrap()
                            .insert(((*schema).into(), (*key).into()), stored);
                        Ok(CommandOutput::ok(""))
                    }
                    other => panic!("unexpected args: {other:?}"),
                }
            }
        }

        let td = tempfile::tempdir().unwrap();
        let kv = Arc::new(Mutex::new(BTreeMap::from([
            (("org.gnome.system.proxy".into(), "mode".into()), "'none'".into()),
            (
                ("org.gnome.system.proxy".into(), "autoconfig-url".into()),
                "''".into(),
            ),
            (
                ("org.gnome.system.proxy".into(), "ignore-hosts".into()),
                "@as []".into(),
            ),
            (
                ("org.gnome.system.proxy.http".into(), "host".into()),
                "'old.host'".into(),
            ),
            (
                ("org.gnome.system.proxy.http".into(), "port".into()),
                "8080".into(),
            ),
            (("org.gnome.system.proxy.https".into(), "host".into()), "''".into()),
            (("org.gnome.system.proxy.https".into(), "port".into()), "0".into()),
            (("org.gnome.system.proxy.socks".into(), "host".into()), "''".into()),
            (("org.gnome.system.proxy.socks".into(), "port".into()), "0".into()),
        ])));
        let fail_key = Arc::new(Mutex::new(Some("ignore-hosts".to_string())));
        let mut driver = GnomeDriver::new(Arc::new(FailGnomeRunner {
            kv: kv.clone(),
            fail_key: fail_key.clone(),
        }));
        driver.retry_delay = Duration::ZERO;
        let proxy = SystemProxy::with_driver(td.path().join("lease.json"), Arc::new(driver));

        // First-time enable fails mid-way -> rolls back http host/port and deletes lease.
        assert!(proxy.enable(7881).is_err());
        assert!(!proxy.owns_port_cached(7881));
        assert_eq!(
            kv.lock()
                .unwrap()
                .get(&("org.gnome.system.proxy.http".into(), "host".into()))
                .map(String::as_str),
            Some("'old.host'")
        );
        assert_eq!(
            kv.lock()
                .unwrap()
                .get(&("org.gnome.system.proxy.http".into(), "port".into()))
                .map(String::as_str),
            Some("8080")
        );
        assert!(!td.path().join("lease.json").exists());

        // Enable on 7881, then port change to 7882 fails mid-way -> rolls back to 7881.
        *fail_key.lock().unwrap() = None;
        proxy.enable(7881).unwrap();
        assert!(proxy.owns_port_cached(7881));
        *fail_key.lock().unwrap() = Some("ignore-hosts".to_string());
        assert!(proxy.enable(7882).is_err());
        assert!(proxy.owns_port(7881));
        assert!(proxy.owns_port_cached(7881));
        assert_eq!(
            kv.lock()
                .unwrap()
                .get(&("org.gnome.system.proxy.http".into(), "port".into()))
                .map(String::as_str),
            Some("7881")
        );
    }

    #[test]
    fn kde_writes_proxy_type_last_and_rolls_back_partial_failure() {
        struct RecordingKdeRunner {
            kv: Arc<Mutex<BTreeMap<String, String>>>,
            write_order: Arc<Mutex<Vec<String>>>,
            fail_key: Arc<Mutex<Option<String>>>,
            dbus_notified: Arc<Mutex<usize>>,
        }
        impl CommandRunner for RecordingKdeRunner {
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
                        if self.fail_key.lock().unwrap().as_deref() == Some(key.as_str()) {
                            return Ok(CommandOutput {
                                status: 1,
                                stdout: String::new(),
                                stderr: format!("injected failure on {key}"),
                            });
                        }
                        let val = args[key_idx + 1].to_string();
                        self.write_order.lock().unwrap().push(key.clone());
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

        let td = tempfile::tempdir().unwrap();
        let kv = Arc::new(Mutex::new(BTreeMap::from([
            ("ProxyType".into(), "0".into()),
            ("httpProxy".into(), "http://corp:8080".into()),
        ])));
        let write_order = Arc::new(Mutex::new(Vec::new()));
        let fail_key = Arc::new(Mutex::new(Some("socksProxy".to_string())));
        let dbus_notified = Arc::new(Mutex::new(0usize));
        let mut driver = KdeDriver::new(
            Arc::new(RecordingKdeRunner {
                kv: kv.clone(),
                write_order: write_order.clone(),
                fail_key: fail_key.clone(),
                dbus_notified: dbus_notified.clone(),
            }),
            true,
        );
        driver.retry_delay = Duration::ZERO;
        let proxy = SystemProxy::with_driver(td.path().join("lease.json"), Arc::new(driver));

        // Failure mid-way rolls back httpProxy, notifies KIO, and removes lease.
        assert!(proxy.enable(7881).is_err());
        assert!(!proxy.owns_port_cached(7881));
        assert_eq!(
            kv.lock()
                .unwrap()
                .get("httpProxy")
                .map(String::as_str),
            Some("http://corp:8080")
        );
        assert_eq!(
            kv.lock().unwrap().get("ProxyType").map(String::as_str),
            Some("0")
        );
        assert_eq!(*dbus_notified.lock().unwrap(), 1);
        assert!(!td.path().join("lease.json").exists());

        // Succeeding enable writes `ProxyType` last.
        write_order.lock().unwrap().clear();
        *fail_key.lock().unwrap() = None;
        proxy.enable(7881).unwrap();
        assert!(proxy.owns_port_cached(7881));
        assert_eq!(
            write_order.lock().unwrap().last().map(String::as_str),
            Some("ProxyType")
        );
    }

    #[test]
    fn macos_preserves_lease_on_post_commit_apply_failure_and_restores_across_location_switch() {
        let td = tempfile::tempdir().unwrap();
        let lease_path = td.path().join("lease.json");
        let wifi_auto_orig = MacServiceSnapshot {
            auto_proxy: MacAutoProxy {
                enabled: true,
                url: "https://corp.example/auto.pac".into(),
            },
            ..Default::default()
        };
        let wifi_work_orig = MacServiceSnapshot::default();

        // 1. Commit succeeds (snapshots mutated on disk), Apply fails -> lease MUST survive!
        let state = Arc::new(Mutex::new(FakeMacScState {
            descriptors: vec![MacServiceDescriptor {
                id: "UUID-AUTO".into(),
                name: "Wi-Fi".into(),
                enabled: true,
            }],
            snapshots: BTreeMap::from([
                ("UUID-AUTO".into(), wifi_auto_orig.clone()),
                ("UUID-WORK".into(), wifi_work_orig.clone()),
            ]),
            apply_error_after_commit: Some(BackendError::detail(
                ErrorCode::SystemProxyApplyFailed,
                "SCPreferencesApplyChanges failed",
            )),
            ..Default::default()
        }));
        let proxy = mac_proxy(lease_path.clone(), state.clone());
        assert!(proxy.enable(7881).is_err());
        assert!(
            lease_path.exists(),
            "recovery lease must be preserved once SCPreferencesCommitChanges persisted changes"
        );

        // Clear transient apply error -> release restores wifi_auto_orig cleanly!
        state.lock().unwrap().apply_error_after_commit = None;
        proxy.release_non_interactive().unwrap();
        assert_eq!(state.lock().unwrap().snapshots["UUID-AUTO"], wifi_auto_orig);
        assert!(!lease_path.exists());

        // 2. Enable in Location "Automatic" (`UUID-AUTO`, `"Wi-Fi"`), then switch to Location
        //    "Work" (`UUID-WORK`, also named `"Wi-Fi"`): `release` must NOT delete the lease via
        //    same-name fallback onto `UUID-WORK`, and must restore `UUID-AUTO` via `AllSets`!
        proxy.enable(7881).unwrap();
        {
            let mut st = state.lock().unwrap();
            let old_loc = st.descriptors.remove(0);
            st.other_location_descriptors.push(old_loc);
            st.descriptors.push(MacServiceDescriptor {
                id: "UUID-WORK".into(),
                name: "Wi-Fi".into(),
                enabled: true,
            });
        }
        assert!(!proxy.owns().unwrap());
        proxy.release_non_interactive().unwrap();
        let st = state.lock().unwrap();
        assert_eq!(st.snapshots["UUID-AUTO"], wifi_auto_orig);
        assert_eq!(st.snapshots["UUID-WORK"], wifi_work_orig);
        assert!(!lease_path.exists());
    }
}

//! Unix（Linux systemd / macOS launchd）进程分流与 TUN 特权服务后端。

use std::fs::File;
use std::io;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::{Arc, OnceLock};
use std::time::Duration;

use async_trait::async_trait;
use routa_procsvc_proto::{
    decode, decode_len, encode, CoreRequest, DesiredState, Request, Response, SvcStatus,
    PROTO_VERSION, UNIX_SOCKET_PATH,
};
use serde::Deserialize;
use sha2::{Digest, Sha256};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::UnixStream;
use tokio::sync::{mpsc, oneshot};
use tokio::time::timeout;

use crate::core::managed::CoreChannel;
use crate::error::{BackendError, ErrorCode};
use crate::procroute::backend::{
    component_error, BackendApplyResult, BackendSession, ComponentState, MaintenanceCmd,
    PackageUpdateWatcher, PlatformBackend, PlatformCapabilities, SettleOutcome,
};

const CALL_TIMEOUT: Duration = Duration::from_secs(5);
const SETTLE_RETRY_DELAY: Duration = Duration::from_millis(500);
const SETTLE_MAX_RETRIES: u32 = 4;

#[cfg(target_os = "macos")]
const INSTALL_DIR: &str = "/Library/Application Support/Routa/service";
#[cfg(not(target_os = "macos"))]
const INSTALL_DIR: &str = "/usr/local/libexec/routa-procsvc";

#[derive(Debug, Deserialize)]
struct OwnerMeta {
    owner_uid: u32,
    proto_version: u32,
    #[serde(default)]
    service_sha256: String,
    #[serde(default)]
    core_sha256: String,
}

fn read_owner_meta() -> Option<OwnerMeta> {
    let bytes = std::fs::read(Path::new(INSTALL_DIR).join("owner.json")).ok()?;
    serde_json::from_slice(&bytes).ok()
}

fn current_uid() -> u32 {
    unsafe { libc::getuid() }
}

fn installed_binaries_present() -> bool {
    let dir = Path::new(INSTALL_DIR);
    dir.join("routa-procsvc").is_file() && dir.join("routa-mihomo").is_file()
}

fn sha256_file(path: &Path) -> Option<String> {
    let mut file = File::open(path).ok()?;
    let mut hasher = Sha256::new();
    io::copy(&mut file, &mut hasher).ok()?;
    Some(format!("{:x}", hasher.finalize()))
}

fn bundled_digests() -> Option<&'static (String, String)> {
    static DIGESTS: OnceLock<Option<(String, String)>> = OnceLock::new();
    DIGESTS
        .get_or_init(|| {
            let (_, svc, core) = locate_bundled_binaries().ok()?;
            Some((sha256_file(&svc)?, sha256_file(&core)?))
        })
        .as_ref()
}

fn check_owner_meta(
    meta: &OwnerMeta,
    caller_uid: u32,
    expected_digests: Option<&(String, String)>,
) -> Result<(), ComponentState> {
    if meta.owner_uid != caller_uid {
        return Err(ComponentState::OwnedByOtherUser);
    }
    if meta.proto_version != PROTO_VERSION
        || meta.service_sha256.is_empty()
        || meta.core_sha256.is_empty()
    {
        return Err(ComponentState::NeedsUpdate);
    }
    if let Some((svc_sha, core_sha)) = expected_digests {
        if &meta.service_sha256 != svc_sha || &meta.core_sha256 != core_sha {
            return Err(ComponentState::NeedsUpdate);
        }
    }
    Ok(())
}

fn verify_server_uid(peer_uid: Option<u32>, expected_uid: u32) -> Result<(), ComponentState> {
    if peer_uid != Some(expected_uid) {
        return Err(component_error(ErrorCode::ServiceIdentityVerifyFailed));
    }
    Ok(())
}

#[cfg(target_os = "macos")]
fn linux_guard_supported() -> bool {
    false
}

#[cfg(not(target_os = "macos"))]
fn kernel_version_at_least(min_major: u32, min_minor: u32) -> bool {
    let mut uts: libc::utsname = unsafe { std::mem::zeroed() };
    if unsafe { libc::uname(&mut uts) } != 0 {
        return false;
    }
    let release = unsafe { std::ffi::CStr::from_ptr(uts.release.as_ptr()) }
        .to_string_lossy();
    let mut parts = release
        .split(['.', '-'])
        .filter_map(|p| p.parse::<u32>().ok());
    let (Some(major), Some(minor)) = (parts.next(), parts.next()) else {
        return false;
    };
    (major, minor) >= (min_major, min_minor)
}

#[cfg(not(target_os = "macos"))]
fn linux_guard_supported() -> bool {
    static SUPPORTED: OnceLock<bool> = OnceLock::new();
    *SUPPORTED.get_or_init(|| {
        kernel_version_at_least(5, 11)
            && Path::new("/sys/fs/cgroup/cgroup.controllers").exists()
            && Path::new("/sys/kernel/btf/vmlinux").exists()
            && Path::new("/sys/fs/bpf").exists()
    })
}

pub struct UnixBackend;

#[async_trait]
impl PlatformBackend for UnixBackend {
    fn capabilities(&self) -> PlatformCapabilities {
        PlatformCapabilities {
            requires_helper_for_tun: true,
            supports_maintenance: true,
            supports_guard: linux_guard_supported(),
            // Linux 通过安装时写入的最小权限 Polkit 规则允许 owner_uid 免密 start；
            // macOS LaunchDaemons 依赖 RunAtLoad + KeepAlive 常驻，不支持普通用户免密 kickstart。
            auto_start_service: cfg!(target_os = "linux"),
        }
    }

    async fn connect(&self) -> Result<Box<dyn BackendSession>, ComponentState> {
        if !installed_binaries_present() {
            return Err(ComponentState::NotInstalled);
        }
        let meta = read_owner_meta().ok_or(ComponentState::NeedsUpdate)?;
        check_owner_meta(&meta, current_uid(), bundled_digests())?;

        let stream = match timeout(CALL_TIMEOUT, UnixStream::connect(UNIX_SOCKET_PATH)).await {
            Ok(Ok(s)) => s,
            Ok(Err(e)) => {
                return Err(match e.kind() {
                    io::ErrorKind::NotFound | io::ErrorKind::ConnectionRefused => {
                        ComponentState::Stopped
                    }
                    io::ErrorKind::PermissionDenied => ComponentState::OwnedByOtherUser,
                    _ => component_error(BackendError::detail(
                        ErrorCode::ServiceConnectFailed,
                        e.to_string(),
                    )),
                });
            }
            Err(_) => {
                return Err(component_error(ErrorCode::ServiceNotResponding));
            }
        };

        // 防抢注：服务端进程必须以 root (UID 0) 运行。
        verify_server_uid(stream.peer_cred().ok().map(|c| c.uid()), 0)?;

        let mut conn = UnixConn(stream);
        match conn.call(Request::Hello { version: PROTO_VERSION }).await {
            Ok(Response::Hello { accepted: true, .. }) => Ok(Box::new(UnixSession::new(conn))),
            Ok(Response::Hello { accepted: false, .. }) => Err(ComponentState::NeedsUpdate),
            Ok(Response::Error(msg)) if msg.contains("owned by other user") => {
                Err(ComponentState::OwnedByOtherUser)
            }
            Ok(Response::Error(msg)) if msg.contains("service busy") => {
                Err(component_error(ErrorCode::ServiceBusy))
            }
            Ok(Response::Error(msg)) => Err(component_error(BackendError::detail(
                ErrorCode::ServiceConnectFailed,
                msg,
            ))),
            Ok(_) => Err(component_error(ErrorCode::ServiceProtocolError)),
            Err(e) => Err(component_error(BackendError::detail(
                ErrorCode::ServiceConnectFailed,
                e,
            ))),
        }
    }

    async fn start_service(&self) -> Result<(), String> {
        tauri::async_runtime::spawn_blocking(start_service_blocking)
            .await
            .map_err(|e| e.to_string())?
    }

    async fn settle_graceful(&self, pid: u32) -> SettleOutcome {
        for attempt in 0..=SETTLE_MAX_RETRIES {
            match self.connect().await {
                Ok(mut session) => {
                    if let Err(e) = session.attach(pid).await {
                        return SettleOutcome::Failed(e);
                    }
                    return match session.goodbye().await {
                        Ok(true) => SettleOutcome::Settled,
                        Ok(false) => SettleOutcome::Failed("goodbye not acknowledged".into()),
                        Err(e) => SettleOutcome::Failed(e),
                    };
                }
                Err(
                    ComponentState::NotInstalled
                    | ComponentState::Stopped
                    | ComponentState::NeedsUpdate
                    | ComponentState::OwnedByOtherUser,
                ) => return SettleOutcome::NoService,
                Err(ComponentState::Error { message }) => {
                    if attempt == SETTLE_MAX_RETRIES {
                        return SettleOutcome::Failed(message.to_string());
                    }
                    tokio::time::sleep(SETTLE_RETRY_DELAY).await;
                }
                Err(ComponentState::Running) => unreachable!(),
            }
        }
        SettleOutcome::Failed("settle retries exhausted".into())
    }

    async fn run_maintenance(&self, cmd: MaintenanceCmd) -> Result<(), BackendError> {
        match cmd {
            MaintenanceCmd::Cleanup => {
                #[cfg(target_os = "macos")]
                {
                    Ok(())
                }
                #[cfg(not(target_os = "macos"))]
                {
                    run_elevated_maintenance(ElevatedAction::Cleanup).await
                }
            }
            MaintenanceCmd::Install => run_elevated_maintenance(ElevatedAction::Install).await,
            MaintenanceCmd::Uninstall => run_elevated_maintenance(ElevatedAction::Uninstall).await,
        }
    }

    fn watch_package_updates(&self) -> Option<PackageUpdateWatcher> {
        None
    }

    fn component_exes(&self) -> Vec<PathBuf> {
        let exe = std::env::current_exe().ok();
        let exe_dir = exe.as_deref().and_then(Path::parent);
        let mut out = Vec::new();
        let mut push_unique = |p: PathBuf| {
            if !out.contains(&p) {
                out.push(p);
            }
        };
        if let Some(dir) = exe_dir {
            push_unique(dir.join("routa-procsvc"));
            push_unique(dir.join("routa-mihomo"));
        }
        if let Ok((_, svc, core)) = locate_bundled_binaries_in(exe_dir, dev_manifest_dir()) {
            push_unique(svc);
            push_unique(core);
        }
        let install = Path::new(INSTALL_DIR);
        push_unique(install.join("routa-procsvc"));
        push_unique(install.join("routa-mihomo"));
        out
    }
}

fn start_service_blocking() -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        let script = format!(
            "do shell script \"launchctl kickstart -k system/{}\" with administrator privileges",
            routa_procsvc_proto::UNIX_SERVICE_ID
        );
        let out = Command::new("osascript")
            .args(["-e", &script])
            .output()
            .map_err(|e| e.to_string())?;
        if !out.status.success() {
            return Err(String::from_utf8_lossy(&out.stderr).trim().to_string());
        }
        Ok(())
    }
    #[cfg(not(target_os = "macos"))]
    {
        // 优先尝试非提权启动（由安装时部署的 Polkit 规则仅对 owner_uid 放行 start）；
        // 失败时再回退到 pkexec 提权路径。
        let direct = Command::new("systemctl")
            .args(["--no-ask-password", "start", "routa-procsvc.service"])
            .output();
        if matches!(direct, Ok(ref out) if out.status.success()) {
            return Ok(());
        }
        let out = Command::new("pkexec")
            .args(["systemctl", "start", "routa-procsvc.service"])
            .output()
            .map_err(|e| e.to_string())?;
        if !out.status.success() {
            return Err(String::from_utf8_lossy(&out.stderr).trim().to_string());
        }
        Ok(())
    }
}

// ---------------------------------------------------------------- 提权维护与二进制定位

#[cfg(debug_assertions)]
fn dev_manifest_dir() -> Option<&'static Path> {
    Some(Path::new(env!("CARGO_MANIFEST_DIR")))
}

#[cfg(not(debug_assertions))]
fn dev_manifest_dir() -> Option<&'static Path> {
    None
}

/// 定位随附的服务与内核二进制：
/// - Release 构建**仅**信任当前主程序同目录下的 `routa-procsvc` 与 `routa-mihomo`；
/// - Debug 构建（`#[cfg(debug_assertions)]`）允许回退到源码树 `src-tauri/binaries/*-<triple>` 与 `target/{debug,release}`。
fn locate_bundled_binaries_in(
    exe_dir: Option<&Path>,
    manifest: Option<&Path>,
) -> Result<(PathBuf, PathBuf, PathBuf), BackendError> {
    let missing_svc =
        || BackendError::params(ErrorCode::ServiceHelperMissing, [("helper", "routa-procsvc")]);

    let svc = exe_dir
        .map(|d| d.join("routa-procsvc"))
        .filter(|p| p.is_file())
        .or_else(|| {
            let m = manifest?;
            let suffixed = m
                .join("binaries")
                .join(format!("routa-procsvc-{}", env!("ROUTA_TARGET_TRIPLE")));
            if suffixed.is_file() {
                return Some(suffixed);
            }
            ["debug", "release"]
                .iter()
                .map(|profile| m.join("target").join(profile).join("routa-procsvc"))
                .filter_map(|p| Some((p.metadata().ok()?.modified().ok()?, p)))
                .max_by_key(|(modified, _)| *modified)
                .map(|(_, p)| p)
        })
        .ok_or_else(missing_svc)?;

    let core = exe_dir
        .map(|d| d.join("routa-mihomo"))
        .filter(|p| p.is_file())
        .or_else(|| {
            let bin_dir = manifest?.join("binaries");
            let suffixed = bin_dir.join(format!("routa-mihomo-{}", env!("ROUTA_TARGET_TRIPLE")));
            if suffixed.is_file() {
                Some(suffixed)
            } else {
                bin_dir.join("routa-mihomo").is_file().then(|| bin_dir.join("routa-mihomo"))
            }
        })
        .ok_or_else(|| BackendError::from(ErrorCode::BundledCoreMissing))?;

    let source_dir = core
        .parent()
        .ok_or_else(|| BackendError::from(ErrorCode::BundledCoreMissing))?
        .to_path_buf();
    Ok((source_dir, svc, core))
}

fn locate_bundled_binaries() -> Result<(PathBuf, PathBuf, PathBuf), BackendError> {
    let exe = std::env::current_exe().ok();
    locate_bundled_binaries_in(exe.as_deref().and_then(Path::parent), dev_manifest_dir())
}

/// 定位可用于非特权父死子随看门狗的 `routa-procsvc` 二进制（优先随附 sidecar，回退已安装路径）。
pub(crate) fn locate_procsvc_binary() -> Option<PathBuf> {
    if let Ok((_, svc, _)) = locate_bundled_binaries() {
        return Some(svc);
    }
    let exe = std::env::current_exe().ok();
    if let Some(p) = exe.as_deref().and_then(Path::parent).map(|d| d.join("routa-procsvc")) {
        if p.is_file() {
            return Some(p);
        }
    }
    if let Some(m) = dev_manifest_dir() {
        let suffixed = m
            .join("binaries")
            .join(format!("routa-procsvc-{}", env!("ROUTA_TARGET_TRIPLE")));
        if suffixed.is_file() {
            return Some(suffixed);
        }
        for profile in ["debug", "release"] {
            let p = m.join("target").join(profile).join("routa-procsvc");
            if p.is_file() {
                return Some(p);
            }
        }
    }
    let installed = Path::new(INSTALL_DIR).join("routa-procsvc");
    installed.is_file().then_some(installed)
}

#[cfg(target_os = "macos")]
fn shell_quote(s: &str) -> String {
    format!("'{}'", s.replace('\'', "'\\''"))
}

#[derive(Clone, Copy)]
enum ElevatedAction {
    Install,
    Uninstall,
    #[cfg(not(target_os = "macos"))]
    Cleanup,
}

async fn run_elevated_maintenance(action: ElevatedAction) -> Result<(), BackendError> {
    let (source_dir, bundled_svc) = match action {
        ElevatedAction::Install => {
            let (dir, svc, _) = locate_bundled_binaries()?;
            (Some(dir), svc)
        }
        ElevatedAction::Uninstall => {
            let installed = Path::new(INSTALL_DIR).join("routa-procsvc");
            if installed.is_file() {
                (None, installed)
            } else {
                let (_, svc, _) = locate_bundled_binaries()?;
                (None, svc)
            }
        }
        #[cfg(not(target_os = "macos"))]
        ElevatedAction::Cleanup => {
            let installed = Path::new(INSTALL_DIR).join("routa-procsvc");
            if installed.is_file() {
                (None, installed)
            } else {
                let (_, svc, _) = locate_bundled_binaries()?;
                (None, svc)
            }
        }
    };

    let err_path = std::env::temp_dir().join(format!(
        "routa-procsvc-err-{}-{}.txt",
        std::process::id(),
        uuid::Uuid::new_v4()
    ));
    let _ = std::fs::remove_file(&err_path);

    let uid = current_uid().to_string();
    let lang = crate::i18n::current_lang().as_tag().to_string();
    let err_path_clone = err_path.clone();

    let output = tauri::async_runtime::spawn_blocking(move || {
        let mut args: Vec<String> = Vec::new();
        match action {
            ElevatedAction::Install => {
                args.push("--install".into());
                args.push("--owner-uid".into());
                args.push(uid);
                args.push("--source".into());
                args.push(source_dir.unwrap().to_string_lossy().into_owned());
            }
            ElevatedAction::Uninstall => {
                args.push("--uninstall".into());
            }
            #[cfg(not(target_os = "macos"))]
            ElevatedAction::Cleanup => {
                args.push("--cleanup".into());
            }
        }
        args.push("--error-file".into());
        args.push(err_path_clone.to_string_lossy().into_owned());
        args.push("--lang".into());
        args.push(lang);

        #[cfg(target_os = "macos")]
        {
            let mut full = vec![shell_quote(&bundled_svc.to_string_lossy())];
            full.extend(args.iter().map(|a| shell_quote(a)));
            let cmd_str = full.join(" ");
            let escaped = cmd_str.replace('\\', "\\\\").replace('"', "\\\"");
            let script = format!("do shell script \"{escaped}\" with administrator privileges");
            Command::new("osascript").args(["-e", &script]).output()
        }
        #[cfg(not(target_os = "macos"))]
        {
            let mut cmd = Command::new("pkexec");
            cmd.arg(&bundled_svc);
            cmd.args(&args);
            cmd.output()
        }
    })
    .await
    .map_err(|e| BackendError::detail(ErrorCode::ServiceElevateFailed, e.to_string()))?
    .map_err(|e| BackendError::detail(ErrorCode::ServiceElevateFailed, e.to_string()))?;

    let err_file_text = std::fs::read_to_string(&err_path).ok();
    let _ = std::fs::remove_file(&err_path);

    if output.status.success() {
        return Ok(());
    }

    let code = output.status.code().unwrap_or(3);
    let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();

    #[cfg(target_os = "macos")]
    if stderr.contains("-128") || stderr.to_lowercase().contains("user canceled") {
        return Err(ErrorCode::UserCancelled.into());
    }
    #[cfg(not(target_os = "macos"))]
    if code == 126 {
        return Err(ErrorCode::UserCancelled.into());
    }

    let detail = err_file_text
        .filter(|s| !s.trim().is_empty())
        .or_else(|| (!stderr.is_empty()).then_some(stderr))
        .unwrap_or_else(|| format!("exit code {code}"));

    Err(match code {
        1 => BackendError::detail(ErrorCode::ServiceCommandBadArgs, detail),
        2 => BackendError::detail(ErrorCode::ServiceCommandAdminRequired, detail),
        _ => BackendError::detail(ErrorCode::ServiceCommandFailed, detail),
    })
}

// ---------------------------------------------------------------- Unix Socket 会话

struct UnixConn(UnixStream);

impl UnixConn {
    async fn exchange(&mut self, req: &Request) -> Result<Response, String> {
        let io_err = |e: io::Error| format!("socket I/O failed: {e}");
        self.0.write_all(&encode(req)?).await.map_err(io_err)?;
        self.0.flush().await.map_err(io_err)?;
        let mut header = [0u8; 4];
        self.0.read_exact(&mut header).await.map_err(io_err)?;
        let mut body = vec![0u8; decode_len(header)?];
        self.0.read_exact(&mut body).await.map_err(io_err)?;
        decode(&body)
    }

    async fn call(&mut self, req: Request) -> Result<Response, String> {
        let budget = match &req {
            Request::Core(CoreRequest::Delay { timeout_ms, .. }) => {
                Duration::from_millis(u64::from((*timeout_ms).min(30_000))) + CALL_TIMEOUT
            }
            Request::Core(CoreRequest::Start { .. }) => Duration::from_secs(15),
            _ => CALL_TIMEOUT,
        };
        timeout(budget, self.exchange(&req))
            .await
            .unwrap_or_else(|_| Err("routing service response timed out".into()))
    }
}

struct Call {
    request: Request,
    instance: Option<u64>,
    reply: oneshot::Sender<Result<Response, String>>,
}

struct SharedUnix {
    requests: mpsc::Sender<Call>,
    management: mpsc::Sender<Call>,
}

impl SharedUnix {
    async fn request(&self, request: Request, instance: Option<u64>) -> Result<Response, String> {
        let (reply, receive) = oneshot::channel();
        let queue = if instance.is_none() || matches!(request, Request::Core(CoreRequest::Stop)) {
            &self.management
        } else {
            &self.requests
        };
        queue
            .send(Call {
                request,
                instance,
                reply,
            })
            .await
            .map_err(|_| "routing service session closed")?;
        receive
            .await
            .map_err(|_| "routing service session closed".to_owned())?
    }

    async fn call(&self, request: Request) -> Result<Response, String> {
        self.request(request, None).await
    }
}

#[async_trait]
impl CoreChannel for SharedUnix {
    async fn core(&self, instance: u64, op: CoreRequest) -> Result<Response, String> {
        self.request(Request::Core(op), Some(instance)).await
    }

    async fn listening_owners(
        &self,
        ports: &[u16],
    ) -> Result<std::collections::HashMap<u16, u32>, String> {
        let mut merged = std::collections::HashMap::new();
        for chunk in ports.chunks(routa_procsvc_proto::MAX_LISTENING_OWNER_PORTS) {
            match self
                .call(Request::ListeningOwners {
                    ports: chunk.to_vec(),
                })
                .await?
            {
                Response::ListeningOwners(map) => merged.extend(map),
                Response::Error(msg) => return Err(msg),
                other => return Err(format!("unexpected ListeningOwners response: {other:?}")),
            }
        }
        Ok(merged)
    }
}

struct UnixSession(Arc<SharedUnix>, tokio::task::JoinHandle<()>);

impl UnixSession {
    fn new(mut conn: UnixConn) -> Self {
        let (tx, mut rx) = mpsc::channel::<Call>(16);
        let (management, mut priority) = mpsc::channel::<Call>(8);
        let worker = tokio::spawn(async move {
            let mut current = None;
            loop {
                let call = tokio::select! { biased;
                    msg = priority.recv() => msg,
                    msg = rx.recv() => msg,
                };
                let Some(call) = call else { break };
                if call.reply.is_closed() {
                    continue;
                }
                let starting = matches!(call.request, Request::Core(CoreRequest::Start { .. }));
                if call.instance.is_some() && !starting && call.instance != current {
                    let _ = call.reply.send(Err("core instance was replaced".into()));
                    continue;
                }
                let leaving = matches!(call.request, Request::Goodbye);
                let result = conn.call(call.request).await;
                if result.is_err() {
                    let _ = call.reply.send(result);
                    break;
                }
                if starting
                    && matches!(result, Ok(Response::CoreState(ref state)) if state.pid.is_some())
                {
                    current = call.instance;
                }
                if leaving {
                    current = None;
                }
                let _ = call.reply.send(result);
            }
        });
        Self(
            Arc::new(SharedUnix {
                requests: tx,
                management,
            }),
            worker,
        )
    }
}

impl Drop for UnixSession {
    fn drop(&mut self) {
        self.1.abort();
    }
}

#[async_trait]
impl BackendSession for UnixSession {
    fn core_channel(&self) -> Option<Arc<dyn CoreChannel>> {
        Some(Arc::clone(&self.0) as Arc<dyn CoreChannel>)
    }

    async fn attach(&mut self, routa_pid: u32) -> Result<(), String> {
        match self.0.call(Request::Attach { routa_pid }).await? {
            Response::Ok => Ok(()),
            Response::Error(msg) => Err(msg),
            _ => Err("unexpected attach response".into()),
        }
    }

    async fn apply(
        &mut self,
        state: DesiredState,
        retry: bool,
    ) -> Result<BackendApplyResult, String> {
        let req = if retry {
            Request::RetryApply(state)
        } else {
            Request::Apply(state)
        };
        match self.0.call(req).await? {
            Response::Ok => Ok(BackendApplyResult::Ok),
            Response::Applied { errors } if errors.is_empty() => Ok(BackendApplyResult::Ok),
            Response::Applied { errors } => Ok(BackendApplyResult::Partial { errors }),
            Response::Error(msg) => Ok(BackendApplyResult::Rejected(msg)),
            _ => Ok(BackendApplyResult::ProtocolError(
                "unexpected apply response".into(),
            )),
        }
    }

    async fn get_status(&mut self) -> Result<SvcStatus, String> {
        match self.0.call(Request::GetStatus).await? {
            Response::Status(s) => Ok(s),
            Response::Error(msg) => Err(msg),
            _ => Err("unexpected status response".into()),
        }
    }

    async fn goodbye(&mut self) -> Result<bool, String> {
        match self.0.call(Request::Goodbye).await? {
            Response::Ok => Ok(true),
            Response::Error(msg) => Err(msg),
            _ => Ok(false),
        }
    }

    async fn cleanup_filters(&mut self) -> Result<Result<(), String>, String> {
        match self.0.call(Request::CleanupFilters).await? {
            Response::Ok => Ok(Ok(())),
            Response::Applied { errors } => Ok(Err(errors.join("; "))),
            Response::Error(msg) => Ok(Err(msg)),
            _ => Err("unexpected cleanup response".into()),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn unix_backend_capabilities() {
        assert_eq!(
            UnixBackend.capabilities(),
            PlatformCapabilities {
                requires_helper_for_tun: true,
                supports_maintenance: true,
                supports_guard: linux_guard_supported(),
                auto_start_service: cfg!(target_os = "linux"),
            }
        );
    }

    #[test]
    fn owner_meta_requires_matching_uid_protocol_and_both_binary_digests() {
        let digests = ("svc-hash-1".to_string(), "core-hash-1".to_string());
        let ok = OwnerMeta {
            owner_uid: 1000,
            proto_version: PROTO_VERSION,
            service_sha256: "svc-hash-1".into(),
            core_sha256: "core-hash-1".into(),
        };
        assert_eq!(check_owner_meta(&ok, 1000, Some(&digests)), Ok(()));
        assert_eq!(
            check_owner_meta(&ok, 1001, Some(&digests)),
            Err(ComponentState::OwnedByOtherUser)
        );

        let stale_core = OwnerMeta {
            core_sha256: "core-hash-old".into(),
            ..ok
        };
        assert_eq!(
            check_owner_meta(&stale_core, 1000, Some(&digests)),
            Err(ComponentState::NeedsUpdate)
        );

        let legacy_no_hash = OwnerMeta {
            owner_uid: 1000,
            proto_version: PROTO_VERSION,
            service_sha256: String::new(),
            core_sha256: String::new(),
        };
        assert_eq!(
            check_owner_meta(&legacy_no_hash, 1000, Some(&digests)),
            Err(ComponentState::NeedsUpdate)
        );
    }

    #[test]
    fn verify_server_uid_rejects_non_root_impostors() {
        assert_eq!(verify_server_uid(Some(0), 0), Ok(()));
        assert!(matches!(
            verify_server_uid(Some(1000), 0),
            Err(ComponentState::Error { message }) if message.code == ErrorCode::ServiceIdentityVerifyFailed
        ));
        assert!(matches!(
            verify_server_uid(None, 0),
            Err(ComponentState::Error { message }) if message.code == ErrorCode::ServiceIdentityVerifyFailed
        ));
    }

    #[test]
    fn locate_bundled_binaries_falls_back_to_manifest_only_when_provided() {
        let dir = tempfile::tempdir().unwrap();
        let exe_dir = dir.path().join("exe");
        let manifest = dir.path().join("manifest");
        std::fs::create_dir_all(&exe_dir).unwrap();
        std::fs::create_dir_all(manifest.join("binaries")).unwrap();

        // Release (manifest = None) refuses missing exe_dir binaries even if manifest has them.
        let svc_tri = manifest
            .join("binaries")
            .join(format!("routa-procsvc-{}", env!("ROUTA_TARGET_TRIPLE")));
        let core_tri = manifest
            .join("binaries")
            .join(format!("routa-mihomo-{}", env!("ROUTA_TARGET_TRIPLE")));
        std::fs::write(&svc_tri, b"svc").unwrap();
        std::fs::write(&core_tri, b"core").unwrap();
        assert!(locate_bundled_binaries_in(Some(&exe_dir), None).is_err());

        // Debug (manifest = Some) resolves target-suffixed sidecars in manifest/binaries.
        let (src, svc, core) = locate_bundled_binaries_in(Some(&exe_dir), Some(&manifest)).unwrap();
        assert_eq!(src, manifest.join("binaries"));
        assert_eq!(svc, svc_tri);
        assert_eq!(core, core_tri);
    }
}

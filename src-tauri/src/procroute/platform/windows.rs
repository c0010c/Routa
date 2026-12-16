//! Windows 进程分流平台后端：与 RoutaProcSvc 的命名管道单会话通信、SCM 服务查询/拉起、
//! 提权维护命令、以及 MSIX 商店应用更新监听。

use std::io;
use std::sync::Arc;
use crate::core::managed::CoreChannel;
use std::os::windows::io::AsRawHandle;
use std::path::PathBuf;
use std::time::Duration;

use async_trait::async_trait;
use routa_procsvc_proto::{
    decode, decode_len, encode, CoreRequest, DesiredState, Request, Response, SvcStatus, PIPE_NAME,
    PROTO_VERSION, SERVICE_NAME,
};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::windows::named_pipe::{ClientOptions, NamedPipeClient};
use tokio::sync::{mpsc, oneshot};
use tokio::time::timeout;
use windows_sys::Win32::Foundation::{
    ERROR_ACCESS_DENIED, ERROR_FILE_NOT_FOUND, ERROR_PIPE_BUSY, ERROR_SERVICE_ALREADY_RUNNING,
    ERROR_SERVICE_DOES_NOT_EXIST,
};
use windows_sys::Win32::System::Pipes::GetNamedPipeServerProcessId;
use windows_sys::Win32::System::Services::{
    CloseServiceHandle, OpenSCManagerW, OpenServiceW, QueryServiceStatusEx, StartServiceW,
    SC_HANDLE, SC_MANAGER_CONNECT, SC_STATUS_PROCESS_INFO, SERVICE_QUERY_STATUS, SERVICE_RUNNING,
    SERVICE_START, SERVICE_STATUS_PROCESS,
};

use crate::error::{BackendError, ErrorCode};
use crate::procroute::backend::{
    component_error, BackendApplyResult, BackendSession, ComponentState, MaintenanceCmd,
    PackageUpdateWatcher, PlatformBackend, PlatformCapabilities, SettleOutcome,
};
use crate::procroute::elevate::{self, ElevatedCmd};
use crate::procroute::store;

/// 单次请求（写请求 + 读回复）的上限；超时视为连接出错。
const CALL_TIMEOUT: Duration = Duration::from_secs(5);
/// 瞬时连接错误（管道忙等）的重试：最多 4 次 × 500 ms，总计约 2 s。
const SETTLE_RETRY_DELAY: Duration = Duration::from_millis(500);
const SETTLE_MAX_RETRIES: u32 = 4;

pub struct WindowsBackend;

#[async_trait]
impl PlatformBackend for WindowsBackend {
    fn capabilities(&self) -> PlatformCapabilities {
        PlatformCapabilities {
            requires_helper_for_tun: true,
            supports_maintenance: true,
            supports_guard: true,
            auto_start_service: true,
        }
    }

    async fn connect(&self) -> Result<Box<dyn BackendSession>, ComponentState> {
        let conn = handshake(Box::new(open_pipe()?)).await?;
        Ok(Box::new(PipeSession::new(conn)))
    }

    async fn start_service(&self) -> Result<(), String> {
        start_service()
    }

    async fn settle_graceful(&self, pid: u32) -> SettleOutcome {
        settle_graceful(pid).await
    }

    async fn run_maintenance(&self, cmd: MaintenanceCmd) -> Result<(), BackendError> {
        let elevated = match cmd {
            MaintenanceCmd::Install => ElevatedCmd::Install,
            MaintenanceCmd::Uninstall => ElevatedCmd::Uninstall,
            MaintenanceCmd::Cleanup => ElevatedCmd::Cleanup,
        };
        elevate::run_elevated(elevated).await
    }

    fn watch_package_updates(&self) -> Option<PackageUpdateWatcher> {
        Some(watch_store())
    }

    fn component_exes(&self) -> Vec<PathBuf> {
        elevate::component_exes()
    }
}

// ---------------------------------------------------------------- 命名管道会话

/// 与服务的一条原始协议会话。`Err` 只表示连接本身出了问题（读写失败、超时、帧不合法）。
#[async_trait]
trait SvcConn: Send {
    async fn call(&mut self, req: Request) -> Result<Response, String>;
}

struct PipeConn(NamedPipeClient);

impl PipeConn {
    async fn exchange(&mut self, req: &Request) -> Result<Response, String> {
        let io_err = |e: io::Error| format!("pipe I/O failed: {e}");
        self.0.write_all(&encode(req)?).await.map_err(io_err)?;
        let mut header = [0u8; 4];
        self.0.read_exact(&mut header).await.map_err(io_err)?;
        let mut body = vec![0u8; decode_len(header)?];
        self.0.read_exact(&mut body).await.map_err(io_err)?;
        decode(&body)
    }
}

#[async_trait]
impl SvcConn for PipeConn {
    async fn call(&mut self, req: Request) -> Result<Response, String> {
        let budget = match &req {
            Request::Core(routa_procsvc_proto::CoreRequest::Delay { timeout_ms, .. }) =>
                Duration::from_millis(u64::from((*timeout_ms).min(30_000))) + CALL_TIMEOUT,
            Request::Core(routa_procsvc_proto::CoreRequest::Start { .. }) => Duration::from_secs(15),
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

struct SharedPipe {
    requests: mpsc::Sender<Call>,
    management: mpsc::Sender<Call>,
}
impl SharedPipe {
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
        receive.await.map_err(|_| "routing service session closed".to_owned())?
    }
    async fn call(&self, request: Request) -> Result<Response, String> {
        self.request(request, None).await
    }
}
#[async_trait]
impl CoreChannel for SharedPipe {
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

struct PipeSession(Arc<SharedPipe>, tokio::task::JoinHandle<()>);
impl PipeSession {
    fn new(mut conn: Box<dyn SvcConn>) -> Self {
        let (tx, mut rx) = mpsc::channel::<Call>(16);
        let (management, mut priority) = mpsc::channel::<Call>(8);
        let worker = tokio::spawn(async move {
            let mut current = None;
            loop {
                let call = tokio::select! { biased;
                    msg=priority.recv()=>msg,
                    msg=rx.recv()=>msg,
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
                // 即使调用方中途取消，也已读完对应回复，下一请求从完整帧开始。
                let _ = call.reply.send(result);
            }
        });
        Self(
            Arc::new(SharedPipe {
                requests: tx,
                management,
            }),
            worker,
        )
    }
}
impl Drop for PipeSession {
    fn drop(&mut self) {
        self.1.abort();
    }
}

#[async_trait]
impl BackendSession for PipeSession {
    fn core_channel(&self) -> Option<Arc<dyn CoreChannel>> {
        Some(self.0.clone())
    }
    async fn attach(&mut self, routa_pid: u32) -> Result<(), String> {
        match self.0.call(Request::Attach { routa_pid }).await {
            Ok(Response::Ok) => Ok(()),
            other => Err(format!("{other:?}")),
        }
    }

    async fn apply(&mut self, state: DesiredState, retry: bool) -> Result<BackendApplyResult, String> {
        let req = if retry { Request::RetryApply(state) } else { Request::Apply(state) };
        match self.0.call(req).await? {
            Response::Ok => Ok(BackendApplyResult::Ok),
            Response::Applied { errors } => Ok(BackendApplyResult::Partial { errors }),
            Response::Error(e) => Ok(BackendApplyResult::Rejected(e)),
            other => Ok(BackendApplyResult::ProtocolError(format!(
                "unexpected Apply response: {other:?}"
            ))),
        }
    }

    async fn get_status(&mut self) -> Result<SvcStatus, String> {
        match self.0.call(Request::GetStatus).await? {
            Response::Status(s) => Ok(s),
            other => Err(format!("unexpected GetStatus response: {other:?}")),
        }
    }

    async fn goodbye(&mut self) -> Result<bool, String> {
        match self.0.call(Request::Goodbye).await? {
            Response::Ok => Ok(true),
            _ => Ok(false),
        }
    }

    async fn cleanup_filters(&mut self) -> Result<Result<(), String>, String> {
        match self.0.call(Request::CleanupFilters).await? {
            Response::Ok => Ok(Ok(())),
            Response::Applied { errors } => Ok(Err(errors.join("; "))),
            Response::Error(e) => Ok(Err(e)),
            other => Ok(Err(format!("unexpected CleanupFilters response: {other:?}"))),
        }
    }
}

/// 打开 [`PIPE_NAME`]、校验管道服务端确实是 RoutaProcSvc 服务进程，再握手。
async fn connect_raw() -> Result<Box<dyn SvcConn>, ComponentState> {
    handshake(Box::new(open_pipe()?)).await
}

/// 发送 Hello；服务拒绝（版本不一致）时为 `NeedsUpdate`。
async fn handshake(mut conn: Box<dyn SvcConn>) -> Result<Box<dyn SvcConn>, ComponentState> {
    match conn.call(Request::Hello { version: PROTO_VERSION }).await {
        Ok(Response::Hello { accepted: true, .. }) => Ok(conn),
        Ok(Response::Hello { accepted: false, .. }) => Err(ComponentState::NeedsUpdate),
        Ok(other) => Err(component_error(BackendError::detail(
            ErrorCode::ServiceProtocolError,
            format!("unexpected Hello response: {other:?}"),
        ))),
        Err(e) => Err(component_error(BackendError::detail(
            ErrorCode::ServiceConnectFailed,
            e,
        ))),
    }
}

/// Isolated fixture has its own pipe and does not register a machine-wide service.
#[cfg(test)]
pub(crate) async fn fixture_session(name: &str) -> Box<dyn BackendSession> {
    assert!(name.starts_with(r"\\.\pipe\RoutaProcSvc-test-"));
    let client = ClientOptions::new().open(name).unwrap();
    let raw = handshake(Box::new(PipeConn(client))).await.unwrap();
    let mut session = PipeSession::new(raw);
    session.attach(std::process::id()).await.unwrap();
    Box::new(session)
}

fn open_pipe() -> Result<PipeConn, ComponentState> {
    match ClientOptions::new().open(PIPE_NAME) {
        Ok(pipe) => {
            verify_server(&pipe)?;
            Ok(PipeConn(pipe))
        }
        Err(e) => Err(match e.raw_os_error().map(|c| c as u32) {
            Some(ERROR_FILE_NOT_FOUND) => match query_service() {
                Ok(None) => ComponentState::NotInstalled,
                Ok(Some(s)) if s.dwCurrentState == SERVICE_RUNNING => {
                    component_error(ErrorCode::ServiceNotResponding)
                }
                Ok(Some(_)) => ComponentState::Stopped,
                Err(e) => component_error(BackendError::detail(ErrorCode::ServiceConnectFailed, e)),
            },
            Some(ERROR_ACCESS_DENIED) => ComponentState::OwnedByOtherUser,
            Some(ERROR_PIPE_BUSY) => component_error(ErrorCode::ServiceBusy),
            _ => component_error(BackendError::detail(
                ErrorCode::ServiceConnectFailed,
                e.to_string(),
            )),
        }),
    }
}

/// 防抢注：管道的服务端进程必须是 RoutaProcSvc 服务此刻的进程。
fn verify_server(pipe: &NamedPipeClient) -> Result<(), ComponentState> {
    let mut server_pid = 0u32;
    // SAFETY: 句柄在 pipe 存活期间有效；server_pid 是可写的局部变量。
    let ok = unsafe { GetNamedPipeServerProcessId(pipe.as_raw_handle(), &mut server_pid) };
    let service_pid = query_service().ok().flatten().map(|s| s.dwProcessId);
    if ok == 0 || server_pid == 0 || service_pid != Some(server_pid) {
        return Err(component_error(ErrorCode::ServiceIdentityVerifyFailed));
    }
    Ok(())
}

// ---------------------------------------------------------------- 安装前结算

/// 连接失败时的组件状态 → 结果：只有 `Error`（服务可能在运行但没连上）算失败。
fn settle_outcome_for(state: ComponentState) -> SettleOutcome {
    match state {
        ComponentState::NotInstalled
        | ComponentState::Stopped
        | ComponentState::NeedsUpdate
        | ComponentState::OwnedByOtherUser => SettleOutcome::NoService,
        ComponentState::Running => SettleOutcome::Failed("failed to connect to routing service".into()),
        ComponentState::Error { message } => SettleOutcome::Failed(message.to_string()),
    }
}

/// 只有 `Error`（服务可能在运行但暂时没连上）值得重试；没有服务的状态立即返回。
fn should_retry_connect(state: &ComponentState, attempt: u32) -> bool {
    matches!(state, ComponentState::Error { .. }) && attempt < SETTLE_MAX_RETRIES
}

/// 安装器启动前调用：让服务把本次 Routa 视为“正常退出”（Attach + Goodbye + 断开），
/// 从而按各规则的 on_fault 回落，即使上次 Routa 是崩溃退出。
async fn settle_graceful(pid: u32) -> SettleOutcome {
    let mut attempt = 0;
    let outcome = loop {
        match connect_raw().await {
            Ok(conn) => break settle_on(conn, pid).await,
            Err(state) => {
                if should_retry_connect(&state, attempt) {
                    attempt += 1;
                    tokio::time::sleep(SETTLE_RETRY_DELAY).await;
                    continue;
                }
                break settle_outcome_for(state);
            }
        }
    };
    if let SettleOutcome::Failed(e) = &outcome {
        eprintln!("procroute: failed to notify service before install: {e}");
    }
    outcome
}

async fn settle_on(mut conn: Box<dyn SvcConn>, pid: u32) -> SettleOutcome {
    match conn.call(Request::Attach { routa_pid: pid }).await {
        Ok(Response::Ok) => {}
        other => return SettleOutcome::Failed(format!("Attach failed: {other:?}")),
    }
    match conn.call(Request::Goodbye).await {
        Ok(Response::Ok) => SettleOutcome::Settled,
        other => SettleOutcome::Failed(format!("Goodbye failed: {other:?}")),
    }
}

// ---------------------------------------------------------------- Windows SCM

/// 服务控制管理器的句柄，离开作用域时关闭。
struct ScHandle(SC_HANDLE);

impl Drop for ScHandle {
    fn drop(&mut self) {
        // SAFETY: self.0 由 OpenSCManagerW / OpenServiceW 返回且非空。
        unsafe { CloseServiceHandle(self.0) };
    }
}

/// 以 `access` 打开 RoutaProcSvc；服务不存在时为 `Ok(None)`。
fn open_service(access: u32) -> Result<Option<ScHandle>, String> {
    let name: Vec<u16> = SERVICE_NAME.encode_utf16().chain(Some(0)).collect();
    // SAFETY: name 以 NUL 结尾；返回的句柄交给 ScHandle 关闭。
    unsafe {
        let scm = OpenSCManagerW(std::ptr::null(), std::ptr::null(), SC_MANAGER_CONNECT);
        if scm.is_null() {
            return Err(format!("failed to open SCM: {}", io::Error::last_os_error()));
        }
        let scm = ScHandle(scm);
        let svc = OpenServiceW(scm.0, name.as_ptr(), access);
        if svc.is_null() {
            let e = io::Error::last_os_error();
            if e.raw_os_error() == Some(ERROR_SERVICE_DOES_NOT_EXIST as i32) {
                return Ok(None);
            }
            return Err(format!("failed to query routing service: {e}"));
        }
        Ok(Some(ScHandle(svc)))
    }
}

/// 服务的状态和进程 id；服务不存在时为 `Ok(None)`。
fn query_service() -> Result<Option<SERVICE_STATUS_PROCESS>, String> {
    let Some(svc) = open_service(SERVICE_QUERY_STATUS)? else {
        return Ok(None);
    };
    // SAFETY: status 是可写的局部变量，大小如实传入。
    unsafe {
        let mut status: SERVICE_STATUS_PROCESS = std::mem::zeroed();
        let mut needed = 0u32;
        let ok = QueryServiceStatusEx(
            svc.0,
            SC_STATUS_PROCESS_INFO,
            &mut status as *mut _ as *mut u8,
            std::mem::size_of::<SERVICE_STATUS_PROCESS>() as u32,
            &mut needed,
        );
        if ok == 0 {
            return Err(format!("failed to query routing service status: {}", io::Error::last_os_error()));
        }
        Ok(Some(status))
    }
}

/// 启动已停止的服务（安装时授予了组件所有者 SERVICE_START）。
fn start_service() -> Result<(), String> {
    let Some(svc) = open_service(SERVICE_START)? else {
        return Err("routing service does not exist".into());
    };
    // SAFETY: 句柄有效；不传服务参数。
    let ok = unsafe { StartServiceW(svc.0, 0, std::ptr::null()) };
    let e = io::Error::last_os_error();
    if ok == 0 && e.raw_os_error() != Some(ERROR_SERVICE_ALREADY_RUNNING as i32) {
        return Err(format!("failed to start routing service: {e}"));
    }
    Ok(())
}

// ---------------------------------------------------------------- MSIX 商店更新监听

/// 商店应用装好 / 更新完的包（包全名，安装目录）。订阅放在专用线程上（WinRT 对象不是 `Send`），
/// 返回的句柄被丢弃时线程醒来并注销订阅。订阅失败只记日志，通道随之关闭。
fn watch_store() -> PackageUpdateWatcher {
    let (tx, rx) = mpsc::unbounded_channel();
    let (stop, stopped) = std::sync::mpsc::channel::<()>();
    let spawned = std::thread::Builder::new().name("procroute-store".into()).spawn(move || {
        match store::watch(move |name, root| {
            let _ = tx.send((name, root));
        }) {
            Ok(_guard) => {
                let _ = stopped.recv();
            }
            Err(e) => eprintln!("procroute: watching store app updates failed: {e}"),
        }
    });
    if let Err(e) = spawned {
        eprintln!("procroute: starting store watcher failed: {e}");
    }
    PackageUpdateWatcher::new(rx, stop)
}

#[cfg(test)]
mod tests {
    use std::sync::{Arc, Mutex};

    use super::*;

    #[tokio::test]
    async fn old_core_handle_cannot_stop_replacement() {
        let state = |pid| {
            Ok(Response::CoreState(routa_procsvc_proto::CoreState {
                pid,
                last_exit: None,
            }))
        };
        let (raw, sent) = FakeConn::new(vec![
            state(Some(42)),
            state(None),
            state(Some(43)),
            state(Some(43)),
        ]);
        let session = PipeSession::new(Box::new(raw));
        let pipe = session.core_channel().unwrap();
        let start = || CoreRequest::Start {
            controller_port: 9090,
        };
        pipe.core(1, start()).await.unwrap();
        pipe.core(1, CoreRequest::Stop).await.unwrap();
        pipe.core(2, start()).await.unwrap();
        assert!(pipe.core(1, CoreRequest::Stop).await.is_err());
        assert!(
            matches!(pipe.core(2,CoreRequest::State).await,Ok(Response::CoreState(s)) if s.pid==Some(43))
        );
        assert_eq!(sent.lock().unwrap().len(), 4);
    }

    #[tokio::test]
    async fn cancelled_caller_does_not_discard_the_next_reply() {
        struct Waiting {
            entered: Option<oneshot::Sender<()>>,
            release: oneshot::Receiver<()>,
        }
        #[async_trait]
        impl SvcConn for Waiting {
            async fn call(&mut self, req: Request) -> Result<Response, String> {
                match req {
                    Request::GetStatus => {
                        self.entered.take().unwrap().send(()).unwrap();
                        (&mut self.release).await.unwrap();
                        Ok(Response::Error("cancelled caller".into()))
                    }
                    Request::Goodbye => Ok(Response::Ok),
                    _ => panic!("unexpected call"),
                }
            }
        }
        let (entered, ready) = oneshot::channel();
        let (release, wait) = oneshot::channel();
        let mut session = PipeSession::new(Box::new(Waiting {
            entered: Some(entered),
            release: wait,
        }));
        let endpoint = session.0.clone();
        let reader = tokio::spawn(async move { endpoint.call(Request::GetStatus).await });
        ready.await.unwrap();
        reader.abort();
        assert!(reader.await.unwrap_err().is_cancelled());
        release.send(()).unwrap();
        assert!(session.goodbye().await.unwrap());
    }

    struct FakeConn {
        sent: Arc<Mutex<Vec<Request>>>,
        replies: Vec<Result<Response, String>>,
        attach_error: Option<String>,
    }

    impl FakeConn {
        fn new(replies: Vec<Result<Response, String>>) -> (Self, Arc<Mutex<Vec<Request>>>) {
            let sent = Arc::new(Mutex::new(Vec::new()));
            (Self { sent: sent.clone(), replies, attach_error: None }, sent)
        }
    }

    #[async_trait]
    impl SvcConn for FakeConn {
        async fn call(&mut self, req: Request) -> Result<Response, String> {
            self.sent.lock().unwrap().push(req.clone());
            if matches!(req, Request::Attach { .. }) {
                return Ok(self
                    .attach_error
                    .as_ref()
                    .map(|e| Response::Error(e.clone()))
                    .unwrap_or(Response::Ok));
            }
            if self.replies.is_empty() {
                return Err("no more replies".into());
            }
            self.replies.remove(0)
        }
    }

    #[test]
    fn windows_backend_capabilities() {
        assert_eq!(
            WindowsBackend.capabilities(),
            PlatformCapabilities {
                requires_helper_for_tun: true,
                supports_maintenance: true,
                supports_guard: true,
                auto_start_service: true,
            }
        );
    }

    #[test]
    fn connect_retry_only_for_transient_errors_and_bounded() {
        let err = ComponentState::Error {
            message: ErrorCode::ServiceBusy.into(),
        };
        assert!(should_retry_connect(&err, 0));
        assert!(should_retry_connect(&err, SETTLE_MAX_RETRIES - 1));
        assert!(!should_retry_connect(&err, SETTLE_MAX_RETRIES));
        for s in [
            ComponentState::NotInstalled,
            ComponentState::Stopped,
            ComponentState::NeedsUpdate,
            ComponentState::OwnedByOtherUser,
        ] {
            assert!(!should_retry_connect(&s, 0));
        }
    }

    #[tokio::test]
    async fn settle_attaches_then_says_goodbye() {
        let (conn, sent) = FakeConn::new(vec![Ok(Response::Ok)]);
        assert_eq!(settle_on(Box::new(conn), 42).await, SettleOutcome::Settled);
        assert_eq!(*sent.lock().unwrap(), vec![Request::Attach { routa_pid: 42 }, Request::Goodbye]);
    }

    #[tokio::test]
    async fn settle_skips_goodbye_when_attach_fails() {
        let (mut conn, sent) = FakeConn::new(vec![]);
        conn.attach_error = Some("x".into());
        assert!(matches!(settle_on(Box::new(conn), 42).await, SettleOutcome::Failed(_)));
        assert_eq!(*sent.lock().unwrap(), vec![Request::Attach { routa_pid: 42 }]);
    }

    #[tokio::test]
    async fn settle_fails_when_goodbye_is_not_confirmed() {
        let (conn, _) = FakeConn::new(vec![Err("断开".into())]);
        assert!(matches!(settle_on(Box::new(conn), 42).await, SettleOutcome::Failed(_)));
    }

    #[test]
    fn absent_service_has_nothing_to_settle() {
        for s in [
            ComponentState::NotInstalled,
            ComponentState::Stopped,
            ComponentState::NeedsUpdate,
            ComponentState::OwnedByOtherUser,
        ] {
            assert_eq!(settle_outcome_for(s), SettleOutcome::NoService);
        }
        assert!(matches!(
            settle_outcome_for(component_error(ErrorCode::ServiceBusy)),
            SettleOutcome::Failed(_)
        ));
    }

    #[tokio::test]
    async fn handshake_rejects_mismatched_protocol_version() {
        let (conn, sent) = FakeConn::new(vec![Ok(Response::Hello {
            version: PROTO_VERSION + 1,
            accepted: false,
        })]);
        assert!(matches!(handshake(Box::new(conn)).await, Err(ComponentState::NeedsUpdate)));
        assert_eq!(*sent.lock().unwrap(), vec![Request::Hello { version: PROTO_VERSION }]);
    }
}

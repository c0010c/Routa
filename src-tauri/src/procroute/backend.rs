//! 进程分流平台后端抽象与对外状态类型。
//!
//! Windows 服务通过单个管道会话托管内核并同步应用守护规则。

use std::collections::HashMap;
use std::path::PathBuf;

use async_trait::async_trait;
use routa_procsvc_proto::{DesiredState, InterruptionReason, SvcStatus};
use serde::Serialize;
use tokio::sync::mpsc;

use crate::error::BackendError;
use crate::model::ProcessRuleId;

#[derive(Serialize, Clone, Debug, PartialEq, specta::Type)]
pub enum ComponentState {
    NotInstalled,
    Stopped,
    Running,
    /// 服务的协议版本与本程序不一致，需要重新安装组件；此时不下发任何状态。
    NeedsUpdate,
    /// 管道只放行注册组件的用户：组件归其他 Windows 用户所有。
    OwnedByOtherUser,
    Error { message: BackendError },
}

#[derive(Serialize, Clone, Debug, PartialEq, Eq, specta::Type)]
pub enum GuardState {
    /// 存在需要守护的规则且平台门卫已确认生效。
    Active,
    /// 存在需要守护的规则但平台门卫未就绪或出错。
    Degraded { reason: BackendError },
    /// 当前无需要守护的规则（无需门卫介入）。
    Inactive,
    /// 当前平台不支持原生防火墙门卫。
    Unsupported,
}

#[derive(Serialize, Clone, Debug, PartialEq, specta::Type)]
pub struct ProcRouteStatus {
    pub component: ComponentState,
    pub tun_ready: bool,
    pub guard_state: GuardState,
    /// 当前启用规则的服务确认结果；未确认时为 Pending / Failed / Unknown。
    pub actions: HashMap<ProcessRuleId, RuleView>,
    pub last_interruption: Option<InterruptionView>,
    pub conflicts: Vec<String>,
    /// 最近一次应用错误；由用户主动重试。
    pub apply_errors: Vec<BackendError>,
}

#[derive(Serialize, Clone, Debug, PartialEq, specta::Type)]
pub struct RuleView {
    /// "Proxy" | "Direct" | "Block" | "Pending" | "Failed" | "Unknown"
    pub action: String,
    /// 回落、执行失败或无法确认状态的原因。
    pub reason: Option<BackendError>,
    pub up_bps: u64,
    pub down_bps: u64,
}

#[derive(Serialize, Clone, Debug, PartialEq, specta::Type)]
pub struct InterruptionView {
    pub at_unix: i64,
    pub reason: InterruptionReason,
}

impl ProcRouteStatus {
    pub fn initial() -> Self {
        Self {
            component: ComponentState::Stopped,
            tun_ready: false,
            guard_state: GuardState::Inactive,
            actions: HashMap::new(),
            last_interruption: None,
            conflicts: Vec::new(),
            apply_errors: Vec::new(),
        }
    }
}

pub(crate) fn component_error(message: impl Into<BackendError>) -> ComponentState {
    ComponentState::Error {
        message: message.into(),
    }
}

/// [`ProcRouteManager::goodbye`](super::manager::ProcRouteManager::goodbye) 的结果。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum GoodbyeOutcome {
    /// 服务在已登记的会话上确认了 Goodbye。
    Delivered,
    /// 同步任务从未启动（例如启动阶段就退出）：没有会话可以道别。
    NotSpawned,
    /// 同步任务在，但没能确认送达（没连上、未登记、出错或超时）。
    Failed,
}

/// [`PlatformBackend::settle_graceful`] 的结果。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SettleOutcome {
    /// 服务确认了本次会话的 Attach 和 Goodbye：按各规则的 on_fault 回落。
    Settled,
    /// 没有可通知的服务（未安装、已停止、版本不一致、属于其他用户）：没有需要回落的东西。
    NoService,
    /// 服务可能在运行，但没能确认 Goodbye（连不上、Attach 或 Goodbye 失败）。
    Failed(String),
}

/// 平台能力声明（按 OS 编译期确定）。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct PlatformCapabilities {
    /// 开启 TUN 前是否强制要求平台助手服务已安装并运行。
    pub requires_helper_for_tun: bool,
    /// 是否支持安装/卸载等维护命令。
    pub supports_maintenance: bool,
    /// 是否支持系统级防泄漏防火墙门卫（Windows WFP = true；macOS / Linux 本期 = false）。
    pub supports_guard: bool,
    /// 后台重连检测到 Stopped 时是否允许免交互静默拉起服务（Windows SCM = true；Unix 需提权 = false）。
    pub auto_start_service: bool,
}

/// 一次性提权维护命令。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum MaintenanceCmd {
    Install,
    Uninstall,
    Cleanup,
}

/// 下发期望状态的业务结果；`Err` 仅表示传输层失败（断连、超时、帧错误）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum BackendApplyResult {
    Ok,
    Partial { errors: Vec<String> },
    Rejected(String),
    ProtocolError(String),
}

/// 平台应用包安装/更新事件监听句柄；丢弃时自动停止后台监听线程。
pub struct PackageUpdateWatcher {
    pub rx: mpsc::UnboundedReceiver<(String, String)>,
    _stop: std::sync::mpsc::Sender<()>,
}

impl PackageUpdateWatcher {
    pub fn new(
        rx: mpsc::UnboundedReceiver<(String, String)>,
        stop: std::sync::mpsc::Sender<()>,
    ) -> Self {
        Self { rx, _stop: stop }
    }
}

/// 与平台后端的一条独占会话。外层 `Err` 仅表示传输层异常（读写失败、超时、协议错乱）。
#[async_trait]
pub trait BackendSession: Send {
    fn core_channel(&self) -> Option<std::sync::Arc<dyn crate::core::managed::CoreChannel>> {
        None
    }

    /// 登记管理进程 PID；失败时返回原因。
    async fn attach(&mut self, routa_pid: u32) -> Result<(), String>;
    /// 下发期望状态（`retry = true` 表示用户主动重试）。
    async fn apply(&mut self, state: DesiredState, retry: bool) -> Result<BackendApplyResult, String>;
    /// 获取后端确认状态。
    async fn get_status(&mut self) -> Result<SvcStatus, String>;
    /// 通知后端正常退出；返回服务端是否确认。
    async fn goodbye(&mut self) -> Result<bool, String>;
    /// 通过在线会话清理残留阻断规则；外层 `Err` 为传输中断，内层 `Err` 为业务错误。
    async fn cleanup_filters(&mut self) -> Result<Result<(), String>, String>;
}

/// 按操作系统编译期切换的平台后端。
#[async_trait]
pub trait PlatformBackend: Send + Sync {
    fn capabilities(&self) -> PlatformCapabilities;

    /// 建立与平台后端的会话并完成握手；失败时返回此刻的组件状态。
    async fn connect(&self) -> Result<Box<dyn BackendSession>, ComponentState>;

    /// 尝试拉起已安装但处于 Stopped 状态的后台服务（在独立阻塞线程或非阻塞 SCM 调用中执行）。
    async fn start_service(&self) -> Result<(), String>;

    /// 升级安装器启动前的一次性结算（Attach + Goodbye），使后端按正常退出回落。
    async fn settle_graceful(&self, pid: u32) -> SettleOutcome;

    /// 以提权方式执行一次性维护命令（安装 / 卸载 / 清理）。
    async fn run_maintenance(&self, cmd: MaintenanceCmd) -> Result<(), BackendError>;

    /// 监听应用商店包安装/更新（Windows MSIX 专属；其他平台返回 `None`）。
    fn watch_package_updates(&self) -> Option<PackageUpdateWatcher>;

    /// 进程规则禁止指向的组件自身可执行文件路径。
    fn component_exes(&self) -> Vec<PathBuf>;
}

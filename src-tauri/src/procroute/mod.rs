//! 按进程分流：根据 Routa 的模型和运行状态，算出下发给平台后端的规则动作，并与后端保持同步。

use std::sync::Arc;

pub mod backend;
pub mod decide;
#[cfg(windows)]
pub mod elevate;
pub mod learn;
pub mod manager;
pub mod platform;
pub mod processes;
pub mod store;
pub mod tun;

pub use backend::{
    ComponentState, ForwardMode, GoodbyeOutcome, GuardState, InterruptionView, MaintenanceCmd,
    PlatformBackend, PlatformCapabilities, ProcRouteStatus, RuleView, SettleOutcome,
};
pub use decide::{decide, decide_with_mode};
pub use manager::{ProcRouteManager, ServiceOperation};

/// 使用当前平台的默认后端创建进程分流协调管家。
pub fn create_manager() -> Arc<ProcRouteManager> {
    Arc::new(ProcRouteManager::new(platform::default_backend()))
}

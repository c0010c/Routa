//! 非 Windows 平台初期占位后端（无右路内核转发、无后台助手服务）。
//!
//! 阶段 3 将按平台分别替换为 `macos.rs` / `linux.rs`。

use std::path::PathBuf;

use async_trait::async_trait;

use crate::error::{BackendError, ErrorCode};
use crate::procroute::backend::{
    BackendSession, ComponentState, MaintenanceCmd, PackageUpdateWatcher, PlatformBackend,
    PlatformCapabilities, SettleOutcome,
};

pub struct NoopBackend;

#[async_trait]
impl PlatformBackend for NoopBackend {
    fn capabilities(&self) -> PlatformCapabilities {
        PlatformCapabilities {
            requires_helper_for_tun: false,
            supports_maintenance: false,
            supports_guard: false,
            auto_start_service: false,
        }
    }

    async fn connect(&self) -> Result<Box<dyn BackendSession>, ComponentState> {
        Err(ComponentState::NotInstalled)
    }

    async fn start_service(&self) -> Result<(), String> {
        Err("routing service is not supported on this platform".into())
    }

    async fn settle_graceful(&self, _pid: u32) -> SettleOutcome {
        SettleOutcome::NoService
    }

    async fn run_maintenance(&self, _cmd: MaintenanceCmd) -> Result<(), BackendError> {
        Err(ErrorCode::ServiceUnsupportedOnPlatform.into())
    }

    fn watch_package_updates(&self) -> Option<PackageUpdateWatcher> {
        None
    }

    fn component_exes(&self) -> Vec<PathBuf> {
        Vec::new()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn noop_backend_reports_expected_capabilities_and_outcomes() {
        let b = NoopBackend;
        assert_eq!(
            b.capabilities(),
            PlatformCapabilities {
                requires_helper_for_tun: false,
                supports_maintenance: false,
                supports_guard: false,
                auto_start_service: false,
            }
        );
        assert!(matches!(b.connect().await, Err(ComponentState::NotInstalled)));
        assert_eq!(b.settle_graceful(42).await, SettleOutcome::NoService);
        assert!(b.run_maintenance(MaintenanceCmd::Install).await.is_err());
        assert!(b.watch_package_updates().is_none());
        assert!(b.component_exes().is_empty());
    }
}

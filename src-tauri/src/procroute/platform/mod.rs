//! 按操作系统编译期切换的进程分流平台后端。

use std::path::PathBuf;
use std::sync::Arc;

use super::backend::PlatformBackend;

#[cfg(windows)]
pub mod windows;
#[cfg(unix)]
pub mod unix;

pub mod noop;

/// 构造当前操作系统的默认平台后端。
pub fn default_backend() -> Arc<dyn PlatformBackend> {
    #[cfg(windows)]
    {
        Arc::new(windows::WindowsBackend)
    }
    #[cfg(unix)]
    {
        Arc::new(unix::UnixBackend)
    }
    #[cfg(not(any(windows, unix)))]
    {
        Arc::new(noop::NoopBackend)
    }
}

/// 进程规则禁止指向的组件自身可执行文件路径。
pub fn component_exes() -> Vec<PathBuf> {
    default_backend().component_exes()
}

/// 当前平台与运行环境是否支持系统级进程断流保护（Guard）。
pub fn supports_guard() -> bool {
    default_backend().capabilities().supports_guard
}

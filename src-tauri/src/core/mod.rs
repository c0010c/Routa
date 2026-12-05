//! mihomo process management, REST API client and listener port ownership.

pub mod api;
pub mod apply;
#[cfg(test)]
pub mod fake;
pub mod ports;
pub mod process;

pub mod managed;

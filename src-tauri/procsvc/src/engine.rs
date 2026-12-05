//! Windows 进程防护与连接重置。

/// WFP 防护：低权重永久阻断 + 动态会话里的高权重放行。
///
/// 实现必须按 [`crate::reconcile::exe_key`] 不区分大小写地对待 exe 路径（同一 exe 只有一份状态），
/// 且各操作幂等：重复 `ensure_block` / `permit`、对不存在的过滤器 `remove_block` / `revoke` 都返回 Ok。
pub trait Guard {
    /// 永久阻断过滤器（服务退出后仍在）。
    fn ensure_block(&mut self, exe: &str) -> Result<(), String>;
    fn remove_block(&mut self, exe: &str) -> Result<(), String>;
    /// 动态会话放行过滤器（服务退出即被系统删除）。
    /// 当前 RoutaTun 的接口标识；网卡消失时不能放行受保护应用。
    fn tun_luid(&self) -> Option<u64>;
    fn permit_tun(&mut self, exe: &str, luid: u64) -> Result<(), String>;
    fn revoke(&mut self, exe: &str) -> Result<(), String>;
    fn cleanup_all(&mut self) -> Result<(), String>;
    /// 当前持有永久阻断的 exe（按安装时的写法），供服务启动时核对残留。
    fn blocked_exes(&mut self) -> Result<Vec<String>, String>;
}

/// 断开某 exe 的 IPv4 TCP 连接，返回断开的条数。
/// 实现必须按 [`crate::reconcile::exe_key`] 不区分大小写地匹配 exe 路径。
/// `exe` 是进程名时，完整路径在 `path_rule_exes`（当前按路径的规则的 exe）里的进程不断开，
/// 见 [`crate::paths::reset_hits`]。
pub trait ConnKiller {
    fn reset_ipv4_tcp(&mut self, exe: &str, path_rule_exes: &[String]) -> Result<u32, String>;
}

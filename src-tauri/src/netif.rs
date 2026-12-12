//! Windows network adapter enumeration.

use std::net::{Ipv4Addr, Ipv6Addr};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};

use crate::error::{BackendError, ErrorCode};
use crate::model::InterfaceGuid;

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, specta::Type)]
pub struct NetInterface {
    /// Adapter GUID exactly as Windows reports it, e.g. `{XXXXXXXX-...}`.
    pub guid: InterfaceGuid,
    pub friendly_name: String,
    pub description: String,
    pub is_up: bool,
    pub ipv4: Vec<Ipv4Addr>,
    pub ipv6: Vec<Ipv6Addr>,
    /// Value for mihomo's `interface-name`: the friendly name verbatim,
    /// case preserved (spike S1: GUID and description do not work).
    pub mihomo_name: String,
}

impl NetInterface {
    /// 是否为 Routa 自身创建的虚拟 TUN 网卡（`RoutaTun` / `utun1989`）。
    pub fn is_own_tun(&self) -> bool {
        routa_procsvc_proto::is_routa_tun_device(&self.friendly_name)
            || routa_procsvc_proto::is_routa_tun_device(&self.mihomo_name)
    }

    /// `is_up`, not Routa's own TUN adapter, and at least one routable address:
    /// IPv4/IPv6 loopback and link-local (169.254.0.0/16, fe80::/10) addresses do not count.
    pub fn is_usable(&self) -> bool {
        !self.is_own_tun()
            && self.is_up
            && (self.ipv4.iter().copied().any(is_routable_v4)
                || self.ipv6.iter().copied().any(is_routable_v6))
    }
}

fn is_routable_v4(a: Ipv4Addr) -> bool {
    !a.is_loopback() && !a.is_link_local()
}

fn is_routable_v6(a: Ipv6Addr) -> bool {
    !a.is_loopback() && (a.segments()[0] & 0xffc0) != 0xfe80
}

pub trait InterfaceSource: Send + Sync {
    fn list(&self) -> Vec<NetInterface>;

    fn check_tun_routes(&self, _own_tun_active: bool) -> Result<(), BackendError> {
        Ok(())
    }

    /// Whether Windows itself sees internet access (the taskbar network
    /// icon's verdict); `None` when it cannot tell.
    fn internet_access(&self) -> Option<bool> {
        None
    }
}

/// In-memory source for tests.
#[derive(Default)]
pub struct FakeInterfaces {
    pub interfaces: Mutex<Vec<NetInterface>>,
    pub route_warning: Mutex<Option<BackendError>>,
}
impl FakeInterfaces {
    pub fn new(interfaces: Vec<NetInterface>) -> Self {
        Self { interfaces: Mutex::new(interfaces), ..Default::default() }
    }
}

impl InterfaceSource for FakeInterfaces {
    fn check_tun_routes(&self, _own_tun_active: bool) -> Result<(), BackendError> {
        self.route_warning.lock().unwrap().clone().map_or(Ok(()), Err)
    }

    fn list(&self) -> Vec<NetInterface> {
        self.interfaces.lock().unwrap().clone()
    }
}

/// Real adapters via the Win32 adapter list (`ipconfig` crate).
#[cfg(windows)]
pub struct WindowsInterfaces;

#[cfg(windows)]
impl InterfaceSource for WindowsInterfaces {
    fn check_tun_routes(&self, own_tun_active: bool) -> Result<(), BackendError> {
        match routa_procsvc_proto::netroute::default_route_conflicts(own_tun_active) {
            Ok(conflicts) if conflicts.is_empty() => Ok(()),
            Ok(conflicts) => Err(BackendError::params(
                ErrorCode::TunRouteConflict,
                [("adapters", conflicts.join(", "))],
            )),
            Err(detail) => Err(BackendError::detail(ErrorCode::TunRouteCheckFailed, detail)),
        }
    }

    fn internet_access(&self) -> Option<bool> {
        use windows::Networking::Connectivity::{NetworkConnectivityLevel, NetworkInformation};
        // No profile (every adapter down) also comes back as an error; that and
        // any real failure mean "cannot tell", so the caller's own rule decides.
        let profile = NetworkInformation::GetInternetConnectionProfile().ok()?;
        let level = profile.GetNetworkConnectivityLevel().ok()?;
        Some(level == NetworkConnectivityLevel::InternetAccess)
    }

    fn list(&self) -> Vec<NetInterface> {
        use ipconfig::{IfType, OperStatus};
        use std::net::IpAddr;

        let Ok(adapters) = ipconfig::get_adapters() else {
            return Vec::new();
        };
        adapters
            .iter()
            .filter(|a| match a.if_type() {
                IfType::SoftwareLoopback => false,
                IfType::Tunnel => a.friendly_name().eq_ignore_ascii_case("RoutaTun"),
                _ => true,
            })
            .map(|a| {
                let mut ipv4 = Vec::new();
                let mut ipv6 = Vec::new();
                for ip in a.ip_addresses() {
                    match ip {
                        IpAddr::V4(v) if is_routable_v4(*v) => ipv4.push(*v),
                        IpAddr::V6(v) if is_routable_v6(*v) => ipv6.push(*v),
                        _ => {}
                    }
                }
                NetInterface {
                    guid: InterfaceGuid(a.adapter_name().to_string()),
                    friendly_name: a.friendly_name().to_string(),
                    description: a.description().to_string(),
                    is_up: a.oper_status() == OperStatus::IfOperStatusUp,
                    ipv4,
                    ipv6,
                    mihomo_name: a.friendly_name().to_string(),
                }
            })
            .collect()
    }
}

#[cfg(any(unix, test))]
fn is_filtered_unix_interface(name: &str, is_macos: bool) -> bool {
    if name.is_empty() || name == "lo" {
        return true;
    }
    if is_macos {
        const MAC_PREFIXES: &[&str] = &[
            "lo", "gif", "stf", "awdl", "llw", "anpi", "ap", "bridge", "XHC", "vh",
        ];
        MAC_PREFIXES.iter().any(|p| name.starts_with(p))
    } else {
        const LINUX_PREFIXES: &[&str] = &[
            "docker", "br-", "veth", "virbr", "cni", "flannel", "kube-", "tun", "tap",
        ];
        LINUX_PREFIXES.iter().any(|p| name.starts_with(p))
    }
}

#[cfg(any(unix, test))]
fn aggregate_unix_interfaces(
    entries: Vec<(String, std::net::IpAddr, bool)>,
    is_macos: bool,
) -> Vec<NetInterface> {
    use std::collections::BTreeMap;
    use std::net::IpAddr;

    let mut grouped: BTreeMap<String, (Vec<Ipv4Addr>, Vec<Ipv6Addr>)> = BTreeMap::new();
    for (name, ip, is_loopback) in entries {
        if is_loopback || is_filtered_unix_interface(&name, is_macos) {
            continue;
        }
        let slot = grouped.entry(name).or_default();
        match ip {
            IpAddr::V4(v) if is_routable_v4(v) && !slot.0.contains(&v) => slot.0.push(v),
            IpAddr::V6(v) if is_routable_v6(v) && !slot.1.contains(&v) => slot.1.push(v),
            _ => {}
        }
    }
    grouped
        .into_iter()
        // Drop empty macOS utun* interfaces (system placeholders without routable IPs),
        // while keeping active VPN/Tailscale utun interfaces that hold routable addresses.
        .filter(|(name, (v4, v6))| {
            !(is_macos && name.starts_with("utun") && v4.is_empty() && v6.is_empty())
        })
        .map(|(name, (ipv4, ipv6))| {
            let is_up = !ipv4.is_empty() || !ipv6.is_empty();
            NetInterface {
                guid: InterfaceGuid(name.clone()),
                friendly_name: name.clone(),
                description: String::new(),
                is_up,
                ipv4,
                ipv6,
                mihomo_name: name,
            }
        })
        .collect()
}

#[cfg(any(unix, test))]
fn is_virtual_tunnel_iface(name: &str) -> bool {
    if routa_procsvc_proto::is_routa_tun_device(name) {
        return true;
    }
    let low = name.to_ascii_lowercase();
    low.starts_with("tun")
        || low.starts_with("tap")
        || low.starts_with("utun")
        || low.starts_with("wg")
        || low.starts_with("ppp")
        || low.starts_with("tailscale")
        || low.starts_with("zt")
        || low.starts_with("nebula")
        || low.starts_with("sing")
        || low.starts_with("mihomo")
        || low.starts_with("clash")
        || low.starts_with("meta")
}

#[cfg(any(unix, test))]
fn push_foreign_tunnel_conflict(out: &mut Vec<String>, iface: &str, own_tun_active: bool) {
    if is_virtual_tunnel_iface(iface)
        && !(own_tun_active && routa_procsvc_proto::is_routa_tun_device(iface))
        && !out.iter().any(|x| x == iface)
    {
        out.push(iface.to_string());
    }
}

#[cfg(any(target_os = "linux", test))]
fn linux_route_conflicts(
    ipv4_proc: &str,
    ipv6_proc: Option<&str>,
    policy_routes_v4: Option<&str>,
    policy_routes_v6: Option<&str>,
    own_tun_active: bool,
) -> Vec<String> {
    let mut out = Vec::new();

    // 1. /proc/net/route: 主路由表 IPv4 默认路由 (0.0.0.0/0) 及 OpenVPN 等 /1 拆分路由 (0.0.0.0/1)
    for line in ipv4_proc.lines().skip(1) {
        let cols: Vec<&str> = line.split_whitespace().collect();
        if cols.len() < 8 {
            continue;
        }
        let iface = cols[0];
        let dest = cols[1];
        let flags = u32::from_str_radix(cols[3], 16).unwrap_or(0);
        let mask = cols[7];
        let is_default_or_half = dest == "00000000"
            && (mask == "00000000" || mask.eq_ignore_ascii_case("00000080") || mask.eq_ignore_ascii_case("80000000"));
        if is_default_or_half && (flags & 0x1) != 0 {
            push_foreign_tunnel_conflict(&mut out, iface, own_tun_active);
        }
    }

    // 2. /proc/net/ipv6_route: IPv6 默认路由 (::/0) 与 /1 拆分路由 (::/1, 8000::/1)
    if let Some(v6) = ipv6_proc {
        for line in v6.lines() {
            let cols: Vec<&str> = line.split_whitespace().collect();
            if cols.len() < 10 {
                continue;
            }
            let dest = cols[0];
            let prefix_len = u32::from_str_radix(cols[1], 16).unwrap_or(128);
            let flags = u32::from_str_radix(cols[8], 16).unwrap_or(0);
            let iface = cols[9];
            let is_default_or_half = (dest == "00000000000000000000000000000000" && prefix_len <= 1)
                || (dest.eq_ignore_ascii_case("80000000000000000000000000000000") && prefix_len == 1);
            // RTF_UP (0x1)，排除 RTF_REJECT (0x200) / lo
            if is_default_or_half && (flags & 0x1) != 0 && (flags & 0x200) == 0 && iface != "lo" {
                push_foreign_tunnel_conflict(&mut out, iface, own_tun_active);
            }
        }
    }

    // 3. `ip -4/-6 route show table all`: 覆盖 WireGuard / Tailscale / sing-box / mihomo 策略路由分表
    for text in [policy_routes_v4, policy_routes_v6].into_iter().flatten() {
        for line in text.lines() {
            let cols: Vec<&str> = line.split_whitespace().collect();
            if cols.is_empty() {
                continue;
            }
            if matches!(
                cols[0],
                "unreachable" | "blackhole" | "prohibit" | "throw" | "broadcast" | "local"
            ) {
                continue;
            }
            let is_global = matches!(
                cols[0],
                "default" | "0.0.0.0/0" | "0.0.0.0/1" | "128.0.0.0/1" | "::/0" | "::/1" | "8000::/1"
            );
            if !is_global {
                continue;
            }
            if let Some(pos) = cols.iter().position(|&c| c == "dev") {
                if let Some(&iface) = cols.get(pos + 1) {
                    push_foreign_tunnel_conflict(&mut out, iface, own_tun_active);
                }
            }
        }
    }

    out
}

#[cfg(any(target_os = "macos", test))]
fn macos_netstat_route_conflicts(output: &str, own_tun_active: bool) -> Vec<String> {
    let mut out = Vec::new();
    for line in output.lines() {
        let cols: Vec<&str> = line.split_whitespace().collect();
        if cols.len() < 4 {
            continue;
        }
        let is_global = matches!(
            cols[0],
            "default"
                | "0/1"
                | "0.0.0.0/1"
                | "128.0/1"
                | "128.0.0.0/1"
                | "::/0"
                | "::/1"
                | "8000::/1"
        );
        if !is_global {
            continue;
        }
        // macOS `netstat -rn` 列固定为: Destination(0) Gateway(1) Flags(2) Netif(3) [Expire(4)]
        let iface = cols[3];
        push_foreign_tunnel_conflict(&mut out, iface, own_tun_active);
    }
    out
}

#[cfg(unix)]
pub struct UnixInterfaces;

#[cfg(unix)]
impl InterfaceSource for UnixInterfaces {
    fn check_tun_routes(&self, own_tun_active: bool) -> Result<(), BackendError> {
        #[cfg(target_os = "linux")]
        {
            let v4_proc = std::fs::read_to_string("/proc/net/route")
                .map_err(|e| BackendError::detail(ErrorCode::TunRouteCheckFailed, e.to_string()))?;
            let v6_proc = std::fs::read_to_string("/proc/net/ipv6_route").ok();
            let policy_v4 = std::process::Command::new("ip")
                .args(["-4", "route", "show", "table", "all"])
                .output()
                .ok()
                .filter(|o| o.status.success())
                .map(|o| String::from_utf8_lossy(&o.stdout).into_owned());
            let policy_v6 = std::process::Command::new("ip")
                .args(["-6", "route", "show", "table", "all"])
                .output()
                .ok()
                .filter(|o| o.status.success())
                .map(|o| String::from_utf8_lossy(&o.stdout).into_owned());
            let conflicts = linux_route_conflicts(
                &v4_proc,
                v6_proc.as_deref(),
                policy_v4.as_deref(),
                policy_v6.as_deref(),
                own_tun_active,
            );
            if conflicts.is_empty() {
                Ok(())
            } else {
                Err(BackendError::params(
                    ErrorCode::TunRouteConflict,
                    [("adapters", conflicts.join(", "))],
                ))
            }
        }
        #[cfg(target_os = "macos")]
        {
            let output = std::process::Command::new("netstat")
                .args(["-rn"])
                .output()
                .map_err(|e| BackendError::detail(ErrorCode::TunRouteCheckFailed, e.to_string()))?;
            let text = String::from_utf8_lossy(&output.stdout);
            let conflicts = macos_netstat_route_conflicts(&text, own_tun_active);
            if conflicts.is_empty() {
                Ok(())
            } else {
                Err(BackendError::params(
                    ErrorCode::TunRouteConflict,
                    [("adapters", conflicts.join(", "))],
                ))
            }
        }
        #[cfg(not(any(target_os = "linux", target_os = "macos")))]
        {
            let _ = own_tun_active;
            Ok(())
        }
    }

    fn list(&self) -> Vec<NetInterface> {
        let Ok(addrs) = if_addrs::get_if_addrs() else {
            return Vec::new();
        };
        let entries = addrs
            .into_iter()
            .map(|iface| {
                let ip = iface.addr.ip();
                let is_loopback = iface.is_loopback();
                (iface.name, ip, is_loopback)
            })
            .collect();
        aggregate_unix_interfaces(entries, cfg!(target_os = "macos"))
    }
}

#[cfg(not(any(windows, unix)))]
pub struct NoopInterfaces;

#[cfg(not(any(windows, unix)))]
impl InterfaceSource for NoopInterfaces {
    fn list(&self) -> Vec<NetInterface> {
        Vec::new()
    }
}

/// Platform-default [`InterfaceSource`] implementation.
pub fn default_interfaces() -> std::sync::Arc<dyn InterfaceSource> {
    #[cfg(windows)]
    {
        std::sync::Arc::new(WindowsInterfaces)
    }
    #[cfg(unix)]
    {
        std::sync::Arc::new(UnixInterfaces)
    }
    #[cfg(not(any(windows, unix)))]
    {
        std::sync::Arc::new(NoopInterfaces)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn nic(is_up: bool, ipv4: &[Ipv4Addr], ipv6: &[Ipv6Addr]) -> NetInterface {
        NetInterface {
            guid: InterfaceGuid("{00000000-0000-0000-0000-000000000001}".into()),
            friendly_name: "Ethernet".into(),
            description: "Test Adapter".into(),
            is_up,
            ipv4: ipv4.to_vec(),
            ipv6: ipv6.to_vec(),
            mihomo_name: "Ethernet".into(),
        }
    }

    #[test]
    fn usable_requires_up_and_address() {
        let v4 = [Ipv4Addr::new(192, 168, 1, 2)];
        let v6 = [Ipv6Addr::new(0x2001, 0xdb8, 0, 0, 0, 0, 0, 1)];
        assert!(!nic(true, &[], &[]).is_usable());
        assert!(!nic(false, &v4, &[]).is_usable());
        assert!(nic(true, &v4, &[]).is_usable());
        assert!(nic(true, &[], &v6).is_usable());
    }

    #[test]
    fn link_local_only_is_not_usable() {
        let ll4 = Ipv4Addr::new(169, 254, 1, 2);
        let ll6 = Ipv6Addr::new(0xfe80, 0, 0, 0, 0, 0, 0, 1);
        assert!(!nic(true, &[ll4], &[]).is_usable());
        assert!(!nic(true, &[], &[ll6]).is_usable());
        assert!(nic(true, &[ll4, Ipv4Addr::new(192, 168, 1, 5)], &[]).is_usable());
    }

    #[test]
    fn fake_source_returns_contents() {
        let n = nic(true, &[Ipv4Addr::new(10, 0, 0, 1)], &[]);
        let src = FakeInterfaces::new(vec![n.clone()]);
        assert_eq!(src.list(), vec![n]);
    }

    #[test]
    fn aggregate_unix_interfaces_groups_ips_and_filters_virtual_nics() {
        use std::net::IpAddr;
        let linux_nics = aggregate_unix_interfaces(
            vec![
                ("lo".into(), IpAddr::V4(Ipv4Addr::LOCALHOST), true),
                ("docker0".into(), IpAddr::V4(Ipv4Addr::new(172, 17, 0, 1)), false),
                ("veth1234".into(), IpAddr::V4(Ipv4Addr::new(10, 0, 0, 5)), false),
                ("eth0".into(), IpAddr::V4(Ipv4Addr::new(192, 168, 1, 10)), false),
                ("eth0".into(), IpAddr::V4(Ipv4Addr::new(169, 254, 1, 2)), false),
                ("eth0".into(), IpAddr::V6("2001:db8::1".parse().unwrap()), false),
                ("eth0".into(), IpAddr::V6("fe80::1".parse().unwrap()), false),
                ("tailscale0".into(), IpAddr::V4(Ipv4Addr::new(100, 64, 0, 1)), false),
            ],
            false,
        );
        let names: Vec<&str> = linux_nics.iter().map(|n| n.mihomo_name.as_str()).collect();
        assert_eq!(names, vec!["eth0", "tailscale0"]);
        assert_eq!(linux_nics[0].ipv4, vec![Ipv4Addr::new(192, 168, 1, 10)]);
        assert_eq!(linux_nics[0].ipv6, vec!["2001:db8::1".parse::<Ipv6Addr>().unwrap()]);
        assert!(linux_nics[0].is_usable());

        let mac_nics = aggregate_unix_interfaces(
            vec![
                ("lo0".into(), IpAddr::V4(Ipv4Addr::LOCALHOST), true),
                ("awdl0".into(), IpAddr::V6("fe80::1".parse().unwrap()), false),
                ("en0".into(), IpAddr::V4(Ipv4Addr::new(192, 168, 1, 20)), false),
                ("utun0".into(), IpAddr::V6("fe80::2".parse().unwrap()), false),
                ("utun4".into(), IpAddr::V4(Ipv4Addr::new(100, 100, 1, 2)), false),
            ],
            true,
        );
        let mac_names: Vec<&str> = mac_nics.iter().map(|n| n.mihomo_name.as_str()).collect();
        assert_eq!(mac_names, vec!["en0", "utun4"]);
    }

    #[test]
    fn own_tun_interfaces_are_never_usable_for_outbound_binding() {
        for own in ["RoutaTun", "utun1989"] {
            let mut n = nic(true, &[Ipv4Addr::new(198, 18, 0, 1)], &[]);
            n.friendly_name = own.into();
            n.mihomo_name = own.into();
            assert!(n.is_own_tun());
            assert!(!n.is_usable());
        }
    }

    #[test]
    fn linux_and_macos_route_conflict_detectors_catch_policy_and_split_routes() {
        let proc_v4 = "Iface\tDestination\tGateway\tFlags\tRefCnt\tUse\tMetric\tMask\tMTU\tWindow\tIRTT\n\
                       eth0\t00000000\t0101A8C0\t0003\t0\t0\t100\t00000000\t0\t0\t0\n";
        let policy_v4 = "default dev wg0 table 51820 scope link\n\
                         default dev RoutaTun table 2022 scope link\n";
        let proc_v6 = "00000000000000000000000000000000 00 00000000000000000000000000000000 00 00000000000000000000000000000000 00000400 00000001 00000000 00000001 tailscale0\n";

        assert_eq!(
            linux_route_conflicts(proc_v4, Some(proc_v6), Some(policy_v4), None, true),
            vec!["tailscale0", "wg0"]
        );
        // When Routa's own TUN is inactive, a stale/external RoutaTun is reported as a conflict.
        assert_eq!(
            linux_route_conflicts(proc_v4, None, Some(policy_v4), None, false),
            vec!["wg0", "RoutaTun"]
        );

        let mac_netstat = "\
Routing tables\n\
Internet:\n\
Destination        Gateway            Flags               Netif Expire\n\
default            192.168.1.1        UGScg                 en0\n\
0/1                198.18.0.1         UGSc             utun1989\n\
128.0/1            198.18.0.1         UGSc             utun1989\n\
0/1                10.8.0.1           UGSc                utun4   1200\n\
Internet6:\n\
::/1               fe80::1%utun7      UGc                 utun7\n";
        assert_eq!(
            macos_netstat_route_conflicts(mac_netstat, true),
            vec!["utun4", "utun7"]
        );
        assert_eq!(
            macos_netstat_route_conflicts(mac_netstat, false),
            vec!["utun1989", "utun4", "utun7"]
        );
    }
}

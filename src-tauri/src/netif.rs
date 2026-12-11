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
    /// `is_up` and at least one routable address: IPv4/IPv6 loopback and
    /// link-local (169.254.0.0/16, fe80::/10) addresses do not count.
    ///
    /// This is a working hypothesis, not a proven rule. Spike S1: an Up adapter
    /// with no IP at all (`WLAN 2`) fails in mihomo with "interface not found",
    /// while adapters with addresses were found; IPv6-only / IPv4-only adapters
    /// were not tested. Spike S2: a missing or disconnected adapter makes the
    /// dial fail with no fallback to the default NIC, so unusable means the
    /// exit must stay disabled.
    pub fn is_usable(&self) -> bool {
        self.is_up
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

#[cfg(unix)]
pub struct UnixInterfaces;

#[cfg(unix)]
impl InterfaceSource for UnixInterfaces {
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

    /// Manual: `cargo test netif:: -- --ignored --nocapture`, compare with Get-NetAdapter.
    #[test]
    #[ignore]
    #[cfg(windows)]
    fn lists_real_adapters() {
        let list = WindowsInterfaces.list();
        for n in &list {
            println!(
                "{:<24} up={:<5} usable={:<5} guid={} v4={:?} v6={:?} desc={}",
                n.mihomo_name, n.is_up, n.is_usable(), n.guid.0, n.ipv4, n.ipv6, n.description
            );
        }
        assert!(!list.is_empty());
    }
}

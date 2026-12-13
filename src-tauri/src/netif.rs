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
#[derive(Clone, Debug)]
struct RawUnixIfEntry {
    name: String,
    ip: Option<std::net::IpAddr>,
    is_loopback: bool,
    is_up: bool,
    is_physical: bool,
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
        // Keep third-party `tun*` / `tap*` (e.g. split-tunnel OpenVPN / OpenConnect)
        // selectable for outbound binding, matching Windows Wintun/TAP and macOS `utun*`.
        const LINUX_PREFIXES: &[&str] = &[
            "docker", "br-", "veth", "virbr", "cni", "flannel", "kube-",
        ];
        LINUX_PREFIXES.iter().any(|p| name.starts_with(p))
    }
}

#[cfg(any(unix, test))]
fn aggregate_unix_interfaces(entries: Vec<RawUnixIfEntry>, is_macos: bool) -> Vec<NetInterface> {
    use std::collections::BTreeMap;
    use std::net::IpAddr;

    #[derive(Default)]
    struct Slot {
        is_up: bool,
        is_physical: bool,
        saw_ip_family: bool,
        ipv4: Vec<Ipv4Addr>,
        ipv6: Vec<Ipv6Addr>,
    }

    let mut grouped: BTreeMap<String, Slot> = BTreeMap::new();
    for entry in entries {
        if entry.is_loopback || is_filtered_unix_interface(&entry.name, is_macos) {
            continue;
        }
        let slot = grouped.entry(entry.name).or_default();
        slot.is_up |= entry.is_up;
        slot.is_physical |= entry.is_physical;
        if let Some(ip) = entry.ip {
            slot.saw_ip_family = true;
            match ip {
                IpAddr::V4(v) if is_routable_v4(v) && !slot.ipv4.contains(&v) => slot.ipv4.push(v),
                IpAddr::V6(v) if is_routable_v6(v) && !slot.ipv6.contains(&v) => slot.ipv6.push(v),
                _ => {}
            }
        }
    }
    grouped
        .into_iter()
        // Keep interfaces that currently hold routable IPs, plus disconnected physical
        // Linux NICs (or configured macOS non-`utun*` interfaces) so bound offline NICs
        // can still render their down state without exposing empty tunnel placeholders
        // (`utun0`, unconfigured `sit0` / `tun0`, or unused macOS Thunderbolt `en1..en6`).
        .filter(|(name, slot)| {
            let has_routable = !slot.ipv4.is_empty() || !slot.ipv6.is_empty();
            if has_routable {
                return true;
            }
            if is_macos {
                slot.saw_ip_family && !name.starts_with("utun")
            } else {
                slot.is_physical
            }
        })
        .map(|(name, slot)| NetInterface {
            guid: InterfaceGuid(name.clone()),
            friendly_name: name.clone(),
            description: String::new(),
            is_up: slot.is_up,
            ipv4: slot.ipv4,
            ipv6: slot.ipv6,
            mihomo_name: name,
        })
        .collect()
}

#[cfg(unix)]
fn collect_raw_unix_ifaddrs() -> Vec<RawUnixIfEntry> {
    use std::ffi::CStr;
    use std::net::IpAddr;

    struct Guard(*mut libc::ifaddrs);
    impl Drop for Guard {
        fn drop(&mut self) {
            if !self.0.is_null() {
                unsafe {
                    libc::freeifaddrs(self.0);
                }
            }
        }
    }

    let mut head: *mut libc::ifaddrs = std::ptr::null_mut();
    if unsafe { libc::getifaddrs(&mut head) } != 0 {
        return Vec::new();
    }
    let _guard = Guard(head);
    let mut out = Vec::new();
    let mut cur = head;

    while !cur.is_null() {
        let ifa = unsafe { &*cur };
        cur = ifa.ifa_next;
        if ifa.ifa_name.is_null() {
            continue;
        }
        let Ok(name) = unsafe { CStr::from_ptr(ifa.ifa_name) }.to_str() else {
            continue;
        };
        let flags = ifa.ifa_flags as i32;
        let is_loopback = (flags & libc::IFF_LOOPBACK) != 0;
        let is_up = (flags & libc::IFF_UP) != 0 && (flags & libc::IFF_RUNNING) != 0;
        let ip = if ifa.ifa_addr.is_null() {
            None
        } else {
            let family = unsafe { (*ifa.ifa_addr).sa_family } as i32;
            if family == libc::AF_INET {
                let sa = unsafe { &*(ifa.ifa_addr as *const libc::sockaddr_in) };
                Some(IpAddr::V4(Ipv4Addr::from(sa.sin_addr.s_addr.to_ne_bytes())))
            } else if family == libc::AF_INET6 {
                let sa6 = unsafe { &*(ifa.ifa_addr as *const libc::sockaddr_in6) };
                Some(IpAddr::V6(Ipv6Addr::from(sa6.sin6_addr.s6_addr)))
            } else {
                None
            }
        };
        let is_physical = cfg!(target_os = "linux")
            && !name.is_empty()
            && !name.contains('/')
            && std::path::Path::new(&format!("/sys/class/net/{name}/device")).exists();

        out.push(RawUnixIfEntry {
            name: name.to_string(),
            ip,
            is_loopback,
            is_up,
            is_physical,
        });
    }
    out
}

#[cfg(any(unix, test))]
fn interpret_linux_nm_connectivity(
    nm_state: u32,
    nm_connectivity: u32,
    own_tun_up: bool,
) -> Option<bool> {
    // NMState: <=40 is asleep/disconnected/connecting; 50 is CONNECTED_LOCAL (no upstream).
    if nm_state <= 50 {
        return Some(false);
    }
    match nm_connectivity {
        // 1 = NONE, 2 = PORTAL (captive portal blocking internet)
        1 | 2 => Some(false),
        // 3 = LIMITED: when Routa's own TUN is active, NM's HTTP probe traverses RoutaTun
        // and can fail because the selected proxy node failed; return None to avoid
        // suppressing node-failure alerts via a self-induced network_down verdict.
        3 => (!own_tun_up).then_some(false),
        // 4 = FULL
        4 => Some(true),
        // 0 = UNKNOWN (connectivity check disabled or pending)
        _ => None,
    }
}

#[cfg(any(unix, test))]
fn linux_systemd_networkd_is_offline(state_file: &str) -> bool {
    for line in state_file.lines() {
        let trimmed = line.trim();
        if let Some(val) = trimmed.strip_prefix("ONLINE_STATE=") {
            if val.trim() == "offline" {
                return true;
            }
        }
        if let Some(val) = trimmed.strip_prefix("OPER_STATE=") {
            if matches!(val.trim(), "off" | "no-carrier" | "dormant" | "linger") {
                return true;
            }
        }
    }
    false
}

#[cfg(any(unix, test))]
fn linux_has_usable_upstream_route(
    v4_proc: &str,
    v6_proc: Option<&str>,
    usable_ifaces: &std::collections::BTreeSet<String>,
) -> bool {
    use std::collections::BTreeMap;

    let mut masks_v4: BTreeMap<&str, u8> = BTreeMap::new();
    for line in v4_proc.lines().skip(1) {
        let cols: Vec<&str> = line.split_whitespace().collect();
        if cols.len() < 8 {
            continue;
        }
        let iface = cols[0];
        if !usable_ifaces.contains(iface) {
            continue;
        }
        let dest = cols[1];
        let flags = u32::from_str_radix(cols[3], 16).unwrap_or(0);
        let mask = cols[7];
        if (flags & 0x1) == 0 {
            continue;
        }
        let bit = if dest == "00000000" && mask == "00000000" {
            3
        } else if dest == "00000000"
            && (mask.eq_ignore_ascii_case("00000080") || mask.eq_ignore_ascii_case("80000000"))
        {
            1
        } else if (dest.eq_ignore_ascii_case("00000080") && mask.eq_ignore_ascii_case("00000080"))
            || (dest.eq_ignore_ascii_case("80000000") && mask.eq_ignore_ascii_case("80000000"))
        {
            2
        } else {
            0
        };
        if bit != 0 {
            let entry = masks_v4.entry(iface).or_insert(0);
            *entry |= bit;
            if *entry == 3 {
                return true;
            }
        }
    }

    if let Some(v6) = v6_proc {
        let mut masks_v6: BTreeMap<&str, u8> = BTreeMap::new();
        for line in v6.lines() {
            let cols: Vec<&str> = line.split_whitespace().collect();
            if cols.len() < 10 {
                continue;
            }
            let dest = cols[0];
            let prefix_len = u32::from_str_radix(cols[1], 16).unwrap_or(128);
            let flags = u32::from_str_radix(cols[8], 16).unwrap_or(0);
            let iface = cols[9];
            if !usable_ifaces.contains(iface) || (flags & 0x1) == 0 || (flags & 0x200) != 0 {
                continue;
            }
            let bit = if dest == "00000000000000000000000000000000" && prefix_len == 0 {
                3
            } else if dest == "00000000000000000000000000000000" && prefix_len == 1 {
                1
            } else if dest.eq_ignore_ascii_case("80000000000000000000000000000000")
                && prefix_len == 1
            {
                2
            } else {
                0
            };
            if bit != 0 {
                let entry = masks_v6.entry(iface).or_insert(0);
                *entry |= bit;
                if *entry == 3 {
                    return true;
                }
            }
        }
    }

    false
}

#[cfg(any(unix, test))]
fn macos_has_usable_upstream_route(
    netstat_output: &str,
    usable_ifaces: &std::collections::BTreeSet<String>,
) -> bool {
    use std::collections::BTreeMap;

    let mut is_v6 = false;
    let mut masks: BTreeMap<(&str, bool), u8> = BTreeMap::new();
    for line in netstat_output.lines() {
        let trimmed = line.trim();
        if trimmed.eq_ignore_ascii_case("Internet:") {
            is_v6 = false;
            continue;
        }
        if trimmed.eq_ignore_ascii_case("Internet6:") {
            is_v6 = true;
            continue;
        }
        let cols: Vec<&str> = trimmed.split_whitespace().collect();
        if cols.len() < 4 {
            continue;
        }
        let flags = cols[2];
        let iface = cols[3];
        if !usable_ifaces.contains(iface)
            || !flags.contains('U')
            || flags.contains('R')
            || flags.contains('B')
        {
            continue;
        }
        let fam_v6 = is_v6 || cols[0].contains(':') || cols[1].contains(':');
        let bit = match cols[0] {
            "default" | "0.0.0.0/0" | "::/0" => 3,
            "0/1" | "0.0.0.0/1" | "::/1" => 1,
            "128.0/1" | "128.0.0.0/1" | "8000::/1" => 2,
            _ => 0,
        };
        if bit != 0 {
            let entry = masks.entry((iface, fam_v6)).or_insert(0);
            *entry |= bit;
            if *entry == 3 {
                return true;
            }
        }
    }
    false
}

#[cfg(target_os = "linux")]
fn query_linux_nm_connectivity_blocking() -> Option<(u32, u32)> {
    use std::time::Duration;
    use zbus::zvariant::OwnedValue;

    std::thread::spawn(|| {
        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .ok()?;
        rt.block_on(async {
            tokio::time::timeout(Duration::from_millis(300), async {
                let conn = zbus::Connection::system().await.ok()?;
                let proxy = zbus::Proxy::new(
                    &conn,
                    "org.freedesktop.NetworkManager",
                    "/org/freedesktop/NetworkManager",
                    "org.freedesktop.NetworkManager",
                )
                .await
                .ok()?;
                let state: u32 = proxy
                    .get_property::<OwnedValue>("State")
                    .await
                    .ok()?
                    .try_into()
                    .ok()?;
                let connectivity: u32 = proxy
                    .get_property::<OwnedValue>("Connectivity")
                    .await
                    .ok()?
                    .try_into()
                    .ok()?;
                Some((state, connectivity))
            })
            .await
            .ok()
            .flatten()
        })
    })
    .join()
    .ok()
    .flatten()
}

#[cfg(unix)]
pub struct UnixInterfaces;

#[cfg(unix)]
impl InterfaceSource for UnixInterfaces {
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
        let raw = collect_raw_unix_ifaddrs();
        let own_tun_up = raw
            .iter()
            .any(|e| routa_procsvc_proto::is_routa_tun_device(&e.name) && e.is_up);
        let nics = aggregate_unix_interfaces(raw, cfg!(target_os = "macos"));
        let usable_ifaces: std::collections::BTreeSet<String> = nics
            .into_iter()
            .filter(|n| n.is_usable())
            .map(|n| n.mihomo_name)
            .collect();

        if usable_ifaces.is_empty() {
            return Some(false);
        }

        #[cfg(target_os = "linux")]
        {
            if let Some((state, connectivity)) = query_linux_nm_connectivity_blocking() {
                if let Some(verdict) =
                    interpret_linux_nm_connectivity(state, connectivity, own_tun_up)
                {
                    return Some(verdict);
                }
            }
            if let Ok(netif_state) = std::fs::read_to_string("/run/systemd/netif/state") {
                if linux_systemd_networkd_is_offline(&netif_state) {
                    return Some(false);
                }
            }
            if let Ok(v4_proc) = std::fs::read_to_string("/proc/net/route") {
                let v6_proc = std::fs::read_to_string("/proc/net/ipv6_route").ok();
                if !linux_has_usable_upstream_route(&v4_proc, v6_proc.as_deref(), &usable_ifaces) {
                    return Some(false);
                }
            }
            None
        }

        #[cfg(target_os = "macos")]
        {
            let _ = own_tun_up;
            if let Ok(output) = std::process::Command::new("netstat").args(["-rn"]).output() {
                if output.status.success() {
                    let text = String::from_utf8_lossy(&output.stdout);
                    if !macos_has_usable_upstream_route(&text, &usable_ifaces) {
                        return Some(false);
                    }
                }
            }
            None
        }

        #[cfg(not(any(target_os = "linux", target_os = "macos")))]
        {
            let _ = own_tun_up;
            None
        }
    }

    fn list(&self) -> Vec<NetInterface> {
        aggregate_unix_interfaces(collect_raw_unix_ifaddrs(), cfg!(target_os = "macos"))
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

    fn raw_entry(
        name: &str,
        ip: Option<std::net::IpAddr>,
        is_loopback: bool,
        is_up: bool,
        is_physical: bool,
    ) -> RawUnixIfEntry {
        RawUnixIfEntry {
            name: name.into(),
            ip,
            is_loopback,
            is_up,
            is_physical,
        }
    }

    #[test]
    fn aggregate_unix_interfaces_honors_kernel_flags_and_retains_routable_tuns() {
        use std::net::IpAddr;
        let linux_nics = aggregate_unix_interfaces(
            vec![
                raw_entry("lo", Some(IpAddr::V4(Ipv4Addr::LOCALHOST)), true, true, false),
                raw_entry("docker0", Some(IpAddr::V4(Ipv4Addr::new(172, 17, 0, 1))), false, true, false),
                raw_entry("veth1234", Some(IpAddr::V4(Ipv4Addr::new(10, 0, 0, 5))), false, true, false),
                raw_entry("eth0", Some(IpAddr::V4(Ipv4Addr::new(192, 168, 1, 10))), false, true, true),
                raw_entry("eth0", Some(IpAddr::V4(Ipv4Addr::new(169, 254, 1, 2))), false, true, true),
                raw_entry("eth0", Some(IpAddr::V6("2001:db8::1".parse().unwrap())), false, true, true),
                raw_entry("eth0", Some(IpAddr::V6("fe80::1".parse().unwrap())), false, true, true),
                // Static IP on carrier-down NIC must report `is_up == false` (`!is_usable()`).
                raw_entry("eth1", Some(IpAddr::V4(Ipv4Addr::new(192, 168, 2, 10))), false, false, true),
                // Disconnected physical NIC with no IP remains visible as down; unconfigured sit0 does not.
                raw_entry("enp2s0", None, false, false, true),
                raw_entry("sit0", None, false, false, false),
                // Third-party `tun0` with routable IP is selectable; empty `tun_idle` is dropped.
                raw_entry("tun0", Some(IpAddr::V4(Ipv4Addr::new(10, 8, 0, 2))), false, true, false),
                raw_entry("tun_idle", None, false, false, false),
                raw_entry("tailscale0", Some(IpAddr::V4(Ipv4Addr::new(100, 64, 0, 1))), false, true, false),
            ],
            false,
        );
        let names: Vec<&str> = linux_nics.iter().map(|n| n.mihomo_name.as_str()).collect();
        assert_eq!(names, vec!["enp2s0", "eth0", "eth1", "tailscale0", "tun0"]);
        let eth0 = linux_nics.iter().find(|n| n.mihomo_name == "eth0").unwrap();
        assert_eq!(eth0.ipv4, vec![Ipv4Addr::new(192, 168, 1, 10)]);
        assert_eq!(eth0.ipv6, vec!["2001:db8::1".parse::<Ipv6Addr>().unwrap()]);
        assert!(eth0.is_usable());
        let eth1 = linux_nics.iter().find(|n| n.mihomo_name == "eth1").unwrap();
        assert!(!eth1.is_up);
        assert!(!eth1.is_usable());
        let enp2s0 = linux_nics.iter().find(|n| n.mihomo_name == "enp2s0").unwrap();
        assert!(!enp2s0.is_up);
        assert!(!enp2s0.is_usable());
        let tun0 = linux_nics.iter().find(|n| n.mihomo_name == "tun0").unwrap();
        assert!(tun0.is_usable());

        let mac_nics = aggregate_unix_interfaces(
            vec![
                raw_entry("lo0", Some(IpAddr::V4(Ipv4Addr::LOCALHOST)), true, true, false),
                raw_entry("awdl0", Some(IpAddr::V6("fe80::1".parse().unwrap())), false, true, false),
                raw_entry("en0", Some(IpAddr::V4(Ipv4Addr::new(192, 168, 1, 20))), false, true, false),
                // Unused Thunderbolt `en1` (`AF_LINK` only, down, no IP family) stays hidden.
                raw_entry("en1", None, false, false, false),
                raw_entry("utun0", Some(IpAddr::V6("fe80::2".parse().unwrap())), false, true, false),
                raw_entry("utun4", Some(IpAddr::V4(Ipv4Addr::new(100, 100, 1, 2))), false, true, false),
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
    fn unix_internet_access_helpers_avoid_tun_self_loop_and_detect_offline_routes() {
        // Disconnected / local-only NM states are always offline.
        assert_eq!(interpret_linux_nm_connectivity(20, 0, false), Some(false));
        assert_eq!(interpret_linux_nm_connectivity(50, 4, true), Some(false));
        // Captive portal / none -> offline; full -> online.
        assert_eq!(interpret_linux_nm_connectivity(70, 2, true), Some(false));
        assert_eq!(interpret_linux_nm_connectivity(70, 4, false), Some(true));
        // LIMITED is offline only when Routa's own TUN is inactive; when active, return None
        // so a failing proxy node does not mask itself as host network_down.
        assert_eq!(interpret_linux_nm_connectivity(60, 3, false), Some(false));
        assert_eq!(interpret_linux_nm_connectivity(60, 3, true), None);
        assert_eq!(interpret_linux_nm_connectivity(70, 0, false), None);

        assert!(linux_systemd_networkd_is_offline("OPER_STATE=no-carrier\nONLINE_STATE=offline\n"));
        assert!(!linux_systemd_networkd_is_offline("OPER_STATE=routable\nONLINE_STATE=online\n"));

        let v4_proc = "\
Iface\tDestination\tGateway\tFlags\tRefCnt\tUse\tMetric\tMask\tMTU\tWindow\tIRTT
eth0\t00000000\t0101A8C0\t0003\t0\t0\t100\t00000000\t0\t0\t0
";
        let usable_eth: std::collections::BTreeSet<String> = ["eth0".to_string()].into();
        let only_ts: std::collections::BTreeSet<String> = ["tailscale0".to_string()].into();
        assert!(linux_has_usable_upstream_route(v4_proc, None, &usable_eth));
        assert!(!linux_has_usable_upstream_route(v4_proc, None, &only_ts));

        let mac_netstat = "\
Internet:
Destination        Gateway            Flags               Netif Expire
default            192.168.1.1        UGScg                 en0
0/1                198.18.0.1         UGSc             utun1989
128.0/1            198.18.0.1         UGSc             utun1989
";
        let usable_en0: std::collections::BTreeSet<String> = ["en0".to_string()].into();
        let only_utun4: std::collections::BTreeSet<String> = ["utun4".to_string()].into();
        assert!(macos_has_usable_upstream_route(mac_netstat, &usable_en0));
        assert!(!macos_has_usable_upstream_route(mac_netstat, &only_utun4));
    }

    #[cfg(unix)]
    #[test]
    fn linux_and_macos_route_conflict_detectors_catch_policy_and_paired_split_routes() {
        use routa_procsvc_proto::netroute::{
            linux_route_conflicts, macos_netstat_route_conflicts,
        };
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
128.0/1            10.8.0.1           UGSc                utun4   1200\n\
0/1                10.9.0.1           UGSc            utun_half   1200\n\
Internet6:\n\
::/1               fe80::1%utun7      UGc                 utun7\n\
8000::/1           fe80::1%utun7      UGc                 utun7\n";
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

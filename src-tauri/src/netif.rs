//! Cross-platform network adapter enumeration & offline upstream detection.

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
fn format_unix_interface_labels(bsd_name: &str, display_hint: Option<&str>) -> (String, String) {
    if routa_procsvc_proto::is_routa_tun_device(bsd_name) {
        return (bsd_name.to_string(), String::new());
    }
    if let Some(disp) = display_hint
        .map(str::trim)
        .filter(|s| !s.is_empty() && *s != bsd_name)
    {
        let suffix = format!("({bsd_name})");
        let friendly = if disp.ends_with(&suffix) {
            disp.to_string()
        } else {
            format!("{disp} ({bsd_name})")
        };
        return (friendly, disp.to_string());
    }
    (bsd_name.to_string(), String::new())
}

#[cfg(any(target_os = "linux", test))]
fn classify_linux_interface_kind_from_sysfs(
    sys_net_root: &std::path::Path,
    name: &str,
) -> Option<&'static str> {
    if name.is_empty()
        || name.contains('/')
        || name == "."
        || name == ".."
        || routa_procsvc_proto::is_routa_tun_device(name)
    {
        return None;
    }
    let iface_dir = sys_net_root.join(name);
    if !iface_dir.is_dir() {
        return None;
    }
    if iface_dir.join("wireless").exists() || iface_dir.join("phy80211").exists() {
        return Some("Wi-Fi");
    }
    if let Ok(uevent) = std::fs::read_to_string(iface_dir.join("uevent")) {
        for line in uevent.lines() {
            if let Some(devtype) = line.trim().strip_prefix("DEVTYPE=") {
                match devtype.trim() {
                    "wlan" => return Some("Wi-Fi"),
                    "wwan" => return Some("WWAN"),
                    "wireguard" => return Some("WireGuard"),
                    "vlan" => return Some("VLAN"),
                    "bond" => return Some("Bond"),
                    "bridge" => return Some("Bridge"),
                    _ => {}
                }
            }
        }
    }
    if name.starts_with("tailscale") {
        return Some("Tailscale");
    }
    if name.starts_with("wg") {
        return Some("WireGuard");
    }
    if iface_dir.join("tun_flags").exists() {
        return Some("TUN/TAP");
    }
    if let Ok(arp_type_raw) = std::fs::read_to_string(iface_dir.join("type")) {
        if let Ok(arp_type) = arp_type_raw.trim().parse::<u32>() {
            match arp_type {
                1 if iface_dir.join("device").exists() => return Some("Ethernet"),
                512 => return Some("PPP"),
                65534 => return Some("Tunnel"),
                _ => {}
            }
        }
    }
    if iface_dir.join("device").exists() {
        return Some("Ethernet");
    }
    None
}

#[cfg(target_os = "macos")]
fn query_macos_interface_display_names() -> std::collections::BTreeMap<String, String> {
    use core_foundation::base::TCFType;
    use core_foundation::string::CFString;
    use core_foundation_sys::array::{CFArrayGetCount, CFArrayGetValueAtIndex};
    use core_foundation_sys::base::CFRelease;
    use system_configuration_sys::network_configuration::{
        SCNetworkInterfaceCopyAll, SCNetworkInterfaceGetBSDName,
        SCNetworkInterfaceGetLocalizedDisplayName, SCNetworkInterfaceRef,
    };

    let mut out = std::collections::BTreeMap::new();
    unsafe {
        let arr = SCNetworkInterfaceCopyAll();
        if arr.is_null() {
            return out;
        }
        let count = CFArrayGetCount(arr);
        for idx in 0..count {
            let item = CFArrayGetValueAtIndex(arr, idx) as SCNetworkInterfaceRef;
            if item.is_null() {
                continue;
            }
            let bsd_ref = SCNetworkInterfaceGetBSDName(item);
            let disp_ref = SCNetworkInterfaceGetLocalizedDisplayName(item);
            if bsd_ref.is_null() || disp_ref.is_null() {
                continue;
            }
            let bsd = CFString::wrap_under_get_rule(bsd_ref).to_string();
            let disp = CFString::wrap_under_get_rule(disp_ref).to_string();
            let bsd_trimmed = bsd.trim();
            let disp_trimmed = disp.trim();
            if !bsd_trimmed.is_empty() && !disp_trimmed.is_empty() {
                out.insert(bsd_trimmed.to_string(), disp_trimmed.to_string());
            }
        }
        CFRelease(arr.cast());
    }
    out
}

#[cfg(any(unix, test))]
fn aggregate_unix_interfaces(entries: Vec<RawUnixIfEntry>, is_macos: bool) -> Vec<NetInterface> {
    aggregate_unix_interfaces_with_labels(entries, is_macos, &|_| None)
}

#[cfg(any(unix, test))]
fn aggregate_unix_interfaces_with_labels(
    entries: Vec<RawUnixIfEntry>,
    is_macos: bool,
    label_lookup: &dyn Fn(&str) -> Option<String>,
) -> Vec<NetInterface> {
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
        .map(|(name, slot)| {
            let hint = label_lookup(&name);
            let (friendly_name, description) =
                format_unix_interface_labels(&name, hint.as_deref());
            NetInterface {
                guid: InterfaceGuid(name.clone()),
                friendly_name,
                description,
                is_up: slot.is_up,
                ipv4: slot.ipv4,
                ipv6: slot.ipv6,
                mihomo_name: name,
            }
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

#[cfg(any(target_os = "linux", test))]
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

#[cfg(any(target_os = "linux", test))]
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

#[cfg(any(target_os = "linux", test))]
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

/// Evaluates macOS `SCDynamicStore` `State:/Network/Global/{IPv4,IPv6}` `PrimaryInterface`
/// against currently usable non-`utun1989` interfaces (P0-6).
///
/// Architectural invariant:
/// - **NEVER** returns `Some(true)`: macOS `configd` does not perform active WAN probes (e.g., fiber
///   cut behind a live Wi-Fi router still has `PrimaryInterface = "en0"`), so returning `None` lets
///   `monitor::judge` correlate multi-node failures automatically.
/// - Returns `Some(false)` ONLY when there is no usable physical/VPN upstream primary interface.
/// - Returns `None` if `configd` momentarily reports Routa's own `utun1989` while `usable_ifaces` is
///   non-empty, preventing TUN self-loop false offline verdicts.
#[cfg(any(target_os = "macos", test))]
fn evaluate_macos_primary_interfaces(
    primary_v4: Option<&str>,
    primary_v6: Option<&str>,
    usable_ifaces: &std::collections::BTreeSet<String>,
) -> Option<bool> {
    if usable_ifaces.is_empty() {
        return Some(false);
    }
    let v4 = primary_v4.map(str::trim).filter(|s| !s.is_empty());
    let v6 = primary_v6.map(str::trim).filter(|s| !s.is_empty());

    if v4.is_some_and(|iface| usable_ifaces.contains(iface))
        || v6.is_some_and(|iface| usable_ifaces.contains(iface))
    {
        return None;
    }
    if v4.is_some_and(routa_procsvc_proto::is_routa_tun_device)
        || v6.is_some_and(routa_procsvc_proto::is_routa_tun_device)
    {
        return None;
    }
    Some(false)
}

#[cfg(target_os = "macos")]
fn query_macos_primary_interfaces() -> Option<(Option<String>, Option<String>)> {
    use core_foundation::base::{CFType, TCFType};
    use core_foundation::dictionary::CFDictionary;
    use core_foundation::string::CFString;
    use core_foundation_sys::base::{kCFAllocatorDefault, CFRelease};
    use core_foundation_sys::dictionary::{CFDictionaryGetValue, CFDictionaryRef};
    use core_foundation_sys::string::CFStringRef;
    use system_configuration_sys::dynamic_store::{SCDynamicStoreCopyValue, SCDynamicStoreCreate};

    unsafe {
        let store_name = CFString::from_static_string("Routa.NetIfPrimaryProbe");
        let store = SCDynamicStoreCreate(
            kCFAllocatorDefault,
            store_name.as_concrete_TypeRef(),
            None,
            std::ptr::null_mut(),
        );
        if store.is_null() {
            return None;
        }

        let primary_if_key = CFString::from_static_string("PrimaryInterface");
        let read_primary = |global_key: &'static str| -> Option<String> {
            let cf_key = CFString::from_static_string(global_key);
            let val = SCDynamicStoreCopyValue(store, cf_key.as_concrete_TypeRef());
            if val.is_null() {
                return None;
            }
            let out = {
                let ty = CFType::wrap_under_get_rule(val);
                if ty.type_of() == CFDictionary::<CFString, CFType>::type_id() {
                    let raw = CFDictionaryGetValue(
                        val as CFDictionaryRef,
                        primary_if_key.as_concrete_TypeRef().cast(),
                    );
                    if !raw.is_null()
                        && CFType::wrap_under_get_rule(raw).type_of() == CFString::type_id()
                    {
                        let s = CFString::wrap_under_get_rule(raw as CFStringRef).to_string();
                        let trimmed = s.trim();
                        (!trimmed.is_empty()).then(|| trimmed.to_string())
                    } else {
                        None
                    }
                } else {
                    None
                }
            };
            CFRelease(val);
            out
        };

        let v4 = read_primary("State:/Network/Global/IPv4");
        let v6 = read_primary("State:/Network/Global/IPv6");
        CFRelease(store.cast());
        Some((v4, v6))
    }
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
            let Some((primary_v4, primary_v6)) = query_macos_primary_interfaces() else {
                return None;
            };
            evaluate_macos_primary_interfaces(
                primary_v4.as_deref(),
                primary_v6.as_deref(),
                &usable_ifaces,
            )
        }

        #[cfg(not(any(target_os = "linux", target_os = "macos")))]
        {
            let _ = own_tun_up;
            None
        }
    }

    fn list(&self) -> Vec<NetInterface> {
        let raw = collect_raw_unix_ifaddrs();
        #[cfg(target_os = "macos")]
        {
            let labels = query_macos_interface_display_names();
            return aggregate_unix_interfaces_with_labels(raw, true, &|name| {
                labels.get(name).cloned()
            });
        }
        #[cfg(target_os = "linux")]
        {
            let sys_net = std::path::Path::new("/sys/class/net");
            return aggregate_unix_interfaces_with_labels(raw, false, &|name| {
                classify_linux_interface_kind_from_sysfs(sys_net, name).map(str::to_owned)
            });
        }
        #[cfg(not(any(target_os = "macos", target_os = "linux")))]
        {
            aggregate_unix_interfaces(raw, false)
        }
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

        let usable_en0: std::collections::BTreeSet<String> = ["en0".to_string()].into();
        let only_utun4: std::collections::BTreeSet<String> = ["utun4".to_string()].into();
        let empty_usable: std::collections::BTreeSet<String> = Default::default();

        // Physical PrimaryInterface online -> None (NEVER Some(true)!)
        assert_eq!(
            evaluate_macos_primary_interfaces(Some("en0"), None, &usable_en0),
            None
        );
        assert_eq!(
            evaluate_macos_primary_interfaces(None, Some("en0"), &usable_en0),
            None
        );
        // No PrimaryInterface (LAN-only static IP without default gateway) -> Some(false)
        assert_eq!(
            evaluate_macos_primary_interfaces(None, None, &usable_en0),
            Some(false)
        );
        // PrimaryInterface points to non-usable interface (e.g. link-local 169.254.x.x en0) -> Some(false)
        assert_eq!(
            evaluate_macos_primary_interfaces(Some("en0"), None, &only_utun4),
            Some(false)
        );
        // Routa's own utun1989 momentarily reported as PrimaryInterface while en0 is usable -> None (no TUN self-loop false offline!)
        assert_eq!(
            evaluate_macos_primary_interfaces(Some("utun1989"), None, &usable_en0),
            None
        );
        // Routa's own utun1989 reported while NO physical interface is usable -> Some(false)
        assert_eq!(
            evaluate_macos_primary_interfaces(Some("utun1989"), None, &empty_usable),
            Some(false)
        );
    }

    #[test]
    fn unix_friendly_interface_labels_preserve_guid_and_mihomo_name_while_enriching_display() {
        use std::net::IpAddr;

        // 1. Label formatter & macOS-style localized display names
        let labels: std::collections::BTreeMap<&str, &str> =
            [("en0", "Wi-Fi"), ("en7", "USB 10/100/1000 LAN")].into();
        let mac_nics = aggregate_unix_interfaces_with_labels(
            vec![
                raw_entry("en0", Some(IpAddr::V4(Ipv4Addr::new(192, 168, 1, 20))), false, true, false),
                raw_entry("en7", Some(IpAddr::V4(Ipv4Addr::new(10, 0, 0, 9))), false, true, false),
                raw_entry("utun1989", Some(IpAddr::V4(Ipv4Addr::new(198, 18, 0, 1))), false, true, false),
            ],
            true,
            &|name| labels.get(name).map(|s| (*s).to_string()),
        );
        let en0 = mac_nics.iter().find(|n| n.mihomo_name == "en0").unwrap();
        assert_eq!(en0.guid, InterfaceGuid("en0".into()));
        assert_eq!(en0.mihomo_name, "en0");
        assert_eq!(en0.friendly_name, "Wi-Fi (en0)");
        assert_eq!(en0.description, "Wi-Fi");

        let en7 = mac_nics.iter().find(|n| n.mihomo_name == "en7").unwrap();
        assert_eq!(en7.friendly_name, "USB 10/100/1000 LAN (en7)");
        assert_eq!(en7.description, "USB 10/100/1000 LAN");

        let own_tun = mac_nics.iter().find(|n| n.mihomo_name == "utun1989").unwrap();
        assert_eq!(own_tun.friendly_name, "utun1989");
        assert!(own_tun.is_own_tun());

        // 2. Linux sysfs interface classification
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();

        std::fs::create_dir_all(root.join("wlp3s0/wireless")).unwrap();
        assert_eq!(
            classify_linux_interface_kind_from_sysfs(root, "wlp3s0"),
            Some("Wi-Fi")
        );

        std::fs::create_dir_all(root.join("enp2s0/device")).unwrap();
        std::fs::write(root.join("enp2s0/type"), "1\n").unwrap();
        assert_eq!(
            classify_linux_interface_kind_from_sysfs(root, "enp2s0"),
            Some("Ethernet")
        );

        std::fs::create_dir_all(root.join("wg-corp")).unwrap();
        std::fs::write(root.join("wg-corp/uevent"), "INTERFACE=wg-corp\nDEVTYPE=wireguard\n").unwrap();
        assert_eq!(
            classify_linux_interface_kind_from_sysfs(root, "wg-corp"),
            Some("WireGuard")
        );

        std::fs::create_dir_all(root.join("tailscale0")).unwrap();
        std::fs::write(root.join("tailscale0/tun_flags"), "0x1\n").unwrap();
        assert_eq!(
            classify_linux_interface_kind_from_sysfs(root, "tailscale0"),
            Some("Tailscale")
        );

        std::fs::create_dir_all(root.join("tun0")).unwrap();
        std::fs::write(root.join("tun0/tun_flags"), "0x1\n").unwrap();
        assert_eq!(
            classify_linux_interface_kind_from_sysfs(root, "tun0"),
            Some("TUN/TAP")
        );

        std::fs::create_dir_all(root.join("RoutaTun")).unwrap();
        assert_eq!(
            classify_linux_interface_kind_from_sysfs(root, "RoutaTun"),
            None
        );
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn macos_live_scnetworkinterface_and_scdynamicstore_probes_run_in_process_and_never_return_true() {
        let labels = query_macos_interface_display_names();
        assert!(
            !labels.is_empty(),
            "SCNetworkInterfaceCopyAll should report hardware interfaces on macOS"
        );
        let _ = query_macos_primary_interfaces();
        assert_ne!(
            UnixInterfaces.internet_access(),
            Some(true),
            "macOS internet_access() must never short-circuit multi-node correlation with Some(true)"
        );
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

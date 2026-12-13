//! Reject an existing full-tunnel VPN before acquiring the default routes.

#[cfg(windows)]
mod win {
    use std::collections::BTreeMap;
    use windows_sys::Win32::{
        NetworkManagement::{IpHelper::*, Ndis::IfOperStatusUp},
        Networking::WinSock::{AF_INET, AF_INET6, AF_UNSPEC},
    };

    fn wide_string(units: &[u16]) -> String {
        String::from_utf16_lossy(
            &units[..units.iter().position(|u| *u == 0).unwrap_or(units.len())],
        )
    }

    pub(super) fn vpn_interface(kind: u32, description: &str) -> bool {
        let description = description.to_ascii_lowercase();
        matches!(kind, IF_TYPE_TUNNEL | IF_TYPE_PROP_VIRTUAL)
            || (kind == IF_TYPE_PPP
                && ["l2tp", "pptp", "sstp", "ikev2", "vpn"]
                    .iter()
                    .any(|name| description.contains(name)))
            || [
                "wintun",
                "wireguard",
                "tap-windows",
                "openvpn",
                "tailscale",
                "mihomo",
                "sing-box",
            ]
            .iter()
            .any(|needle| description.contains(needle))
    }

    pub(super) fn full_tunnel_routes(
        routes: impl Iterator<Item = (u32, u16, u8, u8)>,
    ) -> Vec<(u32, u16)> {
        // A /1 pair only covers the internet on the same adapter and address family.
        let mut masks = BTreeMap::new();
        for (index, family, prefix_len, first_octet) in routes {
            let mask = match (prefix_len, first_octet) {
                (0, _) => 3,
                (1, 0) => 1,
                (1, 128) => 2,
                _ => continue,
            };
            *masks.entry((index, family)).or_insert(0) |= mask;
        }
        masks
            .into_iter()
            .filter_map(|(route, mask)| (mask == 3).then_some(route))
            .collect()
    }

    pub(super) fn default_route_conflicts(own_tun_active: bool) -> Result<Vec<String>, String> {
        let mut table = std::ptr::null_mut();
        // IP Helper owns the returned rows until FreeMibTable. Read only the union
        // member for the address family returned in that row.
        unsafe {
            let rc = GetIpForwardTable2(AF_UNSPEC, &mut table);
            if rc != 0 {
                return Err(format!(
                    "failed to read default routes: {}",
                    std::io::Error::from_raw_os_error(rc as i32)
                ));
            }
            struct Table(*mut MIB_IPFORWARD_TABLE2);
            impl Drop for Table {
                fn drop(&mut self) {
                    unsafe {
                        FreeMibTable(self.0.cast());
                    }
                }
            }
            let table = Table(table);
            let rows = std::slice::from_raw_parts(
                std::ptr::addr_of!((*table.0).Table).cast::<MIB_IPFORWARD_ROW2>(),
                (*table.0).NumEntries as usize,
            );
            let routes = rows.iter().filter_map(|r| {
                if r.Loopback || r.ValidLifetime == 0 || r.DestinationPrefix.PrefixLength > 1 {
                    return None;
                }
                let prefix = r.DestinationPrefix.Prefix;
                let family = prefix.si_family;
                let first = match family {
                    AF_INET => prefix.Ipv4.sin_addr.S_un.S_addr.to_ne_bytes()[0],
                    AF_INET6 => prefix.Ipv6.sin6_addr.u.Byte[0],
                    _ => return None,
                };
                Some((r.InterfaceIndex, family, r.DestinationPrefix.PrefixLength, first))
            });
            let mut conflicts = Vec::new();
            for (index, family) in full_tunnel_routes(routes) {
                let mut nic = MIB_IF_ROW2 {
                    InterfaceIndex: index,
                    ..Default::default()
                };
                let rc = GetIfEntry2(&mut nic);
                if rc != 0 {
                    return Err(format!(
                        "failed to read default-route adapter: {}",
                        std::io::Error::from_raw_os_error(rc as i32)
                    ));
                }
                let alias = wide_string(&nic.Alias);
                if nic.OperStatus == IfOperStatusUp
                    && !(own_tun_active && crate::is_routa_tun_device(&alias))
                    && vpn_interface(nic.Type, &wide_string(&nic.Description))
                {
                    let ip = if family == AF_INET { "IPv4" } else { "IPv6" };
                    conflicts.push(format!("{alias} ({ip})"));
                }
            }
            Ok(conflicts)
        }
    }
}

#[cfg(any(unix, test))]
pub(crate) fn is_virtual_tunnel_iface(name: &str) -> bool {
    if crate::is_routa_tun_device(name) {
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
        && !(own_tun_active && crate::is_routa_tun_device(iface))
        && !out.iter().any(|x| x == iface)
    {
        out.push(iface.to_string());
    }
}

#[cfg(any(unix, test))]
pub fn linux_route_conflicts(
    ipv4_proc: &str,
    ipv6_proc: Option<&str>,
    policy_routes_v4: Option<&str>,
    policy_routes_v6: Option<&str>,
    own_tun_active: bool,
) -> Vec<String> {
    let mut out = Vec::new();

    // 1. /proc/net/route: 主路由表 IPv4 默认路由 (0.0.0.0/0) 及 OpenVPN 等 /1 拆分路由 (0.0.0.0/1, 128.0.0.0/1)
    for line in ipv4_proc.lines().skip(1) {
        let cols: Vec<&str> = line.split_whitespace().collect();
        if cols.len() < 8 {
            continue;
        }
        let iface = cols[0];
        let dest = cols[1];
        let flags = u32::from_str_radix(cols[3], 16).unwrap_or(0);
        let mask = cols[7];
        let is_default_or_half = (dest == "00000000"
            && (mask == "00000000"
                || mask.eq_ignore_ascii_case("00000080")
                || mask.eq_ignore_ascii_case("80000000")))
            || ((dest.eq_ignore_ascii_case("00000080") || dest.eq_ignore_ascii_case("80000000"))
                && (mask.eq_ignore_ascii_case("00000080")
                    || mask.eq_ignore_ascii_case("80000000")));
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
            let is_default_or_half = (dest == "00000000000000000000000000000000"
                && prefix_len <= 1)
                || (dest.eq_ignore_ascii_case("80000000000000000000000000000000")
                    && prefix_len == 1);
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
                "default"
                    | "0.0.0.0/0"
                    | "0.0.0.0/1"
                    | "128.0.0.0/1"
                    | "::/0"
                    | "::/1"
                    | "8000::/1"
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

#[cfg(any(unix, test))]
pub fn macos_netstat_route_conflicts(output: &str, own_tun_active: bool) -> Vec<String> {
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

#[cfg(any(unix, test))]
pub fn macos_route_get_interface(output: &str) -> Option<&str> {
    output.lines().find_map(|line| {
        let trimmed = line.trim();
        trimmed
            .strip_prefix("interface:")
            .map(str::trim)
            .filter(|s| !s.is_empty())
    })
}

pub fn check_default_routes(own_tun_active: bool) -> Result<(), String> {
    let conflicts = default_route_conflicts(own_tun_active)?;
    if conflicts.is_empty() {
        Ok(())
    } else {
        Err(format!(
            "default route already owned by {}",
            conflicts.join(", ")
        ))
    }
}

pub fn default_route_conflicts(own_tun_active: bool) -> Result<Vec<String>, String> {
    #[cfg(windows)]
    {
        win::default_route_conflicts(own_tun_active)
    }
    #[cfg(target_os = "linux")]
    {
        let v4_proc = std::fs::read_to_string("/proc/net/route")
            .map_err(|e| format!("failed to read /proc/net/route: {e}"))?;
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
        Ok(linux_route_conflicts(
            &v4_proc,
            v6_proc.as_deref(),
            policy_v4.as_deref(),
            policy_v6.as_deref(),
            own_tun_active,
        ))
    }
    #[cfg(target_os = "macos")]
    {
        if let Ok(output) = std::process::Command::new("netstat").args(["-rn"]).output() {
            if output.status.success() {
                let text = String::from_utf8_lossy(&output.stdout);
                return Ok(macos_netstat_route_conflicts(&text, own_tun_active));
            }
        }
        let mut out = Vec::new();
        for args in [&["-n", "get", "default"][..], &["-n", "get", "-inet6", "default"][..]] {
            if let Ok(output) = std::process::Command::new("route").args(args).output() {
                if output.status.success() {
                    let text = String::from_utf8_lossy(&output.stdout);
                    if let Some(iface) = macos_route_get_interface(&text) {
                        push_foreign_tunnel_conflict(&mut out, iface, own_tun_active);
                    }
                }
            }
        }
        Ok(out)
    }
    #[cfg(not(any(windows, target_os = "linux", target_os = "macos")))]
    {
        let _ = own_tun_active;
        Ok(Vec::new())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(windows)]
    #[test]
    fn distinguishes_full_tunnels_from_lan_bridges_and_split_tunnels() {
        use windows_sys::Win32::NetworkManagement::IpHelper::{IF_TYPE_PPP, IF_TYPE_PROP_VIRTUAL};
        assert!(win::vpn_interface(IF_TYPE_PROP_VIRTUAL, "Tailscale Tunnel"));
        assert!(win::vpn_interface(6, "TAP-Windows Adapter V9"));
        assert!(!win::vpn_interface(6, "Hyper-V Virtual Ethernet Adapter"));
        assert!(!win::vpn_interface(IF_TYPE_PPP, "WAN Miniport (PPPOE)"));
        assert!(win::vpn_interface(IF_TYPE_PPP, "WAN Miniport (L2TP)"));
    }

    #[cfg(windows)]
    #[test]
    fn groups_default_routes_by_interface_and_family() {
        use windows_sys::Win32::Networking::WinSock::{AF_INET, AF_INET6};
        let routes = [
            (1, AF_INET, 1, 0),
            (2, AF_INET, 1, 128),
            (1, AF_INET6, 1, 128),
            (3, AF_INET, 1, 0),
            (3, AF_INET, 1, 128),
            (3, AF_INET, 1, 128),
            (4, AF_INET6, 0, 0),
            (5, AF_INET, 10, 100),
        ];
        assert_eq!(
            win::full_tunnel_routes(routes.into_iter()),
            [(3, AF_INET), (4, AF_INET6)]
        );
    }

    #[test]
    fn linux_route_conflicts_detects_vpn_and_skips_own_tun() {
        let v4 = "\
Iface\tDestination\tGateway\tFlags\tRefCnt\tUse\tMetric\tMask\tMTU\tWindow\tIRTT
eth0\t00000000\t0101A8C0\t0003\t0\t0\t100\t00000000\t0\t0\t0
RoutaTun\t00000000\t00000000\t0001\t0\t0\t0\t00000000\t0\t0\t0
tun0\t00000000\t00000000\t0001\t0\t0\t50\t00000080\t0\t0\t0
";
        let v6 = "\
00000000000000000000000000000000 00 00000000000000000000000000000000 00 00000000000000000000000000000000 00000064 00000001 00000000 00000001 wg0
";
        assert_eq!(
            linux_route_conflicts(v4, Some(v6), None, None, true),
            vec!["tun0", "wg0"]
        );
        assert_eq!(
            linux_route_conflicts(v4, Some(v6), None, None, false),
            vec!["RoutaTun", "tun0", "wg0"]
        );
    }

    #[test]
    fn macos_route_parsers_detect_vpn_and_skip_own_tun() {
        let netstat = "\
Destination        Gateway            Flags               Netif Expire
default            192.168.1.1        UGScg                 en0
0/1                link#12            UCS                 utun1989
128.0/1            link#15            UCS                 utun4
::/0               fe80::1%en0        UGcIg                 en0
";
        assert_eq!(
            macos_netstat_route_conflicts(netstat, true),
            vec!["utun4"]
        );
        assert_eq!(
            macos_netstat_route_conflicts(netstat, false),
            vec!["utun1989", "utun4"]
        );

        let route_get = "\
   route to: default
destination: default
    gateway: 10.0.0.1
  interface: utun3
      flags: <UP,GATEWAY,DONE,STATIC,PRCLONING,GLOBAL>
";
        assert_eq!(macos_route_get_interface(route_get), Some("utun3"));
    }

    #[test]
    #[ignore = "reads the host's live routing table"]
    fn reads_current_default_routes() {
        println!(
            "VPN default routes: {:?}",
            default_route_conflicts(false).unwrap()
        );
    }
}

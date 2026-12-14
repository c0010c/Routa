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
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
enum RouteFamily {
    V4,
    V6,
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
fn normalize_linux_table(raw: &str) -> &str {
    match raw {
        "254" => "main",
        "253" => "default",
        "255" => "local",
        other => other,
    }
}

/// Parse `ip -4/-6 rule show` output and return custom routing table names/IDs
/// that are reachable by general host outbound traffic (excluding narrow per-source,
/// per-destination, non-loopback `iif`, `uidrange`, or positive opt-in `fwmark` split tables).
#[cfg(any(unix, test))]
pub fn parse_linux_global_rule_tables(rules_output: &str) -> std::collections::HashSet<String> {
    let mut active = std::collections::HashSet::new();
    active.insert("main".to_string());
    active.insert("default".to_string());

    for line in rules_output.lines() {
        let body = match line.find(':') {
            Some(idx) => line[idx + 1..].trim(),
            None => line.trim(),
        };
        if body.is_empty() {
            continue;
        }
        let cols: Vec<&str> = body.split_whitespace().collect();
        if cols.is_empty() {
            continue;
        }
        if cols.iter().any(|&c| {
            matches!(
                c,
                "unreachable" | "blackhole" | "prohibit" | "throw" | "nop" | "goto"
            )
        }) {
            continue;
        }
        let Some(pos) = cols.iter().position(|&c| c == "lookup" || c == "table") else {
            continue;
        };
        let Some(&raw_table) = cols.get(pos + 1) else {
            continue;
        };
        let table = normalize_linux_table(raw_table);
        if table == "local" {
            continue;
        }

        // Negated rules (e.g. `not from all fwmark 0xca6c lookup 51820` from wg-quick, or
        // `not from all iif lo lookup 2022` from mihomo/sing-box) match general traffic
        // except the bypass selector.
        if cols[0] == "not" {
            active.insert(table.to_string());
            continue;
        }

        let mut is_catch_all = true;
        let mut i = 0;
        while i < pos {
            match cols[i] {
                "from" => {
                    let src = cols.get(i + 1).copied().unwrap_or("");
                    if !matches!(src, "all" | "0.0.0.0" | "0.0.0.0/0" | "::" | "::/0") {
                        is_catch_all = false;
                        break;
                    }
                    i += 2;
                }
                "to" => {
                    let dst = cols.get(i + 1).copied().unwrap_or("");
                    if !matches!(dst, "all" | "0.0.0.0/0" | "::/0") {
                        is_catch_all = false;
                        break;
                    }
                    i += 2;
                }
                "iif" => {
                    // `from 0.0.0.0 iif lo lookup 2022` is local host traffic in mihomo;
                    // other ingress interfaces (e.g. `iif docker0`) are narrow policy rules.
                    let dev = cols.get(i + 1).copied().unwrap_or("");
                    if dev != "lo" {
                        is_catch_all = false;
                        break;
                    }
                    i += 2;
                }
                "fwmark" | "oif" | "uidrange" | "sport" | "dport" | "ipproto" => {
                    is_catch_all = false;
                    break;
                }
                _ => {
                    i += 1;
                }
            }
        }

        if is_catch_all {
            active.insert(table.to_string());
        }
    }

    active
}

#[cfg(any(unix, test))]
fn ipv4_proc_coverage_mask(dest: &str, mask: &str) -> u8 {
    if dest == "00000000" && mask == "00000000" {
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
    }
}

#[cfg(any(unix, test))]
fn text_prefix_coverage_mask(dst: &str, default_family: RouteFamily) -> Option<(RouteFamily, u8)> {
    match dst {
        "default" => Some((default_family, 3)),
        "0.0.0.0/0" => Some((RouteFamily::V4, 3)),
        "0.0.0.0/1" | "0/1" => Some((RouteFamily::V4, 1)),
        "128.0.0.0/1" | "128.0/1" => Some((RouteFamily::V4, 2)),
        "::/0" => Some((RouteFamily::V6, 3)),
        "::/1" => Some((RouteFamily::V6, 1)),
        "8000::/1" => Some((RouteFamily::V6, 2)),
        _ => None,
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
    linux_route_conflicts_with(
        ipv4_proc,
        ipv6_proc,
        policy_routes_v4,
        policy_routes_v6,
        None,
        None,
        own_tun_active,
        |_| true,
    )
}

#[cfg(any(unix, test))]
#[allow(clippy::too_many_arguments)]
pub fn linux_route_conflicts_with<F>(
    ipv4_proc: &str,
    ipv6_proc: Option<&str>,
    policy_routes_v4: Option<&str>,
    policy_routes_v6: Option<&str>,
    ip_rules_v4: Option<&str>,
    ip_rules_v6: Option<&str>,
    own_tun_active: bool,
    is_iface_up: F,
) -> Vec<String>
where
    F: Fn(&str) -> bool,
{
    use std::collections::BTreeMap;

    let active_v4 = ip_rules_v4.map(parse_linux_global_rule_tables);
    let active_v6 = ip_rules_v6.map(parse_linux_global_rule_tables);

    // Preserve first-seen interface ordering while requiring complete `/0` or
    // paired `0/1 + 128/1` coverage on the same `(table, iface, family)`.
    let mut order: Vec<String> = Vec::new();
    let mut masks: BTreeMap<(String, String, RouteFamily), u8> = BTreeMap::new();
    let mut record = |table: &str, iface: &str, family: RouteFamily, bit: u8| {
        if bit == 0 || iface == "lo" {
            return;
        }
        if !order.iter().any(|x| x == iface) {
            order.push(iface.to_string());
        }
        *masks
            .entry((table.to_string(), iface.to_string(), family))
            .or_insert(0) |= bit;
    };

    // 1. `/proc/net/route`: main IPv4 routing table (`0.0.0.0/0` or paired `0.0.0.0/1` + `128.0.0.0/1`).
    for line in ipv4_proc.lines().skip(1) {
        let cols: Vec<&str> = line.split_whitespace().collect();
        if cols.len() < 8 {
            continue;
        }
        let iface = cols[0];
        let dest = cols[1];
        let flags = u32::from_str_radix(cols[3], 16).unwrap_or(0);
        let mask = cols[7];
        if (flags & 0x1) != 0 {
            let bit = ipv4_proc_coverage_mask(dest, mask);
            record("main", iface, RouteFamily::V4, bit);
        }
    }

    // 2. `/proc/net/ipv6_route`: fallback when `ip -6 route show table all` is unavailable.
    // The proc file merges all kernel fib6 tables without table IDs, so prefer `policy_routes_v6`
    // whenever present so orphaned/narrow custom IPv6 tables can be filtered by `ip -6 rule`.
    if policy_routes_v6.is_none() {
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
                if (flags & 0x1) == 0 || (flags & 0x200) != 0 || iface == "lo" {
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
                record("main", iface, RouteFamily::V6, bit);
            }
        }
    }

    // 3. `ip -4/-6 route show table all`: covers WireGuard / Tailscale / sing-box / mihomo policy tables.
    for (text_opt, default_family, active_tables) in [
        (policy_routes_v4, RouteFamily::V4, active_v4.as_ref()),
        (policy_routes_v6, RouteFamily::V6, active_v6.as_ref()),
    ] {
        let Some(text) = text_opt else {
            continue;
        };
        for line in text.lines() {
            let cols: Vec<&str> = line.split_whitespace().collect();
            if cols.is_empty() || cols.contains(&"linkdown") {
                continue;
            }
            if matches!(
                cols[0],
                "unreachable"
                    | "blackhole"
                    | "prohibit"
                    | "throw"
                    | "broadcast"
                    | "local"
                    | "multicast"
                    | "anycast"
                    | "nat"
            ) {
                continue;
            }
            let dst_token = if cols[0] == "unicast" {
                let Some(&d) = cols.get(1) else {
                    continue;
                };
                d
            } else {
                cols[0]
            };
            let Some((family, bit)) = text_prefix_coverage_mask(dst_token, default_family) else {
                continue;
            };
            let table = cols
                .iter()
                .position(|&c| c == "table")
                .and_then(|p| cols.get(p + 1).copied())
                .map(normalize_linux_table)
                .unwrap_or("main");
            if table == "local" {
                continue;
            }
            if !matches!(table, "main" | "default")
                && active_tables.is_some_and(|set| !set.contains(table))
            {
                continue;
            }
            if let Some(pos) = cols.iter().position(|&c| c == "dev") {
                if let Some(&iface) = cols.get(pos + 1) {
                    record(table, iface, family, bit);
                }
            }
        }
    }

    let full_ifaces: std::collections::HashSet<&str> = masks
        .iter()
        .filter_map(|((_, iface, _), &mask)| (mask == 3).then_some(iface.as_str()))
        .collect();

    let mut out = Vec::new();
    for iface in &order {
        if full_ifaces.contains(iface.as_str()) && is_iface_up(iface) {
            push_foreign_tunnel_conflict(&mut out, iface, own_tun_active);
        }
    }
    out
}

#[cfg(any(unix, test))]
pub fn macos_ifconfig_flags_are_up(output: &str) -> bool {
    let Some(first_line) = output.lines().next() else {
        return false;
    };
    let Some(start) = first_line.find('<') else {
        return false;
    };
    let Some(end) = first_line[start + 1..].find('>') else {
        return false;
    };
    let flags: Vec<&str> = first_line[start + 1..start + 1 + end]
        .split(',')
        .map(str::trim)
        .collect();
    flags.contains(&"UP") && flags.contains(&"RUNNING")
}

#[cfg(any(unix, test))]
pub fn macos_netstat_route_conflicts(output: &str, own_tun_active: bool) -> Vec<String> {
    macos_netstat_route_conflicts_with(output, own_tun_active, |_| true)
}

#[cfg(any(unix, test))]
pub fn macos_netstat_route_conflicts_with<F>(
    output: &str,
    own_tun_active: bool,
    is_iface_up: F,
) -> Vec<String>
where
    F: Fn(&str) -> bool,
{
    use std::collections::BTreeMap;

    let mut current_family = RouteFamily::V4;
    let mut order: Vec<String> = Vec::new();
    let mut masks: BTreeMap<(String, RouteFamily), u8> = BTreeMap::new();

    for line in output.lines() {
        let trimmed = line.trim();
        if trimmed.eq_ignore_ascii_case("Internet:") {
            current_family = RouteFamily::V4;
            continue;
        }
        if trimmed.eq_ignore_ascii_case("Internet6:") {
            current_family = RouteFamily::V6;
            continue;
        }
        let cols: Vec<&str> = trimmed.split_whitespace().collect();
        if cols.len() < 4 {
            continue;
        }
        let inferred_family = if cols[0].contains(':') || cols[1].contains(':') {
            RouteFamily::V6
        } else {
            current_family
        };
        let Some((family, bit)) = text_prefix_coverage_mask(cols[0], inferred_family) else {
            continue;
        };
        // macOS `netstat -rn` columns: Destination(0) Gateway(1) Flags(2) Netif(3) [Expire(4)]
        let flags = cols[2];
        if !flags.contains('U') || flags.contains('R') || flags.contains('B') {
            continue;
        }
        let iface = cols[3];
        if !order.iter().any(|x| x == iface) {
            order.push(iface.to_string());
        }
        *masks.entry((iface.to_string(), family)).or_insert(0) |= bit;
    }

    let full_ifaces: std::collections::HashSet<&str> = masks
        .iter()
        .filter_map(|((iface, _), &mask)| (mask == 3).then_some(iface.as_str()))
        .collect();

    let mut out = Vec::new();
    for iface in &order {
        if full_ifaces.contains(iface.as_str()) && is_iface_up(iface) {
            push_foreign_tunnel_conflict(&mut out, iface, own_tun_active);
        }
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

#[cfg(target_os = "linux")]
fn linux_iface_is_up(iface: &str) -> bool {
    if iface.is_empty() || iface.contains('/') || iface == "." || iface == ".." {
        return false;
    }
    let flags_path = format!("/sys/class/net/{iface}/flags");
    let Ok(raw_flags) = std::fs::read_to_string(flags_path) else {
        return false;
    };
    let hex = raw_flags
        .trim()
        .trim_start_matches("0x")
        .trim_start_matches("0X");
    let Ok(flags) = u32::from_str_radix(hex, 16) else {
        return false;
    };
    if (flags & 0x1) == 0 {
        return false;
    }
    let oper_path = format!("/sys/class/net/{iface}/operstate");
    match std::fs::read_to_string(oper_path) {
        Ok(oper) => matches!(oper.trim(), "up" | "unknown"),
        Err(_) => true,
    }
}

#[cfg(target_os = "macos")]
fn macos_iface_is_up(iface: &str) -> bool {
    if iface.is_empty() {
        return false;
    }
    let Ok(out) = std::process::Command::new("ifconfig").arg(iface).output() else {
        return true;
    };
    if !out.status.success() {
        return false;
    }
    let text = String::from_utf8_lossy(&out.stdout);
    macos_ifconfig_flags_are_up(&text)
}

pub fn default_route_conflicts(own_tun_active: bool) -> Result<Vec<String>, String> {
    #[cfg(windows)]
    {
        win::default_route_conflicts(own_tun_active)
    }
    #[cfg(target_os = "linux")]
    {
        let run_ip = |args: &[&str]| -> Option<String> {
            std::process::Command::new("ip")
                .args(args)
                .output()
                .ok()
                .filter(|o| o.status.success())
                .map(|o| String::from_utf8_lossy(&o.stdout).into_owned())
        };
        let v4_proc = std::fs::read_to_string("/proc/net/route")
            .map_err(|e| format!("failed to read /proc/net/route: {e}"))?;
        let v6_proc = std::fs::read_to_string("/proc/net/ipv6_route").ok();
        let policy_v4 = run_ip(&["-4", "route", "show", "table", "all"]);
        let policy_v6 = run_ip(&["-6", "route", "show", "table", "all"]);
        let rules_v4 = run_ip(&["-4", "rule", "show"]);
        let rules_v6 = run_ip(&["-6", "rule", "show"]);
        Ok(linux_route_conflicts_with(
            &v4_proc,
            v6_proc.as_deref(),
            policy_v4.as_deref(),
            policy_v6.as_deref(),
            rules_v4.as_deref(),
            rules_v6.as_deref(),
            own_tun_active,
            linux_iface_is_up,
        ))
    }
    #[cfg(target_os = "macos")]
    {
        if let Ok(output) = std::process::Command::new("netstat").args(["-rn"]).output() {
            if output.status.success() {
                let text = String::from_utf8_lossy(&output.stdout);
                return Ok(macos_netstat_route_conflicts_with(
                    &text,
                    own_tun_active,
                    macos_iface_is_up,
                ));
            }
        }
        let mut out = Vec::new();
        for args in [
            &["-n", "get", "default"][..],
            &["-n", "get", "-inet6", "default"][..],
        ] {
            if let Ok(output) = std::process::Command::new("route").args(args).output() {
                if output.status.success() {
                    let text = String::from_utf8_lossy(&output.stdout);
                    if let Some(iface) = macos_route_get_interface(&text) {
                        if macos_iface_is_up(iface) {
                            push_foreign_tunnel_conflict(&mut out, iface, own_tun_active);
                        }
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
    fn linux_route_conflicts_requires_paired_halves_active_rules_and_up_iface() {
        // `tun0` owns paired `0.0.0.0/1 + 128.0.0.0/1`, while `tun_half` owns only `0.0.0.0/1`.
        let v4 = "\
Iface\tDestination\tGateway\tFlags\tRefCnt\tUse\tMetric\tMask\tMTU\tWindow\tIRTT
eth0\t00000000\t0101A8C0\t0003\t0\t0\t100\t00000000\t0\t0\t0
RoutaTun\t00000000\t00000000\t0001\t0\t0\t0\t00000000\t0\t0\t0
tun0\t00000000\t00000000\t0001\t0\t0\t50\t00000080\t0\t0\t0
tun0\t00000080\t00000000\t0001\t0\t0\t50\t00000080\t0\t0\t0
tun_half\t00000000\t00000000\t0001\t0\t0\t50\t00000080\t0\t0\t0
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

        // Policy tables: table 51820 (wg-quick `not fwmark`) and table 2022 (mihomo `iif lo`) are
        // global, whereas table 100 (positive `fwmark 0x1`), table 101 (narrow `from`), and
        // orphaned table 999 must not trigger false conflicts; down interfaces are ignored too.
        let policy_v4 = "\
default dev wg0 table 51820 scope link
default via 198.18.0.2 dev Meta table 2022
default dev wg_optin table 100 scope link
default dev wg_subnet table 101 scope link
default dev wg_orphan table 999 scope link
default dev wg_down table 51820 scope link
";
        let rules_v4 = "\
0:\tfrom all lookup local
5270:\tfrom all lookup 52
9000:\tfrom all to 198.18.0.0/30 lookup 2022
9002:\tnot from all iif lo lookup 2022
9002:\tfrom 0.0.0.0 iif lo lookup 2022
10000:\tfrom all fwmark 0x1 lookup 100
10001:\tfrom 192.168.50.0/24 lookup 101
32765:\tnot from all fwmark 0xca6c lookup 51820
32766:\tfrom all lookup main
";
        let conflicts = linux_route_conflicts_with(
            "Iface\tDestination\tGateway\tFlags\tRefCnt\tUse\tMetric\tMask\tMTU\tWindow\tIRTT\n",
            None,
            Some(policy_v4),
            None,
            Some(rules_v4),
            None,
            true,
            |iface| iface != "wg_down",
        );
        assert_eq!(conflicts, vec!["wg0", "Meta"]);
    }

    #[test]
    fn macos_route_parsers_require_paired_halves_and_up_flags() {
        let netstat = "\
Internet:
Destination        Gateway            Flags               Netif Expire
default            192.168.1.1        UGScg                 en0
0/1                link#12            UCS                 utun1989
128.0/1            link#12            UCS                 utun1989
0/1                link#15            UCS                 utun4
128.0/1            link#15            UCS                 utun4
0/1                link#16            UCS                 utun_half
0/1                link#17            UCS                 utun_down
128.0/1            link#17            UCS                 utun_down
Internet6:
::/0               fe80::1%en0        UGcIg                 en0
";
        assert_eq!(
            macos_netstat_route_conflicts_with(netstat, true, |i| i != "utun_down"),
            vec!["utun4"]
        );
        assert_eq!(
            macos_netstat_route_conflicts_with(netstat, false, |i| i != "utun_down"),
            vec!["utun1989", "utun4"]
        );

        assert!(macos_ifconfig_flags_are_up(
            "utun4: flags=8051<UP,POINTOPOINT,RUNNING,MULTICAST> mtu 1500\n"
        ));
        assert!(!macos_ifconfig_flags_are_up(
            "utun4: flags=8010<POINTOPOINT,MULTICAST> mtu 1500\n"
        ));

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

//! Reject an existing full-tunnel VPN before acquiring the default routes.
use std::collections::BTreeMap;
use windows_sys::Win32::{
    NetworkManagement::{IpHelper::*, Ndis::IfOperStatusUp},
    Networking::WinSock::{AF_INET, AF_INET6, AF_UNSPEC},
};

fn wide_string(units: &[u16]) -> String {
    String::from_utf16_lossy(&units[..units.iter().position(|u| *u == 0).unwrap_or(units.len())])
}

fn vpn_interface(kind: u32, description: &str) -> bool {
    let description = description.to_ascii_lowercase();
    matches!(kind, IF_TYPE_TUNNEL | IF_TYPE_PROP_VIRTUAL)
        || (kind == IF_TYPE_PPP
            && ["l2tp", "pptp", "sstp", "ikev2", "vpn"]
                .iter()
                .any(|name| description.contains(name)))
        || ["wintun", "wireguard", "tap-windows", "openvpn", "tailscale", "mihomo", "sing-box"]
            .iter()
            .any(|needle| description.contains(needle))
}

fn full_tunnel_routes(routes: impl Iterator<Item = (u32, u16, u8, u8)>) -> Vec<(u32, u16)> {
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
    masks.into_iter().filter_map(|(route, mask)| (mask == 3).then_some(route)).collect()
}

pub fn check_default_routes(own_tun_active: bool) -> Result<(), String> {
    let conflicts = default_route_conflicts(own_tun_active)?;
    if conflicts.is_empty() {
        Ok(())
    } else {
        Err(format!("default route already owned by {}", conflicts.join(", ")))
    }
}

pub fn default_route_conflicts(own_tun_active: bool) -> Result<Vec<String>, String> {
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
                && !(own_tun_active && alias.eq_ignore_ascii_case("RoutaTun"))
                && vpn_interface(nic.Type, &wide_string(&nic.Description))
            {
                let ip = if family == AF_INET { "IPv4" } else { "IPv6" };
                conflicts.push(format!("{alias} ({ip})"));
            }
        }
        Ok(conflicts)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn distinguishes_full_tunnels_from_lan_bridges_and_split_tunnels() {
        assert!(vpn_interface(IF_TYPE_PROP_VIRTUAL, "Tailscale Tunnel"));
        assert!(vpn_interface(6, "TAP-Windows Adapter V9"));
        assert!(!vpn_interface(6, "Hyper-V Virtual Ethernet Adapter"));
        assert!(!vpn_interface(IF_TYPE_PPP, "WAN Miniport (PPPOE)"));
        assert!(vpn_interface(IF_TYPE_PPP, "WAN Miniport (L2TP)"));
    }

    #[test]
    fn groups_default_routes_by_interface_and_family() {
        let routes = [
            (1, AF_INET, 1, 0), (2, AF_INET, 1, 128), (1, AF_INET6, 1, 128),
            (3, AF_INET, 1, 0), (3, AF_INET, 1, 128), (3, AF_INET, 1, 128),
            (4, AF_INET6, 0, 0), (5, AF_INET, 10, 100),
        ];
        assert_eq!(full_tunnel_routes(routes.into_iter()), [(3, AF_INET), (4, AF_INET6)]);
    }

    #[test]
    #[ignore = "reads the Windows host's live routing table"]
    fn reads_current_default_routes() {
        println!("VPN default routes: {:?}", default_route_conflicts(false).unwrap());
    }
}

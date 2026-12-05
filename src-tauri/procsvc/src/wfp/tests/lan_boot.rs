use super::*;

#[test]
fn protection_has_runtime_and_boot_copies_on_matching_address_families() {
    for (layer, ipv4) in [true, false, true, false].into_iter().enumerate() {
        for boot in [false, true] {
            let rules: Vec<_> = PROTECTION
                .iter()
                .filter(|r| r.layer == layer && r.boot == boot)
                .map(|r| r.kind)
                .collect();
            assert!(rules.contains(&Kind::Block) && rules.contains(&Kind::Loopback));
            let nets: Vec<_> = rules
                .iter()
                .filter_map(|k| match k {
                    Kind::Lan(n) => Some(n),
                    _ => None,
                })
                .collect();
            assert_eq!(nets.len(), if ipv4 { 6 } else { 3 });
            assert!(nets.iter().all(|net| matches!(net, IpNet::V4(_)) == ipv4));
            for addr in [
                "1.1.1.1",
                "172.32.0.1",
                "100.64.0.1",
                "198.18.0.4",
                "2001:4860::1",
            ] {
                let addr: std::net::IpAddr = addr.parse().unwrap();
                assert!(nets.iter().all(|net| !net.contains(&addr)));
            }
        }
    }
}

/// ROUTA_TEST_LAN_DNS 指向本机可用的非回环局域网 DNS。
#[test]
#[ignore = "needs admin and ROUTA_TEST_LAN_DNS"]
fn lan_and_boot_survive_service_session_and_unbind() {
    let _serial = serial();
    let _cleanup = Cleanup;
    let path = std::env::current_exe().unwrap();
    let exe = path.to_str().unwrap();
    let dns: std::net::SocketAddr = std::env::var("ROUTA_TEST_LAN_DNS")
        .unwrap()
        .parse()
        .unwrap();
    assert!(PROTECTION
        .iter()
        .any(|p| matches!(p.kind, Kind::Lan(n) if n.contains(&dns.ip()))));
    let lan_works = |id| udp_echo_retry(&udp_sock(&dns.to_string()), id, 3).is_some();
    let public: std::net::SocketAddr = "223.5.5.5:443".parse().unwrap();
    let physical = || std::net::TcpStream::connect_timeout(&public, Duration::from_secs(3));
    assert!(lan_works(10));
    physical().expect("外网阳性对照");
    let mut w = open().unwrap();
    // 模拟升级前的 4 层持久阻断和回环规则。升级应一次性补齐开机和 LAN 规则。
    w.ensure(exe, &placements(&[Kind::Block, Kind::Loopback], false))
        .unwrap();
    assert_eq!(w.filters_for(exe, true).unwrap().len(), 8);
    assert!(
        !udp_echo(&udp_sock(&dns.to_string()), 11),
        "应实际走局域网而非回环"
    );
    w.ensure_block(exe).unwrap();
    let ids = |w: &Wfp| {
        let mut ids: Vec<_> = w
            .filters_for(exe, true)
            .unwrap()
            .into_iter()
            .map(|f| f.id)
            .collect();
        ids.sort_unstable();
        ids
    };
    let before = ids(&w);
    assert_eq!(before.len(), 52);
    assert_eq!(
        w.filters_for(exe, true)
            .unwrap()
            .iter()
            .filter(|f| f.boot)
            .count(),
        26
    );
    // 直接核对系统返回的地址条件（同时覆盖运行时与开机副本）。
    for (layer, key) in LAYERS.iter().enumerate() {
        let mut seen = 0;
        Wfp::owned_filters(&w.persistent, *key, |f| unsafe {
            let Some(Kind::Lan(net)) = kind_of(&from_wide(f.displayData.name)) else {
                return;
            };
            assert_eq!(f.action.r#type, FWP_ACTION_PERMIT);
            assert_eq!(f.numFilterConditions, 2);
            let conditions = std::slice::from_raw_parts(f.filterCondition, 2);
            assert!(conditions
                .iter()
                .any(|c| same_guid(&c.fieldKey, &FWPM_CONDITION_ALE_APP_ID)));
            let remote = conditions
                .iter()
                .find(|c| same_guid(&c.fieldKey, &FWPM_CONDITION_IP_REMOTE_ADDRESS))
                .unwrap();
            assert_eq!(remote.matchType, FWP_MATCH_EQUAL);
            match net {
                IpNet::V4(n) => {
                    assert_eq!(remote.conditionValue.r#type, FWP_V4_ADDR_MASK);
                    let mask = *remote.conditionValue.Anonymous.v4AddrMask;
                    assert_eq!(std::net::Ipv4Addr::from(mask.addr), n.network());
                    assert_eq!(std::net::Ipv4Addr::from(mask.mask), n.netmask());
                }
                IpNet::V6(n) => {
                    assert_eq!(remote.conditionValue.r#type, FWP_V6_ADDR_MASK);
                    let mask = *remote.conditionValue.Anonymous.v6AddrMask;
                    assert_eq!(std::net::Ipv6Addr::from(mask.addr), n.network());
                    assert_eq!(mask.prefixLength, n.prefix_len());
                }
            }
            seen += 1;
        })
        .unwrap();
        assert_eq!(seen, [12, 6, 12, 6][layer]);
    }
    assert!(lan_works(20));
    assert_eq!(physical().unwrap_err().raw_os_error(), Some(10013));
    drop(w);
    let mut w = open().unwrap();
    w.ensure_block(exe).unwrap();
    assert_eq!(ids(&w), before, "重开会话应复用全部过滤器");
    assert!(lan_works(30));
    assert_eq!(physical().unwrap_err().raw_os_error(), Some(10013));
    w.remove_block(exe).unwrap();
    assert!(ids(&w).is_empty());
    physical().expect("解除阻断后公网恢复");
    // 验证组件卸载路径也会清除开机对象。
    w.ensure_block(exe).unwrap();
    w.cleanup_all().unwrap();
    assert!(w.list_any_layer().unwrap().is_empty());
}

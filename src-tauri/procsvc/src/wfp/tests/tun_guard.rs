use super::{open, serial, udp_echo, udp_echo_retry, udp_sock, Cleanup, Guard};
use serde_json::json;
use std::io::{self, BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream, UdpSocket};
use std::process::{Child, Command};
use std::time::{Duration, Instant};

const PHYSICAL_TCP: &str = "223.5.5.5:443";
const PHYSICAL_DNS: &str = "223.5.5.5:53";
const TIMEOUT: Duration = Duration::from_secs(3);

struct TestCore(Child);

impl Drop for TestCore {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

fn connect(target: &str) -> io::Result<TcpStream> {
    TcpStream::connect_timeout(&target.parse().unwrap(), TIMEOUT)
}

// 只有通过 TUN 内配置的 HTTP CONNECT 节点才能读到这个字节。
fn serve_connect(stream: TcpStream) -> io::Result<()> {
    stream.set_read_timeout(Some(TIMEOUT))?;
    let mut reader = BufReader::new(stream);
    let mut line = String::new();
    if reader.read_line(&mut line)? == 0 || !line.starts_with("CONNECT ") {
        return Ok(());
    }
    loop {
        line.clear();
        if reader.read_line(&mut line)? == 0 {
            return Ok(());
        }
        if line == "\r\n" {
            break;
        }
    }
    reader
        .get_mut()
        .write_all(b"HTTP/1.1 200 Connection Established\r\n\r\n")?;
    let mut byte = [0];
    reader.read_exact(&mut byte)?;
    reader.get_mut().write_all(&byte)
}

fn via_tun(target: &str) -> io::Result<()> {
    let mut s = connect(target)?;
    s.set_read_timeout(Some(TIMEOUT))?;
    s.write_all(b"G")?;
    let mut reply = [0];
    s.read_exact(&mut reply)?;
    assert_eq!(reply, *b"G");
    Ok(())
}

/// 在物理接口可直达上述测试地址的 Windows 上，用 ROUTA_TEST_MIHOMO 指定待测内核。
/// 测试自行启动和终止该内核；只路由两个文档测试地址。测试 WFP provider 与产品隔离。
#[test]
#[ignore = "requires admin, ROUTA_TEST_MIHOMO, and an unused RoutaTun alias"]
fn only_tun_permitted_across_core_exit() {
    let _serial = serial();
    let exe = std::env::current_exe().unwrap();
    let exe = exe.to_str().unwrap();
    let binary = std::env::var_os("ROUTA_TEST_MIHOMO").expect("set ROUTA_TEST_MIHOMO");
    let dir = tempfile::tempdir().unwrap();
    let _cleanup = Cleanup;
    let wfp = open().unwrap();
    assert!(wfp.tun_luid().is_none(), "RoutaTun 已被占用");
    let proxy = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = proxy.local_addr().unwrap().port();
    let config = json!({
        "ipv6": true,
        "tun": { "enable": true, "device": "RoutaTun", "stack": "gvisor",
            "auto-route": true, "strict-route": true, "auto-detect-interface": true,
            "dns-mode": "disabled", "inet6-address": ["fdfe:dcba:9876::1/126"],
            "route-address": ["192.0.2.93/32", "2001:db8::93/128"],
            "dns-hijack": ["192.0.2.93:53", "[2001:db8::93]:53"] },
        "dns": {"enable": true, "enhanced-mode": "fake-ip", "nameserver": ["127.0.0.1:9"]},
        "proxies": [{"type":"http", "name":"fixture", "server":"127.0.0.1","port":port}],
        "find-process-mode": "always",
        "rules": [format!("PROCESS-PATH,{exe},fixture"), "MATCH,REJECT"]
    });
    std::fs::write(dir.path().join("config.yaml"), config.to_string()).unwrap();
    let mut core = TestCore(
        Command::new(binary)
            .arg("-d")
            .arg(dir.path())
            .spawn()
            .unwrap(),
    );
    std::thread::scope(|scope| {
        // 非阻塞 accept 使测试断言失败时也能收回监听线程。
        let (stop, stopped) = std::sync::mpsc::channel::<()>();
        proxy.set_nonblocking(true).unwrap();
        scope.spawn(move || loop {
            match proxy.accept() {
                Ok((stream, _)) => {
                    stream.set_nonblocking(false).unwrap();
                    let _ = serve_connect(stream);
                }
                Err(e) if e.kind() == io::ErrorKind::WouldBlock => {}
                Err(e) => panic!("fixture accept: {e}"),
            }
            if stopped.recv_timeout(Duration::from_millis(10))
                != Err(std::sync::mpsc::RecvTimeoutError::Timeout)
            {
                break;
            }
        });
        let deadline = Instant::now() + Duration::from_secs(12);
        while wfp.tun_luid().is_none() || via_tun("192.0.2.93:18080").is_err() {
            assert!(
                core.0.try_wait().unwrap().is_none() && Instant::now() < deadline,
                "TUN 未就绪"
            );
            std::thread::sleep(Duration::from_millis(100));
        }
        connect(PHYSICAL_TCP).expect("物理 TCP 基线");
        let physical_udp = udp_sock(PHYSICAL_DNS);
        assert!(
            udp_echo_retry(&physical_udp, 100, 3).is_some(),
            "物理 UDP 基线"
        );
        // Upgrade a v7-style persisted proxy rule. Start with an existing block
        // and reopen WFP as the new service would after the old service exits.
        use crate::{persist, reconcile::Reconciler, server::Server, tcpkill::TcpKiller};
        use routa_procsvc_proto::{Action, DesiredState};
        let mut old = wfp;
        old.ensure_block(exe).unwrap();
        drop(old);
        let state_path = dir.path().join(persist::STATE_FILE);
        let legacy = json!({"routa_pid":std::process::id(),"rules":[{
            "id":"test","kind":"Path","exe_path":exe,"on_fault":"Block","reset_on_change":false,
            "action":{"Proxy":{"kind":"Socks5","host":"127.0.0.1","port":7890}}
        }]});
        std::fs::write(&state_path, legacy.to_string()).unwrap();
        let rec = Reconciler::new(open().unwrap(), TcpKiller);
        let service = Server::boot(rec, state_path.clone(), "test".into(), false);
        assert_eq!(
            connect(PHYSICAL_TCP).unwrap_err().raw_os_error(),
            Some(10013)
        );
        assert!(!udp_echo(&physical_udp, 180));
        assert_eq!(
            connect("192.0.2.93:18080").unwrap_err().raw_os_error(),
            Some(10013)
        );
        // The service rejects itself as an Apply target. Use its WFP reconciler
        // directly for the test executable, with exactly the desktop's new rule.
        drop(service);
        let mut state: DesiredState = persist::load(&state_path).unwrap();
        state.rules[0].action = Action::Tun;
        let mut rec = Reconciler::new(open().unwrap(), TcpKiller);
        assert!(rec.apply(state.rules.clone()).is_empty());
        assert!(rec.apply(state.rules.clone()).is_empty());
        assert_eq!(rec.guard().permits_for(exe).unwrap().len(), 4);

        for (tcp, udp, local) in [
            ("192.0.2.93:18080", "192.0.2.93:53", "0.0.0.0:0"),
            ("[2001:db8::93]:18080", "[2001:db8::93]:53", "[::]:0"),
        ] {
            via_tun(tcp).expect("经 TUN 完成 TCP 往返");
            let socket = UdpSocket::bind(local).unwrap();
            socket.connect(udp).unwrap();
            assert!(udp_echo(&socket, 200), "经 TUN 收到 DNS 应答");
        }
        assert_eq!(
            connect(PHYSICAL_TCP).unwrap_err().raw_os_error(),
            Some(10013)
        );
        assert!(!udp_echo(&physical_udp, 300), "已授权的物理 UDP 套接字仍通");
        eprintln!("TUN 在线：IPv4/IPv6 TCP 与 UDP 往返成功，物理出口被阻断");

        core.0.kill().unwrap();
        core.0.wait().unwrap();
        let deadline = Instant::now() + Duration::from_secs(10);
        while rec.guard().tun_luid().is_some() {
            assert!(Instant::now() < deadline, "内核退出后 TUN 未释放");
            std::thread::sleep(Duration::from_millis(100));
        }
        // 刻意保留原动态会话与旧 LUID 的放行，覆盖服务尚未来得及刷新的一刻。
        assert_eq!(
            connect(PHYSICAL_TCP).unwrap_err().raw_os_error(),
            Some(10013)
        );
        assert!(!udp_echo(&physical_udp, 301));
        assert_eq!(
            connect("192.0.2.93:18080").unwrap_err().raw_os_error(),
            Some(10013)
        );
        eprintln!("内核已终止：旧 TUN 放行仍在，回落物理路由时仍被阻断");
        drop(rec);
        assert_eq!(
            connect(PHYSICAL_TCP).unwrap_err().raw_os_error(),
            Some(10013)
        );
        let mut wfp = open().unwrap();
        assert!(wfp.permits_for(exe).unwrap().is_empty());
        wfp.remove_block(exe).unwrap();
        connect(PHYSICAL_TCP).expect("解除阻断后物理 TCP 恢复");
        assert!(udp_echo_retry(&udp_sock(PHYSICAL_DNS), 400, 3).is_some());
        drop(stop);
    });
}

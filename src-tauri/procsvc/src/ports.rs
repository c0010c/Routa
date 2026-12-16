//! 特权端口监听归属查询与本地回环控制连接四元组归属核验。

use std::collections::BTreeMap;
#[cfg(any(target_os = "linux", test))]
use std::collections::HashMap;
#[cfg(any(target_os = "linux", target_os = "macos", test))]
use std::collections::HashSet;

use routa_procsvc_proto::{Response, MAX_LISTENING_OWNER_PORTS};

pub(crate) fn listening_owners_response(ports: &[u16]) -> Response {
    if ports.len() > MAX_LISTENING_OWNER_PORTS {
        return Response::Error(format!(
            "too many ports requested: {} > {}",
            ports.len(),
            MAX_LISTENING_OWNER_PORTS
        ));
    }
    if ports.is_empty() {
        return Response::ListeningOwners(BTreeMap::new());
    }
    Response::ListeningOwners(listening_owners(ports))
}

#[cfg(windows)]
pub(crate) fn listening_owners(ports: &[u16]) -> BTreeMap<u16, u32> {
    use windows_sys::Win32::NetworkManagement::IpHelper::{
        GetExtendedTcpTable, MIB_TCP6ROW_OWNER_PID, MIB_TCPROW_OWNER_PID,
        TCP_TABLE_OWNER_PID_LISTENER,
    };

    fn table(family: u32) -> Vec<(u16, u32)> {
        let mut size: u32 = 0;
        let mut buf: Vec<u8> = Vec::new();
        for _ in 0..8 {
            let rc = unsafe {
                GetExtendedTcpTable(
                    if buf.is_empty() {
                        std::ptr::null_mut()
                    } else {
                        buf.as_mut_ptr().cast()
                    },
                    &mut size,
                    0,
                    family,
                    TCP_TABLE_OWNER_PID_LISTENER,
                    0,
                )
            };
            match rc {
                0 => {
                    if buf.len() < 4 {
                        return Vec::new();
                    }
                    let count = u32::from_ne_bytes(buf[0..4].try_into().unwrap()) as usize;
                    let rows = &buf[4..];
                    let mut out = Vec::with_capacity(count);
                    for i in 0..count {
                        if family == 2 {
                            let sz = std::mem::size_of::<MIB_TCPROW_OWNER_PID>();
                            if (i + 1) * sz > rows.len() {
                                break;
                            }
                            let row: MIB_TCPROW_OWNER_PID =
                                unsafe { std::ptr::read_unaligned(rows[i * sz..].as_ptr().cast()) };
                            out.push((u16::from_be(row.dwLocalPort as u16), row.dwOwningPid));
                        } else {
                            let sz = std::mem::size_of::<MIB_TCP6ROW_OWNER_PID>();
                            if (i + 1) * sz > rows.len() {
                                break;
                            }
                            let row: MIB_TCP6ROW_OWNER_PID = unsafe {
                                std::ptr::read_unaligned(rows[i * sz..].as_ptr().cast())
                            };
                            out.push((u16::from_be(row.dwLocalPort as u16), row.dwOwningPid));
                        }
                    }
                    return out;
                }
                122 => buf = vec![0u8; size as usize], // ERROR_INSUFFICIENT_BUFFER
                _ => return Vec::new(),
            }
        }
        Vec::new()
    }

    const AF_INET: u32 = 2;
    const AF_INET6: u32 = 23;
    let mut out = BTreeMap::new();
    for family in [AF_INET, AF_INET6] {
        for (port, pid) in table(family) {
            if ports.contains(&port) {
                out.entry(port).or_insert(pid);
            }
        }
    }
    out
}

#[cfg(windows)]
pub(crate) fn owns_established_loopback(
    pid: u32,
    server_port: u16,
    client_port: u16,
) -> Result<bool, String> {
    let loopback = u32::from_ne_bytes([127, 0, 0, 1]);
    Ok(crate::tcpkill::tcp_rows()?.iter().any(|r| {
        r.dwOwningPid == pid
            && r.dwLocalAddr == loopback
            && r.dwRemoteAddr == loopback
            && u16::from_be(r.dwLocalPort as u16) == server_port
            && u16::from_be(r.dwRemotePort as u16) == client_port
            && r.dwState == 5
    }))
}

#[cfg(target_os = "macos")]
mod macos_imp {
    use super::*;
    use libproc::libproc::file_info::{pidfdinfo, ListFDs, ProcFDInfo, ProcFDType};
    use libproc::libproc::net_info::{InSockInfo, SocketFDInfo, SocketInfoKind, TcpSIState};
    use libproc::libproc::proc_pid::listpidinfo;
    use libproc::processes::{pids_by_type, ProcFilter};

    const PROC_PIDLISTFDS: libc::c_int = 1;
    const INI_IPV4: u8 = 0x1;
    const INI_IPV6: u8 = 0x2;

    extern "C" {
        fn proc_pidinfo(
            pid: libc::c_int,
            flavor: libc::c_int,
            arg: u64,
            buffer: *mut libc::c_void,
            buffersize: libc::c_int,
        ) -> libc::c_int;
    }

    /// 先通过 `proc_pidinfo(..., NULL, 0)` 查询真实 FD 字节数并预留 +64 余量，避免写死 256 截断高并发连接。
    pub(super) fn pid_fds(pid: u32) -> Option<Vec<ProcFDInfo>> {
        let needed =
            unsafe { proc_pidinfo(pid as libc::c_int, PROC_PIDLISTFDS, 0, std::ptr::null_mut(), 0) };
        if needed <= 0 {
            return None;
        }
        let elem = std::mem::size_of::<ProcFDInfo>().max(1);
        let max_fds = ((needed as usize) / elem).saturating_add(64).min(65_536);
        listpidinfo::<ListFDs>(pid as i32, max_fds).ok()
    }

    fn addr_bytes(ini: &InSockInfo) -> ([u8; 16], [u8; 16]) {
        assert_eq!(std::mem::size_of_val(&ini.insi_laddr), 16);
        assert_eq!(std::mem::size_of_val(&ini.insi_faddr), 16);
        // SAFETY: `insi_laddr` and `insi_faddr` are 16-byte `#[repr(C)]` unions populated by `proc_pidfdinfo`.
        unsafe {
            (
                std::ptr::read(std::ptr::addr_of!(ini.insi_laddr).cast::<[u8; 16]>()),
                std::ptr::read(std::ptr::addr_of!(ini.insi_faddr).cast::<[u8; 16]>()),
            )
        }
    }

    fn is_loopback_endpoints(ini: &InSockInfo) -> bool {
        let (lbytes, fbytes) = addr_bytes(ini);
        if (ini.insi_vflag & INI_IPV4) != 0 {
            return lbytes[12..16] == [127, 0, 0, 1] && fbytes[12..16] == [127, 0, 0, 1];
        }
        if (ini.insi_vflag & INI_IPV6) != 0 {
            let is_lo6 = |a: [u8; 16]| {
                a == std::net::Ipv6Addr::LOCALHOST.octets()
                    || a == [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0xff, 0xff, 127, 0, 0, 1]
            };
            return is_lo6(lbytes) && is_lo6(fbytes);
        }
        false
    }

    fn pid_listens_on_tcp_port(pid: u32, target_port: u16) -> bool {
        let Some(fds) = pid_fds(pid) else {
            return false;
        };
        for fd in fds {
            if fd.proc_fdtype != ProcFDType::Socket as u32 {
                continue;
            }
            let Ok(sock) = pidfdinfo::<SocketFDInfo>(pid as i32, fd.proc_fd) else {
                continue;
            };
            if sock.psi.soi_kind != SocketInfoKind::Tcp as i32 {
                continue;
            }
            let tcp = unsafe { sock.psi.soi_proto.pri_tcp };
            if tcp.tcpsi_state != TcpSIState::Listen as i32 {
                continue;
            }
            if u16::from_be(tcp.tcpsi_ini.insi_lport as u16) == target_port {
                return true;
            }
        }
        false
    }

    /// XNU `proc_listpids(PROC_ALL_PIDS)` prepends newly `fork()`ed processes at the head of
    /// `allproc` (newest PID first) and PIDs can also wrap around. During the window between
    /// `fork()` and `execve()` (before `FD_CLOEXEC` closes inherited descriptors), a transient
    /// child temporarily shares its parent's listening socket FDs. Walk up `pbi_ppid` while the
    /// parent also holds the same listening TCP port so ownership always resolves to the true
    /// owning parent process.
    fn resolve_root_listener_owner(mut pid: u32, port: u16) -> u32 {
        use libproc::libproc::bsd_info::BSDInfo;
        use libproc::libproc::proc_pid::pidinfo;

        for _ in 0..4 {
            let Ok(info) = pidinfo::<BSDInfo>(pid as i32, 0) else {
                break;
            };
            let ppid = info.pbi_ppid;
            if ppid <= 1 || ppid == pid || !pid_listens_on_tcp_port(ppid, port) {
                break;
            }
            pid = ppid;
        }
        pid
    }

    pub(super) fn listening_owners(ports: &[u16]) -> BTreeMap<u16, u32> {
        let wanted: HashSet<u16> = ports.iter().copied().collect();
        let mut out = BTreeMap::new();
        if wanted.is_empty() {
            return out;
        }
        let Ok(mut pids) = pids_by_type(ProcFilter::All) else {
            return out;
        };
        pids.sort_unstable();
        pids.dedup();
        for pid in pids {
            if pid == 0 {
                continue;
            }
            let Some(fds) = pid_fds(pid) else {
                continue;
            };
            for fd in fds {
                if fd.proc_fdtype != ProcFDType::Socket as u32 {
                    continue;
                }
                let Ok(sock) = pidfdinfo::<SocketFDInfo>(pid as i32, fd.proc_fd) else {
                    continue;
                };
                if sock.psi.soi_kind != SocketInfoKind::Tcp as i32 {
                    continue;
                }
                let tcp = unsafe { sock.psi.soi_proto.pri_tcp };
                if tcp.tcpsi_state != TcpSIState::Listen as i32 {
                    continue;
                }
                let port = u16::from_be(tcp.tcpsi_ini.insi_lport as u16);
                if wanted.contains(&port) && !out.contains_key(&port) {
                    out.insert(port, resolve_root_listener_owner(pid, port));
                }
            }
            if out.len() >= wanted.len() {
                break;
            }
        }
        out
    }

    pub(super) fn owns_established_loopback(
        pid: u32,
        server_port: u16,
        client_port: u16,
    ) -> Result<bool, String> {
        let Some(fds) = pid_fds(pid) else {
            return Ok(false);
        };
        for fd in fds {
            if fd.proc_fdtype != ProcFDType::Socket as u32 {
                continue;
            }
            let Ok(sock) = pidfdinfo::<SocketFDInfo>(pid as i32, fd.proc_fd) else {
                continue;
            };
            if sock.psi.soi_kind != SocketInfoKind::Tcp as i32 {
                continue;
            }
            let tcp = unsafe { sock.psi.soi_proto.pri_tcp };
            if tcp.tcpsi_state != TcpSIState::Established as i32 {
                continue;
            }
            let lport = u16::from_be(tcp.tcpsi_ini.insi_lport as u16);
            let fport = u16::from_be(tcp.tcpsi_ini.insi_fport as u16);
            if lport == server_port
                && fport == client_port
                && is_loopback_endpoints(&tcp.tcpsi_ini)
            {
                return Ok(true);
            }
        }
        Ok(false)
    }
}

#[cfg(target_os = "macos")]
pub(crate) fn listening_owners(ports: &[u16]) -> BTreeMap<u16, u32> {
    macos_imp::listening_owners(ports)
}

#[cfg(target_os = "macos")]
pub(crate) fn owns_established_loopback(
    pid: u32,
    server_port: u16,
    client_port: u16,
) -> Result<bool, String> {
    macos_imp::owns_established_loopback(pid, server_port, client_port)
}

#[cfg(any(target_os = "linux", test))]
fn parse_proc_net_tcp_listen(
    content: &str,
    wanted: &HashSet<u16>,
) -> (HashSet<u16>, HashMap<u64, Vec<u16>>) {
    let mut listening = HashSet::new();
    let mut inodes: HashMap<u64, Vec<u16>> = HashMap::new();
    for line in content.lines().skip(1) {
        let cols: Vec<&str> = line.split_whitespace().collect();
        if cols.len() < 10 || cols[3] != "0A" {
            continue;
        }
        let Some((_, port_hex)) = cols[1].rsplit_once(':') else {
            continue;
        };
        let Ok(port) = u16::from_str_radix(port_hex, 16) else {
            continue;
        };
        if !wanted.contains(&port) {
            continue;
        }
        listening.insert(port);
        if let Ok(inode) = cols[9].parse::<u64>() {
            if inode != 0 {
                inodes.entry(inode).or_default().push(port);
            }
        }
    }
    (listening, inodes)
}

#[cfg(any(target_os = "linux", test))]
fn is_proc_loopback_addr(ip_hex: &str, is_ipv6: bool) -> bool {
    if !is_ipv6 {
        if ip_hex.len() != 8 {
            return false;
        }
        return u32::from_str_radix(ip_hex, 16)
            .ok()
            .map(u32::to_ne_bytes)
            == Some([127, 0, 0, 1]);
    }
    if ip_hex.len() != 32 {
        return false;
    }
    let mut octets = [0u8; 16];
    for i in 0..4 {
        let Ok(word) = u32::from_str_radix(&ip_hex[i * 8..(i + 1) * 8], 16) else {
            return false;
        };
        octets[i * 4..(i + 1) * 4].copy_from_slice(&word.to_ne_bytes());
    }
    octets == std::net::Ipv6Addr::LOCALHOST.octets()
        || octets == [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0xff, 0xff, 127, 0, 0, 1]
}

#[cfg(any(target_os = "linux", test))]
fn parse_proc_net_tcp_established_loopback(
    content: &str,
    is_ipv6: bool,
    server_port: u16,
    client_port: u16,
) -> HashSet<u64> {
    let mut inodes = HashSet::new();
    for line in content.lines().skip(1) {
        let cols: Vec<&str> = line.split_whitespace().collect();
        if cols.len() < 10 || cols[3] != "01" {
            continue;
        }
        let (Some((lip, lport_hex)), Some((rip, rport_hex))) =
            (cols[1].rsplit_once(':'), cols[2].rsplit_once(':'))
        else {
            continue;
        };
        let (Ok(lport), Ok(rport)) = (
            u16::from_str_radix(lport_hex, 16),
            u16::from_str_radix(rport_hex, 16),
        ) else {
            continue;
        };
        if lport != server_port || rport != client_port {
            continue;
        }
        if !is_proc_loopback_addr(lip, is_ipv6) || !is_proc_loopback_addr(rip, is_ipv6) {
            continue;
        }
        if let Ok(inode) = cols[9].parse::<u64>() {
            if inode != 0 {
                inodes.insert(inode);
            }
        }
    }
    inodes
}

#[cfg(any(target_os = "linux", test))]
fn parse_socket_inode(link: &str) -> Option<u64> {
    link.strip_prefix("socket:[")
        .and_then(|s| s.strip_suffix(']'))
        .and_then(|s| s.parse::<u64>().ok())
}

#[cfg(target_os = "linux")]
pub(crate) fn listening_owners(ports: &[u16]) -> BTreeMap<u16, u32> {
    let wanted: HashSet<u16> = ports.iter().copied().collect();
    let mut listening = HashSet::new();
    let mut inodes: HashMap<u64, Vec<u16>> = HashMap::new();
    for proc_path in ["/proc/net/tcp", "/proc/net/tcp6"] {
        if let Ok(content) = std::fs::read_to_string(proc_path) {
            let (l, map) = parse_proc_net_tcp_listen(&content, &wanted);
            listening.extend(l);
            for (inode, ps) in map {
                inodes.entry(inode).or_default().extend(ps);
            }
        }
    }
    if listening.is_empty() {
        return BTreeMap::new();
    }
    let mut out = BTreeMap::new();
    if !inodes.is_empty() {
        if let Ok(entries) = std::fs::read_dir("/proc") {
            for entry in entries.flatten() {
                let name = entry.file_name();
                let Some(pid) = name.to_str().and_then(|s| s.parse::<u32>().ok()) else {
                    continue;
                };
                let Ok(fds) = std::fs::read_dir(entry.path().join("fd")) else {
                    continue;
                };
                for fd in fds.flatten() {
                    let Ok(target) = std::fs::read_link(fd.path()) else {
                        continue;
                    };
                    let Some(inode) = target.to_str().and_then(parse_socket_inode) else {
                        continue;
                    };
                    if let Some(matched_ports) = inodes.get(&inode) {
                        for &p in matched_ports {
                            out.entry(p).or_insert(pid);
                        }
                    }
                }
                if out.len() >= listening.len() {
                    break;
                }
            }
        }
    }
    let unresolved: HashSet<u16> = listening
        .into_iter()
        .filter(|p| !out.contains_key(p))
        .collect();
    if !unresolved.is_empty() {
        let mut still_listening = HashSet::new();
        for proc_path in ["/proc/net/tcp", "/proc/net/tcp6"] {
            if let Ok(content) = std::fs::read_to_string(proc_path) {
                let (l, _) = parse_proc_net_tcp_listen(&content, &unresolved);
                still_listening.extend(l);
            }
        }
        for port in still_listening {
            out.entry(port).or_insert(0);
        }
    }
    out
}

#[cfg(target_os = "linux")]
pub(crate) fn owns_established_loopback(
    pid: u32,
    server_port: u16,
    client_port: u16,
) -> Result<bool, String> {
    let mut target_inodes = HashSet::new();
    for (proc_path, is_ipv6) in [("/proc/net/tcp", false), ("/proc/net/tcp6", true)] {
        if let Ok(content) = std::fs::read_to_string(proc_path) {
            target_inodes.extend(parse_proc_net_tcp_established_loopback(
                &content,
                is_ipv6,
                server_port,
                client_port,
            ));
        }
    }
    if target_inodes.is_empty() {
        return Ok(false);
    }
    let Ok(fds) = std::fs::read_dir(format!("/proc/{pid}/fd")) else {
        return Ok(false);
    };
    for fd in fds.flatten() {
        let Ok(target) = std::fs::read_link(fd.path()) else {
            continue;
        };
        if let Some(inode) = target.to_str().and_then(parse_socket_inode) {
            if target_inodes.contains(&inode) {
                return Ok(true);
            }
        }
    }
    Ok(false)
}

#[cfg(not(any(windows, target_os = "linux", target_os = "macos")))]
pub(crate) fn listening_owners(_ports: &[u16]) -> BTreeMap<u16, u32> {
    BTreeMap::new()
}

#[cfg(not(any(windows, target_os = "linux", target_os = "macos")))]
pub(crate) fn owns_established_loopback(
    _pid: u32,
    _server_port: u16,
    _client_port: u16,
) -> Result<bool, String> {
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::{Ipv4Addr, TcpListener, TcpStream};

    #[test]
    fn rejects_oversized_port_batch() {
        let too_many = vec![80u16; MAX_LISTENING_OWNER_PORTS + 1];
        assert!(matches!(
            listening_owners_response(&too_many),
            Response::Error(_)
        ));
        assert_eq!(
            listening_owners_response(&[]),
            Response::ListeningOwners(BTreeMap::new())
        );
    }

    #[test]
    fn resolves_live_listener_and_established_four_tuple() {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        let server_port = listener.local_addr().unwrap().port();
        let me = std::process::id();

        let owners = listening_owners(&[server_port]);
        assert_eq!(owners.get(&server_port), Some(&me));

        let client = TcpStream::connect((Ipv4Addr::LOCALHOST, server_port)).unwrap();
        let client_port = client.local_addr().unwrap().port();
        let (_accepted, _) = listener.accept().unwrap();

        assert!(owns_established_loopback(me, server_port, client_port).unwrap());
        assert!(!owns_established_loopback(me, server_port, client_port.wrapping_add(1)).unwrap());
        assert!(!owns_established_loopback(me.saturating_add(999_999), server_port, client_port).unwrap());
    }

    #[test]
    fn parses_linux_proc_net_tcp_listen_and_established_loopback() {
        let lo_hex = format!("{:08X}", u32::from_ne_bytes([127, 0, 0, 1]));
        let lan_hex = format!("{:08X}", u32::from_ne_bytes([192, 168, 1, 5]));
        let sample = format!(
            "  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode\n\
               0: {lo_hex}:2382 00000000:0000 0A 00000000:00000000 00:00000000 00000000     0        0 41001 1 0 100 0\n\
               1: {lo_hex}:2382 {lo_hex}:C350 01 00000000:00000000 00:00000000 00000000     0        0 41002 1 0 20 4\n\
               2: {lan_hex}:2382 {lan_hex}:C350 01 00000000:00000000 00:00000000 00000000     0        0 41003 1 0 20 4\n"
        );
        let wanted = HashSet::from([0x2382]);
        let (listen, map) = parse_proc_net_tcp_listen(&sample, &wanted);
        assert!(listen.contains(&0x2382));
        assert_eq!(map.get(&41001), Some(&vec![0x2382]));

        let est = parse_proc_net_tcp_established_loopback(&sample, false, 0x2382, 0xC350);
        assert_eq!(est, HashSet::from([41002]));
        assert_eq!(parse_socket_inode("socket:[41002]"), Some(41002));
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn dynamic_fd_listing_handles_more_than_256_open_fds() {
        // Hold >260 files open before creating the target listener so its FD > 256.
        let mut guards = Vec::with_capacity(270);
        for _ in 0..270 {
            guards.push(std::fs::File::open("/dev/null").unwrap());
        }
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        let port = listener.local_addr().unwrap().port();
        let owners = listening_owners(&[port]);
        assert_eq!(owners.get(&port), Some(&std::process::id()));
        drop(guards);
    }
}

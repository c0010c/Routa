//! Which process owns a TCP LISTEN socket on a port (spike S5: mihomo answers
//! 204 even when a listener failed to bind, so owners must be checked).

use std::collections::HashMap;
#[cfg(any(target_os = "linux", target_os = "macos", test))]
use std::collections::HashSet;
use std::sync::{Arc, Mutex};

pub trait PortOwners: Send + Sync {
    /// For each requested port that has a TCP LISTEN socket (any local
    /// address, IPv4 or IPv6), the owning PID. Ports without one are absent.
    fn listening_owners(&self, ports: &[u16]) -> HashMap<u16, u32>;

    /// Immediate query without L2 deferral: used when verifying whether a retiring
    /// privileged core has released its port or whether a port is already occupied.
    fn listening_owners_immediate(&self, ports: &[u16]) -> HashMap<u16, u32> {
        self.listening_owners(ports)
    }
}

/// Test double with a fixed port -> pid table.
#[derive(Debug, Default)]
pub struct FakePortOwners(pub Mutex<HashMap<u16, u32>>);

impl PortOwners for FakePortOwners {
    fn listening_owners(&self, ports: &[u16]) -> HashMap<u16, u32> {
        let table = self.0.lock().unwrap();
        ports
            .iter()
            .filter_map(|p| table.get(p).map(|pid| (*p, *pid)))
            .collect()
    }
}

#[cfg(windows)]
#[derive(Debug, Default, Clone, Copy)]
pub struct WindowsPortOwners;

#[cfg(windows)]
impl WindowsPortOwners {
    /// Reads the whole listener table for one address family.
    fn table(family: u32) -> Vec<(u16, u32)> {
        use windows_sys::Win32::NetworkManagement::IpHelper::{
            GetExtendedTcpTable, MIB_TCP6ROW_OWNER_PID, MIB_TCPROW_OWNER_PID,
            TCP_TABLE_OWNER_PID_LISTENER,
        };

        let mut size: u32 = 0;
        let mut buf: Vec<u8> = Vec::new();
        // The table can grow between calls; retry a few times.
        for _ in 0..8 {
            // SAFETY: buf has at least `size` bytes (empty buf with size 0 only
            // asks for the required size).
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
                    let count = u32::from_ne_bytes(buf[0..4].try_into().unwrap()) as usize;
                    let rows = &buf[4..];
                    let mut out = Vec::with_capacity(count);
                    for i in 0..count {
                        // Rows are packed after the u32 count; read unaligned.
                        if family == 2 {
                            let sz = std::mem::size_of::<MIB_TCPROW_OWNER_PID>();
                            let row: MIB_TCPROW_OWNER_PID =
                                unsafe { std::ptr::read_unaligned(rows[i * sz..].as_ptr().cast()) };
                            out.push((u16::from_be(row.dwLocalPort as u16), row.dwOwningPid));
                        } else {
                            let sz = std::mem::size_of::<MIB_TCP6ROW_OWNER_PID>();
                            let row: MIB_TCP6ROW_OWNER_PID =
                                unsafe { std::ptr::read_unaligned(rows[i * sz..].as_ptr().cast()) };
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
}

#[cfg(windows)]
impl PortOwners for WindowsPortOwners {
    fn listening_owners(&self, ports: &[u16]) -> HashMap<u16, u32> {
        const AF_INET: u32 = 2;
        const AF_INET6: u32 = 23;
        let mut out = HashMap::new();
        for family in [AF_INET, AF_INET6] {
            for (port, pid) in Self::table(family) {
                if ports.contains(&port) {
                    out.entry(port).or_insert(pid);
                }
            }
        }
        out
    }
}

/// Parses Linux `/proc/net/tcp` or `/proc/net/tcp6` text for `TCP_LISTEN` (`0A`)
/// entries matching `wanted` ports. Returns:
/// - `listening`: every requested port observed in `LISTEN` state
/// - `inodes`: map from non-zero socket inode to the requested ports using it
#[cfg(any(target_os = "linux", test))]
fn parse_proc_net_tcp(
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

/// Extracts the socket inode number from a `/proc/<pid>/fd/<n>` symlink target
/// such as `socket:[12345]`.
#[cfg(any(target_os = "linux", test))]
fn parse_socket_inode(link: &str) -> Option<u64> {
    link.strip_prefix("socket:[")
        .and_then(|s| s.strip_suffix(']'))
        .and_then(|s| s.parse::<u64>().ok())
}

/// Parses macOS `/usr/sbin/netstat -an -p tcp` output and returns all local ports
/// currently in `LISTEN` state.
#[cfg(any(target_os = "macos", test))]
fn parse_netstat_tcp_listen(output: &str) -> HashSet<u16> {
    let mut ports = HashSet::new();
    for line in output.lines() {
        let cols: Vec<&str> = line.split_whitespace().collect();
        if cols.len() < 6 || !cols[0].starts_with("tcp") {
            continue;
        }
        if cols.last().copied() != Some("LISTEN") {
            continue;
        }
        // macOS netstat formats local addresses as `<ip>.<port>` or `*.<port>`.
        if let Some((_, port_str)) = cols[3].rsplit_once('.') {
            if let Ok(port) = port_str.parse::<u16>() {
                ports.insert(port);
            }
        }
    }
    ports
}

#[cfg(target_os = "linux")]
#[derive(Debug, Default, Clone, Copy)]
pub struct LinuxPortOwners;

#[cfg(target_os = "linux")]
impl PortOwners for LinuxPortOwners {
    fn listening_owners(&self, ports: &[u16]) -> HashMap<u16, u32> {
        if ports.is_empty() {
            return HashMap::new();
        }
        let wanted: HashSet<u16> = ports.iter().copied().collect();
        let mut listening = HashSet::new();
        let mut inodes: HashMap<u64, Vec<u16>> = HashMap::new();
        for proc_path in ["/proc/net/tcp", "/proc/net/tcp6"] {
            if let Ok(content) = std::fs::read_to_string(proc_path) {
                let (l, map) = parse_proc_net_tcp(&content, &wanted);
                listening.extend(l);
                for (inode, ps) in map {
                    inodes.entry(inode).or_default().extend(ps);
                }
            }
        }
        if listening.is_empty() {
            return HashMap::new();
        }

        let mut out = HashMap::new();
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
        // Any port confirmed LISTEN in /proc/net/tcp{,6} whose fd is unreadable
        // (e.g. owned by root / another user) is reported with sentinel PID 0.
        for port in listening {
            out.entry(port).or_insert(0);
        }
        out
    }
}

#[cfg(target_os = "macos")]
#[derive(Debug, Default)]
pub struct MacOsPortOwners {
    /// Tracks when each requested port was first unseen in the L1 libproc fast path.
    /// Once unseen for >= 300ms, the L2 read-only `netstat` slow path checks for
    /// cross-user / root LISTEN sockets and reports them as sentinel PID 0.
    unseen_since: Mutex<HashMap<u16, std::time::Instant>>,
}

#[cfg(target_os = "macos")]
impl MacOsPortOwners {
    const L2_TRIGGER_DELAY: std::time::Duration = std::time::Duration::from_millis(300);
    const STALE_ENTRY_TTL: std::time::Duration = std::time::Duration::from_secs(5);

    fn scan_libproc(wanted: &HashSet<u16>) -> HashMap<u16, u32> {
        use libproc::libproc::file_info::{pidfdinfo, ListFDs, ProcFDInfo, ProcFDType};
        use libproc::libproc::net_info::{SocketFDInfo, SocketInfoKind, TcpSIState};
        use libproc::libproc::proc_pid::listpidinfo;
        use libproc::processes::{pids_by_type, ProcFilter};

        const PROC_PIDLISTFDS: libc::c_int = 1;
        extern "C" {
            fn proc_pidinfo(
                pid: libc::c_int,
                flavor: libc::c_int,
                arg: u64,
                buffer: *mut libc::c_void,
                buffersize: libc::c_int,
            ) -> libc::c_int;
        }

        let mut out = HashMap::new();
        if wanted.is_empty() {
            return out;
        }
        let Ok(mut pids) = pids_by_type(ProcFilter::All) else {
            return out;
        };
        // XNU `proc_listpids(PROC_ALL_PIDS)` returns newest forked PIDs first; sort ascending
        // and walk `pbi_ppid` on matches so transient `fork()`-pre-`execve()` children never
        // shadow the true owning parent process.
        pids.sort_unstable();
        pids.dedup();

        let list_fds_for = |target_pid: u32| -> Option<Vec<ProcFDInfo>> {
            let needed = unsafe {
                proc_pidinfo(
                    target_pid as libc::c_int,
                    PROC_PIDLISTFDS,
                    0,
                    std::ptr::null_mut(),
                    0,
                )
            };
            if needed <= 0 {
                return None;
            }
            let elem = std::mem::size_of::<ProcFDInfo>().max(1);
            let max_fds = ((needed as usize) / elem).saturating_add(64).min(65_536);
            listpidinfo::<ListFDs>(target_pid as i32, max_fds).ok()
        };

        let pid_listens_on = |target_pid: u32, target_port: u16| -> bool {
            let Some(fds) = list_fds_for(target_pid) else {
                return false;
            };
            for fd in fds {
                if fd.proc_fdtype != ProcFDType::Socket as u32 {
                    continue;
                }
                let Ok(sock) = pidfdinfo::<SocketFDInfo>(target_pid as i32, fd.proc_fd) else {
                    continue;
                };
                if sock.psi.soi_kind != SocketInfoKind::Tcp as i32 {
                    continue;
                }
                let tcp = unsafe { sock.psi.soi_proto.pri_tcp };
                if tcp.tcpsi_state == TcpSIState::Listen as i32
                    && u16::from_be(tcp.tcpsi_ini.insi_lport as u16) == target_port
                {
                    return true;
                }
            }
            false
        };

        let resolve_root_owner = |mut cur_pid: u32, port: u16| -> u32 {
            use libproc::libproc::bsd_info::BSDInfo;
            use libproc::libproc::proc_pid::pidinfo;
            for _ in 0..4 {
                let Ok(info) = pidinfo::<BSDInfo>(cur_pid as i32, 0) else {
                    break;
                };
                let ppid = info.pbi_ppid;
                if ppid <= 1 || ppid == cur_pid || !pid_listens_on(ppid, port) {
                    break;
                }
                cur_pid = ppid;
            }
            cur_pid
        };

        for pid in pids {
            if pid == 0 {
                continue;
            }
            let Some(fds) = list_fds_for(pid) else {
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
                // SAFETY: `soi_kind == SocketInfoKind::Tcp` guarantees `pri_tcp` is active.
                let tcp = unsafe { sock.psi.soi_proto.pri_tcp };
                if tcp.tcpsi_state != TcpSIState::Listen as i32 {
                    continue;
                }
                let port = u16::from_be(tcp.tcpsi_ini.insi_lport as u16);
                if wanted.contains(&port) && !out.contains_key(&port) {
                    out.insert(port, resolve_root_owner(pid, port));
                }
            }
            if out.len() >= wanted.len() {
                break;
            }
        }
        out
    }

    fn scan_netstat_listen() -> HashSet<u16> {
        let Ok(out) = std::process::Command::new("/usr/sbin/netstat")
            .args(["-an", "-p", "tcp"])
            .output()
        else {
            return HashSet::new();
        };
        if !out.status.success() {
            return HashSet::new();
        }
        parse_netstat_tcp_listen(&String::from_utf8_lossy(&out.stdout))
    }

    /// Microsecond in-process probe: attempts a temporary non-`SO_REUSEADDR` wildcard TCP
    /// `bind` (without `listen`) on IPv4 `0.0.0.0:port` and IPv6 `[::]:port` (`IPV6_V6ONLY`).
    /// On XNU, if both wildcard binds succeed, no process (even `root`) holds a TCP listener
    /// on `port`, avoiding spawning `/usr/sbin/netstat` for genuinely free ports.
    fn port_may_have_foreign_listener(port: u16) -> bool {
        if port == 0 {
            return false;
        }
        unsafe {
            let fd4 = libc::socket(libc::AF_INET, libc::SOCK_STREAM, 0);
            if fd4 < 0 {
                return true;
            }
            let _ = libc::fcntl(fd4, libc::F_SETFD, libc::FD_CLOEXEC);
            let mut sa4: libc::sockaddr_in = std::mem::zeroed();
            sa4.sin_len = std::mem::size_of::<libc::sockaddr_in>() as u8;
            sa4.sin_family = libc::AF_INET as libc::sa_family_t;
            sa4.sin_port = port.to_be();
            sa4.sin_addr.s_addr = 0;
            let rc4 = libc::bind(
                fd4,
                (&sa4 as *const libc::sockaddr_in).cast(),
                std::mem::size_of::<libc::sockaddr_in>() as libc::socklen_t,
            );
            libc::close(fd4);
            if rc4 != 0 {
                return true;
            }

            let fd6 = libc::socket(libc::AF_INET6, libc::SOCK_STREAM, 0);
            if fd6 < 0 {
                let err = std::io::Error::last_os_error().raw_os_error();
                return !matches!(err, Some(libc::EAFNOSUPPORT | libc::EPROTONOSUPPORT));
            }
            let _ = libc::fcntl(fd6, libc::F_SETFD, libc::FD_CLOEXEC);
            let one: libc::c_int = 1;
            let _ = libc::setsockopt(
                fd6,
                libc::IPPROTO_IPV6,
                libc::IPV6_V6ONLY,
                (&one as *const libc::c_int).cast(),
                std::mem::size_of::<libc::c_int>() as libc::socklen_t,
            );
            let mut sa6: libc::sockaddr_in6 = std::mem::zeroed();
            sa6.sin6_len = std::mem::size_of::<libc::sockaddr_in6>() as u8;
            sa6.sin6_family = libc::AF_INET6 as libc::sa_family_t;
            sa6.sin6_port = port.to_be();
            let rc6 = libc::bind(
                fd6,
                (&sa6 as *const libc::sockaddr_in6).cast(),
                std::mem::size_of::<libc::sockaddr_in6>() as libc::socklen_t,
            );
            libc::close(fd6);
            rc6 != 0
        }
    }
}

#[cfg(target_os = "macos")]
impl PortOwners for MacOsPortOwners {
    fn listening_owners(&self, ports: &[u16]) -> HashMap<u16, u32> {
        if ports.is_empty() {
            return HashMap::new();
        }
        let wanted: HashSet<u16> = ports.iter().copied().collect();
        let mut out = Self::scan_libproc(&wanted);
        let now = std::time::Instant::now();

        let mut need_l2 = Vec::new();
        {
            let mut unseen = self.unseen_since.lock().unwrap_or_else(|e| e.into_inner());
            unseen.retain(|p, t| wanted.contains(p) || now.duration_since(*t) < Self::STALE_ENTRY_TTL);
            for &port in &wanted {
                if out.contains_key(&port) {
                    unseen.remove(&port);
                } else {
                    let first = *unseen.entry(port).or_insert(now);
                    if now.duration_since(first) >= Self::L2_TRIGGER_DELAY {
                        need_l2.push(port);
                    }
                }
            }
        }

        if !need_l2.is_empty() {
            let listening = Self::scan_netstat_listen();
            for port in need_l2 {
                if listening.contains(&port) {
                    out.entry(port).or_insert(0);
                }
            }
        }
        out
    }

    fn listening_owners_immediate(&self, ports: &[u16]) -> HashMap<u16, u32> {
        if ports.is_empty() {
            return HashMap::new();
        }
        let wanted: HashSet<u16> = ports.iter().copied().collect();
        let mut out = Self::scan_libproc(&wanted);
        let suspect: Vec<u16> = wanted
            .iter()
            .copied()
            .filter(|p| !out.contains_key(p) && Self::port_may_have_foreign_listener(*p))
            .collect();
        if !suspect.is_empty() {
            let listening = Self::scan_netstat_listen();
            for port in suspect {
                if listening.contains(&port) {
                    out.entry(port).or_insert(0);
                }
            }
        }
        out
    }
}

#[cfg(not(any(windows, target_os = "linux", target_os = "macos")))]
#[derive(Debug, Default, Clone, Copy)]
pub struct NoopPortOwners;

#[cfg(not(any(windows, target_os = "linux", target_os = "macos")))]
impl PortOwners for NoopPortOwners {
    fn listening_owners(&self, _ports: &[u16]) -> HashMap<u16, u32> {
        HashMap::new()
    }
}

/// Platform-default [`PortOwners`] implementation.
pub fn default_port_owners() -> Arc<dyn PortOwners> {
    #[cfg(windows)]
    {
        Arc::new(WindowsPortOwners)
    }
    #[cfg(target_os = "linux")]
    {
        Arc::new(LinuxPortOwners)
    }
    #[cfg(target_os = "macos")]
    {
        Arc::new(MacOsPortOwners::default())
    }
    #[cfg(not(any(windows, target_os = "linux", target_os = "macos")))]
    {
        Arc::new(NoopPortOwners)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fake_returns_only_requested_known_ports() {
        let fake = FakePortOwners(Mutex::new(HashMap::from([(1, 10), (2, 20)])));
        let got = fake.listening_owners(&[2, 3]);
        assert_eq!(got, HashMap::from([(2, 20)]));
    }

    #[test]
    fn parse_proc_net_tcp_extracts_listen_ports_and_inodes() {
        let sample = "\
  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode
   0: 0100007F:2382 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 54321 1 0000000000000000 100 0 0 10 0
   1: 00000000:1EC9 00000000:0000 0A 00000000:00000000 00:00000000 00000000     0        0 99999 1 0000000000000000 100 0 0 10 0
   2: 0100007F:1EC9 0100007F:C350 01 00000000:00000000 00:00000000 00000000  1000        0 11111 1 0000000000000000 100 0 0 10 0
   3: 0100007F:1F90 00000000:0000 06 00000000:00000000 00:00000000 00000000  1000        0 0 0 0000000000000000
";
        let wanted = HashSet::from([9090, 7881, 8080, 9999]);
        let (listening, inodes) = parse_proc_net_tcp(sample, &wanted);
        // 0x2382 = 9090, 0x1EC9 = 7881, 0x1F90 = 8080 (st=06 TIME_WAIT must be ignored)
        assert_eq!(listening, HashSet::from([9090, 7881]));
        assert_eq!(inodes.get(&54321), Some(&vec![9090]));
        assert_eq!(inodes.get(&99999), Some(&vec![7881]));
        assert!(!inodes.contains_key(&11111));
        assert_eq!(parse_socket_inode("socket:[54321]"), Some(54321));
        assert_eq!(parse_socket_inode("pipe:[54321]"), None);
    }

    #[test]
    fn parse_netstat_tcp_listen_handles_ipv4_ipv6_and_wildcard() {
        let sample = "\
Active Internet connections (including servers)
Proto Recv-Q Send-Q  Local Address          Foreign Address        (state)
tcp4       0      0  127.0.0.1.9090         *.*                    LISTEN
tcp46      0      0  *.7881                 *.*                    LISTEN
tcp6       0      0  ::1.7890               *.*                    LISTEN
tcp6       0      0  fe80::1%lo0.8080       *.*                    LISTEN
tcp4       0      0  127.0.0.1.7881         127.0.0.1.51234        ESTABLISHED
tcp4       0      0  127.0.0.1.9091         127.0.0.1.51235        TIME_WAIT
";
        let ports = parse_netstat_tcp_listen(sample);
        assert_eq!(ports, HashSet::from([9090, 7881, 7890, 8080]));
    }

    #[cfg(windows)]
    #[test]
    #[ignore = "binds a real socket and reads the system TCP table"]
    fn real_port_owner_matches_own_listener() {
        let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = l.local_addr().unwrap().port();
        let owners = WindowsPortOwners.listening_owners(&[port]);
        assert_eq!(owners.get(&port), Some(&std::process::id()));
    }
}

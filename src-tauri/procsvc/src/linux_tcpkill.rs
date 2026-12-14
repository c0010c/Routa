//! Linux `ConnKiller` implementation using `NETLINK_SOCK_DIAG` + `SOCK_DESTROY`
//! (the same kernel mechanism as `ss -K`).
//!
//! Resets both IPv4 and IPv6 `ESTABLISHED` TCP connections belonging to
//! processes matched by [`crate::paths::reset_hits`].

use std::collections::HashSet;
use std::fs;
use std::io;
use std::os::fd::{FromRawFd, OwnedFd};

use crate::engine::ConnKiller;
use crate::paths::{exe_of_pid, reset_hits};

const NETLINK_SOCK_DIAG: libc::c_int = 4;
const SOCK_DIAG_BY_FAMILY: u16 = 20;
const SOCK_DESTROY: u16 = 21;

const NLMSG_ERROR: u16 = 2;
const NLMSG_DONE: u16 = 3;

const NLM_F_REQUEST: u16 = 0x01;
const NLM_F_ACK: u16 = 0x04;
const NLM_F_DUMP: u16 = 0x300;

const TCP_ESTABLISHED: u32 = 1;
const TCP_ESTABLISHED_MASK: u32 = 1 << TCP_ESTABLISHED;

#[repr(C)]
#[derive(Clone, Copy, Default)]
struct NlMsgHdr {
    nlmsg_len: u32,
    nlmsg_type: u16,
    nlmsg_flags: u16,
    nlmsg_seq: u32,
    nlmsg_pid: u32,
}

#[repr(C)]
#[derive(Clone, Copy, Default)]
struct NlMsgErr {
    error: i32,
    msg: NlMsgHdr,
}

#[repr(C)]
#[derive(Clone, Copy, Default)]
struct InetDiagSockId {
    idiag_sport: u16,
    idiag_dport: u16,
    idiag_src: [u32; 4],
    idiag_dst: [u32; 4],
    idiag_if: u32,
    idiag_cookie: [u32; 2],
}

#[repr(C)]
#[derive(Clone, Copy, Default)]
struct InetDiagReqV2 {
    sdiag_family: u8,
    sdiag_protocol: u8,
    idiag_ext: u8,
    pad: u8,
    idiag_states: u32,
    id: InetDiagSockId,
}

#[repr(C)]
#[derive(Clone, Copy, Default)]
struct InetDiagMsg {
    idiag_family: u8,
    idiag_state: u8,
    idiag_timer: u8,
    idiag_retrans: u8,
    id: InetDiagSockId,
    idiag_expires: u32,
    idiag_rqueue: u32,
    idiag_wqueue: u32,
    idiag_uid: u32,
    idiag_inode: u32,
}

#[repr(C)]
struct SockDiagRequest {
    hdr: NlMsgHdr,
    req: InetDiagReqV2,
}

pub struct LinuxConnKiller;

/// Collect PIDs whose executable image matches `exe` per [`reset_hits`].
pub fn pids_for_exe(exe: &str, path_rule_exes: &[String]) -> Vec<u32> {
    let mut pids = Vec::new();
    let Ok(entries) = fs::read_dir("/proc") else {
        return pids;
    };
    for entry in entries.flatten() {
        let Some(pid) = entry
            .file_name()
            .to_str()
            .and_then(|s| s.parse::<u32>().ok())
        else {
            continue;
        };
        if let Some(pid_exe) = exe_of_pid(pid) {
            if reset_hits(exe, path_rule_exes, &pid_exe) {
                pids.push(pid);
            }
        }
    }
    pids
}

fn socket_inodes_for_pids(pids: &[u32]) -> HashSet<u32> {
    let mut inodes = HashSet::new();
    for &pid in pids {
        let Ok(fds) = fs::read_dir(format!("/proc/{pid}/fd")) else {
            continue;
        };
        for entry in fds.flatten() {
            let Ok(target) = fs::read_link(entry.path()) else {
                continue;
            };
            if let Some(s) = target.to_str() {
                if let Some(inner) = s.strip_prefix("socket:[").and_then(|r| r.strip_suffix(']')) {
                    if let Ok(ino) = inner.parse::<u32>() {
                        inodes.insert(ino);
                    }
                }
            }
        }
    }
    inodes
}

fn open_netlink_sock_diag() -> io::Result<OwnedFd> {
    let fd = unsafe {
        libc::socket(
            libc::AF_NETLINK,
            libc::SOCK_DGRAM | libc::SOCK_CLOEXEC,
            NETLINK_SOCK_DIAG,
        )
    };
    if fd < 0 {
        return Err(io::Error::last_os_error());
    }
    let owned = unsafe { OwnedFd::from_raw_fd(fd) };

    // Avoid hanging forever if the kernel stops replying.
    let tv = libc::timeval {
        tv_sec: 2,
        tv_usec: 0,
    };
    unsafe {
        libc::setsockopt(
            fd,
            libc::SOL_SOCKET,
            libc::SO_RCVTIMEO,
            (&tv as *const libc::timeval).cast(),
            std::mem::size_of::<libc::timeval>() as libc::socklen_t,
        );
    }
    Ok(owned)
}

fn nlmsg_align(len: usize) -> usize {
    (len + 3) & !3
}

fn dump_matching_sockets(
    fd: i32,
    family: u8,
    target_inodes: &HashSet<u32>,
    seq: u32,
) -> io::Result<Vec<InetDiagSockId>> {
    let msg = SockDiagRequest {
        hdr: NlMsgHdr {
            nlmsg_len: std::mem::size_of::<SockDiagRequest>() as u32,
            nlmsg_type: SOCK_DIAG_BY_FAMILY,
            nlmsg_flags: NLM_F_REQUEST | NLM_F_DUMP,
            nlmsg_seq: seq,
            nlmsg_pid: 0,
        },
        req: InetDiagReqV2 {
            sdiag_family: family,
            sdiag_protocol: libc::IPPROTO_TCP as u8,
            idiag_ext: 0,
            pad: 0,
            idiag_states: TCP_ESTABLISHED_MASK,
            id: InetDiagSockId::default(),
        },
    };

    let sent = unsafe {
        libc::send(
            fd,
            (&msg as *const SockDiagRequest).cast(),
            std::mem::size_of::<SockDiagRequest>(),
            0,
        )
    };
    if sent < 0 {
        return Err(io::Error::last_os_error());
    }

    let mut matched = Vec::new();
    let mut buf = vec![0u8; 32 * 1024];
    let hdr_size = std::mem::size_of::<NlMsgHdr>();
    let diag_size = std::mem::size_of::<InetDiagMsg>();

    loop {
        let n = unsafe { libc::recv(fd, buf.as_mut_ptr().cast(), buf.len(), 0) };
        if n < 0 {
            return Err(io::Error::last_os_error());
        }
        let n = n as usize;
        if n == 0 {
            break;
        }
        let mut off = 0usize;
        while off + hdr_size <= n {
            let hdr: NlMsgHdr = unsafe { std::ptr::read_unaligned(buf.as_ptr().add(off).cast()) };
            let msg_len = hdr.nlmsg_len as usize;
            if msg_len < hdr_size || off + msg_len > n {
                break;
            }
            if hdr.nlmsg_type == NLMSG_DONE {
                return Ok(matched);
            }
            if hdr.nlmsg_type == NLMSG_ERROR {
                if msg_len >= hdr_size + std::mem::size_of::<NlMsgErr>() {
                    let err: NlMsgErr = unsafe {
                        std::ptr::read_unaligned(buf.as_ptr().add(off + hdr_size).cast())
                    };
                    if err.error != 0 {
                        return Err(io::Error::from_raw_os_error(-err.error));
                    }
                }
                return Ok(matched);
            }
            if hdr.nlmsg_type == SOCK_DIAG_BY_FAMILY && msg_len >= hdr_size + diag_size {
                let diag: InetDiagMsg = unsafe {
                    std::ptr::read_unaligned(buf.as_ptr().add(off + hdr_size).cast())
                };
                if target_inodes.contains(&diag.idiag_inode) {
                    matched.push(diag.id);
                }
            }
            off += nlmsg_align(msg_len);
        }
    }
    Ok(matched)
}

fn destroy_socket(fd: i32, family: u8, id: InetDiagSockId, seq: u32) -> io::Result<()> {
    let msg = SockDiagRequest {
        hdr: NlMsgHdr {
            nlmsg_len: std::mem::size_of::<SockDiagRequest>() as u32,
            nlmsg_type: SOCK_DESTROY,
            nlmsg_flags: NLM_F_REQUEST | NLM_F_ACK,
            nlmsg_seq: seq,
            nlmsg_pid: 0,
        },
        req: InetDiagReqV2 {
            sdiag_family: family,
            sdiag_protocol: libc::IPPROTO_TCP as u8,
            idiag_ext: 0,
            pad: 0,
            idiag_states: TCP_ESTABLISHED_MASK,
            id,
        },
    };
    let sent = unsafe {
        libc::send(
            fd,
            (&msg as *const SockDiagRequest).cast(),
            std::mem::size_of::<SockDiagRequest>(),
            0,
        )
    };
    if sent < 0 {
        return Err(io::Error::last_os_error());
    }

    let mut buf = [0u8; 4096];
    let n = unsafe { libc::recv(fd, buf.as_mut_ptr().cast(), buf.len(), 0) };
    if n < 0 {
        return Err(io::Error::last_os_error());
    }
    let hdr_size = std::mem::size_of::<NlMsgHdr>();
    if (n as usize) >= hdr_size + std::mem::size_of::<NlMsgErr>() {
        let hdr: NlMsgHdr = unsafe { std::ptr::read_unaligned(buf.as_ptr().cast()) };
        if hdr.nlmsg_type == NLMSG_ERROR {
            let err: NlMsgErr =
                unsafe { std::ptr::read_unaligned(buf.as_ptr().add(hdr_size).cast()) };
            if err.error != 0 {
                return Err(io::Error::from_raw_os_error(-err.error));
            }
        }
    }
    Ok(())
}

impl ConnKiller for LinuxConnKiller {
    fn reset_ipv4_tcp(&mut self, exe: &str, path_rule_exes: &[String]) -> Result<u32, String> {
        let pids = pids_for_exe(exe, path_rule_exes);
        if pids.is_empty() {
            return Ok(0);
        }
        let inodes = socket_inodes_for_pids(&pids);
        if inodes.is_empty() {
            return Ok(0);
        }

        let sock = open_netlink_sock_diag()
            .map_err(|e| format!("failed to open NETLINK_SOCK_DIAG: {e}"))?;
        let raw_fd = std::os::fd::AsRawFd::as_raw_fd(&sock);

        let mut seq = 1u32;
        let mut destroyed = 0u32;
        let mut denied = 0u32;
        let mut other_err = 0u32;

        for family in [libc::AF_INET as u8, libc::AF_INET6 as u8] {
            let sockets = match dump_matching_sockets(raw_fd, family, &inodes, seq) {
                Ok(list) => list,
                Err(e) if e.raw_os_error() == Some(libc::EAFNOSUPPORT) => continue,
                Err(e) => return Err(format!("SOCK_DIAG dump failed (family {family}): {e}")),
            };
            seq = seq.wrapping_add(1);

            for id in sockets {
                match destroy_socket(raw_fd, family, id, seq) {
                    Ok(()) => destroyed += 1,
                    Err(e) if e.raw_os_error() == Some(libc::ENOENT) => {}
                    Err(e)
                        if matches!(
                            e.raw_os_error(),
                            Some(libc::EPERM) | Some(libc::EACCES)
                        ) =>
                    {
                        denied += 1;
                    }
                    Err(_) => other_err += 1,
                }
                seq = seq.wrapping_add(1);
            }
        }

        if destroyed == 0 && denied > 0 && other_err == 0 {
            return Err("connection reset denied: CAP_NET_ADMIN required".into());
        }
        Ok(destroyed)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn uapi_struct_sizes_match_linux_kernel() {
        assert_eq!(std::mem::size_of::<NlMsgHdr>(), 16);
        assert_eq!(std::mem::size_of::<InetDiagSockId>(), 48);
        assert_eq!(std::mem::size_of::<InetDiagReqV2>(), 56);
        assert_eq!(std::mem::size_of::<InetDiagMsg>(), 72);
    }

    #[test]
    fn finds_own_pid_and_respects_path_rule_exclusion() {
        let me = std::env::current_exe().unwrap();
        let me_str = me.to_string_lossy().into_owned();
        assert!(pids_for_exe(&me_str, &[]).contains(&std::process::id()));

        let name = me.file_name().unwrap().to_string_lossy().into_owned();
        assert!(pids_for_exe(&name, &[]).contains(&std::process::id()));
        assert!(!pids_for_exe(&name, &[me_str]).contains(&std::process::id()));
    }

    #[test]
    fn unknown_exe_resets_nothing() {
        let n = LinuxConnKiller
            .reset_ipv4_tcp("/definitely/not/a/real/binary", &[])
            .unwrap();
        assert_eq!(n, 0);
    }
}

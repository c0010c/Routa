//! Linux `Guard` implementation backed by pure-Rust eBPF (`fentry` + `SK_STORAGE`
//! + `cgroup_skb/egress`) with `bpffs` pinning and `inotify` inode refresh.

use std::collections::{BTreeMap, HashSet};
use std::ffi::CString;
use std::fs;
use std::io;
use std::os::fd::{AsRawFd, FromRawFd, OwnedFd};
use std::os::unix::ffi::OsStrExt;
use std::path::{Path, PathBuf};

use routa_procsvc_proto::TUN_DEVICE_WINDOWS_LINUX;

use crate::engine::Guard;
use crate::linux_bpf::{
    cleanup_pinned, map_delete, map_update, open_or_install, BpfRuntime, InodeKey,
};
use crate::linux_btf::{KernelLayout, ParsedBtf, VMLINUX_BTF_PATH};
use crate::reconcile::exe_key;

const BLOCKS_META_FILE: &str = "guard_blocks.json";

#[derive(Debug, Clone)]
struct GuardedEntry {
    exe: String,
    inode: InodeKey,
    permit: Option<u32>,
}

pub struct LinuxGuard {
    data_dir: PathBuf,
    layout: KernelLayout,
    lo_ifindex: u32,
    bpf: Option<BpfRuntime>,
    entries: BTreeMap<String, GuardedEntry>,
    inotify_fd: Option<OwnedFd>,
    watched_dirs: HashSet<PathBuf>,
}

impl LinuxGuard {
    /// Initialize `LinuxGuard` by parsing `/sys/kernel/btf/vmlinux` and re-attaching
    /// any previously pinned BPF maps/links left over from a crash or reboot.
    pub fn new(data_dir: PathBuf) -> Result<Self, String> {
        crate::linux_bpf::ensure_bpffs_mounted()?;
        let btf = ParsedBtf::from_file(Path::new(VMLINUX_BTF_PATH))?;
        let layout = btf.resolve_kernel_layout()?;
        let lo_ifindex = if_nametoindex("lo").unwrap_or(1);

        let inotify_fd = unsafe { libc::inotify_init1(libc::IN_NONBLOCK | libc::IN_CLOEXEC) };
        let inotify_fd = (inotify_fd >= 0).then(|| unsafe { OwnedFd::from_raw_fd(inotify_fd) });

        let mut guard = Self {
            data_dir,
            layout,
            lo_ifindex,
            bpf: None,
            entries: BTreeMap::new(),
            inotify_fd,
            watched_dirs: HashSet::new(),
        };

        // Restore any previously recorded persistent blocks across both service crashes
        // (pinned bpffs intact) and full OS reboots (bpffs empty on startup), refreshing
        // on-disk `(dev, ino)` entries into `guarded_inodes` immediately.
        let persisted = guard.load_blocks_meta();
        if !persisted.is_empty() {
            if let Ok(rt) = open_or_install(guard.layout, guard.lo_ifindex) {
                let guarded_fd = rt.guarded_inodes.as_raw_fd();
                guard.bpf = Some(rt);
                for exe in persisted {
                    if let Ok(inode) = InodeKey::from_path(Path::new(&exe)) {
                        if map_update(guarded_fd, &inode, &1u32).is_ok() {
                            guard.watch_parent(Path::new(&exe));
                            guard.entries.insert(
                                exe_key(&exe),
                                GuardedEntry {
                                    exe,
                                    inode,
                                    permit: None,
                                },
                            );
                        }
                    }
                }
            }
        }

        Ok(guard)
    }

    fn ensure_bpf(&mut self) -> Result<&BpfRuntime, String> {
        if self.bpf.is_none() {
            let rt = open_or_install(self.layout, self.lo_ifindex)?;
            self.bpf = Some(rt);
        }
        Ok(self.bpf.as_ref().expect("initialized above"))
    }

    fn blocks_meta_path(&self) -> PathBuf {
        self.data_dir.join(BLOCKS_META_FILE)
    }

    fn load_blocks_meta(&self) -> Vec<String> {
        fs::read(self.blocks_meta_path())
            .ok()
            .and_then(|b| serde_json::from_slice::<Vec<String>>(&b).ok())
            .unwrap_or_default()
    }

    fn save_blocks_meta(&self) {
        let _ = fs::create_dir_all(&self.data_dir);
        let list: Vec<&str> = self.entries.values().map(|e| e.exe.as_str()).collect();
        let path = self.blocks_meta_path();
        if list.is_empty() {
            let _ = fs::remove_file(path);
            return;
        }
        if let Ok(body) = serde_json::to_vec_pretty(&list) {
            let tmp = path.with_extension("json.tmp");
            if fs::write(&tmp, &body).is_ok() {
                let _ = fs::rename(&tmp, &path);
            }
        }
    }

    fn watch_parent(&mut self, exe: &Path) {
        let Some(fd) = &self.inotify_fd else {
            return;
        };
        let Some(parent) = exe.parent() else {
            return;
        };
        if self.watched_dirs.contains(parent) {
            return;
        }
        let Ok(c_dir) = CString::new(parent.as_os_str().as_bytes()) else {
            return;
        };
        let mask = libc::IN_CREATE | libc::IN_MOVED_TO | libc::IN_CLOSE_WRITE | libc::IN_ATTRIB;
        let wd = unsafe { libc::inotify_add_watch(fd.as_raw_fd(), c_dir.as_ptr(), mask) };
        if wd >= 0 {
            self.watched_dirs.insert(parent.to_path_buf());
        }
    }

    /// Check `inotify` for package upgrades that replaced a guarded binary and
    /// atomically refresh its `(dev, ino)` in the BPF maps.
    pub fn refresh_inodes_if_changed(&mut self) {
        let Some(fd) = &self.inotify_fd else {
            return;
        };
        let mut buf = [0u8; 4096];
        let mut saw_event = false;
        loop {
            let n = unsafe { libc::read(fd.as_raw_fd(), buf.as_mut_ptr().cast(), buf.len()) };
            if n > 0 {
                saw_event = true;
            } else {
                break;
            }
        }
        if !saw_event || self.entries.is_empty() {
            return;
        }
        let Some(bpf) = &self.bpf else {
            return;
        };

        let mut updates = Vec::new();
        for (key, entry) in &self.entries {
            if let Ok(new_inode) = InodeKey::from_path(Path::new(&entry.exe)) {
                if new_inode != entry.inode {
                    updates.push((key.clone(), entry.inode, new_inode, entry.permit));
                }
            }
        }

        for (key, old_inode, new_inode, permit) in updates {
            // Insert new inode first so there is no fail-open gap.
            if map_update(bpf.guarded_inodes.as_raw_fd(), &new_inode, &1u32).is_ok() {
                if let Some(ifidx) = permit {
                    let _ = map_update(bpf.tun_permits.as_raw_fd(), &new_inode, &ifidx);
                }
                if let Some(entry) = self.entries.get_mut(&key) {
                    entry.inode = new_inode;
                }
                let still_used = self.entries.values().any(|e| e.inode == old_inode);
                if !still_used {
                    let _ = map_delete(bpf.tun_permits.as_raw_fd(), &old_inode);
                    let _ = map_delete(bpf.guarded_inodes.as_raw_fd(), &old_inode);
                }
            }
        }
    }
}

impl Guard for LinuxGuard {
    fn ensure_block(&mut self, exe: &str) -> Result<(), String> {
        let k = exe_key(exe);
        let inode = InodeKey::from_path(Path::new(exe))?;
        let guarded_fd = self.ensure_bpf()?.guarded_inodes.as_raw_fd();
        map_update(guarded_fd, &inode, &1u32)?;
        self.watch_parent(Path::new(exe));
        let prev_permit = self.entries.get(&k).and_then(|e| e.permit);
        self.entries.insert(
            k,
            GuardedEntry {
                exe: exe.to_string(),
                inode,
                permit: prev_permit,
            },
        );
        self.save_blocks_meta();
        Ok(())
    }

    fn remove_block(&mut self, exe: &str) -> Result<(), String> {
        let k = exe_key(exe);
        let Some(removed) = self.entries.remove(&k) else {
            return Ok(());
        };
        let still_used = self.entries.values().any(|e| e.inode == removed.inode);
        if !still_used {
            if let Some(bpf) = &self.bpf {
                map_delete(bpf.tun_permits.as_raw_fd(), &removed.inode)?;
                map_delete(bpf.guarded_inodes.as_raw_fd(), &removed.inode)?;
            }
        }
        self.save_blocks_meta();
        Ok(())
    }

    fn tun_luid(&self) -> Option<u64> {
        active_tun_ifindex(TUN_DEVICE_WINDOWS_LINUX).map(u64::from)
    }

    fn permit_tun(&mut self, exe: &str, luid: u64) -> Result<(), String> {
        let ifindex = u32::try_from(luid)
            .map_err(|_| format!("invalid Linux interface index: {luid}"))?;
        let k = exe_key(exe);
        let inode = match self.entries.get(&k) {
            Some(e) => e.inode,
            None => InodeKey::from_path(Path::new(exe))?,
        };
        let permits_fd = self.ensure_bpf()?.tun_permits.as_raw_fd();
        map_update(permits_fd, &inode, &ifindex)?;
        if let Some(entry) = self.entries.get_mut(&k) {
            entry.permit = Some(ifindex);
        }
        Ok(())
    }

    fn revoke(&mut self, exe: &str) -> Result<(), String> {
        let k = exe_key(exe);
        let Some(entry) = self.entries.get_mut(&k) else {
            return Ok(());
        };
        let inode = entry.inode;
        entry.permit = None;
        let still_permitted = self
            .entries
            .values()
            .any(|e| e.inode == inode && e.permit.is_some());
        if !still_permitted {
            if let Some(bpf) = &self.bpf {
                map_delete(bpf.tun_permits.as_raw_fd(), &inode)?;
            }
        }
        Ok(())
    }

    fn cleanup_all(&mut self) -> Result<(), String> {
        self.bpf = None;
        self.entries.clear();
        let _ = fs::remove_file(self.blocks_meta_path());
        cleanup_pinned()
    }

    fn blocked_exes(&mut self) -> Result<Vec<String>, String> {
        Ok(self.entries.values().map(|e| e.exe.clone()).collect())
    }
}

/// Standalone cleanup used by `routa-procsvc --cleanup` and `--uninstall`.
pub fn cleanup_pinned_filters(data_dir: &Path) -> Result<(), String> {
    let _ = fs::remove_file(data_dir.join(BLOCKS_META_FILE));
    cleanup_pinned()
}

fn if_nametoindex(name: &str) -> Option<u32> {
    let c = CString::new(name).ok()?;
    let idx = unsafe { libc::if_nametoindex(c.as_ptr()) };
    (idx != 0).then_some(idx)
}

/// Return `RoutaTun`'s interface index only when the interface exists and is UP + RUNNING.
pub fn active_tun_ifindex(name: &str) -> Option<u32> {
    let idx = if_nametoindex(name)?;
    if interface_is_up(name).unwrap_or(false) {
        Some(idx)
    } else {
        None
    }
}

fn interface_is_up(name: &str) -> io::Result<bool> {
    let fd = unsafe { libc::socket(libc::AF_INET, libc::SOCK_DGRAM | libc::SOCK_CLOEXEC, 0) };
    if fd < 0 {
        return Err(io::Error::last_os_error());
    }
    let _owned = unsafe { OwnedFd::from_raw_fd(fd) };

    let mut req: libc::ifreq = unsafe { std::mem::zeroed() };
    let bytes = name.as_bytes();
    if bytes.len() >= req.ifr_name.len() {
        return Ok(false);
    }
    for (dst, &src) in req.ifr_name.iter_mut().zip(bytes.iter()) {
        *dst = src as libc::c_char;
    }
    let rc = unsafe { libc::ioctl(fd, libc::SIOCGIFFLAGS as _, &mut req) };
    if rc < 0 {
        return Err(io::Error::last_os_error());
    }
    let flags = unsafe { req.ifr_ifru.ifru_flags } as i32;
    Ok((flags & libc::IFF_UP) != 0 && (flags & libc::IFF_RUNNING) != 0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn loopback_interface_is_detected_up() {
        assert!(if_nametoindex("lo").is_some());
        assert!(active_tun_ifindex("lo").is_some());
        assert!(active_tun_ifindex("routa_nonexistent_if0").is_none());
    }
}

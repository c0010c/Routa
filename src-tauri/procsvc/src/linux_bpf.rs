//! Pure-Rust Linux eBPF syscall wrapper, instruction assembler, and program
//! builders for `routa-procsvc`'s Linux Guard.
//!
//! Architecture:
//! - `fentry/security_socket_post_create` + `fentry/security_socket_sendmsg`:
//!   reads `current->mm->exe_file->f_inode` `(s_dev, i_ino)` using BTF offsets
//!   resolved from `/sys/kernel/btf/vmlinux` and tags matching sockets in
//!   `BPF_MAP_TYPE_SK_STORAGE`.
//! - `cgroup_skb/egress` attached to `/sys/fs/cgroup`:
//!   checks `SK_STORAGE` -> verifies still in `GUARDED_INODES` -> allows
//!   loopback & `APP_ROUTING_LAN_CIDRS` -> allows `TUN_PERMITS[key] == skb->ifindex`
//!   -> drops everything else.
//! - All maps and `bpf_link`s are pinned under `/sys/fs/bpf/routa/` so blocks
//!   survive service crashes (`SIGKILL`) until `CleanupFilters` or uninstall.

use std::collections::HashMap;
use std::ffi::CString;
use std::fs::{self, File};
use std::io;
use std::os::fd::{AsRawFd, FromRawFd, OwnedFd, RawFd};
use std::os::unix::ffi::OsStrExt;
use std::os::unix::fs::MetadataExt;
use std::path::Path;

use crate::linux_btf::{build_sk_storage_btf, KernelLayout};

pub const BPF_FS_ROOT: &str = "/sys/fs/bpf";
pub const BPF_PIN_DIR: &str = "/sys/fs/bpf/routa";
pub const CGROUP_V2_ROOT: &str = "/sys/fs/cgroup";
pub const BPF_FS_MAGIC: u64 = 0xcafe_4a11;

fn is_bpffs_mounted(path: &Path) -> io::Result<bool> {
    let c_path = CString::new(path.as_os_str().as_bytes())
        .map_err(|_| io::Error::new(io::ErrorKind::InvalidInput, "bpffs path contains NUL"))?;
    let mut st: libc::statfs = unsafe { std::mem::zeroed() };
    let rc = unsafe { libc::statfs(c_path.as_ptr(), &mut st) };
    if rc != 0 {
        return Err(io::Error::last_os_error());
    }
    Ok((st.f_type as u64) == BPF_FS_MAGIC)
}

/// Ensure `/sys/fs/bpf` is mounted as `bpffs` (`BPF_FS_MAGIC = 0xcafe4a11`).
/// During early Linux boot (`Before=network-pre.target`), `sys-fs-bpf.mount` may not
/// have mounted yet; when running as root, proactively mount `bpffs`.
pub fn ensure_bpffs_mounted() -> Result<(), String> {
    let root = Path::new(BPF_FS_ROOT);
    if !root.exists() {
        fs::create_dir_all(root).map_err(|e| format!("failed to create {BPF_FS_ROOT}: {e}"))?;
    }
    if is_bpffs_mounted(root).unwrap_or(false) {
        return Ok(());
    }
    let src = CString::new("bpf").unwrap();
    let dst = CString::new(BPF_FS_ROOT).unwrap();
    let fstype = CString::new("bpf").unwrap();
    let rc = unsafe { libc::mount(src.as_ptr(), dst.as_ptr(), fstype.as_ptr(), 0, std::ptr::null()) };
    if rc != 0 {
        let err = io::Error::last_os_error();
        // Another unit may have mounted bpffs concurrently.
        if err.raw_os_error() == Some(libc::EBUSY) && is_bpffs_mounted(root).unwrap_or(false) {
            return Ok(());
        }
        return Err(format!("failed to mount bpffs at {BPF_FS_ROOT}: {err}"));
    }
    if is_bpffs_mounted(root).unwrap_or(false) {
        Ok(())
    } else {
        Err(format!("{BPF_FS_ROOT} is not bpffs after mount"))
    }
}

// bpf(2) commands (uapi/linux/bpf.h)
const BPF_MAP_CREATE: libc::c_long = 0;
const BPF_MAP_UPDATE_ELEM: libc::c_long = 2;
const BPF_MAP_DELETE_ELEM: libc::c_long = 3;
const BPF_PROG_LOAD: libc::c_long = 5;
const BPF_OBJ_PIN: libc::c_long = 6;
const BPF_OBJ_GET: libc::c_long = 7;
const BPF_BTF_LOAD: libc::c_long = 18;
const BPF_LINK_CREATE: libc::c_long = 28;

// Map types & flags
const BPF_MAP_TYPE_HASH: u32 = 1;
const BPF_MAP_TYPE_SK_STORAGE: u32 = 24;
const BPF_F_NO_PREALLOC: u32 = 1;
const BPF_ANY: u64 = 0;

// Program & attach types
const BPF_PROG_TYPE_CGROUP_SKB: u32 = 8;
const BPF_PROG_TYPE_TRACING: u32 = 26;
const BPF_CGROUP_INET_EGRESS: u32 = 1;
const BPF_TRACE_FENTRY: u32 = 24;
const BPF_F_ALLOW_MULTI: u32 = 2;

// Helpers
const BPF_FUNC_MAP_LOOKUP_ELEM: i32 = 1;
const BPF_FUNC_SKB_LOAD_BYTES: i32 = 26;
const BPF_FUNC_GET_CURRENT_TASK: i32 = 35;
const BPF_FUNC_SK_FULLSOCK: i32 = 95;
const BPF_FUNC_SK_STORAGE_GET: i32 = 107;
const BPF_FUNC_PROBE_READ_KERNEL: i32 = 113;

// struct __sk_buff UAPI offsets (verified in linux_btf::tests)
const SKB_IFINDEX_OFF: i16 = 40;
const SKB_FAMILY_OFF: i16 = 88;
const SKB_SK_OFF: i16 = 168;

const AF_INET: i32 = 2;
const AF_INET6: i32 = 10;

/// Kernel `(s_dev, i_ino)` key shared between userspace maps and `SK_STORAGE`.
///
/// Note: `super_block.s_dev` in the kernel uses `MKDEV(major, minor)`
/// (`(major << 20) | minor`), NOT glibc's split 64-bit `stat.st_dev`.
#[repr(C)]
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct InodeKey {
    pub dev: u32,
    pub pad: u32,
    pub ino: u64,
}

impl InodeKey {
    /// Convert a userspace `stat()` `(st_dev, st_ino)` into kernel `(s_dev, i_ino)`.
    pub fn from_stat(st_dev: u64, st_ino: u64) -> Self {
        let major = libc::major(st_dev as libc::dev_t);
        let minor = libc::minor(st_dev as libc::dev_t);
        Self {
            dev: ((major as u32) << 20) | (minor as u32),
            pad: 0,
            ino: st_ino,
        }
    }

    pub fn from_path(path: &Path) -> Result<Self, String> {
        let meta = fs::metadata(path)
            .map_err(|e| format!("failed to stat {}: {e}", path.display()))?;
        Ok(Self::from_stat(meta.dev(), meta.ino()))
    }
}

// ------------------------------------------------------------------ bpf(2) raw attrs

#[repr(C)]
#[derive(Clone, Copy)]
struct BpfInsn {
    code: u8,
    regs: u8, // dst_reg (low 4 bits) | src_reg << 4 (high 4 bits)
    off: i16,
    imm: i32,
}

impl BpfInsn {
    const fn new(code: u8, dst: u8, src: u8, off: i16, imm: i32) -> Self {
        Self {
            code,
            regs: (dst & 0x0f) | ((src & 0x0f) << 4),
            off,
            imm,
        }
    }
}

#[repr(C)]
struct BpfAttrMapCreate {
    map_type: u32,
    key_size: u32,
    value_size: u32,
    max_entries: u32,
    map_flags: u32,
    inner_map_fd: u32,
    numa_node: u32,
    map_name: [u8; 16],
    map_ifindex: u32,
    btf_fd: u32,
    btf_key_type_id: u32,
    btf_value_type_id: u32,
    btf_vmlinux_value_type_id: u32,
    map_extra: u64,
}

#[repr(C)]
struct BpfAttrMapElem {
    map_fd: u32,
    _pad: u32,
    key: u64,
    value: u64,
    flags: u64,
}

#[repr(C)]
struct BpfAttrProgLoad {
    prog_type: u32,
    insn_cnt: u32,
    insns: u64,
    license: u64,
    log_level: u32,
    log_size: u32,
    log_buf: u64,
    kern_version: u32,
    prog_flags: u32,
    prog_name: [u8; 16],
    prog_ifindex: u32,
    expected_attach_type: u32,
    prog_btf_fd: u32,
    func_info_rec_size: u32,
    func_info: u64,
    func_info_cnt: u32,
    line_info_rec_size: u32,
    line_info: u64,
    line_info_cnt: u32,
    attach_btf_id: u32,
    attach_prog_fd: u32,
}

#[repr(C)]
struct BpfAttrObj {
    pathname: u64,
    bpf_fd: u32,
    file_flags: u32,
}

#[repr(C)]
struct BpfAttrBtfLoad {
    btf: u64,
    btf_log_buf: u64,
    btf_size: u32,
    btf_log_size: u32,
    btf_log_level: u32,
}

#[repr(C)]
struct BpfAttrLinkCreate {
    prog_fd: u32,
    target_fd: u32,
    attach_type: u32,
    flags: u32,
    extra: [u64; 2],
}

fn bpf_syscall<T>(cmd: libc::c_long, attr: &T) -> io::Result<libc::c_long> {
    let rc = unsafe {
        libc::syscall(
            libc::SYS_bpf,
            cmd,
            attr as *const T as *const libc::c_void,
            std::mem::size_of::<T>() as libc::c_uint,
        )
    };
    if rc < 0 {
        Err(io::Error::last_os_error())
    } else {
        Ok(rc)
    }
}

fn fixed_name(name: &str) -> [u8; 16] {
    let mut out = [0u8; 16];
    let bytes = name.as_bytes();
    let n = bytes.len().min(15);
    out[..n].copy_from_slice(&bytes[..n]);
    out
}

fn c_path(path: &Path) -> Result<CString, String> {
    CString::new(path.as_os_str().as_bytes())
        .map_err(|_| format!("path contains NUL: {}", path.display()))
}

pub fn obj_pin(fd: RawFd, path: &Path) -> Result<(), String> {
    let c = c_path(path)?;
    let attr = BpfAttrObj {
        pathname: c.as_ptr() as u64,
        bpf_fd: fd as u32,
        file_flags: 0,
    };
    bpf_syscall(BPF_OBJ_PIN, &attr)
        .map(|_| ())
        .map_err(|e| format!("BPF_OBJ_PIN {} failed: {e}", path.display()))
}

pub fn obj_get(path: &Path) -> io::Result<OwnedFd> {
    let c = CString::new(path.as_os_str().as_bytes())
        .map_err(|_| io::Error::new(io::ErrorKind::InvalidInput, "NUL in path"))?;
    let attr = BpfAttrObj {
        pathname: c.as_ptr() as u64,
        bpf_fd: 0,
        file_flags: 0,
    };
    let fd = bpf_syscall(BPF_OBJ_GET, &attr)?;
    Ok(unsafe { OwnedFd::from_raw_fd(fd as RawFd) })
}

fn create_hash_map(name: &str, key_size: u32, value_size: u32, max_entries: u32) -> Result<OwnedFd, String> {
    let attr = BpfAttrMapCreate {
        map_type: BPF_MAP_TYPE_HASH,
        key_size,
        value_size,
        max_entries,
        map_flags: 0,
        inner_map_fd: 0,
        numa_node: 0,
        map_name: fixed_name(name),
        map_ifindex: 0,
        btf_fd: 0,
        btf_key_type_id: 0,
        btf_value_type_id: 0,
        btf_vmlinux_value_type_id: 0,
        map_extra: 0,
    };
    let fd = bpf_syscall(BPF_MAP_CREATE, &attr)
        .map_err(|e| format!("BPF_MAP_CREATE {name} failed: {e}"))?;
    Ok(unsafe { OwnedFd::from_raw_fd(fd as RawFd) })
}

fn create_sk_storage_map(name: &str) -> Result<OwnedFd, String> {
    let btf_blob = build_sk_storage_btf();
    let mut log_buf = vec![0u8; 4096];
    let btf_attr = BpfAttrBtfLoad {
        btf: btf_blob.as_ptr() as u64,
        btf_log_buf: log_buf.as_mut_ptr() as u64,
        btf_size: btf_blob.len() as u32,
        btf_log_size: log_buf.len() as u32,
        btf_log_level: 1,
    };
    let btf_fd = bpf_syscall(BPF_BTF_LOAD, &btf_attr).map_err(|e| {
        let log = std::str::from_utf8(&log_buf)
            .unwrap_or("")
            .trim_end_matches('\0')
            .trim();
        format!("BPF_BTF_LOAD failed: {e} ({log})")
    })?;
    let btf_owned = unsafe { OwnedFd::from_raw_fd(btf_fd as RawFd) };

    let attr = BpfAttrMapCreate {
        map_type: BPF_MAP_TYPE_SK_STORAGE,
        key_size: 4,
        value_size: std::mem::size_of::<InodeKey>() as u32,
        max_entries: 0,
        map_flags: BPF_F_NO_PREALLOC,
        inner_map_fd: 0,
        numa_node: 0,
        map_name: fixed_name(name),
        map_ifindex: 0,
        btf_fd: btf_owned.as_raw_fd() as u32,
        btf_key_type_id: 1,
        btf_value_type_id: 3,
        btf_vmlinux_value_type_id: 0,
        map_extra: 0,
    };
    let fd = bpf_syscall(BPF_MAP_CREATE, &attr)
        .map_err(|e| format!("BPF_MAP_CREATE {name} (SK_STORAGE) failed: {e}"))?;
    Ok(unsafe { OwnedFd::from_raw_fd(fd as RawFd) })
}

pub fn map_update<K, V>(map_fd: RawFd, key: &K, value: &V) -> Result<(), String> {
    let attr = BpfAttrMapElem {
        map_fd: map_fd as u32,
        _pad: 0,
        key: key as *const K as u64,
        value: value as *const V as u64,
        flags: BPF_ANY,
    };
    bpf_syscall(BPF_MAP_UPDATE_ELEM, &attr)
        .map(|_| ())
        .map_err(|e| format!("BPF_MAP_UPDATE_ELEM failed: {e}"))
}

pub fn map_delete<K>(map_fd: RawFd, key: &K) -> Result<(), String> {
    let attr = BpfAttrMapElem {
        map_fd: map_fd as u32,
        _pad: 0,
        key: key as *const K as u64,
        value: 0,
        flags: 0,
    };
    match bpf_syscall(BPF_MAP_DELETE_ELEM, &attr) {
        Ok(_) => Ok(()),
        Err(e) if e.raw_os_error() == Some(libc::ENOENT) => Ok(()),
        Err(e) => Err(format!("BPF_MAP_DELETE_ELEM failed: {e}")),
    }
}

fn load_program(
    name: &str,
    prog_type: u32,
    expected_attach_type: u32,
    attach_btf_id: u32,
    insns: &[BpfInsn],
) -> Result<OwnedFd, String> {
    let license = b"GPL\0";
    let mut log_buf = vec![0u8; 64 * 1024];
    let attr = BpfAttrProgLoad {
        prog_type,
        insn_cnt: insns.len() as u32,
        insns: insns.as_ptr() as u64,
        license: license.as_ptr() as u64,
        log_level: 1,
        log_size: log_buf.len() as u32,
        log_buf: log_buf.as_mut_ptr() as u64,
        kern_version: 0,
        prog_flags: 0,
        prog_name: fixed_name(name),
        prog_ifindex: 0,
        expected_attach_type,
        prog_btf_fd: 0,
        func_info_rec_size: 0,
        func_info: 0,
        func_info_cnt: 0,
        line_info_rec_size: 0,
        line_info: 0,
        line_info_cnt: 0,
        attach_btf_id,
        attach_prog_fd: 0,
    };
    let fd = bpf_syscall(BPF_PROG_LOAD, &attr).map_err(|e| {
        let log = std::str::from_utf8(&log_buf)
            .unwrap_or("")
            .trim_end_matches('\0')
            .trim();
        format!("BPF_PROG_LOAD {name} failed: {e}\n{log}")
    })?;
    Ok(unsafe { OwnedFd::from_raw_fd(fd as RawFd) })
}

fn link_create(prog_fd: RawFd, target_fd: RawFd, attach_type: u32, flags: u32) -> Result<OwnedFd, String> {
    let attr = BpfAttrLinkCreate {
        prog_fd: prog_fd as u32,
        target_fd: target_fd as u32,
        attach_type,
        flags,
        extra: [0; 2],
    };
    let fd = bpf_syscall(BPF_LINK_CREATE, &attr)
        .map_err(|e| format!("BPF_LINK_CREATE (attach_type={attach_type}) failed: {e}"))?;
    Ok(unsafe { OwnedFd::from_raw_fd(fd as RawFd) })
}

// ------------------------------------------------------------------ eBPF assembler

const R0: u8 = 0;
const R1: u8 = 1;
const R2: u8 = 2;
const R3: u8 = 3;
const R4: u8 = 4;
const R6: u8 = 6;
const R7: u8 = 7;
const R8: u8 = 8;
const R10: u8 = 10;

// Instruction opcodes
const BPF_LD_IMM64: u8 = 0x18;
const BPF_LDX_MEM_B: u8 = 0x71;
const BPF_LDX_MEM_W: u8 = 0x61;
const BPF_LDX_MEM_DW: u8 = 0x79;
const BPF_ST_MEM_W: u8 = 0x62;
const BPF_ST_MEM_DW: u8 = 0x7a;
const BPF_ALU32_AND_K: u8 = 0x54;
const BPF_ALU32_END_BE: u8 = 0xd4;
const BPF_ALU64_ADD_K: u8 = 0x07;
const BPF_ALU64_MOV_K: u8 = 0xb7;
const BPF_ALU64_MOV_X: u8 = 0xbf;
const BPF_JMP_JA: u8 = 0x05;
const BPF_JMP_JEQ_K: u8 = 0x15;
const BPF_JMP_JNE_K: u8 = 0x55;
const BPF_JMP32_JEQ_K: u8 = 0x16;
const BPF_JMP32_JEQ_X: u8 = 0x1e;
const BPF_JMP32_JNE_K: u8 = 0x56;
const BPF_JMP_CALL: u8 = 0x85;
const BPF_JMP_EXIT: u8 = 0x95;

struct Asm {
    insns: Vec<BpfInsn>,
    labels: HashMap<&'static str, usize>,
    fixups: Vec<(usize, &'static str)>,
}

impl Asm {
    fn new() -> Self {
        Self {
            insns: Vec::with_capacity(96),
            labels: HashMap::new(),
            fixups: Vec::new(),
        }
    }

    fn emit(&mut self, insn: BpfInsn) {
        self.insns.push(insn);
    }

    fn label(&mut self, name: &'static str) {
        self.labels.insert(name, self.insns.len());
    }

    fn mov64_k(&mut self, dst: u8, imm: i32) {
        self.emit(BpfInsn::new(BPF_ALU64_MOV_K, dst, 0, 0, imm));
    }

    fn mov64_x(&mut self, dst: u8, src: u8) {
        self.emit(BpfInsn::new(BPF_ALU64_MOV_X, dst, src, 0, 0));
    }

    fn add64_k(&mut self, dst: u8, imm: i32) {
        self.emit(BpfInsn::new(BPF_ALU64_ADD_K, dst, 0, 0, imm));
    }

    fn and32_k(&mut self, dst: u8, imm: u32) {
        self.emit(BpfInsn::new(BPF_ALU32_AND_K, dst, 0, 0, imm as i32));
    }

    fn be32_to_cpu(&mut self, dst: u8) {
        self.emit(BpfInsn::new(BPF_ALU32_END_BE, dst, 0, 0, 32));
    }

    fn ldx_b(&mut self, dst: u8, src: u8, off: i16) {
        self.emit(BpfInsn::new(BPF_LDX_MEM_B, dst, src, off, 0));
    }

    fn ldx_w(&mut self, dst: u8, src: u8, off: i16) {
        self.emit(BpfInsn::new(BPF_LDX_MEM_W, dst, src, off, 0));
    }

    fn ldx_dw(&mut self, dst: u8, src: u8, off: i16) {
        self.emit(BpfInsn::new(BPF_LDX_MEM_DW, dst, src, off, 0));
    }

    fn st_w(&mut self, dst: u8, off: i16, imm: i32) {
        self.emit(BpfInsn::new(BPF_ST_MEM_W, dst, 0, off, imm));
    }

    fn st_dw(&mut self, dst: u8, off: i16, imm: i32) {
        self.emit(BpfInsn::new(BPF_ST_MEM_DW, dst, 0, off, imm));
    }

    /// 16-byte `BPF_PSEUDO_MAP_FD` load (`src_reg = 1`).
    fn ld_map_fd(&mut self, dst: u8, fd: RawFd) {
        self.emit(BpfInsn::new(BPF_LD_IMM64, dst, 1, 0, fd));
        self.emit(BpfInsn::new(0, 0, 0, 0, 0));
    }

    fn call(&mut self, helper: i32) {
        self.emit(BpfInsn::new(BPF_JMP_CALL, 0, 0, 0, helper));
    }

    fn exit(&mut self) {
        self.emit(BpfInsn::new(BPF_JMP_EXIT, 0, 0, 0, 0));
    }

    fn jmp(&mut self, code: u8, dst: u8, src: u8, imm: i32, target: &'static str) {
        let idx = self.insns.len();
        self.emit(BpfInsn::new(code, dst, src, 0, imm));
        self.fixups.push((idx, target));
    }

    fn ja(&mut self, target: &'static str) {
        self.jmp(BPF_JMP_JA, 0, 0, 0, target);
    }

    fn jeq64_k(&mut self, dst: u8, imm: i32, target: &'static str) {
        self.jmp(BPF_JMP_JEQ_K, dst, 0, imm, target);
    }

    fn jne64_k(&mut self, dst: u8, imm: i32, target: &'static str) {
        self.jmp(BPF_JMP_JNE_K, dst, 0, imm, target);
    }

    fn jeq32_k(&mut self, dst: u8, imm: u32, target: &'static str) {
        self.jmp(BPF_JMP32_JEQ_K, dst, 0, imm as i32, target);
    }

    fn jne32_k(&mut self, dst: u8, imm: u32, target: &'static str) {
        self.jmp(BPF_JMP32_JNE_K, dst, 0, imm as i32, target);
    }

    fn jeq32_x(&mut self, dst: u8, src: u8, target: &'static str) {
        self.jmp(BPF_JMP32_JEQ_X, dst, src, 0, target);
    }

    fn finish(mut self) -> Result<Vec<BpfInsn>, String> {
        for (idx, target) in self.fixups {
            let dest = *self
                .labels
                .get(target)
                .ok_or_else(|| format!("undefined BPF label: {target}"))?;
            let rel = (dest as isize) - (idx as isize) - 1;
            let off = i16::try_from(rel)
                .map_err(|_| format!("BPF jump offset out of i16 range: {rel}"))?;
            self.insns[idx].off = off;
        }
        Ok(self.insns)
    }
}

/// Emit `fentry` tagger program (`security_socket_post_create` / `security_socket_sendmsg`).
fn build_fentry_tagger_insns(
    layout: KernelLayout,
    guarded_inodes_fd: RawFd,
    sk_storage_fd: RawFd,
    check_existing_first: bool,
) -> Result<Vec<BpfInsn>, String> {
    let mut a = Asm::new();

    // r6 = ctx[0] (struct socket *sock)
    a.ldx_dw(R6, R1, 0);
    a.jeq64_k(R6, 0, "exit");
    // r6 = sock->sk (struct sock *sk, verifier-tracked PTR_TO_BTF_ID_OR_NULL)
    a.ldx_dw(R6, R6, layout.socket_sk_off);
    a.jeq64_k(R6, 0, "exit");

    if check_existing_first {
        // Fast path for sendmsg: skip exe_file walk if SK_STORAGE is already populated.
        a.ld_map_fd(R1, sk_storage_fd);
        a.mov64_x(R2, R6);
        a.mov64_k(R3, 0);
        a.mov64_k(R4, 0);
        a.call(BPF_FUNC_SK_STORAGE_GET);
        a.jne64_k(R0, 0, "exit");
    }

    // Zero stack key [fp - 24 .. fp - 8] and tmp_ptr [fp - 8 .. fp].
    a.st_dw(R10, -24, 0);
    a.st_dw(R10, -16, 0);
    a.st_dw(R10, -8, 0);

    // r7 = current task_struct *
    a.call(BPF_FUNC_GET_CURRENT_TASK);
    a.mov64_x(R7, R0);
    a.jeq64_k(R7, 0, "exit");

    // Helper closure: dereference pointer at (src_reg + off) into R7 via bpf_probe_read_kernel.
    let read_ptr = |a: &mut Asm, src_reg: u8, off: i16| {
        a.mov64_x(R1, R10);
        a.add64_k(R1, -8);
        a.mov64_k(R2, 8);
        a.mov64_x(R3, src_reg);
        a.add64_k(R3, off as i32);
        a.call(BPF_FUNC_PROBE_READ_KERNEL);
        a.jne64_k(R0, 0, "exit");
        a.ldx_dw(R7, R10, -8);
        a.jeq64_k(R7, 0, "exit");
    };

    // task->mm -> exe_file -> f_inode
    read_ptr(&mut a, R7, layout.task_mm_off);
    read_ptr(&mut a, R7, layout.mm_exe_file_off);
    read_ptr(&mut a, R7, layout.file_f_inode_off);

    // Save inode in R8, then load inode->i_sb into R7.
    a.mov64_x(R8, R7);
    read_ptr(&mut a, R8, layout.inode_i_sb_off);

    // Read sb->s_dev (u32) into key.dev (fp - 24).
    a.mov64_x(R1, R10);
    a.add64_k(R1, -24);
    a.mov64_k(R2, 4);
    a.mov64_x(R3, R7);
    a.add64_k(R3, layout.sb_s_dev_off as i32);
    a.call(BPF_FUNC_PROBE_READ_KERNEL);
    a.jne64_k(R0, 0, "exit");

    // Read inode->i_ino (u64) into key.ino (fp - 16).
    a.mov64_x(R1, R10);
    a.add64_k(R1, -16);
    a.mov64_k(R2, 8);
    a.mov64_x(R3, R8);
    a.add64_k(R3, layout.inode_i_ino_off as i32);
    a.call(BPF_FUNC_PROBE_READ_KERNEL);
    a.jne64_k(R0, 0, "exit");

    // Only allocate SK_STORAGE if (dev, ino) is in GUARDED_INODES.
    a.ld_map_fd(R1, guarded_inodes_fd);
    a.mov64_x(R2, R10);
    a.add64_k(R2, -24);
    a.call(BPF_FUNC_MAP_LOOKUP_ELEM);
    a.jeq64_k(R0, 0, "exit");

    // bpf_sk_storage_get(&SK_GUARD, sk, &key, BPF_SK_STORAGE_GET_F_CREATE)
    a.ld_map_fd(R1, sk_storage_fd);
    a.mov64_x(R2, R6);
    a.mov64_x(R3, R10);
    a.add64_k(R3, -24);
    a.mov64_k(R4, 1);
    a.call(BPF_FUNC_SK_STORAGE_GET);

    a.label("exit");
    a.mov64_k(R0, 0);
    a.exit();
    a.finish()
}

/// Emit `cgroup_skb/egress` enforcer program.
fn build_cgroup_egress_insns(
    guarded_inodes_fd: RawFd,
    tun_permits_fd: RawFd,
    sk_storage_fd: RawFd,
    lo_ifindex: u32,
) -> Result<Vec<BpfInsn>, String> {
    let mut a = Asm::new();

    // r6 = skb
    a.mov64_x(R6, R1);

    // r1 = skb->sk -> bpf_sk_fullsock(r1)
    a.ldx_dw(R1, R6, SKB_SK_OFF);
    a.jeq64_k(R1, 0, "allow");
    a.call(BPF_FUNC_SK_FULLSOCK);
    a.jeq64_k(R0, 0, "allow");

    // r7 = bpf_sk_storage_get(&SK_GUARD, fullsock, NULL, 0)
    a.mov64_x(R2, R0);
    a.ld_map_fd(R1, sk_storage_fd);
    a.mov64_k(R3, 0);
    a.mov64_k(R4, 0);
    a.call(BPF_FUNC_SK_STORAGE_GET);
    a.jeq64_k(R0, 0, "allow");
    a.mov64_x(R7, R0);

    // Verify (dev, ino) is still actively guarded.
    a.ld_map_fd(R1, guarded_inodes_fd);
    a.mov64_x(R2, R7);
    a.call(BPF_FUNC_MAP_LOOKUP_ELEM);
    a.jeq64_k(R0, 0, "allow");

    // Allow loopback interface.
    a.ldx_w(R1, R6, SKB_IFINDEX_OFF);
    a.jeq32_k(R1, lo_ifindex, "allow");

    // Allow loopback and APP_ROUTING_LAN_CIDRS destination addresses.
    a.ldx_w(R2, R6, SKB_FAMILY_OFF);
    a.jeq32_k(R2, AF_INET as u32, "ipv4");
    a.jeq32_k(R2, AF_INET6 as u32, "ipv6");
    a.ja("check_tun");

    a.label("ipv4");
    a.st_w(R10, -4, 0);
    a.mov64_x(R1, R6);
    a.mov64_k(R2, 16); // IPv4 dst addr offset
    a.mov64_x(R3, R10);
    a.add64_k(R3, -4);
    a.mov64_k(R4, 4);
    a.call(BPF_FUNC_SKB_LOAD_BYTES);
    a.jne64_k(R0, 0, "check_tun");
    a.ldx_w(R1, R10, -4);

    a.label("check_ipv4_r1");
    a.be32_to_cpu(R1);
    // 127.0.0.0/8, 10.0.0.0/8
    a.mov64_x(R2, R1);
    a.and32_k(R2, 0xff00_0000);
    a.jeq32_k(R2, 0x7f00_0000, "allow");
    a.jeq32_k(R2, 0x0a00_0000, "allow");
    // 172.16.0.0/12
    a.mov64_x(R2, R1);
    a.and32_k(R2, 0xfff0_0000);
    a.jeq32_k(R2, 0xac10_0000, "allow");
    // 192.168.0.0/16, 169.254.0.0/16
    a.mov64_x(R2, R1);
    a.and32_k(R2, 0xffff_0000);
    a.jeq32_k(R2, 0xc0a8_0000, "allow");
    a.jeq32_k(R2, 0xa9fe_0000, "allow");
    // 224.0.0.0/4
    a.mov64_x(R2, R1);
    a.and32_k(R2, 0xf000_0000);
    a.jeq32_k(R2, 0xe000_0000, "allow");
    // 255.255.255.255/32
    a.jeq32_k(R1, 0xffff_ffff, "allow");
    a.ja("check_tun");

    a.label("ipv6");
    a.st_dw(R10, -16, 0);
    a.st_dw(R10, -8, 0);
    a.mov64_x(R1, R6);
    a.mov64_k(R2, 24); // IPv6 dst addr offset
    a.mov64_x(R3, R10);
    a.add64_k(R3, -16);
    a.mov64_k(R4, 16);
    a.call(BPF_FUNC_SKB_LOAD_BYTES);
    a.jne64_k(R0, 0, "check_tun");

    // b0 = dst_ip6[0]
    a.ldx_b(R1, R10, -16);
    // ff00::/8
    a.jeq32_k(R1, 0xff, "allow");
    // fc00::/7
    a.mov64_x(R2, R1);
    a.and32_k(R2, 0xfe);
    a.jeq32_k(R2, 0xfc, "allow");
    // fe80::/10
    a.jne32_k(R1, 0xfe, "ipv6_special");
    a.ldx_b(R2, R10, -15);
    a.and32_k(R2, 0xc0);
    a.jeq32_k(R2, 0x80, "allow");

    a.label("ipv6_special");
    // Check ::1/128 and ::ffff:0:0/96 (both have upper 64 bits == 0).
    a.ldx_dw(R1, R10, -16);
    a.jne64_k(R1, 0, "check_tun");
    a.ldx_w(R2, R10, -8);
    a.be32_to_cpu(R2);
    a.jne32_k(R2, 0x0000_ffff, "ipv6_loopback");
    // IPv4-mapped IPv6 address: validate the embedded IPv4 address.
    a.ldx_w(R1, R10, -4);
    a.ja("check_ipv4_r1");

    a.label("ipv6_loopback");
    a.jne32_k(R2, 0, "check_tun");
    a.ldx_w(R3, R10, -4);
    a.be32_to_cpu(R3);
    a.jeq32_k(R3, 1, "allow");

    a.label("check_tun");
    a.ld_map_fd(R1, tun_permits_fd);
    a.mov64_x(R2, R7);
    a.call(BPF_FUNC_MAP_LOOKUP_ELEM);
    a.jeq64_k(R0, 0, "drop");
    a.ldx_w(R2, R0, 0);
    a.jeq32_k(R2, 0, "drop");
    a.ldx_w(R1, R6, SKB_IFINDEX_OFF);
    a.jeq32_x(R1, R2, "allow");

    a.label("drop");
    a.mov64_k(R0, 0);
    a.exit();

    a.label("allow");
    a.mov64_k(R0, 1);
    a.exit();

    a.finish()
}

// ------------------------------------------------------------------ Pinned BPF runtime

pub struct BpfRuntime {
    pub guarded_inodes: OwnedFd,
    pub tun_permits: OwnedFd,
    _sk_storage: OwnedFd,
    _link_post_create: OwnedFd,
    _link_sendmsg: OwnedFd,
    _link_egress: OwnedFd,
}

const PIN_FILES: &[&str] = &[
    "guarded_inodes",
    "tun_permits",
    "sk_storage",
    "link_post_create",
    "link_sendmsg",
    "link_egress",
];

fn pin_path(name: &str) -> std::path::PathBuf {
    Path::new(BPF_PIN_DIR).join(name)
}

/// Remove all pinned BPF links and maps under `/sys/fs/bpf/routa/`.
pub fn cleanup_pinned() -> Result<(), String> {
    let dir = Path::new(BPF_PIN_DIR);
    if !dir.exists() {
        return Ok(());
    }
    for name in PIN_FILES {
        let p = dir.join(name);
        match fs::remove_file(&p) {
            Ok(()) => {}
            Err(e) if e.kind() == io::ErrorKind::NotFound => {}
            Err(e) => return Err(format!("failed to unpin {}: {e}", p.display())),
        }
    }
    match fs::remove_dir(dir) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(format!("failed to remove {}: {e}", dir.display())),
    }
}

/// Open existing pinned maps/links if a previous run left them intact,
/// otherwise create, attach, and pin a fresh set.
pub fn open_or_install(layout: KernelLayout, lo_ifindex: u32) -> Result<BpfRuntime, String> {
    ensure_bpffs_mounted()?;
    if let Ok(rt) = try_open_pinned() {
        return Ok(rt);
    }

    // Partial or stale pins: clean before installing a consistent set.
    let _ = cleanup_pinned();
    fs::create_dir_all(BPF_PIN_DIR)
        .map_err(|e| format!("failed to create {BPF_PIN_DIR}: {e}"))?;

    let key_size = std::mem::size_of::<InodeKey>() as u32;
    let guarded_inodes = create_hash_map("routa_guarded", key_size, 4, 4096)?;
    let tun_permits = create_hash_map("routa_permits", key_size, 4, 4096)?;
    let sk_storage = create_sk_storage_map("routa_sk_guard")?;

    let post_create_insns = build_fentry_tagger_insns(
        layout,
        guarded_inodes.as_raw_fd(),
        sk_storage.as_raw_fd(),
        false,
    )?;
    let post_create_prog = load_program(
        "routa_sk_create",
        BPF_PROG_TYPE_TRACING,
        BPF_TRACE_FENTRY,
        layout.func_socket_post_create_id,
        &post_create_insns,
    )?;
    let link_post_create = link_create(post_create_prog.as_raw_fd(), 0, BPF_TRACE_FENTRY, 0)?;

    let sendmsg_insns = build_fentry_tagger_insns(
        layout,
        guarded_inodes.as_raw_fd(),
        sk_storage.as_raw_fd(),
        true,
    )?;
    let sendmsg_prog = load_program(
        "routa_sk_send",
        BPF_PROG_TYPE_TRACING,
        BPF_TRACE_FENTRY,
        layout.func_socket_sendmsg_id,
        &sendmsg_insns,
    )?;
    let link_sendmsg = link_create(sendmsg_prog.as_raw_fd(), 0, BPF_TRACE_FENTRY, 0)?;

    let egress_insns = build_cgroup_egress_insns(
        guarded_inodes.as_raw_fd(),
        tun_permits.as_raw_fd(),
        sk_storage.as_raw_fd(),
        lo_ifindex,
    )?;
    let egress_prog = load_program(
        "routa_egress",
        BPF_PROG_TYPE_CGROUP_SKB,
        BPF_CGROUP_INET_EGRESS,
        0,
        &egress_insns,
    )?;
    let cgroup_file = File::open(CGROUP_V2_ROOT)
        .map_err(|e| format!("failed to open {CGROUP_V2_ROOT}: {e}"))?;
    let link_egress = link_create(
        egress_prog.as_raw_fd(),
        cgroup_file.as_raw_fd(),
        BPF_CGROUP_INET_EGRESS,
        BPF_F_ALLOW_MULTI,
    )?;

    obj_pin(guarded_inodes.as_raw_fd(), &pin_path("guarded_inodes"))?;
    obj_pin(tun_permits.as_raw_fd(), &pin_path("tun_permits"))?;
    obj_pin(sk_storage.as_raw_fd(), &pin_path("sk_storage"))?;
    obj_pin(link_post_create.as_raw_fd(), &pin_path("link_post_create"))?;
    obj_pin(link_sendmsg.as_raw_fd(), &pin_path("link_sendmsg"))?;
    obj_pin(link_egress.as_raw_fd(), &pin_path("link_egress"))?;

    Ok(BpfRuntime {
        guarded_inodes,
        tun_permits,
        _sk_storage: sk_storage,
        _link_post_create: link_post_create,
        _link_sendmsg: link_sendmsg,
        _link_egress: link_egress,
    })
}

fn try_open_pinned() -> io::Result<BpfRuntime> {
    Ok(BpfRuntime {
        guarded_inodes: obj_get(&pin_path("guarded_inodes"))?,
        tun_permits: obj_get(&pin_path("tun_permits"))?,
        _sk_storage: obj_get(&pin_path("sk_storage"))?,
        _link_post_create: obj_get(&pin_path("link_post_create"))?,
        _link_sendmsg: obj_get(&pin_path("link_sendmsg"))?,
        _link_egress: obj_get(&pin_path("link_egress"))?,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::linux_btf::{ParsedBtf, VMLINUX_BTF_PATH};

    #[test]
    fn inode_key_encodes_kernel_mkdev() {
        let st_dev = libc::makedev(8, 1) as u64;
        let key = InodeKey::from_stat(st_dev, 123456);
        assert_eq!(key.dev, (8u32 << 20) | 1u32);
        assert_eq!(key.pad, 0);
        assert_eq!(key.ino, 123456);
    }

    #[test]
    fn assembles_all_ebpf_programs_without_label_errors() {
        let layout = if Path::new(VMLINUX_BTF_PATH).is_file() {
            ParsedBtf::from_file(Path::new(VMLINUX_BTF_PATH))
                .unwrap()
                .resolve_kernel_layout()
                .unwrap()
        } else {
            KernelLayout {
                task_mm_off: 1000,
                mm_exe_file_off: 500,
                file_f_inode_off: 32,
                inode_i_sb_off: 40,
                inode_i_ino_off: 64,
                sb_s_dev_off: 16,
                socket_sk_off: 24,
                func_socket_post_create_id: 1,
                func_socket_sendmsg_id: 2,
            }
        };

        let create = build_fentry_tagger_insns(layout, 3, 4, false).unwrap();
        let send = build_fentry_tagger_insns(layout, 3, 4, true).unwrap();
        let egress = build_cgroup_egress_insns(3, 5, 4, 1).unwrap();

        assert!(!create.is_empty());
        assert!(send.len() > create.len());
        assert!(egress.len() > 40);
        assert_eq!(create.last().unwrap().code, BPF_JMP_EXIT);
        assert_eq!(send.last().unwrap().code, BPF_JMP_EXIT);
        assert_eq!(egress.last().unwrap().code, BPF_JMP_EXIT);
    }
}

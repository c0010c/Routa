//! Minimal pure-Rust Linux BTF (`/sys/kernel/btf/vmlinux`) parser and
//! synthetic BTF builder for `BPF_MAP_TYPE_SK_STORAGE`.
//!
//! Resolves the exact kernel struct member byte offsets and `fentry` BTF
//! function IDs at runtime so `routa-procsvc` can assemble CO-RE eBPF
//! programs without `clang`, `bpf-linker`, or kernel headers.

use std::fs;
use std::path::Path;

const BTF_MAGIC: u16 = 0xeb9f;

const BTF_KIND_INT: u32 = 1;
const BTF_KIND_PTR: u32 = 2;
const BTF_KIND_ARRAY: u32 = 3;
const BTF_KIND_STRUCT: u32 = 4;
const BTF_KIND_UNION: u32 = 5;
const BTF_KIND_ENUM: u32 = 6;
const BTF_KIND_FWD: u32 = 7;
const BTF_KIND_TYPEDEF: u32 = 8;
const BTF_KIND_VOLATILE: u32 = 9;
const BTF_KIND_CONST: u32 = 10;
const BTF_KIND_RESTRICT: u32 = 11;
const BTF_KIND_FUNC: u32 = 12;
const BTF_KIND_FUNC_PROTO: u32 = 13;
const BTF_KIND_VAR: u32 = 14;
const BTF_KIND_DATASEC: u32 = 15;
const BTF_KIND_FLOAT: u32 = 16;
const BTF_KIND_DECL_TAG: u32 = 17;
const BTF_KIND_TYPE_TAG: u32 = 18;
const BTF_KIND_ENUM64: u32 = 19;

pub const VMLINUX_BTF_PATH: &str = "/sys/kernel/btf/vmlinux";

/// Runtime-resolved kernel struct field offsets and `fentry` attach BTF IDs.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct KernelLayout {
    pub task_mm_off: i16,
    pub mm_exe_file_off: i16,
    pub file_f_inode_off: i16,
    pub inode_i_sb_off: i16,
    pub inode_i_ino_off: i16,
    pub sb_s_dev_off: i16,
    pub socket_sk_off: i16,
    pub func_socket_post_create_id: u32,
    pub func_socket_sendmsg_id: u32,
}

#[derive(Debug, Clone)]
struct BtfMember {
    name_off: u32,
    type_id: u32,
    offset_bits: u32,
}

#[derive(Debug, Clone)]
struct BtfType {
    name_off: u32,
    kind: u32,
    members: Vec<BtfMember>,
}

pub struct ParsedBtf {
    /// 1-indexed BTF types (index 0 is reserved for void).
    types: Vec<BtfType>,
    strings: Vec<u8>,
}

fn read_u16(buf: &[u8], off: usize) -> Result<u16, String> {
    let slice = buf
        .get(off..off + 2)
        .ok_or_else(|| format!("BTF truncated at offset {off}"))?;
    Ok(u16::from_le_bytes([slice[0], slice[1]]))
}

fn read_u32(buf: &[u8], off: usize) -> Result<u32, String> {
    let slice = buf
        .get(off..off + 4)
        .ok_or_else(|| format!("BTF truncated at offset {off}"))?;
    Ok(u32::from_le_bytes([slice[0], slice[1], slice[2], slice[3]]))
}

impl ParsedBtf {
    pub fn from_file(path: &Path) -> Result<Self, String> {
        let data = fs::read(path).map_err(|e| format!("failed to read {}: {e}", path.display()))?;
        Self::parse(&data)
    }

    pub fn parse(data: &[u8]) -> Result<Self, String> {
        if data.len() < 24 {
            return Err("BTF data smaller than header".into());
        }
        let magic = read_u16(data, 0)?;
        if magic != BTF_MAGIC {
            return Err(format!("invalid BTF magic: 0x{magic:04x}"));
        }
        let version = data[2];
        if version != 1 {
            return Err(format!("unsupported BTF version: {version}"));
        }
        let hdr_len = read_u32(data, 4)? as usize;
        let type_off = read_u32(data, 8)? as usize;
        let type_len = read_u32(data, 12)? as usize;
        let str_off = read_u32(data, 16)? as usize;
        let str_len = read_u32(data, 20)? as usize;

        let type_start = hdr_len
            .checked_add(type_off)
            .ok_or_else(|| "BTF type_off overflow".to_string())?;
        let type_end = type_start
            .checked_add(type_len)
            .ok_or_else(|| "BTF type_len overflow".to_string())?;
        let str_start = hdr_len
            .checked_add(str_off)
            .ok_or_else(|| "BTF str_off overflow".to_string())?;
        let str_end = str_start
            .checked_add(str_len)
            .ok_or_else(|| "BTF str_len overflow".to_string())?;

        if type_end > data.len() || str_end > data.len() {
            return Err("BTF section out of bounds".into());
        }

        let strings = data[str_start..str_end].to_vec();
        let mut types = vec![BtfType {
            name_off: 0,
            kind: 0,
            members: Vec::new(),
        }];

        let mut pos = type_start;
        while pos < type_end {
            let name_off = read_u32(data, pos)?;
            let info = read_u32(data, pos + 4)?;
            let _size_or_type = read_u32(data, pos + 8)?;
            pos += 12;

            let kind = (info >> 24) & 0x1f;
            let vlen = (info & 0xffff) as usize;
            let kflag = (info >> 31) != 0;

            let mut members = Vec::new();
            match kind {
                BTF_KIND_INT => pos += 4,
                BTF_KIND_ARRAY => pos += 12,
                BTF_KIND_STRUCT | BTF_KIND_UNION => {
                    members.reserve(vlen);
                    for _ in 0..vlen {
                        let m_name = read_u32(data, pos)?;
                        let m_type = read_u32(data, pos + 4)?;
                        let m_off = read_u32(data, pos + 8)?;
                        pos += 12;
                        let offset_bits = if kflag { m_off & 0x00ff_ffff } else { m_off };
                        members.push(BtfMember {
                            name_off: m_name,
                            type_id: m_type,
                            offset_bits,
                        });
                    }
                }
                BTF_KIND_ENUM => pos += vlen * 8,
                BTF_KIND_ENUM64 => pos += vlen * 12,
                BTF_KIND_FUNC_PROTO => pos += vlen * 8,
                BTF_KIND_VAR => pos += 4,
                BTF_KIND_DATASEC => pos += vlen * 12,
                BTF_KIND_DECL_TAG => pos += 4,
                BTF_KIND_PTR
                | BTF_KIND_FWD
                | BTF_KIND_TYPEDEF
                | BTF_KIND_VOLATILE
                | BTF_KIND_CONST
                | BTF_KIND_RESTRICT
                | BTF_KIND_FUNC
                | BTF_KIND_FLOAT
                | BTF_KIND_TYPE_TAG => {}
                other => return Err(format!("unknown BTF kind {other} at offset {pos}")),
            }

            if pos > type_end {
                return Err("BTF type payload exceeded type section".into());
            }

            types.push(BtfType {
                name_off,
                kind,
                members,
            });
        }

        Ok(Self { types, strings })
    }

    fn str_at(&self, off: u32) -> &str {
        let start = off as usize;
        if start >= self.strings.len() {
            return "";
        }
        let rest = &self.strings[start..];
        let end = rest.iter().position(|&b| b == 0).unwrap_or(rest.len());
        std::str::from_utf8(&rest[..end]).unwrap_or("")
    }

    pub fn find_func_id(&self, name: &str) -> Option<u32> {
        for (id, ty) in self.types.iter().enumerate().skip(1) {
            if ty.kind == BTF_KIND_FUNC && self.str_at(ty.name_off) == name {
                return Some(id as u32);
            }
        }
        None
    }

    pub fn find_struct_member_offset(&self, struct_name: &str, field_name: &str) -> Option<u32> {
        for (id, ty) in self.types.iter().enumerate().skip(1) {
            if ty.kind == BTF_KIND_STRUCT && self.str_at(ty.name_off) == struct_name {
                if let Some(bit_off) = self.find_member_bits(id as u32, field_name, 0) {
                    if bit_off % 8 == 0 {
                        return Some(bit_off / 8);
                    }
                }
            }
        }
        None
    }

    fn find_member_bits(&self, type_id: u32, field_name: &str, depth: usize) -> Option<u32> {
        if depth > 8 {
            return None;
        }
        let ty = self.types.get(type_id as usize)?;
        if ty.kind != BTF_KIND_STRUCT && ty.kind != BTF_KIND_UNION {
            return None;
        }
        for m in &ty.members {
            let m_name = self.str_at(m.name_off);
            if m_name == field_name {
                return Some(m.offset_bits);
            }
            // Anonymous nested struct/union (e.g. `mm_struct`'s randomized layout wrapper).
            if m_name.is_empty() {
                if let Some(inner) = self.find_member_bits(m.type_id, field_name, depth + 1) {
                    return Some(m.offset_bits + inner);
                }
            }
        }
        None
    }

    pub fn resolve_kernel_layout(&self) -> Result<KernelLayout, String> {
        let field = |st: &str, name: &str| -> Result<i16, String> {
            let off = self
                .find_struct_member_offset(st, name)
                .ok_or_else(|| format!("BTF field {st}.{name} not found"))?;
            i16::try_from(off)
                .map_err(|_| format!("BTF field {st}.{name} offset {off} exceeds i16"))
        };
        let func = |name: &str| -> Result<u32, String> {
            self.find_func_id(name)
                .ok_or_else(|| format!("BTF function {name} not found"))
        };

        Ok(KernelLayout {
            task_mm_off: field("task_struct", "mm")?,
            mm_exe_file_off: field("mm_struct", "exe_file")?,
            file_f_inode_off: field("file", "f_inode")?,
            inode_i_sb_off: field("inode", "i_sb")?,
            inode_i_ino_off: field("inode", "i_ino")?,
            sb_s_dev_off: field("super_block", "s_dev")?,
            socket_sk_off: field("socket", "sk")?,
            func_socket_post_create_id: func("security_socket_post_create")?,
            func_socket_sendmsg_id: func("security_socket_sendmsg")?,
        })
    }
}

/// Build a minimal valid BTF blob for `BPF_MAP_TYPE_SK_STORAGE`:
/// - type 1: `u32` (key type, 4 bytes)
/// - type 2: `u64` (8 bytes)
/// - type 3: `struct routa_inode_key { u32 dev; u32 pad; u64 ino; }` (value type, 16 bytes)
pub fn build_sk_storage_btf() -> Vec<u8> {
    let mut strings = vec![0u8]; // offset 0 is always empty string
    let mut push_str = |s: &str| -> u32 {
        let off = strings.len() as u32;
        strings.extend_from_slice(s.as_bytes());
        strings.push(0);
        off
    };

    let s_u32 = push_str("u32");
    let s_u64 = push_str("u64");
    let s_key = push_str("routa_inode_key");
    let s_dev = push_str("dev");
    let s_pad = push_str("pad");
    let s_ino = push_str("ino");

    let mut types = Vec::new();
    let push_u32 = |buf: &mut Vec<u8>, v: u32| buf.extend_from_slice(&v.to_le_bytes());

    // Type 1: INT u32 (size=4, bits=32, encoding=0)
    push_u32(&mut types, s_u32);
    push_u32(&mut types, BTF_KIND_INT << 24);
    push_u32(&mut types, 4);
    push_u32(&mut types, 32);

    // Type 2: INT u64 (size=8, bits=64, encoding=0)
    push_u32(&mut types, s_u64);
    push_u32(&mut types, BTF_KIND_INT << 24);
    push_u32(&mut types, 8);
    push_u32(&mut types, 64);

    // Type 3: STRUCT routa_inode_key (size=16, vlen=3)
    push_u32(&mut types, s_key);
    push_u32(&mut types, (BTF_KIND_STRUCT << 24) | 3);
    push_u32(&mut types, 16);
    // member 0: dev (u32 @ bit 0)
    push_u32(&mut types, s_dev);
    push_u32(&mut types, 1);
    push_u32(&mut types, 0);
    // member 1: pad (u32 @ bit 32)
    push_u32(&mut types, s_pad);
    push_u32(&mut types, 1);
    push_u32(&mut types, 32);
    // member 2: ino (u64 @ bit 64)
    push_u32(&mut types, s_ino);
    push_u32(&mut types, 2);
    push_u32(&mut types, 64);

    let mut out = Vec::with_capacity(24 + types.len() + strings.len());
    out.extend_from_slice(&BTF_MAGIC.to_le_bytes());
    out.push(1); // version
    out.push(0); // flags
    out.extend_from_slice(&24u32.to_le_bytes()); // hdr_len
    out.extend_from_slice(&0u32.to_le_bytes()); // type_off
    out.extend_from_slice(&(types.len() as u32).to_le_bytes()); // type_len
    out.extend_from_slice(&(types.len() as u32).to_le_bytes()); // str_off
    out.extend_from_slice(&(strings.len() as u32).to_le_bytes()); // str_len
    out.extend_from_slice(&types);
    out.extend_from_slice(&strings);
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn synthetic_sk_storage_btf_roundtrips_through_parser() {
        let blob = build_sk_storage_btf();
        let parsed = ParsedBtf::parse(&blob).expect("valid synthetic BTF");
        assert_eq!(parsed.find_struct_member_offset("routa_inode_key", "dev"), Some(0));
        assert_eq!(parsed.find_struct_member_offset("routa_inode_key", "pad"), Some(4));
        assert_eq!(parsed.find_struct_member_offset("routa_inode_key", "ino"), Some(8));
    }

    #[test]
    fn resolves_running_kernel_vmlinux_btf_when_present() {
        let path = Path::new(VMLINUX_BTF_PATH);
        if !path.is_file() {
            return;
        }
        let parsed = ParsedBtf::from_file(path).expect("parse vmlinux BTF");
        let layout = parsed.resolve_kernel_layout().expect("resolve kernel layout");
        assert!(layout.task_mm_off > 0);
        assert!(layout.mm_exe_file_off > 0);
        assert!(layout.file_f_inode_off > 0);
        assert!(layout.inode_i_sb_off > 0);
        assert!(layout.inode_i_ino_off > 0);
        assert!(layout.sb_s_dev_off > 0);
        assert!(layout.socket_sk_off > 0);
        assert!(layout.func_socket_post_create_id > 0);
        assert!(layout.func_socket_sendmsg_id > 0);

        // Also sanity-check __sk_buff UAPI offsets used by linux_bpf.rs.
        assert_eq!(parsed.find_struct_member_offset("__sk_buff", "ifindex"), Some(40));
        assert_eq!(parsed.find_struct_member_offset("__sk_buff", "family"), Some(88));
        assert_eq!(parsed.find_struct_member_offset("__sk_buff", "sk"), Some(168));
    }
}

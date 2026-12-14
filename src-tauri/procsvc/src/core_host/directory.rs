#[cfg(windows)]
mod imp {
    use super::super::wide;
    use crate::{install::known_folder, localfile, server::SecurityDescriptor};
    use std::{
        fs::OpenOptions,
        io,
        mem::size_of,
        os::windows::{fs::OpenOptionsExt, io::AsRawHandle},
        path::{Path, PathBuf},
        ptr::{addr_of, null_mut},
    };
    use windows_sys::Win32::{
        Foundation::{LocalFree, ERROR_ALREADY_EXISTS},
        Security::{
            Authorization::{GetSecurityInfo, SE_FILE_OBJECT},
            *,
        },
        Storage::FileSystem::{
            CreateDirectoryW, FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT,
            FILE_GENERIC_EXECUTE, FILE_GENERIC_READ, FILE_SHARE_READ, FILE_SHARE_WRITE, READ_CONTROL,
        },
        UI::Shell::FOLDERID_ProgramData,
    };

    /// ProgramData 允许普通用户创建子目录。已有目录必须由管理员/SYSTEM 所有，
    /// 且未经信任的帐户不可修改父目录或访问内核目录。拒绝不合格的目录，不接管其中的文件。
    pub(crate) fn data_dir() -> Result<PathBuf, String> {
        let root = known_folder(&FOLDERID_ProgramData)?;
        data_dir_at(&root)
    }
    pub(crate) fn data_dir_at(root: &Path) -> Result<PathBuf, String> {
    let parent = root.join("Routa");
    let _root = localfile::hold(root, localfile::Expect::Dir)?;
    let _parent = private_dir(&parent, true)?;
    let core = parent.join("core");
    private_dir(&core, false)?;
    Ok(core)
}
fn private_dir(path: &Path, allow_read: bool) -> Result<localfile::Held, String> {
    let sd = SecurityDescriptor::from_sddl("D:P(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)")
        .map_err(|e| e.to_string())?;
    let sa = SECURITY_ATTRIBUTES {
        nLength: size_of::<SECURITY_ATTRIBUTES>() as _,
        lpSecurityDescriptor: sd.0,
        bInheritHandle: 0,
    };
    if unsafe { CreateDirectoryW(wide(path.as_os_str()).as_ptr(), &sa) } == 0 {
        let e = io::Error::last_os_error();
        if e.raw_os_error() != Some(ERROR_ALREADY_EXISTS as i32) {
            return Err(e.to_string());
        }
    }
    let held = localfile::hold(path, localfile::Expect::Dir)?;
    let f = OpenOptions::new()
        .access_mode(READ_CONTROL)
        .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE)
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT | FILE_FLAG_BACKUP_SEMANTICS)
        .open(path)
        .map_err(|e| e.to_string())?;
    unsafe {
        let (mut owner, mut acl, mut desc) = (null_mut(), null_mut(), null_mut());
        let rc = GetSecurityInfo(
            f.as_raw_handle(),
            SE_FILE_OBJECT,
            OWNER_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION,
            &mut owner,
            null_mut(),
            &mut acl,
            null_mut(),
            &mut desc,
        );
        if rc != 0 {
            return Err(io::Error::from_raw_os_error(rc as _).to_string());
        }
        let trusted = |sid| {
            IsWellKnownSid(sid, WinLocalSystemSid) != 0
                || IsWellKnownSid(sid, WinBuiltinAdministratorsSid) != 0
        };
        let mut system_children = false;
        let valid = !owner.is_null()
            && trusted(owner)
            && !acl.is_null()
            && (0..(*acl).AceCount).all(|i| {
                let mut entry = null_mut();
                if GetAce(acl, i.into(), &mut entry) == 0 {
                    return false;
                }
                let ace = entry.cast::<ACCESS_ALLOWED_ACE>();
                // ACCESS_DENIED_ACE 不授予权限。其它非标准 ACE 保守拒绝。
                match (*ace).Header.AceType {
                    1 => true,
                    0 => {
                        let sid = addr_of!((*ace).SidStart) as _;
                        let inherit = (*ace).Header.AceFlags;
                        let children = (OBJECT_INHERIT_ACE | CONTAINER_INHERIT_ACE) as u8;
                        if IsWellKnownSid(sid, WinLocalSystemSid) != 0
                            && inherit & children == children
                            && inherit & NO_PROPAGATE_INHERIT_ACE as u8 == 0
                        {
                            system_children = true;
                        }
                        trusted(sid)
                            || (allow_read
                                && (*ace).Mask & !(FILE_GENERIC_READ | FILE_GENERIC_EXECUTE) == 0)
                    }
                    _ => false,
                }
            });
        LocalFree(desc);
        if !valid || (!allow_read && !system_children) {
            return Err(format!(
                "core directory ACL does not satisfy managed service requirements: {}",
                path.display()
            ));
        }
    }
        Ok(held)
    }
}

#[cfg(unix)]
mod imp {
    use std::{
        fs,
        os::unix::fs::{MetadataExt, PermissionsExt},
        path::{Path, PathBuf},
    };

    pub(crate) fn data_dir() -> Result<PathBuf, String> {
        #[cfg(target_os = "macos")]
        let root = Path::new("/Library/Application Support");
        #[cfg(not(target_os = "macos"))]
        let root = Path::new("/var/lib");
        data_dir_at(root)
    }

    pub(crate) fn data_dir_at(root: &Path) -> Result<PathBuf, String> {
        #[cfg(target_os = "macos")]
        let parent = root.join("Routa");
        #[cfg(not(target_os = "macos"))]
        let parent = root.join("routa-procsvc");

        ensure_private_dir(&parent, 0o755)?;
        let core = parent.join("core");
        ensure_private_dir(&core, 0o700)?;
        Ok(core)
    }

    fn ensure_private_dir(path: &Path, mode: u32) -> Result<(), String> {
        if let Ok(meta) = fs::symlink_metadata(path) {
            if meta.file_type().is_symlink() || !meta.is_dir() {
                return Err(format!("refusing non-directory core path: {}", path.display()));
            }
            let euid = unsafe { libc::geteuid() };
            if meta.uid() != euid && meta.uid() != 0 {
                return Err(format!(
                    "core directory owner mismatch (uid {}): {}",
                    meta.uid(),
                    path.display()
                ));
            }
        } else {
            fs::create_dir_all(path).map_err(|e| e.to_string())?;
        }
        fs::set_permissions(path, fs::Permissions::from_mode(mode)).map_err(|e| e.to_string())?;
        Ok(())
    }
}

pub(super) use imp::{data_dir, data_dir_at};

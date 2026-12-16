//! Native macOS `SystemConfiguration` (`SCPreferences` + `SCDynamicStore`) and
//! `Security` (`AuthorizationCopyRights`) FFI backend for zero-subprocess system proxy management.
//!
//! Architectural guarantees:
//! 1. **Zero subprocess storm**: Reads `SCPreferences` + `SCDynamicStore` in-process in microseconds
//!    and commits multi-service updates in a single atomic `SCPreferencesCommitChanges` transaction.
//! 2. **Three-tier authorization isolation (P0-5)**: Preflights `"system.preferences.network"` via
//!    `AuthorizationCopyRights` *before* touching `SCPreferencesCommitChanges`. Only user-initiated
//!    actions pass `kAuthorizationFlagInteractionAllowed`; background patrol, startup recovery, and
//!    exit/panic/signal cleanup strictly omit it so `configd` never spawns repeated password prompts.
//!    The authorized `AuthorizationRef` is retained in memory until system proxy is released.
//! 3. **Non-destructive dictionary merge (P0-5)**: Clones each service's existing `Proxies`
//!    dictionary with `CFDictionaryCreateMutableCopy`, mutating only managed proxy keys while
//!    preserving `FTPPassive`, `ProxyAutoDiscoveryEnable`, MDM keys, etc.
//! 4. **`kSCStatusStale` concurrency safety (P1-3)**: Detects `kSCStatusStale` / `kSCStatusPrefsBusy`
//!    on commit, calls `SCPreferencesSynchronize`, re-reads live state, and retries cleanly.

use std::collections::BTreeMap;
use std::ffi::{c_void, CStr};
use std::ptr;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use core_foundation::array::CFArray;
use core_foundation::base::{CFType, TCFType};
use core_foundation::dictionary::CFDictionary;
use core_foundation::number::CFNumber;
use core_foundation::string::CFString;
use core_foundation_sys::array::{CFArrayGetCount, CFArrayGetValueAtIndex, CFArrayRef};
use core_foundation_sys::base::{kCFAllocatorDefault, CFRelease, CFTypeRef};
use core_foundation_sys::dictionary::{
    kCFTypeDictionaryKeyCallBacks, kCFTypeDictionaryValueCallBacks, CFDictionaryCreateMutable,
    CFDictionaryCreateMutableCopy, CFDictionaryGetValue, CFDictionaryRef, CFDictionaryRemoveValue,
    CFDictionarySetValue, CFMutableDictionaryRef,
};
use core_foundation_sys::number::CFNumberRef;
use core_foundation_sys::runloop::{
    kCFRunLoopDefaultMode, CFRunLoopAddSource, CFRunLoopGetCurrent, CFRunLoopRun,
};
use core_foundation_sys::string::CFStringRef;
use security_framework_sys::authorization::{
    errAuthorizationCanceled, errAuthorizationInteractionNotAllowed, errAuthorizationSuccess,
    kAuthorizationFlagDefaults, kAuthorizationFlagExtendRights,
    kAuthorizationFlagInteractionAllowed, AuthorizationCopyRights, AuthorizationCreate,
    AuthorizationFlags, AuthorizationFree, AuthorizationItem, AuthorizationRef,
    AuthorizationRights,
};
use system_configuration_sys::dynamic_store::{
    SCDynamicStoreContext, SCDynamicStoreCopyValue, SCDynamicStoreCreate,
    SCDynamicStoreCreateRunLoopSource, SCDynamicStoreRef, SCDynamicStoreSetNotificationKeys,
};
use system_configuration_sys::network_configuration::{
    SCNetworkProtocolGetConfiguration, SCNetworkProtocolGetEnabled,
    SCNetworkProtocolSetConfiguration, SCNetworkProtocolSetEnabled, SCNetworkServiceCopyAll,
    SCNetworkServiceCopyProtocol, SCNetworkServiceGetEnabled, SCNetworkServiceGetInterface,
    SCNetworkServiceGetName, SCNetworkServiceGetServiceID, SCNetworkServiceRef,
    SCNetworkSetCopyCurrent, SCNetworkSetCopyServices, SCNetworkSetGetServiceOrder,
};
use system_configuration_sys::preferences::{
    AuthorizationRef as ScAuthorizationRef, SCPreferencesApplyChanges, SCPreferencesCommitChanges,
    SCPreferencesCreate, SCPreferencesCreateWithAuthorization, SCPreferencesRef,
    SCPreferencesSynchronize,
};
use system_configuration_sys::schema_definitions::{
    kSCPropNetProxiesExceptionsList, kSCPropNetProxiesExcludeSimpleHostnames,
    kSCPropNetProxiesHTTPEnable, kSCPropNetProxiesHTTPPort, kSCPropNetProxiesHTTPProxy,
    kSCPropNetProxiesHTTPSEnable, kSCPropNetProxiesHTTPSPort, kSCPropNetProxiesHTTPSProxy,
    kSCPropNetProxiesProxyAutoConfigEnable, kSCPropNetProxiesProxyAutoConfigURLString,
    kSCPropNetProxiesSOCKSEnable, kSCPropNetProxiesSOCKSPort, kSCPropNetProxiesSOCKSProxy,
};

use super::{
    make_auth_interaction_required_error, AuthMode, MacAutoProxy, MacEndpointProxy, MacProxyStore,
    MacServiceDescriptor, MacServiceScope, MacServiceSnapshot, MacTransactError,
};
use crate::error::{BackendError, ErrorCode};

#[link(name = "SystemConfiguration", kind = "framework")]
extern "C" {
    static kSCNetworkProtocolTypeProxies: CFStringRef;
    fn SCError() -> libc::c_int;
    fn SCErrorString(status: libc::c_int) -> *const libc::c_char;
}

const K_SC_STATUS_PREFS_BUSY: libc::c_int = 3002;
const K_SC_STATUS_STALE: libc::c_int = 3005;
const ERR_AUTHORIZATION_INVALID_REF: i32 = -60002;

const NETWORK_PREFS_RIGHT: &[u8] = b"system.preferences.network\0";
const MAX_STALE_RETRIES: usize = 4;
const MAX_APPLY_BUSY_RETRIES: usize = 3;

struct CfReleaseGuard(CFTypeRef);

impl Drop for CfReleaseGuard {
    fn drop(&mut self) {
        if !self.0.is_null() {
            unsafe {
                CFRelease(self.0);
            }
        }
    }
}

struct SendAuthRef(AuthorizationRef);

// SAFETY: Apple `AuthorizationRef` handles are opaque thread-safe tokens backed by `authd`;
// shared ownership via `Arc<SendAuthRef>` guarantees `AuthorizationFree` runs only after
// every `SCPreferencesRef` created from it has been `CFRelease`d.
unsafe impl Send for SendAuthRef {}
unsafe impl Sync for SendAuthRef {}

impl Drop for SendAuthRef {
    fn drop(&mut self) {
        if !self.0.is_null() {
            unsafe {
                let _ = AuthorizationFree(self.0, kAuthorizationFlagDefaults);
            }
        }
    }
}

fn sc_last_error_detail(op: &str) -> (libc::c_int, String) {
    let code = unsafe { SCError() };
    let msg = unsafe {
        let ptr = SCErrorString(code);
        if ptr.is_null() {
            "unknown SystemConfiguration error".to_string()
        } else {
            CStr::from_ptr(ptr).to_string_lossy().into_owned()
        }
    };
    (code, format!("{op} failed (SCError {code}): {msg}"))
}

unsafe fn cfstring_to_rust(s: CFStringRef) -> Option<String> {
    if s.is_null() {
        return None;
    }
    Some(CFString::wrap_under_get_rule(s).to_string())
}

unsafe fn dict_get_i32(dict: CFDictionaryRef, key: CFStringRef) -> Option<i32> {
    if dict.is_null() || key.is_null() {
        return None;
    }
    let raw = CFDictionaryGetValue(dict, key.cast());
    if raw.is_null() {
        return None;
    }
    let ty = CFType::wrap_under_get_rule(raw);
    if ty.type_of() != CFNumber::type_id() {
        return None;
    }
    CFNumber::wrap_under_get_rule(raw as CFNumberRef).to_i32()
}

unsafe fn dict_get_string(dict: CFDictionaryRef, key: CFStringRef) -> Option<String> {
    if dict.is_null() || key.is_null() {
        return None;
    }
    let raw = CFDictionaryGetValue(dict, key.cast());
    if raw.is_null() {
        return None;
    }
    let ty = CFType::wrap_under_get_rule(raw);
    if ty.type_of() != CFString::type_id() {
        return None;
    }
    Some(CFString::wrap_under_get_rule(raw as CFStringRef).to_string())
}

unsafe fn dict_get_string_array(dict: CFDictionaryRef, key: CFStringRef) -> Vec<String> {
    if dict.is_null() || key.is_null() {
        return Vec::new();
    }
    let raw = CFDictionaryGetValue(dict, key.cast());
    if raw.is_null() {
        return Vec::new();
    }
    let ty = CFType::wrap_under_get_rule(raw);
    if ty.type_of() != CFArray::<CFType>::type_id() {
        return Vec::new();
    }
    let arr = raw as CFArrayRef;
    let count = CFArrayGetCount(arr);
    let mut out = Vec::with_capacity(count.max(0) as usize);
    for idx in 0..count {
        let item = CFArrayGetValueAtIndex(arr, idx);
        if item.is_null() {
            continue;
        }
        let item_ty = CFType::wrap_under_get_rule(item);
        if item_ty.type_of() == CFString::type_id() {
            out.push(CFString::wrap_under_get_rule(item as CFStringRef).to_string());
        }
    }
    out
}

unsafe fn snapshot_from_cf_dict(dict: CFDictionaryRef) -> MacServiceSnapshot {
    if dict.is_null() {
        return MacServiceSnapshot::default();
    }
    let read_ep = |en_k: CFStringRef, host_k: CFStringRef, port_k: CFStringRef| MacEndpointProxy {
        enabled: dict_get_i32(dict, en_k).unwrap_or(0) != 0,
        server: dict_get_string(dict, host_k).unwrap_or_default(),
        port: dict_get_i32(dict, port_k)
            .and_then(|v| u16::try_from(v).ok())
            .unwrap_or(0),
    };
    let web = read_ep(
        kSCPropNetProxiesHTTPEnable,
        kSCPropNetProxiesHTTPProxy,
        kSCPropNetProxiesHTTPPort,
    );
    let secure_web = read_ep(
        kSCPropNetProxiesHTTPSEnable,
        kSCPropNetProxiesHTTPSProxy,
        kSCPropNetProxiesHTTPSPort,
    );
    let socks = read_ep(
        kSCPropNetProxiesSOCKSEnable,
        kSCPropNetProxiesSOCKSProxy,
        kSCPropNetProxiesSOCKSPort,
    );
    let auto_proxy = MacAutoProxy {
        enabled: dict_get_i32(dict, kSCPropNetProxiesProxyAutoConfigEnable).unwrap_or(0) != 0,
        url: dict_get_string(dict, kSCPropNetProxiesProxyAutoConfigURLString).unwrap_or_default(),
    };
    let bypass = dict_get_string_array(dict, kSCPropNetProxiesExceptionsList);
    let exclude_simple_hostnames =
        dict_get_i32(dict, kSCPropNetProxiesExcludeSimpleHostnames).map(|v| v != 0);

    MacServiceSnapshot {
        web,
        secure_web,
        socks,
        auto_proxy,
        bypass,
        exclude_simple_hostnames,
    }
}

unsafe fn set_dict_i32(dict: CFMutableDictionaryRef, key: CFStringRef, val: i32) {
    let num = CFNumber::from(val);
    CFDictionarySetValue(dict, key.cast(), num.as_CFTypeRef());
}

unsafe fn set_dict_str(dict: CFMutableDictionaryRef, key: CFStringRef, val: &str) {
    let s = CFString::new(val);
    CFDictionarySetValue(dict, key.cast(), s.as_CFTypeRef());
}

unsafe fn apply_endpoint_to_cf_dict(
    dict: CFMutableDictionaryRef,
    en_key: CFStringRef,
    host_key: CFStringRef,
    port_key: CFStringRef,
    ep: &MacEndpointProxy,
) {
    set_dict_i32(dict, en_key, if ep.enabled { 1 } else { 0 });
    if ep.enabled || (!ep.server.is_empty() && ep.port > 0) {
        set_dict_str(dict, host_key, &ep.server);
        set_dict_i32(dict, port_key, i32::from(ep.port));
    } else {
        CFDictionaryRemoveValue(dict, host_key.cast());
        CFDictionaryRemoveValue(dict, port_key.cast());
    }
}

/// Clones `orig_dict` via `CFDictionaryCreateMutableCopy` (preserving `FTPPassive` and any
/// unmanaged keys) and merges only managed proxy fields from `snap`.
/// Caller owns the returned `CFMutableDictionaryRef` and must `CFRelease` it.
unsafe fn merge_snapshot_into_cf_dict(
    orig_dict: CFDictionaryRef,
    snap: &MacServiceSnapshot,
) -> Result<CFMutableDictionaryRef, BackendError> {
    let mutable = if orig_dict.is_null() {
        CFDictionaryCreateMutable(
            kCFAllocatorDefault,
            0,
            &kCFTypeDictionaryKeyCallBacks,
            &kCFTypeDictionaryValueCallBacks,
        )
    } else {
        CFDictionaryCreateMutableCopy(kCFAllocatorDefault, 0, orig_dict)
    };
    if mutable.is_null() {
        return Err(BackendError::detail(
            ErrorCode::SystemProxyApplyFailed,
            "CFDictionaryCreateMutableCopy returned null",
        ));
    }

    apply_endpoint_to_cf_dict(
        mutable,
        kSCPropNetProxiesHTTPEnable,
        kSCPropNetProxiesHTTPProxy,
        kSCPropNetProxiesHTTPPort,
        &snap.web,
    );
    apply_endpoint_to_cf_dict(
        mutable,
        kSCPropNetProxiesHTTPSEnable,
        kSCPropNetProxiesHTTPSProxy,
        kSCPropNetProxiesHTTPSPort,
        &snap.secure_web,
    );
    apply_endpoint_to_cf_dict(
        mutable,
        kSCPropNetProxiesSOCKSEnable,
        kSCPropNetProxiesSOCKSProxy,
        kSCPropNetProxiesSOCKSPort,
        &snap.socks,
    );

    let pac_enabled = snap.auto_proxy.enabled && !snap.auto_proxy.url.is_empty();
    set_dict_i32(
        mutable,
        kSCPropNetProxiesProxyAutoConfigEnable,
        if pac_enabled { 1 } else { 0 },
    );
    if !snap.auto_proxy.url.is_empty() {
        set_dict_str(
            mutable,
            kSCPropNetProxiesProxyAutoConfigURLString,
            &snap.auto_proxy.url,
        );
    } else {
        CFDictionaryRemoveValue(mutable, kSCPropNetProxiesProxyAutoConfigURLString.cast());
    }

    if snap.bypass.is_empty() {
        CFDictionaryRemoveValue(mutable, kSCPropNetProxiesExceptionsList.cast());
    } else {
        let items: Vec<CFString> = snap.bypass.iter().map(|s| CFString::new(s)).collect();
        let arr = CFArray::from_CFTypes(&items);
        CFDictionarySetValue(
            mutable,
            kSCPropNetProxiesExceptionsList.cast(),
            arr.as_CFTypeRef(),
        );
    }

    match snap.exclude_simple_hostnames {
        Some(ex) => set_dict_i32(
            mutable,
            kSCPropNetProxiesExcludeSimpleHostnames,
            if ex { 1 } else { 0 },
        ),
        None => CFDictionaryRemoveValue(mutable, kSCPropNetProxiesExcludeSimpleHostnames.cast()),
    }

    Ok(mutable)
}

/// Queries `SCDynamicStore` `State:/Network/Global/IPv4` (fallback `IPv6`) for `PrimaryService` UUID.
pub fn query_primary_service_id() -> Option<String> {
    unsafe {
        let name = CFString::from_static_string("Routa.PrimaryServiceProbe");
        let store = SCDynamicStoreCreate(
            kCFAllocatorDefault,
            name.as_concrete_TypeRef(),
            None,
            ptr::null_mut(),
        );
        if store.is_null() {
            return None;
        }
        let _store_guard = CfReleaseGuard(store.cast());
        let primary_key = CFString::from_static_string("PrimaryService");

        for global_key in [
            "State:/Network/Global/IPv4",
            "State:/Network/Global/IPv6",
        ] {
            let cf_key = CFString::from_static_string(global_key);
            let val = SCDynamicStoreCopyValue(store, cf_key.as_concrete_TypeRef());
            if val.is_null() {
                continue;
            }
            let _val_guard = CfReleaseGuard(val);
            let ty = CFType::wrap_under_get_rule(val);
            if ty.type_of() != CFDictionary::<CFString, CFType>::type_id() {
                continue;
            }
            if let Some(id) = dict_get_string(val as CFDictionaryRef, primary_key.as_concrete_TypeRef())
            {
                if !id.trim().is_empty() {
                    return Some(id);
                }
            }
        }
        None
    }
}

struct EnumeratedService {
    descriptor: MacServiceDescriptor,
    protocol_enabled: bool,
    protocol_ref: system_configuration_sys::network_configuration::SCNetworkProtocolRef,
}

impl Drop for EnumeratedService {
    fn drop(&mut self) {
        if !self.protocol_ref.is_null() {
            unsafe {
                CFRelease(self.protocol_ref.cast());
            }
        }
    }
}

unsafe fn read_item_snapshot(item: &EnumeratedService) -> MacServiceSnapshot {
    let mut snap = snapshot_from_cf_dict(SCNetworkProtocolGetConfiguration(item.protocol_ref));
    if !item.protocol_enabled {
        snap.web.enabled = false;
        snap.secure_web.enabled = false;
        snap.socks.enabled = false;
        snap.auto_proxy.enabled = false;
    }
    snap
}

/// Enumerates proxy-capable network services in `prefs` according to `scope` (current Location
/// `SCNetworkSet` or all sets across Locations), preserving primary-service priority and order.
unsafe fn enumerate_proxy_services_in_prefs(
    prefs: SCPreferencesRef,
    primary_id: Option<&str>,
    scope: MacServiceScope,
) -> Result<Vec<EnumeratedService>, BackendError> {
    let current_set = match scope {
        MacServiceScope::CurrentSet => SCNetworkSetCopyCurrent(prefs),
        MacServiceScope::AllSets => ptr::null(),
    };
    let mut order_ids: Vec<String> = Vec::new();
    let services_array: CFArrayRef;
    let _set_guard: Option<CfReleaseGuard>;

    if !current_set.is_null() {
        _set_guard = Some(CfReleaseGuard(current_set.cast()));
        let order_arr = SCNetworkSetGetServiceOrder(current_set);
        if !order_arr.is_null() {
            let n = CFArrayGetCount(order_arr);
            for i in 0..n {
                let item = CFArrayGetValueAtIndex(order_arr, i);
                if !item.is_null() {
                    if let Some(s) = cfstring_to_rust(item as CFStringRef) {
                        order_ids.push(s);
                    }
                }
            }
        }
        services_array = SCNetworkSetCopyServices(current_set);
    } else {
        _set_guard = None;
        services_array = SCNetworkServiceCopyAll(prefs);
    }

    if services_array.is_null() {
        let (_, detail) = sc_last_error_detail("SCNetworkSetCopyServices");
        return Err(BackendError::detail(
            ErrorCode::SystemProxyApplyFailed,
            detail,
        ));
    }
    let _services_guard = CfReleaseGuard(services_array.cast());

    let count = CFArrayGetCount(services_array);
    let mut list: Vec<EnumeratedService> = Vec::with_capacity(count.max(0) as usize);

    for idx in 0..count {
        let svc = CFArrayGetValueAtIndex(services_array, idx) as SCNetworkServiceRef;
        if svc.is_null() {
            continue;
        }
        let Some(id) = cfstring_to_rust(SCNetworkServiceGetServiceID(svc)) else {
            continue;
        };
        let name = cfstring_to_rust(SCNetworkServiceGetName(svc)).unwrap_or_else(|| id.clone());
        if SCNetworkServiceGetInterface(svc).is_null() {
            continue;
        }
        let proto = SCNetworkServiceCopyProtocol(svc, kSCNetworkProtocolTypeProxies);
        if proto.is_null() {
            continue;
        }
        let svc_enabled = SCNetworkServiceGetEnabled(svc) != 0;
        let protocol_enabled = SCNetworkProtocolGetEnabled(proto) != 0;
        list.push(EnumeratedService {
            descriptor: MacServiceDescriptor {
                id,
                name,
                enabled: svc_enabled,
            },
            protocol_enabled,
            protocol_ref: proto,
        });
    }

    list.sort_by_key(|item| {
        let is_primary = primary_id.is_some_and(|p| p == item.descriptor.id);
        let order_pos = order_ids
            .iter()
            .position(|oid| oid == &item.descriptor.id)
            .unwrap_or(usize::MAX);
        (if is_primary { 0usize } else { 1usize }, order_pos)
    });

    Ok(list)
}

pub struct NativeMacProxyStore {
    auth: Mutex<Option<Arc<SendAuthRef>>>,
}

impl NativeMacProxyStore {
    pub fn new() -> Self {
        Self {
            auth: Mutex::new(None),
        }
    }

    fn get_or_create_auth_handle(
        &self,
        mode: AuthMode,
    ) -> Result<Arc<SendAuthRef>, BackendError> {
        let mut guard = match mode {
            AuthMode::PanicCleanup => match self.auth.try_lock() {
                Ok(g) => g,
                Err(std::sync::TryLockError::Poisoned(p)) => p.into_inner(),
                Err(std::sync::TryLockError::WouldBlock) => {
                    return Err(BackendError::detail(
                        ErrorCode::SystemProxyApplyFailed,
                        "authorization lock busy during panic cleanup",
                    ));
                }
            },
            _ => self.auth.lock().unwrap_or_else(|e| e.into_inner()),
        };
        if let Some(existing) = guard.as_ref() {
            return Ok(Arc::clone(existing));
        }
        let mut raw: AuthorizationRef = ptr::null_mut();
        let status = unsafe {
            AuthorizationCreate(ptr::null(), ptr::null(), kAuthorizationFlagDefaults, &mut raw)
        };
        if status != errAuthorizationSuccess || raw.is_null() {
            return Err(BackendError::detail(
                ErrorCode::SystemProxyApplyFailed,
                format!("AuthorizationCreate failed (OSStatus {status})"),
            ));
        }
        let handle = Arc::new(SendAuthRef(raw));
        *guard = Some(Arc::clone(&handle));
        Ok(handle)
    }

    fn invalidate_auth_handle_if_same(&self, stale: &Arc<SendAuthRef>, mode: AuthMode) {
        let mut guard = match mode {
            AuthMode::PanicCleanup => match self.auth.try_lock() {
                Ok(g) => g,
                Err(std::sync::TryLockError::Poisoned(p)) => p.into_inner(),
                Err(std::sync::TryLockError::WouldBlock) => return,
            },
            _ => self.auth.lock().unwrap_or_else(|e| e.into_inner()),
        };
        if guard.as_ref().is_some_and(|cur| Arc::ptr_eq(cur, stale)) {
            *guard = None;
        }
    }

    /// Preflights `"system.preferences.network"` via `AuthorizationCopyRights` *outside* any
    /// mutex lock (so interactive password prompts never stall exit/watcher threads) and returns
    /// an owned `Arc<SendAuthRef>` that keeps the handle alive until `SCPreferencesRef` drops.
    fn preflight_authorization(&self, mode: AuthMode) -> Result<Arc<SendAuthRef>, BackendError> {
        for attempt in 0..2 {
            let handle = self.get_or_create_auth_handle(mode)?;
            let mut item = AuthorizationItem {
                name: NETWORK_PREFS_RIGHT.as_ptr().cast(),
                valueLength: 0,
                value: ptr::null_mut(),
                flags: 0,
            };
            let rights = AuthorizationRights {
                count: 1,
                items: &mut item,
            };
            let flags: AuthorizationFlags = match mode {
                AuthMode::Interactive => {
                    kAuthorizationFlagDefaults
                        | kAuthorizationFlagInteractionAllowed
                        | kAuthorizationFlagExtendRights
                }
                AuthMode::NonInteractive | AuthMode::PanicCleanup => {
                    kAuthorizationFlagDefaults | kAuthorizationFlagExtendRights
                }
            };

            let status = unsafe {
                AuthorizationCopyRights(handle.0, &rights, ptr::null(), flags, ptr::null_mut())
            };
            if status == errAuthorizationSuccess {
                return Ok(handle);
            }
            if status == ERR_AUTHORIZATION_INVALID_REF && attempt == 0 {
                self.invalidate_auth_handle_if_same(&handle, mode);
                continue;
            }
            if status == errAuthorizationCanceled {
                return Err(BackendError::new(ErrorCode::UserCancelled));
            }
            if status == errAuthorizationInteractionNotAllowed {
                return Err(make_auth_interaction_required_error());
            }
            return Err(BackendError::detail(
                ErrorCode::SystemProxyApplyFailed,
                format!(
                    "AuthorizationCopyRights(system.preferences.network) failed (OSStatus {status})"
                ),
            ));
        }
        Err(BackendError::detail(
            ErrorCode::SystemProxyApplyFailed,
            "AuthorizationCopyRights failed after invalid-ref recreate",
        ))
    }
}

impl MacProxyStore for NativeMacProxyStore {
    fn preflight_auth(&self, auth: AuthMode) -> Result<(), BackendError> {
        self.preflight_authorization(auth).map(drop)
    }

    fn read_services(
        &self,
        scope: MacServiceScope,
    ) -> Result<(Vec<MacServiceDescriptor>, BTreeMap<String, MacServiceSnapshot>), BackendError>
    {
        let primary = query_primary_service_id();
        unsafe {
            let app_name = CFString::from_static_string("Routa");
            let prefs =
                SCPreferencesCreate(kCFAllocatorDefault, app_name.as_concrete_TypeRef(), ptr::null());
            if prefs.is_null() {
                let (_, detail) = sc_last_error_detail("SCPreferencesCreate");
                return Err(BackendError::detail(
                    ErrorCode::SystemProxyApplyFailed,
                    detail,
                ));
            }
            let _prefs_guard = CfReleaseGuard(prefs.cast());

            let items = enumerate_proxy_services_in_prefs(prefs, primary.as_deref(), scope)?;
            let mut descriptors = Vec::with_capacity(items.len());
            let mut snapshots = BTreeMap::new();

            for item in &items {
                let snap = read_item_snapshot(item);
                descriptors.push(item.descriptor.clone());
                snapshots.insert(item.descriptor.id.clone(), snap);
            }
            Ok((descriptors, snapshots))
        }
    }

    fn transact(
        &self,
        auth: AuthMode,
        scope: MacServiceScope,
        plan: &mut dyn FnMut(
            &[MacServiceDescriptor],
            &BTreeMap<String, MacServiceSnapshot>,
        ) -> Result<BTreeMap<String, MacServiceSnapshot>, BackendError>,
    ) -> Result<(), MacTransactError> {
        // Declared BEFORE `_prefs_guard` so `SCPreferencesRef` is always `CFRelease`d before
        // `SendAuthRef::drop` can ever call `AuthorizationFree`.
        let _auth_keep_alive = self
            .preflight_authorization(auth)
            .map_err(|error| MacTransactError {
                error,
                committed_to_disk: false,
            })?;
        let auth_ref = _auth_keep_alive.0 as ScAuthorizationRef;
        let primary = query_primary_service_id();

        unsafe {
            let app_name = CFString::from_static_string("Routa");
            let prefs = SCPreferencesCreateWithAuthorization(
                kCFAllocatorDefault,
                app_name.as_concrete_TypeRef(),
                ptr::null(),
                auth_ref,
            );
            if prefs.is_null() {
                let (_, detail) = sc_last_error_detail("SCPreferencesCreateWithAuthorization");
                return Err(MacTransactError {
                    error: BackendError::detail(ErrorCode::SystemProxyApplyFailed, detail),
                    committed_to_disk: false,
                });
            }
            let _prefs_guard = CfReleaseGuard(prefs.cast());

            for attempt in 0..MAX_STALE_RETRIES {
                if attempt > 0 {
                    SCPreferencesSynchronize(prefs);
                }
                let items =
                    enumerate_proxy_services_in_prefs(prefs, primary.as_deref(), scope).map_err(
                        |error| MacTransactError {
                            error,
                            committed_to_disk: false,
                        },
                    )?;
                let mut descriptors = Vec::with_capacity(items.len());
                let mut snapshots = BTreeMap::new();
                for item in &items {
                    snapshots.insert(item.descriptor.id.clone(), read_item_snapshot(item));
                    descriptors.push(item.descriptor.clone());
                }

                let mutations = plan(&descriptors, &snapshots).map_err(|error| MacTransactError {
                    error,
                    committed_to_disk: false,
                })?;
                if mutations.is_empty() {
                    return Ok(());
                }

                for (target_id, desired_snap) in &mutations {
                    let Some(item) = items.iter().find(|it| &it.descriptor.id == target_id) else {
                        continue;
                    };
                    if SCNetworkProtocolGetEnabled(item.protocol_ref) == 0 {
                        let _ = SCNetworkProtocolSetEnabled(item.protocol_ref, 1);
                    }
                    let orig_cfg = SCNetworkProtocolGetConfiguration(item.protocol_ref);
                    let merged =
                        merge_snapshot_into_cf_dict(orig_cfg, desired_snap).map_err(|error| {
                            MacTransactError {
                                error,
                                committed_to_disk: false,
                            }
                        })?;
                    let _merged_guard = CfReleaseGuard(merged.cast());
                    if SCNetworkProtocolSetConfiguration(item.protocol_ref, merged.cast()) == 0 {
                        let (_, detail) = sc_last_error_detail("SCNetworkProtocolSetConfiguration");
                        return Err(MacTransactError {
                            error: BackendError::detail(ErrorCode::SystemProxyApplyFailed, detail),
                            committed_to_disk: false,
                        });
                    }
                }

                if SCPreferencesCommitChanges(prefs) == 0 {
                    let (code, detail) = sc_last_error_detail("SCPreferencesCommitChanges");
                    if (code == K_SC_STATUS_STALE || code == K_SC_STATUS_PREFS_BUSY)
                        && attempt + 1 < MAX_STALE_RETRIES
                    {
                        if code == K_SC_STATUS_PREFS_BUSY {
                            std::thread::sleep(Duration::from_millis(25));
                        }
                        continue;
                    }
                    return Err(MacTransactError {
                        error: BackendError::detail(ErrorCode::SystemProxyApplyFailed, detail),
                        committed_to_disk: false,
                    });
                }

                for apply_attempt in 0..MAX_APPLY_BUSY_RETRIES {
                    if SCPreferencesApplyChanges(prefs) != 0 {
                        return Ok(());
                    }
                    let (code, detail) = sc_last_error_detail("SCPreferencesApplyChanges");
                    if code == K_SC_STATUS_PREFS_BUSY && apply_attempt + 1 < MAX_APPLY_BUSY_RETRIES
                    {
                        std::thread::sleep(Duration::from_millis(25));
                        continue;
                    }
                    return Err(MacTransactError {
                        error: BackendError::detail(ErrorCode::SystemProxyApplyFailed, detail),
                        committed_to_disk: true,
                    });
                }
                return Ok(());
            }

            Err(MacTransactError {
                error: BackendError::detail(
                    ErrorCode::SystemProxyApplyFailed,
                    "SCPreferencesCommitChanges exceeded stale/busy retry limit",
                ),
                committed_to_disk: false,
            })
        }
    }

    fn clear_retained_auth(&self, mode: AuthMode) {
        match mode {
            AuthMode::PanicCleanup => {
                match self.auth.try_lock() {
                    Ok(mut g) => {
                        let _ = g.take();
                    }
                    Err(std::sync::TryLockError::Poisoned(p)) => {
                        let _ = p.into_inner().take();
                    }
                    Err(std::sync::TryLockError::WouldBlock) => {}
                }
            }
            _ => {
                let _ = self.auth.lock().unwrap_or_else(|e| e.into_inner()).take();
            }
        }
    }
}

/// Spawns a dedicated `CFRunLoop` thread watching `SCDynamicStore` proxy & primary-route keys
/// so `SystemProxy` updates its atomic `owns_port_cached` snapshot and wakes `Desktop::spawn_monitor`
/// immediately upon network switches or external proxy changes.
pub fn spawn_dynamic_store_watcher(on_change: Arc<dyn Fn() + Send + Sync>) {
    unsafe extern "C" fn dynamic_store_callback(
        _store: SCDynamicStoreRef,
        _changed_keys: CFArrayRef,
        info: *mut c_void,
    ) {
        if info.is_null() {
            return;
        }
        let cb = &*(info as *const Arc<dyn Fn() + Send + Sync>);
        let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| cb()));
    }

    let _ = std::thread::Builder::new()
        .name("routa-scproxy-watch".into())
        .spawn(move || unsafe {
            let boxed_cb = Box::new(on_change);
            let info_ptr = Box::into_raw(boxed_cb) as *mut c_void;
            let mut ctx = SCDynamicStoreContext {
                version: 0,
                info: info_ptr,
                retain: None,
                release: None,
                copyDescription: None,
            };
            let name = CFString::from_static_string("Routa.SystemProxyWatcher");
            let store = SCDynamicStoreCreate(
                kCFAllocatorDefault,
                name.as_concrete_TypeRef(),
                Some(dynamic_store_callback),
                &mut ctx,
            );
            if store.is_null() {
                let _ = Box::from_raw(info_ptr as *mut Arc<dyn Fn() + Send + Sync>);
                return;
            }
            let _store_guard = CfReleaseGuard(store.cast());

            let exact_keys = [
                CFString::from_static_string("State:/Network/Global/IPv4"),
                CFString::from_static_string("State:/Network/Global/IPv6"),
                CFString::from_static_string("State:/Network/Global/Proxies"),
            ];
            let patterns = [CFString::from_static_string(
                "Setup:/Network/Service/[^/]+/Proxies",
            )];
            let cf_keys = CFArray::from_CFTypes(&exact_keys);
            let cf_patterns = CFArray::from_CFTypes(&patterns);

            if SCDynamicStoreSetNotificationKeys(
                store,
                cf_keys.as_concrete_TypeRef(),
                cf_patterns.as_concrete_TypeRef(),
            ) == 0
            {
                drop(_store_guard);
                let _ = Box::from_raw(info_ptr as *mut Arc<dyn Fn() + Send + Sync>);
                return;
            }

            let source = SCDynamicStoreCreateRunLoopSource(kCFAllocatorDefault, store, 0);
            if source.is_null() {
                drop(_store_guard);
                let _ = Box::from_raw(info_ptr as *mut Arc<dyn Fn() + Send + Sync>);
                return;
            }
            let _source_guard = CfReleaseGuard(source.cast());

            let rl = CFRunLoopGetCurrent();
            CFRunLoopAddSource(rl, source, kCFRunLoopDefaultMode);
            CFRunLoopRun();
        });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn live_scpreferences_reader_enumerates_host_services_and_merges_cf_dict_preserving_unmanaged_keys() {
        // 1. Live read-only smoke test against this Mac's real SCPreferences + SCDynamicStore
        let store = NativeMacProxyStore::new();
        let (services, snapshots) = store.read_all().expect("SCPreferences read_all must succeed without elevation");
        for svc in &services {
            assert!(!svc.id.is_empty());
            assert!(!svc.name.is_empty());
            assert!(snapshots.contains_key(&svc.id));
        }

        // 2. Verify CFDictionaryCreateMutableCopy preserves FTPPassive & custom keys across enable -> restore
        unsafe {
            let orig = CFDictionaryCreateMutable(
                kCFAllocatorDefault,
                0,
                &kCFTypeDictionaryKeyCallBacks,
                &kCFTypeDictionaryValueCallBacks,
            );
            assert!(!orig.is_null());
            let _orig_guard = CfReleaseGuard(orig.cast());

            let ftp_passive_key = CFString::from_static_string("FTPPassive");
            let custom_mdm_key = CFString::from_static_string("CustomEnterpriseTag");
            set_dict_i32(orig, ftp_passive_key.as_concrete_TypeRef(), 1);
            set_dict_str(orig, custom_mdm_key.as_concrete_TypeRef(), "corp-mdm-v2");
            set_dict_i32(orig, kSCPropNetProxiesExcludeSimpleHostnames, 0);

            let before = snapshot_from_cf_dict(orig.cast());
            assert_eq!(before.exclude_simple_hostnames, Some(0 != 0));

            let applied = MacServiceSnapshot::for_port(7890);
            let merged_enable = merge_snapshot_into_cf_dict(orig.cast(), &applied).unwrap();
            let _merged_enable_guard = CfReleaseGuard(merged_enable.cast());

            // Unmanaged keys MUST survive intact!
            assert_eq!(
                dict_get_i32(merged_enable.cast(), ftp_passive_key.as_concrete_TypeRef()),
                Some(1)
            );
            assert_eq!(
                dict_get_string(merged_enable.cast(), custom_mdm_key.as_concrete_TypeRef()).as_deref(),
                Some("corp-mdm-v2")
            );
            let read_applied = snapshot_from_cf_dict(merged_enable.cast());
            assert!(read_applied.normalized_eq(&applied));
            assert_eq!(read_applied.exclude_simple_hostnames, Some(true));

            // Restoring `before` clears managed host/port while still preserving unmanaged keys & ExcludeSimpleHostnames=0!
            let merged_restore = merge_snapshot_into_cf_dict(merged_enable.cast(), &before).unwrap();
            let _merged_restore_guard = CfReleaseGuard(merged_restore.cast());
            assert_eq!(
                dict_get_i32(merged_restore.cast(), ftp_passive_key.as_concrete_TypeRef()),
                Some(1)
            );
            assert_eq!(
                dict_get_string(merged_restore.cast(), custom_mdm_key.as_concrete_TypeRef()).as_deref(),
                Some("corp-mdm-v2")
            );
            let read_restored = snapshot_from_cf_dict(merged_restore.cast());
            assert!(read_restored.normalized_eq(&before));
            assert_eq!(read_restored.exclude_simple_hostnames, Some(false));
        }
    }

    #[test]
    fn non_interactive_preflight_never_blocks_or_panics() {
        let store = NativeMacProxyStore::new();
        // Either succeeds silently (admin session right allowed without prompt) or returns
        // User-prompt-suppressed `auth_interaction_required` (-60007) immediately without UI!
        match store.preflight_authorization(AuthMode::NonInteractive) {
            Ok(auth_ref) => assert!(!auth_ref.0.is_null()),
            Err(err) => assert!(
                super::super::SystemProxy::is_auth_interaction_required(&err)
                    || err.code == ErrorCode::SystemProxyApplyFailed,
                "unexpected error: {err:?}"
            ),
        }
        store.clear_retained_auth(AuthMode::NonInteractive);
    }
}

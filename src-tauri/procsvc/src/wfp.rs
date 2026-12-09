//! `Guard` 的真实实现：Windows 筛选平台（WFP）用户态 API。
//!
//! 本服务注册自己的 provider 与 sublayer（都持久），对每个受防护的 exe 在
//! `ALE_AUTH_CONNECT_V4/V6`、`ALE_AUTH_RECV_ACCEPT_V4/V6` 四层各加：
//! - 阻断（权重 1，持久）；
//! - 局域网目的地址及回环放行（权重 15，持久，回环条件含 `FWP_CONDITION_FLAG_IS_LOOPBACK`）；
//! - 开机阶段也注册相同的持久防护策略副本；
//! - 动态放行（权重 10，服务退出时删除）；TUN 模式还须匹配 RoutaTun 的接口 LUID。
//!
//! 过滤器 id 不落盘：每次操作都按 provider 枚举，按名字识别种类、按描述（安装时的 exe 写法）
//! 经 [`exe_key`] 识别 exe，从而幂等、且不区分大小写。

use ipnet::IpNet;
use routa_procsvc_proto::APP_ROUTING_LAN_CIDRS;
use std::ffi::c_void;
use std::mem::zeroed;
use std::path::Path;
use std::ptr::{null, null_mut};
use std::sync::LazyLock;

use windows_sys::core::GUID;
use windows_sys::Win32::Foundation::{
    FWP_E_ALREADY_EXISTS, FWP_E_FILTER_NOT_FOUND, FWP_E_PROVIDER_NOT_FOUND,
    FWP_E_SUBLAYER_NOT_FOUND, HANDLE,
};
use windows_sys::Win32::NetworkManagement::WindowsFilteringPlatform::*;
use windows_sys::Win32::System::Rpc::RPC_C_AUTHN_WINNT;

use crate::engine::Guard;
use crate::localfile;
use crate::reconcile::exe_key;

#[cfg(not(test))]
const PROVIDER_KEY: GUID = GUID::from_u128(0x5f3b2c1e_7a44_4d2b_9c51_0b6f2a7e1d01);
#[cfg(not(test))]
const SUBLAYER_KEY: GUID = GUID::from_u128(0x5f3b2c1e_7a44_4d2b_9c51_0b6f2a7e1d02);
// 管理员集成测试会删除整个 provider，必须与机器上运行的服务隔离。
#[cfg(test)]
const PROVIDER_KEY: GUID = GUID::from_u128(0xb5369787_c391_42d7_b081_73cc10187ca1);
#[cfg(test)]
const SUBLAYER_KEY: GUID = GUID::from_u128(0x3bcde26f_d02b_4390_8ee4_7904c9f8bed6);
const PROVIDER_NAME: &str = "Routa";
const SUBLAYER_NAME: &str = "Routa 进程分流";
const SUBLAYER_WEIGHT: u16 = 0x8000;

const LAYERS: [GUID; 4] = [
    FWPM_LAYER_ALE_AUTH_CONNECT_V4,
    FWPM_LAYER_ALE_AUTH_CONNECT_V6,
    FWPM_LAYER_ALE_AUTH_RECV_ACCEPT_V4,
    FWPM_LAYER_ALE_AUTH_RECV_ACCEPT_V6,
];

/// WFP 过滤器种类；TUN 放行绑定到创建规则时的接口。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Kind {
    Block,
    Loopback,
    Permit,
    TunPermit(u64),
    Lan(IpNet),
}

impl Kind {
    const FIXED: [Kind; 3] = [Kind::Block, Kind::Loopback, Kind::Permit];

    fn label(self) -> &'static str {
        match self {
            Kind::Block => "阻断",
            Kind::Loopback => "回环",
            Kind::Permit => "放行",
            Kind::TunPermit(_) => "TUN",
            Kind::Lan(_) => "LAN",
        }
    }

    fn weight(self) -> u8 {
        match self {
            Kind::Block => 1,
            Kind::Loopback | Kind::Lan(_) => 15,
            Kind::Permit | Kind::TunPermit(_) => 10,
        }
    }

    /// 持久过滤器加在持久会话里；否则加在动态会话里。
    fn persistent(self) -> bool {
        !matches!(self, Kind::Permit | Kind::TunPermit(_))
    }
}

fn filter_name(kind: Kind, exe: &str) -> String {
    match kind {
        Kind::Lan(net) => format!("Routa – LAN {net} {exe}"),
        Kind::TunPermit(luid) => format!("Routa – TUN {luid} {exe}"),
        _ => format!("Routa – {} {exe}", kind.label()),
    }
}

fn kind_of(name: &str) -> Option<Kind> {
    let rest = name.strip_prefix("Routa – ")?;
    if let Some(tun) = rest.strip_prefix("TUN ") {
        return tun.split_once(' ')?.0.parse().ok().map(Kind::TunPermit);
    }
    if let Some(lan) = rest.strip_prefix("LAN ") {
        return lan.split_once(' ')?.0.parse().ok().map(Kind::Lan);
    }
    Kind::FIXED.into_iter().find(|k| {
        rest.strip_prefix(k.label())
            .is_some_and(|r| r.starts_with(' '))
    })
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct Placement {
    layer: usize,
    kind: Kind,
    boot: bool,
}

fn placements(kinds: &[Kind], boot_copy: bool) -> Vec<Placement> {
    let mut out = Vec::new();
    for (layer, key) in LAYERS.iter().enumerate() {
        let ipv4 = same_guid(key, &FWPM_LAYER_ALE_AUTH_CONNECT_V4)
            || same_guid(key, &FWPM_LAYER_ALE_AUTH_RECV_ACCEPT_V4);
        for &kind in kinds {
            if let Kind::Lan(net) = kind {
                if matches!(net, IpNet::V4(_)) != ipv4 {
                    continue;
                }
            }
            out.push(Placement {
                layer,
                kind,
                boot: false,
            });
            if boot_copy {
                out.push(Placement {
                    layer,
                    kind,
                    boot: true,
                });
            }
        }
    }
    out
}

static PROTECTION: LazyLock<Vec<Placement>> = LazyLock::new(|| {
    let mut kinds = vec![Kind::Block, Kind::Loopback];
    kinds.extend(
        APP_ROUTING_LAN_CIDRS
            .iter()
            .map(|s| Kind::Lan(s.parse().expect("LAN CIDR"))),
    );
    placements(&kinds, true)
});

/// 已安装的一条本 provider 过滤器。
struct Installed {
    id: u64,
    boot: bool,
    layer: usize,
    /// 名字不认识（别的版本留下的）时为 None，只会被 `cleanup_all` 删除。
    kind: Option<Kind>,
    /// 安装时的 exe 写法（存在过滤器描述里）。
    exe: String,
}

fn check(what: &str, rc: u32) -> Result<(), String> {
    if rc == 0 {
        Ok(())
    } else {
        Err(format!("{what} failed: 0x{rc:08X}"))
    }
}

fn is(rc: u32, err: windows_sys::core::HRESULT) -> bool {
    rc == err as u32
}

fn same_guid(a: &GUID, b: &GUID) -> bool {
    (a.data1, a.data2, a.data3, a.data4) == (b.data1, b.data2, b.data3, b.data4)
}

fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(Some(0)).collect()
}

/// # Safety
/// `p` 为空或指向以 0 结尾的 UTF-16 串。
unsafe fn from_wide(p: *const u16) -> String {
    if p.is_null() {
        return String::new();
    }
    let mut n = 0;
    while *p.add(n) != 0 {
        n += 1;
    }
    String::from_utf16_lossy(std::slice::from_raw_parts(p, n))
}

/// 引擎句柄，析构时关闭（动态会话随之结束）。
struct Engine(HANDLE);

impl Engine {
    fn open(dynamic: bool) -> Result<Engine, String> {
        // SAFETY: session 在调用期间有效；成功时 h 为有效句柄，交给 Engine 管理。
        unsafe {
            let mut session: FWPM_SESSION0 = zeroed();
            if dynamic {
                session.flags = FWPM_SESSION_FLAG_DYNAMIC;
            }
            let mut h: HANDLE = null_mut();
            check(
                "FwpmEngineOpen0",
                FwpmEngineOpen0(null(), RPC_C_AUTHN_WINNT, null(), &session, &mut h),
            )?;
            Ok(Engine(h))
        }
    }

    /// 在一个 WFP 事务里执行 `f`：要么全部生效，要么全部回滚。
    fn txn(&self, f: impl FnOnce() -> Result<(), String>) -> Result<(), String> {
        // SAFETY: self.0 是有效引擎句柄。
        unsafe {
            check("FwpmTransactionBegin0", FwpmTransactionBegin0(self.0, 0))?;
            match f() {
                Ok(()) => check("FwpmTransactionCommit0", FwpmTransactionCommit0(self.0)),
                Err(e) => {
                    FwpmTransactionAbort0(self.0);
                    Err(e)
                }
            }
        }
    }

    fn delete(&self, id: u64) -> Result<(), String> {
        // SAFETY: self.0 是有效引擎句柄。
        let rc = unsafe { FwpmFilterDeleteById0(self.0, id) };
        if is(rc, FWP_E_FILTER_NOT_FOUND) {
            return Ok(());
        }
        check("FwpmFilterDeleteById0", rc)
    }
}

impl Drop for Engine {
    fn drop(&mut self) {
        // SAFETY: 句柄由 FwpmEngineOpen0 打开，只关闭这一次。
        unsafe {
            FwpmEngineClose0(self.0);
        }
    }
}

/// `FwpmGetAppIdFromFileName0` 返回的 app id，析构时释放。
struct AppId(*mut FWP_BYTE_BLOB);

impl AppId {
    fn of(exe: &str) -> Result<AppId, String> {
        // 只走本地磁盘、不跟随重解析点；取 app id 期间一直占住路径（见 localfile）。
        let _held = localfile::hold(Path::new(exe), localfile::Expect::File)?;
        let w = wide(exe);
        let mut blob = null_mut();
        // SAFETY: w 以 0 结尾；成功时 blob 由 WFP 分配，交给 AppId 释放。
        check("FwpmGetAppIdFromFileName0", unsafe {
            FwpmGetAppIdFromFileName0(w.as_ptr(), &mut blob)
        })?;
        Ok(AppId(blob))
    }
}

impl Drop for AppId {
    fn drop(&mut self) {
        // SAFETY: self.0 由 WFP 分配。
        unsafe { FwpmFreeMemory0(&mut self.0 as *mut _ as *mut *mut c_void) }
    }
}

/// WFP 防护。持有一个持久会话（provider / sublayer / 持久过滤器）和一个动态会话（放行）。
pub struct Wfp {
    persistent: Engine,
    dynamic: Engine,
    /// provider 与 sublayer 是否已确认存在；`cleanup_all` 后置 false，下次添加前重建。
    registered: bool,
}

/// 打开两个引擎会话并注册 provider 与 sublayer（已存在则复用）。需要管理员。
pub fn open() -> Result<Wfp, String> {
    let mut w = Wfp {
        persistent: Engine::open(false)?,
        dynamic: Engine::open(true)?,
        registered: false,
    };
    w.register()?;
    Ok(w)
}

impl Wfp {
    fn register(&mut self) -> Result<(), String> {
        if self.registered {
            return Ok(());
        }
        let mut pname = wide(PROVIDER_NAME);
        let mut sname = wide(SUBLAYER_NAME);
        let mut pkey = PROVIDER_KEY;
        let h = self.persistent.0;
        // SAFETY: 结构体里的指针都指向本函数内存活的缓冲区。
        unsafe {
            let mut provider: FWPM_PROVIDER0 = zeroed();
            provider.providerKey = PROVIDER_KEY;
            provider.displayData.name = pname.as_mut_ptr();
            provider.flags = FWPM_PROVIDER_FLAG_PERSISTENT;
            let rc = FwpmProviderAdd0(h, &provider, null_mut());
            if !is(rc, FWP_E_ALREADY_EXISTS) {
                check("FwpmProviderAdd0", rc)?;
            }

            let mut sublayer: FWPM_SUBLAYER0 = zeroed();
            sublayer.subLayerKey = SUBLAYER_KEY;
            sublayer.displayData.name = sname.as_mut_ptr();
            sublayer.flags = FWPM_SUBLAYER_FLAG_PERSISTENT;
            sublayer.providerKey = &mut pkey;
            sublayer.weight = SUBLAYER_WEIGHT;
            let rc = FwpmSubLayerAdd0(h, &sublayer, null_mut());
            if !is(rc, FWP_E_ALREADY_EXISTS) {
                check("FwpmSubLayerAdd0", rc)?;
            }
        }
        self.registered = true;
        Ok(())
    }

    /// 放行过滤器属于动态会话，其余属于持久会话。
    fn engine(&self, kind: Option<Kind>) -> &Engine {
        if kind.is_some_and(|k| !k.persistent()) {
            &self.dynamic
        } else {
            &self.persistent
        }
    }

    /// 按模板分页枚举过滤器，回调仅在 WFP 内存有效时执行。
    /// provider 不存在时视为没有过滤器。
    fn enum_filters(
        engine: &Engine,
        tpl: &FWPM_FILTER_ENUM_TEMPLATE0,
        mut each: impl FnMut(&FWPM_FILTER0),
    ) -> Result<(), String> {
        const PAGE: u32 = 128;
        let h = engine.0;
        // SAFETY: 模板只在调用期间使用；枚举句柄在本函数内销毁；
        // 返回的数组在交给 `each` 之后用 FwpmFreeMemory0 释放。
        unsafe {
            let mut eh: HANDLE = null_mut();
            let rc = FwpmFilterCreateEnumHandle0(h, tpl, &mut eh);
            if is(rc, FWP_E_PROVIDER_NOT_FOUND) {
                return Ok(());
            }
            check("FwpmFilterCreateEnumHandle0", rc)?;
            let r = loop {
                let mut entries: *mut *mut FWPM_FILTER0 = null_mut();
                let mut n = 0u32;
                let rc = FwpmFilterEnum0(h, eh, PAGE, &mut entries, &mut n);
                if let Err(e) = check("FwpmFilterEnum0", rc) {
                    break Err(e);
                }
                for i in 0..n as usize {
                    each(&**entries.add(i));
                }
                if !entries.is_null() {
                    FwpmFreeMemory0(&mut entries as *mut _ as *mut *mut c_void);
                }
                if n < PAGE {
                    break Ok(());
                }
            };
            FwpmFilterDestroyEnumHandle0(h, eh);
            r
        }
    }

    /// 按层枚举本 provider 的运行时与开机过滤器。
    fn owned_filters(
        engine: &Engine,
        layer: GUID,
        mut each: impl FnMut(&FWPM_FILTER0),
    ) -> Result<(), String> {
        let mut provider = PROVIDER_KEY;
        let mut tpl: FWPM_FILTER_ENUM_TEMPLATE0 = unsafe { zeroed() };
        tpl.providerKey = &mut provider;
        tpl.layerKey = layer;
        tpl.enumType = FWP_FILTER_ENUM_OVERLAPPING;
        tpl.flags = FWP_FILTER_ENUM_FLAG_INCLUDE_BOOTTIME | FWP_FILTER_ENUM_FLAG_INCLUDE_DISABLED;
        tpl.actionMask = u32::MAX;
        Self::enum_filters(engine, &tpl, |f| {
            // SAFETY: providerKey 在 WFP 枚举回调期间有效。
            if unsafe { !f.providerKey.is_null() && same_guid(&*f.providerKey, &PROVIDER_KEY) } {
                each(f);
            }
        })
    }

    fn list(&self) -> Result<Vec<Installed>, String> {
        Self::list_in(&self.persistent)
    }

    fn list_in(engine: &Engine) -> Result<Vec<Installed>, String> {
        let mut out = Vec::new();
        for (layer, key) in LAYERS.iter().enumerate() {
            Self::owned_filters(engine, *key, |f| {
                out.push(Installed {
                    id: f.filterId,
                    boot: f.flags & FWPM_FILTER_FLAG_BOOTTIME != 0,
                    layer,
                    // SAFETY: WFP 的显示字符串在回调期间有效。
                    kind: kind_of(&unsafe { from_wide(f.displayData.name) }),
                    exe: unsafe { from_wide(f.displayData.description) },
                });
            })?;
        }
        Ok(out)
    }

    fn list_any_layer(&self) -> Result<Vec<(u64, Option<Kind>)>, String> {
        let mut out = Vec::new();
        // 使用显式层模板才能包含 boot 规则。卸载时也枚举曾被旧版本使用的层。
        let h = self.persistent.0;
        unsafe {
            let mut cursor = null_mut();
            check(
                "FwpmLayerCreateEnumHandle0",
                FwpmLayerCreateEnumHandle0(h, null(), &mut cursor),
            )?;
            let result = (|| {
                loop {
                    let mut layers: *mut *mut FWPM_LAYER0 = null_mut();
                    let mut count = 0;
                    check(
                        "FwpmLayerEnum0",
                        FwpmLayerEnum0(h, cursor, 64, &mut layers, &mut count),
                    )?;
                    let keys: Vec<_> = (0..count as usize)
                        .map(|i| (**layers.add(i)).layerKey)
                        .collect();
                    if !layers.is_null() {
                        FwpmFreeMemory0(&mut layers as *mut _ as *mut *mut c_void);
                    }
                    for key in keys {
                        Self::owned_filters(&self.persistent, key, |f| {
                            out.push((f.filterId, kind_of(&from_wide(f.displayData.name))));
                        })?;
                    }
                    if count < 64 {
                        break;
                    }
                }
                Ok::<(), String>(())
            })();
            FwpmLayerDestroyEnumHandle0(h, cursor);
            result?;
        }
        Ok(out)
    }

    fn filters_for(&self, exe: &str, persistent: bool) -> Result<Vec<Installed>, String> {
        let key = exe_key(exe);
        let engine = if persistent {
            &self.persistent
        } else {
            &self.dynamic
        };
        Ok(Self::list_in(engine)?
            .into_iter()
            .filter(|f| {
                f.kind.is_some_and(|k| k.persistent() == persistent) && exe_key(&f.exe) == key
            })
            .collect())
    }

    fn ensure(&mut self, exe: &str, wanted: &[Placement]) -> Result<(), String> {
        self.register()?;
        let eng = self.engine(Some(wanted[0].kind));
        eng.txn(|| {
            let have = self.filters_for(exe, wanted[0].kind.persistent())?;
            let complete = have.len() == wanted.len()
                && wanted.iter().all(|p| {
                    have.iter()
                        .any(|f| f.kind == Some(p.kind) && f.layer == p.layer && f.boot == p.boot)
                });
            if complete {
                return Ok(());
            }
            let app = AppId::of(exe)?;
            for f in &have {
                eng.delete(f.id)?;
            }
            for p in wanted {
                add_filter(eng, p.kind, LAYERS[p.layer], p.boot, exe, &app)?;
            }
            Ok(())
        })
    }

    fn permits_for(&self, exe: &str) -> Result<Vec<Installed>, String> {
        self.filters_for(exe, false)
    }
}

fn add_filter(
    eng: &Engine,
    kind: Kind,
    layer: GUID,
    boot: bool,
    exe: &str,
    app: &AppId,
) -> Result<(), String> {
    let mut name = wide(&filter_name(kind, exe));
    let mut desc = wide(exe);
    let mut pkey = PROVIDER_KEY;
    // SAFETY: 结构体里的指针都指向本函数内存活的缓冲区或 app 持有的 blob。
    unsafe {
        let mut conds: [FWPM_FILTER_CONDITION0; 2] = zeroed();
        conds[0].fieldKey = FWPM_CONDITION_ALE_APP_ID;
        conds[0].matchType = FWP_MATCH_EQUAL;
        conds[0].conditionValue.r#type = FWP_BYTE_BLOB_TYPE;
        conds[0].conditionValue.Anonymous.byteBlob = app.0;
        conds[1].fieldKey = FWPM_CONDITION_FLAGS;
        conds[1].matchType = FWP_MATCH_FLAGS_ALL_SET;
        conds[1].conditionValue.r#type = FWP_UINT32;
        conds[1].conditionValue.Anonymous.uint32 = FWP_CONDITION_FLAG_IS_LOOPBACK;

        let mut f: FWPM_FILTER0 = zeroed();
        f.displayData.name = name.as_mut_ptr();
        f.displayData.description = desc.as_mut_ptr();
        f.flags = if boot {
            FWPM_FILTER_FLAG_BOOTTIME
        } else if kind.persistent() {
            FWPM_FILTER_FLAG_PERSISTENT
        } else {
            FWPM_FILTER_FLAG_NONE
        };
        f.providerKey = &mut pkey;
        f.layerKey = layer;
        f.subLayerKey = SUBLAYER_KEY;
        f.weight.r#type = FWP_UINT8;
        f.weight.Anonymous.uint8 = kind.weight();
        let mut luid;
        let mut v4;
        let mut v6;
        f.numFilterConditions = match kind {
            Kind::Loopback => 2,
            Kind::Lan(net) => {
                conds[1].fieldKey = FWPM_CONDITION_IP_REMOTE_ADDRESS;
                conds[1].matchType = FWP_MATCH_EQUAL;
                let value = &mut conds[1].conditionValue;
                match net {
                    IpNet::V4(net) => {
                        v4 = FWP_V4_ADDR_AND_MASK {
                            addr: u32::from(net.network()),
                            mask: u32::from(net.netmask()),
                        };
                        value.r#type = FWP_V4_ADDR_MASK;
                        value.Anonymous.v4AddrMask = &mut v4;
                    }
                    IpNet::V6(net) => {
                        v6 = FWP_V6_ADDR_AND_MASK {
                            addr: net.network().octets(),
                            prefixLength: net.prefix_len(),
                        };
                        value.r#type = FWP_V6_ADDR_MASK;
                        value.Anonymous.v6AddrMask = &mut v6;
                    }
                }
                2
            }
            Kind::TunPermit(value) => {
                luid = value;
                conds[1].fieldKey = FWPM_CONDITION_IP_LOCAL_INTERFACE;
                conds[1].matchType = FWP_MATCH_EQUAL;
                conds[1].conditionValue.r#type = FWP_UINT64;
                conds[1].conditionValue.Anonymous.uint64 = &mut luid;
                2
            }
            _ => 1,
        };
        f.filterCondition = conds.as_mut_ptr();
        f.action.r#type = if kind == Kind::Block {
            FWP_ACTION_BLOCK
        } else {
            FWP_ACTION_PERMIT
        };
        let mut id = 0u64;
        check(
            "FwpmFilterAdd0",
            FwpmFilterAdd0(eng.0, &f, null_mut(), &mut id),
        )
    }
}

#[cfg(test)]
impl Wfp {
    #[cfg(test)]
    fn permit(&mut self, exe: &str) -> Result<(), String> {
        self.ensure(exe, &placements(&[Kind::Permit], false))
    }

}

impl Guard for Wfp {
    fn ensure_block(&mut self, exe: &str) -> Result<(), String> {
        self.ensure(exe, &PROTECTION)
    }

    fn remove_block(&mut self, exe: &str) -> Result<(), String> {
        self.persistent.txn(|| {
            for f in self.filters_for(exe, true)? {
                self.persistent.delete(f.id)?;
            }
            Ok(())
        })
    }

    fn tun_luid(&self) -> Option<u64> {
        use windows_sys::Win32::NetworkManagement::IpHelper::{
            ConvertInterfaceAliasToLuid, GetIfEntry2, IF_TYPE_PROP_VIRTUAL, MIB_IF_ROW2,
        };
        use windows_sys::Win32::NetworkManagement::Ndis::IfOperStatusUp;
        // Windows can still resolve an alias after the adapter has disappeared.
        // SAFETY: both calls write into a live row; read its fields only on success.
        unsafe {
            let mut row: MIB_IF_ROW2 = zeroed();
            if ConvertInterfaceAliasToLuid(wide("RoutaTun").as_ptr(), &mut row.InterfaceLuid) != 0
                || GetIfEntry2(&mut row) != 0
                || row.OperStatus != IfOperStatusUp
                || row.Type != IF_TYPE_PROP_VIRTUAL
            {
                return None;
            }
            Some(row.InterfaceLuid.Value)
        }
    }

    fn permit_tun(&mut self, exe: &str, luid: u64) -> Result<(), String> {
        self.ensure(exe, &placements(&[Kind::TunPermit(luid)], false))
    }

    fn revoke(&mut self, exe: &str) -> Result<(), String> {
        let have = self.permits_for(exe)?;
        if have.is_empty() {
            return Ok(());
        }
        self.dynamic
            .txn(|| have.iter().try_for_each(|f| self.dynamic.delete(f.id)))
    }

    fn cleanup_all(&mut self) -> Result<(), String> {
        let (dynamic, persistent): (Vec<_>, Vec<_>) = self
            .list_any_layer()?
            .into_iter()
            .partition(|(_, kind)| kind.is_some_and(|k| !k.persistent()));
        // 先撤销动态放行。持久阻断、局域网例外、开机副本与注册对象一起提交；
        // 任一删除失败时回滚持久事务，下次卸载能从完整的防护状态重试。
        self.dynamic.txn(|| {
            dynamic
                .iter()
                .try_for_each(|(id, _)| self.dynamic.delete(*id))
        })?;
        let h = self.persistent.0;
        self.persistent.txn(|| {
            for (id, _) in persistent {
                self.persistent.delete(id)?;
            }
            // SAFETY: 事务内引擎句柄与两个固定 GUID 有效。
            unsafe {
                let rc = FwpmSubLayerDeleteByKey0(h, &SUBLAYER_KEY);
                if !is(rc, FWP_E_SUBLAYER_NOT_FOUND) {
                    check("FwpmSubLayerDeleteByKey0", rc)?;
                }
                let rc = FwpmProviderDeleteByKey0(h, &PROVIDER_KEY);
                if !is(rc, FWP_E_PROVIDER_NOT_FOUND) {
                    check("FwpmProviderDeleteByKey0", rc)?;
                }
            }
            Ok(())
        })?;
        self.registered = false;
        Ok(())
    }

    fn blocked_exes(&mut self) -> Result<Vec<String>, String> {
        let mut out: Vec<String> = Vec::new();
        for f in self.list()? {
            if f.kind.is_some_and(Kind::persistent)
                && !out.iter().any(|e| exe_key(e) == exe_key(&f.exe))
            {
                out.push(f.exe);
            }
        }
        Ok(out)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::Guard;
    use std::io::{Read, Write};
    use std::net::{TcpListener, UdpSocket};
    use std::process::Command;
    use std::sync::{Mutex, MutexGuard};
    use std::time::Duration;

    const CURL: &str = r"C:\Windows\System32\curl.exe";

    #[test]
    fn filter_names_round_trip() {
        for kind in [
            Kind::Block,
            Kind::Loopback,
            Kind::Permit,
            Kind::TunPermit(42),
        ] {
            let name = filter_name(kind, r"C:\测试\a b.exe");
            assert!(name.starts_with("Routa – "), "{name}");
            assert_eq!(kind_of(&name), Some(kind));
        }
        assert_eq!(
            filter_name(Kind::Block, r"C:\x.exe"),
            r"Routa – 阻断 C:\x.exe"
        );
        assert_eq!(
            filter_name(Kind::Loopback, r"C:\x.exe"),
            r"Routa – 回环 C:\x.exe"
        );
        assert_eq!(
            filter_name(Kind::Permit, r"C:\x.exe"),
            r"Routa – 放行 C:\x.exe"
        );
        assert_eq!(kind_of("Routa – 其它 C:\\x.exe"), None);
        assert_eq!(kind_of("别人的过滤器"), None);
    }

    #[test]
    fn kind_values_match_spec() {
        assert_eq!(
            [Kind::Block, Kind::Loopback, Kind::Permit].map(Kind::weight),
            [1, 15, 10]
        );
        assert!(Kind::Block.persistent() && Kind::Loopback.persistent());
        assert!(!Kind::Permit.persistent());
    }

    // ---- 以下需要管理员；`-- --ignored wfp::` 一次跑完（测试之间由 LOCK 串行）----

    /// 管理员测试共用全局 WFP 状态（同一 provider、同一个 curl），必须串行。
    /// 先于 `Cleanup` 取得、后于它释放；某个测试 panic 造成的中毒不影响其它测试。
    static LOCK: Mutex<()> = Mutex::new(());

    fn serial() -> MutexGuard<'static, ()> {
        LOCK.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// 无论断言是否失败，测试结束时都清掉本 provider 下的一切。
    struct Cleanup;
    impl Drop for Cleanup {
        fn drop(&mut self) {
            match open() {
                Ok(mut w) => {
                    if let Err(e) = w.cleanup_all() {
                        eprintln!("cleanup_all 失败：{e}");
                    }
                }
                Err(e) => eprintln!("清理时 open 失败：{e}"),
            }
        }
    }

    fn curl_ok(url: &str) -> bool {
        Command::new(CURL)
            .args(["-s", "-m", "8", "--noproxy", "*", "-o", "NUL", url])
            .status()
            .expect("run curl")
            .success()
    }

    fn need_network() {
        assert!(
            curl_ok("https://example.com"),
            "需要网络：基线 curl https://example.com 失败"
        );
    }

    /// 用 netsh 导出全部过滤器，确认没有本 provider 的残留。
    fn assert_no_traces() {
        let file = std::env::temp_dir().join("routa-wfp-filters.xml");
        let out = Command::new("netsh")
            .args(["wfp", "show", "filters"])
            .arg(format!("file={}", file.display()))
            .output()
            .expect("run netsh");
        assert!(out.status.success(), "netsh 失败：{out:?}");
        let xml = std::fs::read(&file).expect("read filters.xml");
        let _ = std::fs::remove_file(&file);
        // netsh 的 XML 可为 UTF-16LE。
        let text = if xml.starts_with(&[0xff, 0xfe]) {
            let wide = xml[2..]
                .chunks_exact(2)
                .map(|b| u16::from_le_bytes([b[0], b[1]]))
                .collect::<Vec<_>>();
            String::from_utf16_lossy(&wide)
        } else {
            String::from_utf8_lossy(&xml).into_owned()
        }
        .to_lowercase();
        assert!(
            !text.contains("b5369787-c391-42d7-b081-73cc10187ca1")
                && !text.contains("3bcde26f-d02b-4390-8ee4-7904c9f8bed6"),
            "filters.xml 中仍有 Routa 的 provider/sublayer"
        );
    }

    #[test]
    #[ignore = "needs admin"]
    fn permit_disappears_with_session() {
        let _serial = serial();
        need_network();
        let _c = Cleanup;
        let mut w = open().expect("open");
        w.ensure_block(CURL).expect("ensure_block");
        w.permit(CURL).expect("permit");
        assert!(curl_ok("https://example.com"), "阻断 + 放行时 curl 应成功");
        // 模拟服务退出：关闭全部引擎句柄，动态会话随之结束
        drop(w);
        assert!(
            !curl_ok("https://example.com"),
            "动态会话关闭后 curl 应被阻断"
        );
        let mut w = open().expect("reopen");
        assert_eq!(w.blocked_exes().unwrap(), vec![CURL.to_string()]);
        w.cleanup_all().expect("cleanup_all");
        assert!(curl_ok("https://example.com"), "cleanup_all 后 curl 应恢复");
        assert!(w.blocked_exes().unwrap().is_empty());
        assert_no_traces();
    }

    #[test]
    #[ignore = "needs admin"]
    fn loopback_allowed_while_blocked() {
        let _serial = serial();
        need_network();
        let srv = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = srv.local_addr().unwrap().port();
        std::thread::spawn(move || {
            for mut s in srv.incoming().flatten() {
                let mut buf = [0u8; 2048];
                let _ = s.read(&mut buf);
                let _ = s.write_all(
                    b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok",
                );
            }
        });
        let local = format!("http://127.0.0.1:{port}/");
        assert!(curl_ok(&local), "基线：本地 HTTP 服务不可达");

        let _c = Cleanup;
        let mut w = open().expect("open");
        w.ensure_block(CURL).expect("ensure_block");
        assert!(!curl_ok("https://example.com"), "阻断时外网应不通");
        assert!(curl_ok(&local), "阻断时回环应放行");
    }

    #[test]
    #[ignore = "needs admin"]
    fn ops_idempotent_and_case_insensitive() {
        let _serial = serial();
        let _c = Cleanup;
        let mut w = open().expect("open");
        let me = std::env::current_exe().unwrap();
        let exe = me.to_str().unwrap();
        let upper = exe.to_uppercase();
        let count = |w: &Wfp, k: Kind| {
            w.list()
                .unwrap()
                .iter()
                .filter(|f| f.kind == Some(k))
                .count()
        };

        w.ensure_block(exe).unwrap();
        w.ensure_block(&upper).unwrap();
        assert_eq!(count(&w, Kind::Block), 8);
        assert_eq!(count(&w, Kind::Loopback), 8);
        assert_eq!(
            w.blocked_exes().unwrap(),
            vec![exe.to_string()],
            "按安装时的写法"
        );

        w.permit(&upper).unwrap();
        w.permit(exe).unwrap();
        assert_eq!(count(&w, Kind::Permit), 4);
        w.revoke(exe).unwrap();
        w.revoke(&upper).unwrap();
        assert_eq!(count(&w, Kind::Permit), 0);

        w.remove_block(&upper).unwrap();
        w.remove_block(exe).unwrap();
        assert!(w.list().unwrap().is_empty());
        assert!(w.blocked_exes().unwrap().is_empty());

        let missing = r"C:\不存在\nope.exe";
        assert!(w.ensure_block(missing).is_err());
        assert!(w.permit(missing).is_err());
        assert!(w.list().unwrap().is_empty(), "失败的添加不应留下半套过滤器");

        // cleanup_all 之后同一个实例仍可用（provider/sublayer 按需重建）
        w.cleanup_all().unwrap();
        w.cleanup_all().unwrap();
        w.ensure_block(exe).unwrap();
        assert_eq!(count(&w, Kind::Block), 8);

        // 旧版本可能在别的层留下过滤器：cleanup_all 也要清掉，否则删 sublayer/provider 会失败
        let app = AppId::of(exe).unwrap();
        for boot in [false, true] {
            add_filter(
                &w.persistent,
                Kind::Block,
                FWPM_LAYER_ALE_AUTH_LISTEN_V4,
                boot,
                exe,
                &app,
            )
            .unwrap();
        }
        assert_eq!(w.list_any_layer().unwrap().len(), PROTECTION.len() + 2);
        w.cleanup_all().expect("cleanup_all 应清掉任意层上的过滤器");
        assert!(w.list_any_layer().unwrap().is_empty());
    }

    // ---- spec 第 10 节：服务崩溃时已授权的 UDP 会话是否漏包 ----

    fn dns_query(id: u16) -> Vec<u8> {
        let mut q = id.to_be_bytes().to_vec();
        q.extend_from_slice(&[1, 0, 0, 1, 0, 0, 0, 0, 0, 0]);
        for label in ["example", "com"] {
            q.push(label.len() as u8);
            q.extend_from_slice(label.as_bytes());
        }
        q.extend_from_slice(&[0, 0, 1, 0, 1]);
        q
    }

    /// 在已 connect 的 UDP 套接字上发一个 DNS 查询，等对应 id 的回包。
    fn udp_echo(sock: &UdpSocket, id: u16) -> bool {
        sock.set_read_timeout(Some(Duration::from_millis(1500)))
            .unwrap();
        if sock.send(&dns_query(id)).is_err() {
            return false;
        }
        let mut buf = [0u8; 1500];
        while let Ok(n) = sock.recv(&mut buf) {
            if n >= 2 && buf[..2] == id.to_be_bytes() {
                return true;
            }
        }
        false
    }

    /// 单个 UDP 包在公网上可能丢（或被解析器限速），所以"应通"的检查最多试 `tries` 次，
    /// 返回第几次成功。每次用不同的查询 id，迟到的旧回包不会被误认。
    fn udp_echo_retry(sock: &UdpSocket, base_id: u16, tries: u16) -> Option<u16> {
        (0..tries)
            .find(|i| udp_echo(sock, base_id + i))
            .map(|i| i + 1)
    }

    fn udp_sock(server: &str) -> UdpSocket {
        let s = UdpSocket::bind("0.0.0.0:0").unwrap();
        s.connect(server).unwrap();
        s
    }

    /// 被防护的 exe 是测试程序自己：本进程的 UDP 收发即"该 exe 的 UDP 会话"。
    /// 关闭动态会话后观察已授权套接字是否还能收到回包（spec 第 10 节：应为 0）。
    #[test]
    #[ignore = "needs admin"]
    fn udp_leak_after_session_close() {
        let _serial = serial();
        let servers = [
            "223.5.5.5:53",
            "119.29.29.29:53",
            "8.8.8.8:53",
            "1.1.1.1:53",
        ];
        let server = *servers
            .iter()
            .find(|s| udp_echo_retry(&udp_sock(s), 1, 3).is_some())
            .expect("需要网络：没有可达的 DNS 服务器做 UDP 回显");
        let me = std::env::current_exe().unwrap();
        let me = me.to_str().unwrap();

        let _c = Cleanup;
        let mut w = open().expect("open");
        w.ensure_block(me).unwrap();
        assert!(!udp_echo(&udp_sock(server), 2), "阻断时新 UDP 套接字应不通");
        w.permit(me).unwrap();
        let authorized = udp_sock(server);
        let tries = udp_echo_retry(&authorized, 10, 5);
        if tries.is_none() {
            let fresh = udp_echo_retry(&udp_sock(server), 20, 3).is_some();
            let n = w.list().map(|l| l.len());
            panic!(
                "放行时 UDP 应通（5 次均无回包；新套接字{}；本 provider 过滤器数 {n:?}）",
                if fresh { "能通" } else { "也不通" }
            );
        }
        println!("放行后第 {} 次查询收到回包", tries.unwrap());

        drop(w); // 动态会话结束 = 服务崩溃
        let mut leaked = 0;
        for i in 0..6u16 {
            if udp_echo(&authorized, 100 + i) {
                leaked += 1;
            }
            std::thread::sleep(Duration::from_millis(300));
        }
        let fresh = udp_echo(&udp_sock(server), 200);
        println!(
            "UDP 漏包测量（{server}）：会话关闭后已授权套接字收到 {leaked}/6 个回包；新套接字{}",
            if fresh { "仍通" } else { "被阻断" }
        );
        assert!(!fresh, "会话关闭后新 UDP 套接字应被阻断");
        assert_eq!(
            leaked, 0,
            "spec 第 10 节结论：会话关闭后已授权的 UDP 会话不应漏包"
        );
    }
    mod lan_boot;
    mod tun_guard;
}

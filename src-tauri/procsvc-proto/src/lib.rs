//! Routa 与进程分流服务（RoutaProcSvc）之间命名管道协议：消息类型与分帧。

pub mod managed_config;
#[cfg(windows)]
pub mod netroute;

use serde::{de::DeserializeOwned, Deserialize, Serialize};

// v13 expands ResolvedLanguage to 14 locales and removes pipe-level SetLang session state.
pub const PROTO_VERSION: u32 = 13;
pub const PIPE_NAME: &str = r"\\.\pipe\RoutaProcSvc";
pub const SERVICE_NAME: &str = "RoutaProcSvc";
/// 应用分流中允许绕过 TUN 的局域网、链路本地、组播和有限广播目的地址。
pub const APP_ROUTING_LAN_CIDRS: &[&str] = &[
    "10.0.0.0/8",
    "172.16.0.0/12",
    "192.168.0.0/16",
    "169.254.0.0/16",
    "224.0.0.0/4",
    "255.255.255.255/32",
    "fc00::/7",
    "fe80::/10",
    "ff00::/8",
];

/// Concrete UI/service display language resolved from user preference and OS locale.
#[derive(Serialize, Deserialize, Clone, Copy, Debug, Default, PartialEq, Eq, Hash)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub enum ResolvedLanguage {
    #[default]
    ZhCn,
    ZhTw,
    EnUs,
    RuRu,
    FaIr,
    TtRu,
    IdId,
    Ar,
    KoKr,
    TrTr,
    DeDe,
    EsEs,
    JaJp,
    PtBr,
}

impl ResolvedLanguage {
    pub const ALL: [Self; 14] = [
        Self::EnUs,
        Self::RuRu,
        Self::ZhCn,
        Self::FaIr,
        Self::TtRu,
        Self::IdId,
        Self::Ar,
        Self::KoKr,
        Self::TrTr,
        Self::DeDe,
        Self::EsEs,
        Self::JaJp,
        Self::ZhTw,
        Self::PtBr,
    ];

    pub const fn to_u8(self) -> u8 {
        match self {
            Self::ZhCn => 0,
            Self::ZhTw => 1,
            Self::EnUs => 2,
            Self::RuRu => 3,
            Self::FaIr => 4,
            Self::TtRu => 5,
            Self::IdId => 6,
            Self::Ar => 7,
            Self::KoKr => 8,
            Self::TrTr => 9,
            Self::DeDe => 10,
            Self::EsEs => 11,
            Self::JaJp => 12,
            Self::PtBr => 13,
        }
    }

    pub const fn from_u8(code: u8) -> Self {
        match code {
            0 => Self::ZhCn,
            1 => Self::ZhTw,
            2 => Self::EnUs,
            3 => Self::RuRu,
            4 => Self::FaIr,
            5 => Self::TtRu,
            6 => Self::IdId,
            7 => Self::Ar,
            8 => Self::KoKr,
            9 => Self::TrTr,
            10 => Self::DeDe,
            11 => Self::EsEs,
            12 => Self::JaJp,
            13 => Self::PtBr,
            _ => Self::ZhCn,
        }
    }

    pub const fn as_tag(self) -> &'static str {
        match self {
            Self::ZhCn => "zh-CN",
            Self::ZhTw => "zh-TW",
            Self::EnUs => "en-US",
            Self::RuRu => "ru-RU",
            Self::FaIr => "fa-IR",
            Self::TtRu => "tt-RU",
            Self::IdId => "id-ID",
            Self::Ar => "ar",
            Self::KoKr => "ko-KR",
            Self::TrTr => "tr-TR",
            Self::DeDe => "de-DE",
            Self::EsEs => "es-ES",
            Self::JaJp => "ja-JP",
            Self::PtBr => "pt-BR",
        }
    }

    pub fn from_tag(tag: &str) -> Option<Self> {
        let base = tag.trim().split(['.', '@']).next().unwrap_or("");
        if base.is_empty() {
            return None;
        }
        let mut parts = base
            .split(['-', '_'])
            .filter(|s| !s.is_empty())
            .map(|s| s.to_ascii_lowercase());
        let primary = parts.next()?;
        let rest: Vec<String> = parts.collect();
        match primary.as_str() {
            "zh" => {
                if rest.iter().any(|s| s == "hans") {
                    Some(Self::ZhCn)
                } else if rest
                    .iter()
                    .any(|s| matches!(s.as_str(), "hant" | "tw" | "hk" | "mo"))
                {
                    Some(Self::ZhTw)
                } else {
                    Some(Self::ZhCn)
                }
            }
            "en" => Some(Self::EnUs),
            "ru" => Some(Self::RuRu),
            "fa" => Some(Self::FaIr),
            "tt" => Some(Self::TtRu),
            "id" | "in" => Some(Self::IdId),
            "ar" => Some(Self::Ar),
            "ko" => Some(Self::KoKr),
            "tr" => Some(Self::TrTr),
            "de" => Some(Self::DeDe),
            "es" => Some(Self::EsEs),
            "ja" => Some(Self::JaJp),
            "pt" => Some(Self::PtBr),
            _ => None,
        }
    }
}

/// Compile-time exhaustive translation bundle covering all 14 supported languages.
#[derive(Clone, Copy, Debug)]
pub struct Localized<T = &'static str> {
    pub zh_cn: T,
    pub zh_tw: T,
    pub en_us: T,
    pub ru_ru: T,
    pub fa_ir: T,
    pub tt_ru: T,
    pub id_id: T,
    pub ar: T,
    pub ko_kr: T,
    pub tr_tr: T,
    pub de_de: T,
    pub es_es: T,
    pub ja_jp: T,
    pub pt_br: T,
}

impl<T: Copy> Localized<T> {
    pub const fn get(self, lang: ResolvedLanguage) -> T {
        match lang {
            ResolvedLanguage::ZhCn => self.zh_cn,
            ResolvedLanguage::ZhTw => self.zh_tw,
            ResolvedLanguage::EnUs => self.en_us,
            ResolvedLanguage::RuRu => self.ru_ru,
            ResolvedLanguage::FaIr => self.fa_ir,
            ResolvedLanguage::TtRu => self.tt_ru,
            ResolvedLanguage::IdId => self.id_id,
            ResolvedLanguage::Ar => self.ar,
            ResolvedLanguage::KoKr => self.ko_kr,
            ResolvedLanguage::TrTr => self.tr_tr,
            ResolvedLanguage::DeDe => self.de_de,
            ResolvedLanguage::EsEs => self.es_es,
            ResolvedLanguage::JaJp => self.ja_jp,
            ResolvedLanguage::PtBr => self.pt_br,
        }
    }
}

/// 单帧 JSON 正文的最大字节数。
pub const MAX_FRAME: usize = 1 << 20;

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub enum FaultPolicy {
    Direct,
    Block,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
pub enum ProxyKind {
    Socks5,
    Http,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
pub struct ProxyTarget {
    pub kind: ProxyKind,
    pub host: String,
    pub port: u16,
    pub username: Option<String>,
    pub password: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
pub enum Action {
    Proxy(ProxyTarget),
    Direct,
    Block,
    /// 转发由托管 TUN 接管，WFP 只在 TUN 接口上放行受保护应用。
    Tun,
}

/// 规则里 `exe_path` 的含义。
#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq, Hash)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub enum ProcessKind {
    Name,
    Path,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
pub struct RuleSpec {
    pub id: String,
    /// `kind=Name` 时是进程名（`a.exe`），WFP 守护 guard_paths 中的完整路径；
    /// `kind=Path` 时是完整路径（`X:\…\a.exe`）。
    pub exe_path: String,
    pub kind: ProcessKind,
    /// `kind=Name` 时是已知位置（仅用于 WFP 守护）；`kind=Path` 时必须为空。
    #[serde(default)]
    pub guard_paths: Vec<String>,
    pub action: Action,
    /// 管所有 Routa / 组件不可用的场景。
    pub on_fault: FaultPolicy,
    pub reset_on_change: bool,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
pub struct DesiredState {
    pub rules: Vec<RuleSpec>,
    pub routa_pid: u32,
}

/// 服务自己学到的某条规则的程序位置。
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct LearnedPath {
    /// 对应 `RuleSpec.id`。
    pub rule_id: String,
    pub path: String,
}

/// 仅暴露桌面端使用的内核操作。路径、controller URL 和凭据均由服务决定。
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub enum CoreRequest {
    Start {
        controller_port: u16,
    },
    ApplyConfig {
        config: serde_json::Value,
    },
    Stop,
    State,
    Version,
    Connections,
    CloseConnection {
        id: String,
    },
    CloseAllConnections,
    Delay {
        proxy: String,
        url: String,
        timeout_ms: u32,
    },
    /// Return a ticket so connection tests never hold the management pipe.
    BeginDelay {
        proxy: String,
        url: String,
        timeout_ms: u32,
    },
    PollDelay {
        ticket: u64,
    },
    Select {
        group: String,
        member: String,
    },
    Selected {
        group: String,
    },
    Traffic,
    Logs {
        after: u64,
    },
}

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
pub struct CoreState {
    pub pid: Option<u32>,
    pub last_exit: Option<u32>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub enum Request {
    Hello {
        version: u32,
    },
    /// 登记管理进程，不应用配置或重试失败操作。
    Attach {
        routa_pid: u32,
    },
    Apply(DesiredState),
    /// 用户主动重试，包括上次未成功断开的连接。
    RetryApply(DesiredState),
    Goodbye,
    GetStatus,
    Core(CoreRequest),
    CleanupFilters,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub enum Response {
    Hello {
        version: u32,
        accepted: bool,
    },
    /// 请求已完整执行。
    Ok,
    /// 请求已执行（例如状态已落地），但部分规则或操作出现非致命错误（中文，可直接展示）。
    Applied {
        errors: Vec<String>,
    },
    Status(SvcStatus),
    CoreState(CoreState),
    CoreData(serde_json::Value),
    /// 托管内核控制接口返回了非 2xx HTTP 状态码。
    CoreHttpRejected {
        status: u16,
    },
    /// 请求失败。托管内核在重载结果无法确认时会停止。
    Error(String),
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct Flow {
    pub pid: u32,
    pub rule_id: Option<String>,
    pub exe_path: Option<String>,
    pub host: String,
    pub port: u16,
    pub udp: bool,
    pub age_ms: Option<u32>,
    pub sent: u64,
    pub received: u64,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct SvcStatus {
    /// A newly active hosted TUN needs the current desktop rules before WFP can permit it.
    #[serde(default)]
    pub needs_guard_sync: bool,
    #[serde(default)]
    pub core: CoreState,
    /// 当前处于运行状态的 RoutaTun 接口。
    pub tun_luid: Option<u64>,
    pub version: u32,
    pub owner_sid: String,
    pub last_interruption: Option<Interruption>,
    pub truncated_flows: bool,
    pub conflicts: Vec<String>,
    pub rules: Vec<RuleStatus>,
    /// 服务自己学到、且还不在对应 `RuleSpec.guard_paths` 里的位置。
    #[serde(default)]
    pub learned: Vec<LearnedPath>,
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub enum RuleStatusReason {
    GuardStateUnconfirmed,
    WaitingForPath,
    PartialPathMismatch,
    NoBlockablePath,
    TunNotReadyBlocked,
}

impl RuleStatusReason {
    pub fn message_in(self, lang: ResolvedLanguage) -> &'static str {
        use ResolvedLanguage::*;
        match (lang, self) {
            (ZhCn, Self::GuardStateUnconfirmed) => "无法确认防护状态",
            (ZhCn, Self::WaitingForPath) => "等待学习应用完整路径",
            (ZhCn, Self::PartialPathMismatch) => "部分路径的防护状态不一致",
            (ZhCn, Self::NoBlockablePath) => "尚无可阻断的应用完整路径",
            (ZhCn, Self::TunNotReadyBlocked) => "TUN 未就绪，已保持阻断",
            (ZhTw, Self::GuardStateUnconfirmed) => "無法確認防護狀態",
            (ZhTw, Self::WaitingForPath) => "等待學習應用程式完整路徑",
            (ZhTw, Self::PartialPathMismatch) => "部分路徑的防護狀態不一致",
            (ZhTw, Self::NoBlockablePath) => "尚無可阻斷的應用程式完整路徑",
            (ZhTw, Self::TunNotReadyBlocked) => "TUN 尚未就緒，已維持阻斷",
            (EnUs, Self::GuardStateUnconfirmed) => "Unable to confirm guard state",
            (EnUs, Self::WaitingForPath) => "Waiting to learn full app path",
            (EnUs, Self::PartialPathMismatch) => "Inconsistent guard state across app paths",
            (EnUs, Self::NoBlockablePath) => "No full app path available to block",
            (EnUs, Self::TunNotReadyBlocked) => "TUN not ready; traffic kept blocked",
            (RuRu, Self::GuardStateUnconfirmed) => "Не удалось подтвердить состояние защиты",
            (RuRu, Self::WaitingForPath) => "Ожидание определения полного пути приложения",
            (RuRu, Self::PartialPathMismatch) => "Несогласованное состояние защиты для некоторых путей",
            (RuRu, Self::NoBlockablePath) => "Нет полного пути приложения для блокировки",
            (RuRu, Self::TunNotReadyBlocked) => "TUN не готов; трафик заблокирован",
            (FaIr, Self::GuardStateUnconfirmed) => "تأیید وضعیت حفاظت امکان‌پذیر نیست",
            (FaIr, Self::WaitingForPath) => "در انتظار شناسایی مسیر کامل برنامه",
            (FaIr, Self::PartialPathMismatch) => "وضعیت حفاظت در برخی مسیرهای برنامه ناهماهنگ است",
            (FaIr, Self::NoBlockablePath) => "هنوز مسیر کاملی برای مسدودسازی برنامه موجود نیست",
            (FaIr, Self::TunNotReadyBlocked) => "رابط TUN آماده نیست؛ ترافیک مسدود باقی ماند",
            (TtRu, Self::GuardStateUnconfirmed) => "Саклау халәтен раслап булмады",
            (TtRu, Self::WaitingForPath) => "Кушымтаның тулы юлын өйрәнү көтелә",
            (TtRu, Self::PartialPathMismatch) => "Кайбер юллар өчен саклау халәте туры килми",
            (TtRu, Self::NoBlockablePath) => "Томаклау өчен кушымтаның тулы юлы әле юк",
            (TtRu, Self::TunNotReadyBlocked) => "TUN әзер түгел; трафик томакланган килеш кала",
            (IdId, Self::GuardStateUnconfirmed) => "Tidak dapat memastikan status perlindungan",
            (IdId, Self::WaitingForPath) => "Menunggu untuk mempelajari jalur lengkap aplikasi",
            (IdId, Self::PartialPathMismatch) => "Status perlindungan tidak konsisten di beberapa jalur aplikasi",
            (IdId, Self::NoBlockablePath) => "Belum ada jalur lengkap aplikasi yang dapat diblokir",
            (IdId, Self::TunNotReadyBlocked) => "TUN belum siap; lalu lintas tetap diblokir",
            (Ar, Self::GuardStateUnconfirmed) => "تعذر تأكيد حالة الحماية",
            (Ar, Self::WaitingForPath) => "في انتظار معرفة المسار الكامل للتطبيق",
            (Ar, Self::PartialPathMismatch) => "حالة الحماية غير متسقة عبر مسارات التطبيق",
            (Ar, Self::NoBlockablePath) => "لا يتوفر مسار كامل للتطبيق لحظره بعد",
            (Ar, Self::TunNotReadyBlocked) => "واجهة TUN غير جاهزة؛ تم إبقاء حظر الحركة",
            (KoKr, Self::GuardStateUnconfirmed) => "보호 상태를 확인할 수 없습니다",
            (KoKr, Self::WaitingForPath) => "앱의 전체 경로를 학습하는 중입니다",
            (KoKr, Self::PartialPathMismatch) => "일부 앱 경로의 보호 상태가 일치하지 않습니다",
            (KoKr, Self::NoBlockablePath) => "차단할 수 있는 앱의 전체 경로가 아직 없습니다",
            (KoKr, Self::TunNotReadyBlocked) => "TUN이 준비되지 않아 트래픽이 계속 차단됩니다",
            (TrTr, Self::GuardStateUnconfirmed) => "Koruma durumu doğrulanamıyor",
            (TrTr, Self::WaitingForPath) => "Uygulamanın tam yolunun öğrenilmesi bekleniyor",
            (TrTr, Self::PartialPathMismatch) => "Bazı uygulama yollarında koruma durumu tutarsız",
            (TrTr, Self::NoBlockablePath) => "Engellenecek tam uygulama yolu henüz yok",
            (TrTr, Self::TunNotReadyBlocked) => "TUN hazır değil; trafik engelli tutuluyor",
            (DeDe, Self::GuardStateUnconfirmed) => "Schutzstatus konnte nicht bestätigt werden",
            (DeDe, Self::WaitingForPath) => "Warten auf Erkennung des vollständigen App-Pfads",
            (DeDe, Self::PartialPathMismatch) => "Inkonsistenter Schutzstatus bei App-Pfaden",
            (DeDe, Self::NoBlockablePath) => "Noch kein vollständiger App-Pfad zum Blockieren verfügbar",
            (DeDe, Self::TunNotReadyBlocked) => "TUN nicht bereit; Datenverkehr bleibt blockiert",
            (EsEs, Self::GuardStateUnconfirmed) => "No se puede confirmar el estado de protección",
            (EsEs, Self::WaitingForPath) => "Esperando aprender la ruta completa de la aplicación",
            (EsEs, Self::PartialPathMismatch) => "Estado de protección incoherente entre rutas de la aplicación",
            (EsEs, Self::NoBlockablePath) => "Aún no hay una ruta completa de aplicación disponible para bloquear",
            (EsEs, Self::TunNotReadyBlocked) => "TUN no está listo; el tráfico sigue bloqueado",
            (JaJp, Self::GuardStateUnconfirmed) => "保護状態を確認できません",
            (JaJp, Self::WaitingForPath) => "アプリのフルパス学習を待機中",
            (JaJp, Self::PartialPathMismatch) => "一部のパスで保護状態が一致していません",
            (JaJp, Self::NoBlockablePath) => "ブロック可能なアプリのフルパスがまだありません",
            (JaJp, Self::TunNotReadyBlocked) => "TUN 未準備のため通信をブロック中",
            (PtBr, Self::GuardStateUnconfirmed) => "Não foi possível confirmar o estado de proteção",
            (PtBr, Self::WaitingForPath) => "Aguardando aprender o caminho completo do aplicativo",
            (PtBr, Self::PartialPathMismatch) => "Estado de proteção inconsistente entre caminhos do aplicativo",
            (PtBr, Self::NoBlockablePath) => "Ainda não há caminho completo do aplicativo para bloquear",
            (PtBr, Self::TunNotReadyBlocked) => "TUN não está pronto; tráfego mantido bloqueado",
        }
    }

    pub fn message_zh(self) -> &'static str {
        self.message_in(ResolvedLanguage::ZhCn)
    }
}

/// 服务确认的规则动作；不回传代理密码等配置。
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct RuleStatus {
    pub id: String,
    /// Proxy / Direct / Block / Tun；无法确认执行结果时为 None。
    pub action: Option<String>,
    pub reason: Option<RuleStatusReason>,
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub enum InterruptionReason {
    RoutaCrashed,
    ServiceRestarted,
}

impl InterruptionReason {
    pub fn message_in(self, lang: ResolvedLanguage) -> &'static str {
        use ResolvedLanguage::*;
        match (lang, self) {
            (ZhCn, Self::RoutaCrashed) => "Routa 意外退出",
            (ZhCn, Self::ServiceRestarted) => "分流服务意外退出后已重启",
            (ZhTw, Self::RoutaCrashed) => "Routa 意外結束",
            (ZhTw, Self::ServiceRestarted) => "分流服務意外結束後已重啟",
            (EnUs, Self::RoutaCrashed) => "Routa exited unexpectedly",
            (EnUs, Self::ServiceRestarted) => "Routing service restarted after unexpected exit",
            (RuRu, Self::RoutaCrashed) => "Неожиданное завершение Routa",
            (RuRu, Self::ServiceRestarted) => "Служба маршрутизации перезапущена после сбоя",
            (FaIr, Self::RoutaCrashed) => "برنامه Routa به‌طور غیرمنتظره بسته شد",
            (FaIr, Self::ServiceRestarted) => "سرویس مسیریابی پس از خروج غیرمنتظره راه‌اندازی مجدد شد",
            (TtRu, Self::RoutaCrashed) => "Routa көтелмәгәндә эшен туктатты",
            (TtRu, Self::ServiceRestarted) => "Маршрутизация хезмәте көтелмәгән туктаудан соң яңадан җибәрелде",
            (IdId, Self::RoutaCrashed) => "Routa berhenti secara tidak terduga",
            (IdId, Self::ServiceRestarted) => "Layanan perutean dimulai ulang setelah berhenti mendadak",
            (Ar, Self::RoutaCrashed) => "توقف Routa بشكل غير متوقع",
            (Ar, Self::ServiceRestarted) => "تمت إعادة تشغيل خدمة التوجيه بعد توقف غير متوقع",
            (KoKr, Self::RoutaCrashed) => "Routa가 예기치 않게 종료되었습니다",
            (KoKr, Self::ServiceRestarted) => "라우팅 서비스가 예기치 않게 종료된 후 다시 시작되었습니다",
            (TrTr, Self::RoutaCrashed) => "Routa beklenmedik şekilde kapandı",
            (TrTr, Self::ServiceRestarted) => "Yönlendirme hizmeti beklenmedik kapanmanın ardından yeniden başlatıldı",
            (DeDe, Self::RoutaCrashed) => "Routa wurde unerwartet beendet",
            (DeDe, Self::ServiceRestarted) => "Routing-Dienst wurde nach unerwartetem Beenden neu gestartet",
            (EsEs, Self::RoutaCrashed) => "Routa se cerró inesperadamente",
            (EsEs, Self::ServiceRestarted) => "El servicio de enrutamiento se reinició tras un cierre inesperado",
            (JaJp, Self::RoutaCrashed) => "Routa が予期せず終了しました",
            (JaJp, Self::ServiceRestarted) => "ルーティングサービスが異常終了後に再起動されました",
            (PtBr, Self::RoutaCrashed) => "O Routa foi encerrado inesperadamente",
            (PtBr, Self::ServiceRestarted) => "O serviço de roteamento foi reiniciado após encerramento inesperado",
        }
    }

    pub fn message_zh(self) -> &'static str {
        self.message_in(ResolvedLanguage::ZhCn)
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Interruption {
    pub at_unix: i64,
    pub reason: InterruptionReason,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub enum ExePathProblem {
    Empty,
    InvalidChars,
    NetworkOrDevicePath,
    NotAbsoluteLocalPath,
    NotExe,
    ProcessNameEmpty,
    ProcessNameContainsPath,
    ProcessNameInvalidChars,
    ControlChars,
    ForbiddenSelfOrCore,
    GuardFileNameMismatch { expected: String },
}

impl ExePathProblem {
    pub fn message_in(&self, lang: ResolvedLanguage) -> String {
        use ResolvedLanguage::*;
        match (lang, self) {
            (ZhCn, Self::Empty) => "路径不能为空".into(),
            (ZhCn, Self::InvalidChars) => "路径不能包含 \",\" 或 \";\"".into(),
            (ZhCn, Self::NetworkOrDevicePath) => "不支持网络路径（UNC）或设备路径，只能选择本地磁盘上的程序".into(),
            (ZhCn, Self::NotAbsoluteLocalPath) => "必须是本地磁盘上的绝对路径（如 C:\\…）".into(),
            (ZhCn, Self::NotExe) => "必须是 .exe 文件".into(),
            (ZhCn, Self::ProcessNameEmpty) => "进程名不能为空".into(),
            (ZhCn, Self::ProcessNameContainsPath) => "进程名不能包含路径".into(),
            (ZhCn, Self::ProcessNameInvalidChars) => "进程名不能包含 , ; * ? \"".into(),
            (ZhCn, Self::ControlChars) => "进程名或路径不能包含控制字符".into(),
            (ZhCn, Self::ForbiddenSelfOrCore) => "不能对 Routa 自身或 mihomo 内核做进程分流".into(),
            (ZhCn, Self::GuardFileNameMismatch { expected }) => format!("文件名与进程名 {expected} 不符"),

            (ZhTw, Self::Empty) => "路徑不能為空".into(),
            (ZhTw, Self::InvalidChars) => "路徑不能包含 \",\" 或 \";\"".into(),
            (ZhTw, Self::NetworkOrDevicePath) => "不支援網路路徑（UNC）或裝置路徑，只能選擇本機磁碟上的程式".into(),
            (ZhTw, Self::NotAbsoluteLocalPath) => "必須是本機磁碟上的絕對路徑（如 C:\\…）".into(),
            (ZhTw, Self::NotExe) => "必須是 .exe 檔案".into(),
            (ZhTw, Self::ProcessNameEmpty) => "處理程序名稱不能為空".into(),
            (ZhTw, Self::ProcessNameContainsPath) => "處理程序名稱不能包含路徑".into(),
            (ZhTw, Self::ProcessNameInvalidChars) => "處理程序名稱不能包含 , ; * ? \"".into(),
            (ZhTw, Self::ControlChars) => "處理程序名稱或路徑不能包含控制字元".into(),
            (ZhTw, Self::ForbiddenSelfOrCore) => "不能對 Routa 本身或 mihomo 核心設定處理程序分流".into(),
            (ZhTw, Self::GuardFileNameMismatch { expected }) => format!("檔案名稱與處理程序名稱 {expected} 不符"),

            (EnUs, Self::Empty) => "Path cannot be empty".into(),
            (EnUs, Self::InvalidChars) => "Path cannot contain \",\" or \";\"".into(),
            (EnUs, Self::NetworkOrDevicePath) => "Network (UNC) or device paths are not supported; choose a program on a local drive".into(),
            (EnUs, Self::NotAbsoluteLocalPath) => "Must be an absolute local path (e.g. C:\\...)".into(),
            (EnUs, Self::NotExe) => "Must be an .exe file".into(),
            (EnUs, Self::ProcessNameEmpty) => "Process name cannot be empty".into(),
            (EnUs, Self::ProcessNameContainsPath) => "Process name cannot contain a path".into(),
            (EnUs, Self::ProcessNameInvalidChars) => "Process name cannot contain , ; * ? \"".into(),
            (EnUs, Self::ControlChars) => "Process name or path cannot contain control characters".into(),
            (EnUs, Self::ForbiddenSelfOrCore) => "Cannot route Routa itself or the mihomo core".into(),
            (EnUs, Self::GuardFileNameMismatch { expected }) => format!("File name does not match process name {expected}"),

            (RuRu, Self::Empty) => "Путь не может быть пустым".into(),
            (RuRu, Self::InvalidChars) => "Путь не может содержать \",\" или \";\"".into(),
            (RuRu, Self::NetworkOrDevicePath) => "Сетевые (UNC) и пути устройств не поддерживаются; выберите программу на локальном диске".into(),
            (RuRu, Self::NotAbsoluteLocalPath) => "Должен быть указан абсолютный локальный путь (например, C:\\...)".into(),
            (RuRu, Self::NotExe) => "Файл должен иметь расширение .exe".into(),
            (RuRu, Self::ProcessNameEmpty) => "Имя процесса не может быть пустым".into(),
            (RuRu, Self::ProcessNameContainsPath) => "Имя процесса не может содержать путь".into(),
            (RuRu, Self::ProcessNameInvalidChars) => "Имя процесса не может содержать , ; * ? \"".into(),
            (RuRu, Self::ControlChars) => "Имя процесса или путь не могут содержать управляющие символы".into(),
            (RuRu, Self::ForbiddenSelfOrCore) => "Нельзя маршрутизировать сам Routa или ядро mihomo".into(),
            (RuRu, Self::GuardFileNameMismatch { expected }) => format!("Имя файла не совпадает с именем процесса {expected}"),

            (FaIr, Self::Empty) => "مسیر نمی‌تواند خالی باشد".into(),
            (FaIr, Self::InvalidChars) => "مسیر نمی‌تواند شامل \",\" یا \";\" باشد".into(),
            (FaIr, Self::NetworkOrDevicePath) => "مسیرهای شبکه (UNC) یا دستگاه پشتیبانی نمی‌شوند؛ برنامه‌ای روی درایو محلی انتخاب کنید".into(),
            (FaIr, Self::NotAbsoluteLocalPath) => "باید یک مسیر مطلق محلی باشد (مثلاً C:\\...)".into(),
            (FaIr, Self::NotExe) => "باید فایل با پسوند .exe باشد".into(),
            (FaIr, Self::ProcessNameEmpty) => "نام فرآیند نمی‌تواند خالی باشد".into(),
            (FaIr, Self::ProcessNameContainsPath) => "نام فرآیند نمی‌تواند شامل مسیر باشد".into(),
            (FaIr, Self::ProcessNameInvalidChars) => "نام فرآیند نمی‌تواند شامل , ; * ? \" باشد".into(),
            (FaIr, Self::ControlChars) => "نام فرآیند یا مسیر نمی‌تواند شامل نویسه‌های کنترلی باشد".into(),
            (FaIr, Self::ForbiddenSelfOrCore) => "امکان مسیریابی برای خود Routa یا هسته mihomo وجود ندارد".into(),
            (FaIr, Self::GuardFileNameMismatch { expected }) => format!("نام فایل با نام فرآیند {expected} مطابقت ندارد"),

            (TtRu, Self::Empty) => "Юл буш була алмый".into(),
            (TtRu, Self::InvalidChars) => "Юлда \",\" яки \";\" булырга тиеш түгел".into(),
            (TtRu, Self::NetworkOrDevicePath) => "Челтәр (UNC) яки җайланма юллары хупланмый; җирле дисктагы программаны сайлагыз".into(),
            (TtRu, Self::NotAbsoluteLocalPath) => "Җирле дисктагы абсолют юл булырга тиеш (мәсәлән, C:\\...)".into(),
            (TtRu, Self::NotExe) => ".exe файлы булырга тиеш".into(),
            (TtRu, Self::ProcessNameEmpty) => "Процесс исеме буш була алмый".into(),
            (TtRu, Self::ProcessNameContainsPath) => "Процесс исемендә юл булырга тиеш түгел".into(),
            (TtRu, Self::ProcessNameInvalidChars) => "Процесс исемендә , ; * ? \" булырга тиеш түгел".into(),
            (TtRu, Self::ControlChars) => "Процесс исеме яки юлда идарә символлары булырга тиеш түгел".into(),
            (TtRu, Self::ForbiddenSelfOrCore) => "Routa яки mihomo үзәге өчен маршрут билгеләп булмый".into(),
            (TtRu, Self::GuardFileNameMismatch { expected }) => format!("Файл исеме {expected} процесс исеменә туры килми"),

            (IdId, Self::Empty) => "Jalur tidak boleh kosong".into(),
            (IdId, Self::InvalidChars) => "Jalur tidak boleh berisi \",\" atau \";\"".into(),
            (IdId, Self::NetworkOrDevicePath) => "Jalur jaringan (UNC) atau perangkat tidak didukung; pilih program di drive lokal".into(),
            (IdId, Self::NotAbsoluteLocalPath) => "Harus berupa jalur lokal absolut (mis. C:\\...)".into(),
            (IdId, Self::NotExe) => "Harus berupa berkas .exe".into(),
            (IdId, Self::ProcessNameEmpty) => "Nama proses tidak boleh kosong".into(),
            (IdId, Self::ProcessNameContainsPath) => "Nama proses tidak boleh berisi jalur".into(),
            (IdId, Self::ProcessNameInvalidChars) => "Nama proses tidak boleh berisi , ; * ? \"".into(),
            (IdId, Self::ControlChars) => "Nama proses atau jalur tidak boleh berisi karakter kontrol".into(),
            (IdId, Self::ForbiddenSelfOrCore) => "Tidak dapat merutekan Routa sendiri atau inti mihomo".into(),
            (IdId, Self::GuardFileNameMismatch { expected }) => format!("Nama berkas tidak cocok dengan nama proses {expected}"),

            (Ar, Self::Empty) => "لا يمكن أن يكون المسار فارغًا".into(),
            (Ar, Self::InvalidChars) => "لا يمكن أن يحتوي المسار على \",\" أو \";\"".into(),
            (Ar, Self::NetworkOrDevicePath) => "مسارات الشبكة (UNC) أو الأجهزة غير مدعومة؛ اختر برنامجًا على قرص محلي".into(),
            (Ar, Self::NotAbsoluteLocalPath) => "يجب أن يكون مسارًا محليًا مطلقًا (مثل C:\\...)".into(),
            (Ar, Self::NotExe) => "يجب أن يكون ملف ‎.exe".into(),
            (Ar, Self::ProcessNameEmpty) => "لا يمكن أن يكون اسم العملية فارغًا".into(),
            (Ar, Self::ProcessNameContainsPath) => "لا يمكن أن يحتوي اسم العملية على مسار".into(),
            (Ar, Self::ProcessNameInvalidChars) => "لا يمكن أن يحتوي اسم العملية على , ; * ? \"".into(),
            (Ar, Self::ControlChars) => "لا يمكن أن يحتوي اسم العملية أو المسار على أحرف تحكم".into(),
            (Ar, Self::ForbiddenSelfOrCore) => "لا يمكن توجيه تطبيق Routa نفسه أو نواة mihomo".into(),
            (Ar, Self::GuardFileNameMismatch { expected }) => format!("اسم الملف لا يطابق اسم العملية {expected}"),

            (KoKr, Self::Empty) => "경로는 비워 둘 수 없습니다".into(),
            (KoKr, Self::InvalidChars) => "경로에 \",\" 또는 \";\"를 포함할 수 없습니다".into(),
            (KoKr, Self::NetworkOrDevicePath) => "네트워크(UNC) 또는 장치 경로는 지원되지 않습니다. 로컬 드라이브의 프로그램을 선택하세요".into(),
            (KoKr, Self::NotAbsoluteLocalPath) => "로컬 드라이브의 절대 경로여야 합니다 (예: C:\\...)".into(),
            (KoKr, Self::NotExe) => ".exe 파일이어야 합니다".into(),
            (KoKr, Self::ProcessNameEmpty) => "프로세스 이름은 비워 둘 수 없습니다".into(),
            (KoKr, Self::ProcessNameContainsPath) => "프로세스 이름에 경로를 포함할 수 없습니다".into(),
            (KoKr, Self::ProcessNameInvalidChars) => "프로세스 이름에 , ; * ? \"를 포함할 수 없습니다".into(),
            (KoKr, Self::ControlChars) => "프로세스 이름이나 경로에 제어 문자를 포함할 수 없습니다".into(),
            (KoKr, Self::ForbiddenSelfOrCore) => "Routa 자체나 mihomo 코어에는 프로세스 라우팅을 적용할 수 없습니다".into(),
            (KoKr, Self::GuardFileNameMismatch { expected }) => format!("파일 이름이 프로세스 이름 {expected}와(과) 일치하지 않습니다"),

            (TrTr, Self::Empty) => "Yol boş olamaz".into(),
            (TrTr, Self::InvalidChars) => "Yol \",\" veya \";\" içeremez".into(),
            (TrTr, Self::NetworkOrDevicePath) => "Ağ (UNC) veya aygıt yolları desteklenmiyor; yerel sürücüdeki bir programı seçin".into(),
            (TrTr, Self::NotAbsoluteLocalPath) => "Mutlak bir yerel yol olmalıdır (ör. C:\\...)".into(),
            (TrTr, Self::NotExe) => "Bir .exe dosyası olmalıdır".into(),
            (TrTr, Self::ProcessNameEmpty) => "İşlem adı boş olamaz".into(),
            (TrTr, Self::ProcessNameContainsPath) => "İşlem adı yol içeremez".into(),
            (TrTr, Self::ProcessNameInvalidChars) => "İşlem adı , ; * ? \" içeremez".into(),
            (TrTr, Self::ControlChars) => "İşlem adı veya yol denetim karakterleri içeremez".into(),
            (TrTr, Self::ForbiddenSelfOrCore) => "Routa veya mihomo çekirdeği yönlendirilemez".into(),
            (TrTr, Self::GuardFileNameMismatch { expected }) => format!("Dosya adı {expected} işlem adıyla eşleşmiyor"),

            (DeDe, Self::Empty) => "Pfad darf nicht leer sein".into(),
            (DeDe, Self::InvalidChars) => "Pfad darf kein \",\" oder \";\" enthalten".into(),
            (DeDe, Self::NetworkOrDevicePath) => "Netzwerk- (UNC) oder Gerätepfade werden nicht unterstützt; wählen Sie ein Programm auf einem lokalen Laufwerk".into(),
            (DeDe, Self::NotAbsoluteLocalPath) => "Muss ein absoluter lokaler Pfad sein (z. B. C:\\...)".into(),
            (DeDe, Self::NotExe) => "Muss eine .exe-Datei sein".into(),
            (DeDe, Self::ProcessNameEmpty) => "Prozessname darf nicht leer sein".into(),
            (DeDe, Self::ProcessNameContainsPath) => "Prozessname darf keinen Pfad enthalten".into(),
            (DeDe, Self::ProcessNameInvalidChars) => "Prozessname darf keine Zeichen , ; * ? \" enthalten".into(),
            (DeDe, Self::ControlChars) => "Prozessname oder Pfad darf keine Steuerzeichen enthalten".into(),
            (DeDe, Self::ForbiddenSelfOrCore) => "Routa selbst oder der mihomo-Kern können nicht geroutet werden".into(),
            (DeDe, Self::GuardFileNameMismatch { expected }) => format!("Dateiname stimmt nicht mit dem Prozessnamen {expected} überein"),

            (EsEs, Self::Empty) => "La ruta no puede estar vacía".into(),
            (EsEs, Self::InvalidChars) => "La ruta no puede contener \",\" ni \";\"".into(),
            (EsEs, Self::NetworkOrDevicePath) => "No se admiten rutas de red (UNC) ni de dispositivos; elija un programa en una unidad local".into(),
            (EsEs, Self::NotAbsoluteLocalPath) => "Debe ser una ruta local absoluta (p. ej., C:\\...)".into(),
            (EsEs, Self::NotExe) => "Debe ser un archivo .exe".into(),
            (EsEs, Self::ProcessNameEmpty) => "El nombre del proceso no puede estar vacío".into(),
            (EsEs, Self::ProcessNameContainsPath) => "El nombre del proceso no puede contener una ruta".into(),
            (EsEs, Self::ProcessNameInvalidChars) => "El nombre del proceso no puede contener , ; * ? \"".into(),
            (EsEs, Self::ControlChars) => "El nombre del proceso o la ruta no pueden contener caracteres de control".into(),
            (EsEs, Self::ForbiddenSelfOrCore) => "No se puede enrutar Routa ni el núcleo mihomo".into(),
            (EsEs, Self::GuardFileNameMismatch { expected }) => format!("El nombre del archivo no coincide con el proceso {expected}"),

            (JaJp, Self::Empty) => "パスを入力してください".into(),
            (JaJp, Self::InvalidChars) => "パスに \",\" や \";\" は使用できません".into(),
            (JaJp, Self::NetworkOrDevicePath) => "ネットワーク（UNC）やデバイスのパスには対応していません。ローカルドライブ上のプログラムを選択してください".into(),
            (JaJp, Self::NotAbsoluteLocalPath) => "ローカルドライブ上の絶対パスを指定してください（例: C:\\...）".into(),
            (JaJp, Self::NotExe) => ".exe ファイルである必要があります".into(),
            (JaJp, Self::ProcessNameEmpty) => "プロセス名を入力してください".into(),
            (JaJp, Self::ProcessNameContainsPath) => "プロセス名にパスを含めることはできません".into(),
            (JaJp, Self::ProcessNameInvalidChars) => "プロセス名に , ; * ? \" は使用できません".into(),
            (JaJp, Self::ControlChars) => "プロセス名やパスに制御文字を含めることはできません".into(),
            (JaJp, Self::ForbiddenSelfOrCore) => "Routa 本体や mihomo コアはプロセスルーティングの対象にできません".into(),
            (JaJp, Self::GuardFileNameMismatch { expected }) => format!("ファイル名がプロセス名 {expected} と一致しません"),

            (PtBr, Self::Empty) => "O caminho não pode estar vazio".into(),
            (PtBr, Self::InvalidChars) => "O caminho não pode conter \",\" nem \";\"".into(),
            (PtBr, Self::NetworkOrDevicePath) => "Caminhos de rede (UNC) ou de dispositivo não são suportados; escolha um programa em uma unidade local".into(),
            (PtBr, Self::NotAbsoluteLocalPath) => "Deve ser um caminho local absoluto (ex.: C:\\...)".into(),
            (PtBr, Self::NotExe) => "Deve ser um arquivo .exe".into(),
            (PtBr, Self::ProcessNameEmpty) => "O nome do processo não pode estar vazio".into(),
            (PtBr, Self::ProcessNameContainsPath) => "O nome do processo não pode conter um caminho".into(),
            (PtBr, Self::ProcessNameInvalidChars) => "O nome do processo não pode conter , ; * ? \"".into(),
            (PtBr, Self::ControlChars) => "O nome do processo ou o caminho não pode conter caracteres de controle".into(),
            (PtBr, Self::ForbiddenSelfOrCore) => "Não é possível rotear o próprio Routa nem o núcleo mihomo".into(),
            (PtBr, Self::GuardFileNameMismatch { expected }) => format!("O nome do arquivo não corresponde ao processo {expected}"),
        }
    }

    pub fn message_zh(&self) -> String {
        self.message_in(ResolvedLanguage::ZhCn)
    }
}

impl std::fmt::Display for ExePathProblem {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.message_zh())
    }
}

/// exe 路径的共享校验（Routa 与服务端同用）。入参应已规范化（去首尾空白、`/` → `\`）。
/// 合法返回 None，否则返回结构化错误原因。
///
/// 只接受本地盘符路径 `X:\…`：服务以 LocalSystem 身份打开规则里的程序文件，
/// UNC（`\\srv\share`）以及 `\\?\`、`\\.\` 前缀会让它以机器账户访问网络。
pub fn exe_path_problem(p: &str) -> Option<ExePathProblem> {
    let b = p.as_bytes();
    if p.is_empty() {
        Some(ExePathProblem::Empty)
    } else if p.contains([',', ';']) {
        Some(ExePathProblem::InvalidChars)
    } else if p.starts_with(r"\\") {
        Some(ExePathProblem::NetworkOrDevicePath)
    } else if b.len() < 4
        || !b[0].is_ascii_alphabetic()
        || b[1] != b':'
        || b[2] != b'\\'
        // 盘符之后必须还有文件部分。
        || !std::path::Path::new(p)
            .components()
            .any(|c| matches!(c, std::path::Component::Normal(_)))
    {
        Some(ExePathProblem::NotAbsoluteLocalPath)
    } else if !p.to_lowercase().ends_with(".exe") {
        Some(ExePathProblem::NotExe)
    } else {
        None
    }
}

/// 只写了进程名（不含路径分隔符或盘符）：按文件名匹配，装在哪里都算。
pub fn is_process_name(p: &str) -> bool {
    !p.contains(['\\', '/', ':'])
}

/// 进程名的共享校验。入参应已去首尾空白。合法返回 None，否则返回结构化错误原因。
pub fn process_name_problem(p: &str) -> Option<ExePathProblem> {
    if p.is_empty() {
        Some(ExePathProblem::ProcessNameEmpty)
    } else if !is_process_name(p) {
        Some(ExePathProblem::ProcessNameContainsPath)
    } else if p.contains([',', ';', '*', '?', '"']) {
        Some(ExePathProblem::ProcessNameInvalidChars)
    } else if !p.to_lowercase().ends_with(".exe") || p.len() <= 4 {
        Some(ExePathProblem::NotExe)
    } else {
        None
    }
}

/// 守护路径（按进程名 `name` 阻断的规则交给 WFP 按完整路径阻断的位置）的共享校验，
/// Routa 记录 / 下发前与服务端收下前同用：`path` 须是 [`exe_path_problem`] 认可的本地完整路径，
/// 且文件名就是 `name`。两者都先规范化（去首尾空白、`/` → `\`），文件名不区分大小写。
/// 合法返回 None，否则返回结构化错误原因。
pub fn guard_path_problem(name: &str, path: &str) -> Option<ExePathProblem> {
    let path = path.trim().replace('/', "\\");
    if let Some(reason) = exe_path_problem(&path) {
        return Some(reason);
    }
    let file = path.rsplit('\\').next().unwrap_or(&path).to_lowercase();
    let name = name.trim();
    (file != name.to_lowercase()).then(|| ExePathProblem::GuardFileNameMismatch {
        expected: name.to_string(),
    })
}

/// 规则里一个进程的校验：进程名按 [`process_name_problem`]，完整路径按 [`exe_path_problem`]。
pub fn process_problem(p: &str) -> Option<ExePathProblem> {
    if is_process_name(p) {
        process_name_problem(p)
    } else {
        exe_path_problem(p)
    }
}

/// 编码为一帧：u32 小端长度 + JSON 正文。
pub fn encode<T: Serialize>(msg: &T) -> Result<Vec<u8>, String> {
    let body = serde_json::to_vec(msg).map_err(|e| e.to_string())?;
    if body.len() > MAX_FRAME {
        return Err(format!("frame too large: {} > {}", body.len(), MAX_FRAME));
    }
    let mut out = Vec::with_capacity(4 + body.len());
    out.extend_from_slice(&(body.len() as u32).to_le_bytes());
    out.extend_from_slice(&body);
    Ok(out)
}

/// 解析帧头得到正文长度；超过 MAX_FRAME 报错。
pub fn decode_len(header: [u8; 4]) -> Result<usize, String> {
    let len = u32::from_le_bytes(header) as usize;
    if len > MAX_FRAME {
        return Err(format!("frame too large: {} > {}", len, MAX_FRAME));
    }
    Ok(len)
}

pub fn decode<T: DeserializeOwned>(body: &[u8]) -> Result<T, String> {
    serde_json::from_slice(body).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn roundtrip_apply() {
        let req = Request::Apply(DesiredState {
            rules: vec![RuleSpec {
                id: "r1".into(),
                exe_path: r"C:\app\a.exe".into(),
                kind: ProcessKind::Path,
                guard_paths: vec![],
                action: Action::Proxy(ProxyTarget {
                    kind: ProxyKind::Socks5,
                    host: "127.0.0.1".into(),
                    port: 7890,
                    username: None,
                    password: Some("p".into()),
                }),
                on_fault: FaultPolicy::Block,
                reset_on_change: true,
            }],
            routa_pid: 42,
        });
        let buf = encode(&req).unwrap();
        let len = decode_len(buf[..4].try_into().unwrap()).unwrap();
        assert_eq!(len, buf.len() - 4);
        let back: Request = decode(&buf[4..]).unwrap();
        assert_eq!(back, req);
    }

    #[test]
    fn rule_spec_round_trips_kind_and_guard_paths() {
        let spec = RuleSpec {
            id: "r1".into(),
            exe_path: "x.exe".into(),
            kind: ProcessKind::Name,
            guard_paths: vec![r"C:\a\x.exe".into()],
            action: Action::Block,
            on_fault: FaultPolicy::Block,
            reset_on_change: false,
        };
        let buf = encode(&spec).unwrap();
        assert_eq!(decode::<RuleSpec>(&buf[4..]).unwrap(), spec);

        let json = r#"{"id":"r","exe_path":"x.exe","kind":"Name","action":"Block","on_fault":"Block","reset_on_change":false}"#;
        assert!(decode::<RuleSpec>(json.as_bytes()).unwrap().guard_paths.is_empty());

        let json = r#"{"version":5,"owner_sid":"s","last_interruption":null,"truncated_flows":false,"conflicts":[],"rules":[]}"#;
        assert!(decode::<SvcStatus>(json.as_bytes()).unwrap().learned.is_empty());

        let ds = serde_json::to_string(&DesiredState { rules: vec![], routa_pid: 1 }).unwrap();
        assert!(!ds.contains("on_routa_exit"));
        assert_eq!(PROTO_VERSION, 13);
        let tun_json = serde_json::to_string(&Action::Tun).unwrap();
        assert_eq!(serde_json::from_str::<Action>(&tun_json).unwrap(), Action::Tun);
        let lp = LearnedPath { rule_id: "r1".into(), path: r"C:\a\x.exe".into() };
        let buf = encode(&lp).unwrap();
        assert_eq!(decode::<LearnedPath>(&buf[4..]).unwrap(), lp);
    }

    #[test]
    fn roundtrip_attach() {
        let request = Request::Attach { routa_pid: 1234 };
        let buf = encode(&request).unwrap();
        assert_eq!(decode::<Request>(&buf[4..]).unwrap(), request);
    }

    #[test]
    fn roundtrip_applied() {
        let resp = Response::Applied {
            errors: vec!["规则 r1 失败".into()],
        };
        let buf = encode(&resp).unwrap();
        let back: Response = decode(&buf[4..]).unwrap();
        assert_eq!(back, resp);
    }

    #[test]
    fn exe_path_problem_table() {
        let bad = [
            r"\\server.exe",
            r"\\srv\share.exe",
            r"\\srv\share\a.exe",
            r"\\?\C:\a.exe",
            r"\\.\C:\a.exe",
            r"\\?\UNC\srv\share\a.exe",
            r"C:a.exe",
            r"C:\",
            r"1:\a.exe",
            r"\x.exe",
            "",
            r"a.exe",
            r"C:\a.txt",
            r"C:\a,b.exe",
            r"C:\a;b.exe",
        ];
        for p in bad {
            assert!(exe_path_problem(p).is_some(), "{p:?} should be rejected");
        }
        for p in [r"C:\a.exe", r"c:\A\B.EXE", r"D:\Program Files\x\y.exe"] {
            assert_eq!(exe_path_problem(p), None, "{p:?}");
        }
    }

    #[test]
    fn guard_path_problem_table() {
        assert_eq!(guard_path_problem("ChatGPT.exe", r"C:\N\chatgpt.EXE"), None);
        assert_eq!(guard_path_problem(" chatgpt.exe ", " c:/n/ChatGPT.exe "), None);
        for bad in [
            r"\\srv\share\chatgpt.exe",
            r"C:\a,b\chatgpt.exe",
            r"C:\a;b\chatgpt.exe",
            r"\\?\C:\N\chatgpt.exe",
            "chatgpt.exe",
            r"C:\N\other.exe",
        ] {
            assert!(guard_path_problem("chatgpt.exe", bad).is_some(), "{bad:?}");
        }
        assert_eq!(
            guard_path_problem("b.exe", r"C:\x\c.exe"),
            Some(ExePathProblem::GuardFileNameMismatch { expected: "b.exe".into() })
        );
    }

    #[test]
    fn process_problem_table() {
        for p in ["a.exe", "ChatGPT.exe", "测试.EXE", r"C:\a.exe"] {
            assert_eq!(process_problem(p), None, "{p:?}");
        }
        for p in ["", ".exe", "a.txt", "a", "a;b.exe", "a,b.exe", "*.exe", "a?.exe", "C:a.exe", r"\\srv\a.exe", "x/a.exe"] {
            assert!(process_problem(p).is_some(), "{p:?} should be rejected");
        }
        assert!(is_process_name("a.exe") && !is_process_name(r"C:\a.exe") && !is_process_name("C:/a.exe"));
        assert!(!is_process_name("C:a.exe") && process_name_problem("C:a.exe").is_some());
    }

    #[test]
    fn oversized_frame_rejected() {
        let header = ((MAX_FRAME + 1) as u32).to_le_bytes();
        assert!(decode_len(header).is_err());
        assert!(decode_len((MAX_FRAME as u32).to_le_bytes()).is_ok());
    }

    #[test]
    fn resolved_language_roundtrips_all_14_tags_and_messages() {
        assert_eq!(ResolvedLanguage::ALL.len(), 14);
        let mut tags = std::collections::HashSet::new();
        for lang in ResolvedLanguage::ALL {
            let tag = lang.as_tag();
            assert!(tags.insert(tag), "duplicate tag {tag}");
            assert_eq!(ResolvedLanguage::from_tag(tag), Some(lang), "{tag}");
            assert_eq!(ResolvedLanguage::from_u8(lang.to_u8()), lang);

            for r in [
                RuleStatusReason::GuardStateUnconfirmed,
                RuleStatusReason::WaitingForPath,
                RuleStatusReason::PartialPathMismatch,
                RuleStatusReason::NoBlockablePath,
                RuleStatusReason::TunNotReadyBlocked,
            ] {
                assert!(!r.message_in(lang).trim().is_empty(), "{lang:?} {r:?}");
            }
            for r in [InterruptionReason::RoutaCrashed, InterruptionReason::ServiceRestarted] {
                assert!(!r.message_in(lang).trim().is_empty(), "{lang:?} {r:?}");
            }
            for p in [
                ExePathProblem::Empty,
                ExePathProblem::InvalidChars,
                ExePathProblem::NetworkOrDevicePath,
                ExePathProblem::NotAbsoluteLocalPath,
                ExePathProblem::NotExe,
                ExePathProblem::ProcessNameEmpty,
                ExePathProblem::ProcessNameContainsPath,
                ExePathProblem::ProcessNameInvalidChars,
                ExePathProblem::ControlChars,
                ExePathProblem::ForbiddenSelfOrCore,
                ExePathProblem::GuardFileNameMismatch { expected: "app.exe".into() },
            ] {
                assert!(!p.message_in(lang).trim().is_empty(), "{lang:?} {p:?}");
            }
        }
        assert_eq!(ResolvedLanguage::from_tag("zh-Hans-CN"), Some(ResolvedLanguage::ZhCn));
        assert_eq!(ResolvedLanguage::from_tag("zh-Hant-TW"), Some(ResolvedLanguage::ZhTw));
        assert_eq!(ResolvedLanguage::from_tag("zh-HK"), Some(ResolvedLanguage::ZhTw));
        assert_eq!(ResolvedLanguage::from_tag("zh-MO"), Some(ResolvedLanguage::ZhTw));
        assert_eq!(ResolvedLanguage::from_tag("fa"), Some(ResolvedLanguage::FaIr));
        assert_eq!(ResolvedLanguage::from_tag("tt_RU.UTF-8"), Some(ResolvedLanguage::TtRu));
        assert_eq!(ResolvedLanguage::from_tag("ar-SA"), Some(ResolvedLanguage::Ar));
        assert_eq!(ResolvedLanguage::from_tag("C.UTF-8"), None);
    }
}

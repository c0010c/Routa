//! 进程分流协调管家（`ProcRouteManager`）：管理与平台后端的独占会话、状态同步、速率统计、
//! 维护操作暂停/恢复，以及退出时的 Goodbye 生命周期。
//!
//! 所有状态均收敛在 `ProcRouteManager` 实例中，无任何进程级全局静态变量。

use std::collections::{BTreeMap, HashMap};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;

use routa_procsvc_proto::{DesiredState, Flow, SvcStatus};
use tauri::async_runtime::JoinHandle;
use tauri::{AppHandle, Emitter};
use tokio::sync::{mpsc, oneshot, Notify};
use tokio::time::{interval, timeout, Instant, MissedTickBehavior};

use super::backend::{
    component_error, BackendApplyResult, BackendSession, ComponentState,
    GoodbyeOutcome, GuardState, InterruptionView, MaintenanceCmd, PlatformBackend,
    PlatformCapabilities, ProcRouteStatus, RuleView, SettleOutcome,
};
use super::decide::{self, rule_of_spec};
use super::{learn, tun};
use crate::model::{Model, ProcessRuleId};
use crate::runtime::Runtime;

/// 定时同步（取连接列表、服务状态）的间隔。
const TICK: Duration = Duration::from_secs(1);
const CONFIG_PENDING: &str = "等待应用分流配置生效";
/// 未连上时重试连接的间隔。
const RECONNECT: Duration = Duration::from_secs(2);
/// 退出时等 Goodbye 送达的上限。
// Allow the current bounded controller request to finish before Goodbye gets its reply.
const GOODBYE_TIMEOUT: Duration = Duration::from_secs(6);

// ---------------------------------------------------------------- 下发

/// 相同配置每次只尝试一次；失败由用户主动重试。
#[derive(Default)]
pub struct Syncer {
    /// 服务接受的配置；部分失败也有确认结果，须结合 SvcStatus 展示。
    last_sent: Option<DesiredState>,
    attempted: Option<DesiredState>,
    manual_retry: bool,
    errors: Vec<String>,
}

impl Syncer {
    pub async fn push(&mut self, session: &mut dyn BackendSession, s: DesiredState) -> Result<bool, String> {
        if self.attempted.as_ref() == Some(&s) && !self.manual_retry {
            return Ok(false);
        }
        let retry = std::mem::take(&mut self.manual_retry);
        self.attempted = Some(s.clone());
        let response = match session.apply(s.clone(), retry).await {
            Ok(r) => r,
            Err(e) => {
                self.last_sent = None;
                self.errors = vec![format!("规则应用结果未知：{e}；请手动重试")];
                return Err(e);
            }
        };
        match response {
            BackendApplyResult::Ok => {
                self.errors.clear();
                self.last_sent = Some(s);
            }
            BackendApplyResult::Partial { errors } => {
                self.errors = errors;
                self.last_sent = Some(s);
            }
            BackendApplyResult::Rejected(e) => {
                self.errors = vec![e];
                self.last_sent = None;
            }
            BackendApplyResult::ProtocolError(msg) => {
                self.last_sent = None;
                self.errors = vec!["服务回复异常，无法确认规则是否生效；请手动重试".into()];
                return Err(msg);
            }
        }
        Ok(true)
    }

    pub fn errors(&self) -> &[String] {
        &self.errors
    }
}

// ---------------------------------------------------------------- 速率

/// 区分一条连接：服务给的连接没有 id，用（进程, 目标, 端口, 协议）近似。同一进程到同一目标的
/// 并发连接会落在同一个键上，按和计算，差值仍然正确；其中一条关闭时这一秒少算（不会算成负数）。
type FlowKey = (u32, String, u16, bool);

/// 由相邻两次连接列表算出每条规则的速率。
#[derive(Default)]
struct Rates {
    prev: Option<(Instant, HashMap<FlowKey, (u64, u64)>)>,
}

impl Rates {
    /// 规则 id → (上传, 下载) 字节/秒。上一次样本里没有的连接按 0 起算；
    /// 第一次样本（刚连上）只作基准，没有速率，免得把已有连接的累计流量算成一秒的速率。
    fn update(&mut self, flows: &[Flow], now: Instant) -> HashMap<String, (u64, u64)> {
        let mut cur: HashMap<FlowKey, (u64, u64)> = HashMap::new();
        let mut rule_of: HashMap<FlowKey, &str> = HashMap::new();
        for f in flows {
            let Some(rule) = f.rule_id.as_deref() else { continue };
            let key = (f.pid, f.host.clone(), f.port, f.udp);
            let e = cur.entry(key.clone()).or_default();
            e.0 += f.sent;
            e.1 += f.received;
            rule_of.insert(key, rule);
        }
        let mut rates = HashMap::new();
        if let Some((then, prev)) = &self.prev {
            let secs = now.saturating_duration_since(*then).as_secs_f64().max(0.001);
            let mut bytes: HashMap<&str, (u64, u64)> = HashMap::new();
            for (key, (sent, received)) in &cur {
                let (ps, pr) = prev.get(key).copied().unwrap_or_default();
                let e = bytes.entry(rule_of[key]).or_default();
                e.0 += sent.saturating_sub(ps);
                e.1 += received.saturating_sub(pr);
            }
            for (rule, (up, down)) in bytes {
                let per_sec = |b: u64| (b as f64 / secs).round() as u64;
                rates.insert(rule.to_string(), (per_sec(up), per_sec(down)));
            }
        }
        self.prev = Some((now, cur));
        rates
    }
}

// ---------------------------------------------------------------- 会话状态

/// 合并一条规则里各进程的状态时的优先级：越大越需要用户注意。
fn severity(action: &str) -> u8 {
    match action {
        "Proxy" => 0,
        "Direct" => 1,
        "Pending" => 2,
        "Block" => 3,
        "Unknown" => 4,
        _ => 5, // Failed 及其它
    }
}

/// 同步任务里与后端会话相关的全部状态（不含定时和 Tauri）。
struct Link {
    session: Option<Box<dyn BackendSession>>,
    registered: bool,
    syncer: Syncer,
    component: ComponentState,
    svc: Option<SvcStatus>,
    #[cfg(test)]
    bps: HashMap<String, (u64, u64)>,
    /// 退出已开始：不再同步。
    stopped: bool,
}

impl Default for Link {
    fn default() -> Self {
        Self {
            session: None,
            registered: false,
            syncer: Syncer::default(),
            component: ProcRouteStatus::initial().component,
            svc: None,
            #[cfg(test)]
            bps: HashMap::new(),
            stopped: false,
        }
    }
}

/// 一轮同步：仅发送变化的配置；应用后立即取服务确认，定时只查询连接和状态。
async fn round(
    session: &mut dyn BackendSession,
    syncer: &mut Syncer,
    desired: DesiredState,
    poll: bool,
) -> Result<Option<SvcStatus>, String> {
    let pushed = syncer.push(session, desired).await?;
    if !poll && !pushed {
        return Ok(None);
    }
    session.get_status().await.map(Some)
}

struct ReconnectSchedule {
    next: Instant,
    start_tried: bool,
    was_paused: bool,
}

impl Default for ReconnectSchedule {
    fn default() -> Self {
        Self { next: Instant::now(), start_tried: false, was_paused: false }
    }
}

impl Link {
    fn connected(&self) -> bool {
        self.session.is_some()
    }

    /// 连接结果：成功则开始新会话（全量重发：服务可能重启过），失败则记下组件状态。
    fn attach(&mut self, res: Result<Box<dyn BackendSession>, ComponentState>) {
        match res {
            Ok(session) => {
                self.session = Some(session);
                self.registered = false;
                // 已失败的配置在重新连接后也不自动重发。
                if self.syncer.errors.is_empty() {
                    self.syncer = Syncer::default();
                }
                self.svc = None;
                self.component = ComponentState::Running;
            }
            Err(state) => self.disconnect(state),
        }
    }

    fn disconnect(&mut self, state: ComponentState) {
        self.session = None;
        self.registered = false;
        self.component = state;
        self.svc = None;
        #[cfg(test)]
        self.bps.clear();
    }

    /// 退出开始后：不再下发任何状态（只剩 Goodbye）。
    fn stop(&mut self) {
        self.stopped = true;
    }

    fn pause_for_maintenance(
        &mut self,
        confirmed: &Mutex<Option<DesiredState>>,
        done: oneshot::Sender<()>,
    ) {
        self.disconnect(ComponentState::Stopped);
        *confirmed.lock().unwrap_or_else(|e| e.into_inner()) = None;
        let _ = done.send(());
    }

    async fn reconnect_if_due<C, F>(
        &mut self,
        schedule: &mut ReconnectSchedule,
        paused: bool,
        connect: C,
        start: impl FnOnce() -> Result<(), String>,
    ) where
        C: FnOnce() -> F,
        F: std::future::Future<Output = Result<Box<dyn BackendSession>, ComponentState>>,
    {
        if schedule.was_paused && !paused {
            schedule.next = Instant::now();
            schedule.start_tried = false;
        }
        schedule.was_paused = paused;
        if paused || self.connected() || Instant::now() < schedule.next {
            return;
        }
        schedule.next = Instant::now() + RECONNECT;
        let res = connect().await;
        match &res {
            Ok(_) => schedule.start_tried = false,
            Err(ComponentState::Stopped) if !schedule.start_tried => {
                schedule.start_tried = true;
                if let Err(e) = start() {
                    eprintln!("procroute: {e}");
                }
            }
            Err(_) => {}
        }
        self.attach(res);
    }

    async fn sync(&mut self, desired: DesiredState, poll: bool) {
        if self.stopped {
            return;
        }
        let Some(session) = self.session.as_deref_mut() else { return };
        if !self.registered {
            match session.attach(desired.routa_pid).await {
                Ok(()) => self.registered = true,
                Err(e) => {
                    self.disconnect(component_error(format!("登记分流管理会话失败：{e}")));
                    return;
                }
            }
        }
        match round(session, &mut self.syncer, desired, poll).await {
            Ok(Some(status)) => self.svc = Some(status),
            Ok(None) => {}
            Err(e) => self.disconnect(component_error(format!("与分流服务的连接中断：{e}"))),
        }
    }

    /// 发送 Goodbye；只有在已登记（Attach / Apply 过）的会话上得到确认才算送达，
    /// 否则服务不会把它算作在场 Routa 的道别。
    async fn goodbye(&mut self) -> bool {
        let registered = self.registered;
        let Some(session) = self.session.as_deref_mut() else { return false };
        matches!(session.goodbye().await, Ok(true)) && registered
    }

    /// 通过服务清理残留阻断；没连上时为 `None`。
    async fn cleanup(&mut self) -> Option<Result<(), String>> {
        let session = self.session.as_deref_mut()?;
        Some(match session.cleanup_filters().await {
            Ok(res) => res,
            Err(e) => {
                self.disconnect(component_error(format!("与分流服务的连接中断：{e}")));
                Err(e)
            }
        })
    }

    #[cfg(test)]
    fn view(&self, desired: &DesiredState, reasons: &HashMap<ProcessRuleId, Option<String>>) -> ProcRouteStatus {
        let caps = PlatformCapabilities {
            requires_helper_for_tun: true,
            supports_maintenance: true,
        };
        self.view_with_context(
            desired,
            reasons,
            &Model::default(),
            caps,
            false,
            &self.bps,
        )
    }

    #[allow(clippy::too_many_arguments)]
    fn view_with_context(
        &self,
        desired: &DesiredState,
        reasons: &HashMap<ProcessRuleId, Option<String>>,
        model: &Model,
        caps: PlatformCapabilities,
        tun_ready: bool,
        tun_bps: &HashMap<String, (u64, u64)>,
    ) -> ProcRouteStatus {
        let lang = crate::i18n::current_lang();
        let waiting_for_tun = crate::i18n::t_in(lang, crate::i18n::Localized {
            zh_cn: "等待 TUN 就绪",
            zh_tw: "等待 TUN 就緒",
            en_us: "Waiting for TUN",
            ru_ru: "Ожидание TUN",
            fa_ir: "در انتظار آماده‌سازی TUN",
            tt_ru: "TUN әзер булуы көтелә",
            id_id: "Menunggu TUN",
            ar: "في انتظار TUN",
            ko_kr: "TUN 대기 중",
            tr_tr: "TUN bekleniyor",
            de_de: "Warten auf TUN",
            es_es: "Esperando a TUN",
            ja_jp: "TUN 待機中",
            pt_br: "Aguardando TUN",
        });
        let waiting_for_confirm = crate::i18n::t_in(lang, crate::i18n::Localized {
            zh_cn: "等待服务确认当前设置",
            zh_tw: "等待服務確認目前設定",
            en_us: "Waiting for service confirmation",
            ru_ru: "Ожидание подтверждения от службы",
            fa_ir: "در انتظار تأیید تنظیمات توسط سرویس",
            tt_ru: "Хезмәтнең көйләүне раславы көтелә",
            id_id: "Menunggu konfirmasi layanan",
            ar: "في انتظار تأكيد الخدمة",
            ko_kr: "서비스 확인 대기 중",
            tr_tr: "Hizmet onayı bekleniyor",
            de_de: "Warten auf Dienstbestätigung",
            es_es: "Esperando confirmación del servicio",
            ja_jp: "サービスの確認を待機中",
            pt_br: "Aguardando confirmação do serviço",
        });
        let pending = self.syncer.manual_retry || self.syncer.attempted.as_ref() != Some(desired);
        let confirmed = self.connected() && !pending && self.syncer.last_sent.as_ref() == Some(desired);
        // 每个进程（服务端规则）的状态，再按所属 Routa 规则合并：取其中最需要用户注意的一个。
        let mut actions: HashMap<ProcessRuleId, RuleView> = HashMap::new();
        for r in &desired.rules {
            let id = ProcessRuleId(rule_of_spec(&r.id).to_string());
            let actual = confirmed
                .then(|| self.svc.as_ref()?.rules.iter().find(|a| a.id == r.id))
                .flatten();
            let (action, reason) = if let Some(actual) = actual {
                let raw = actual.action.as_deref().unwrap_or("Unknown");
                if raw == "Tun" {
                    if tun_ready {
                        ("Proxy", actual.reason.map(|r| r.message_in(lang).to_string()).or_else(|| reasons.get(&id).cloned().flatten()))
                    } else {
                        ("Pending", Some(waiting_for_tun.into()))
                    }
                } else {
                    (raw, actual.reason.map(|r| r.message_in(lang).to_string()).or_else(|| reasons.get(&id).cloned().flatten()))
                }
            } else if !self.connected() {
                ("Unknown", Some(crate::i18n::t_in(lang, crate::i18n::Localized {
                    zh_cn: "无法连接分流服务，状态未知",
                    zh_tw: "無法連線分流服務，狀態未知",
                    en_us: "Cannot reach routing service; status unknown",
                    ru_ru: "Нет связи со службой маршрутизации; статус неизвестен",
                    fa_ir: "اتصال به سرویس مسیریابی برقرار نشد؛ وضعیت نامشخص است",
                    tt_ru: "Маршрутизация хезмәтенә тоташып булмады; халәт билгесез",
                    id_id: "Tidak dapat terhubung ke layanan perutean; status tidak diketahui",
                    ar: "تعذر الاتصال بخدمة التوجيه؛ الحالة غير معروفة",
                    ko_kr: "라우팅 서비스에 연결할 수 없어 상태를 알 수 없습니다",
                    tr_tr: "Yönlendirme hizmetine ulaşılamıyor; durum bilinmiyor",
                    de_de: "Routing-Dienst nicht erreichbar; Status unbekannt",
                    es_es: "No se puede conectar con el servicio de enrutamiento; estado desconocido",
                    ja_jp: "ルーティングサービスに接続できないため状態不明です",
                    pt_br: "Não foi possível conectar ao serviço de roteamento; status desconhecido",
                }).into()))
            } else if pending {
                ("Pending", Some(waiting_for_confirm.into()))
            } else if !self.syncer.errors.is_empty() {
                ("Failed", Some(crate::i18n::t_in(lang, crate::i18n::Localized {
                    zh_cn: "应用失败；请手动重试",
                    zh_tw: "套用失敗；請手動重試",
                    en_us: "Apply failed; please retry manually",
                    ru_ru: "Сбой применения; повторите попытку вручную",
                    fa_ir: "اعمال ناموفق بود؛ لطفاً به‌صورت دستی دوباره تلاش کنید",
                    tt_ru: "Куллану уңышсыз; кулдан кабатлап карагыз",
                    id_id: "Gagal menerapkan; silakan coba lagi secara manual",
                    ar: "فشل التطبيق؛ يرجى إعادة المحاولة يدويًا",
                    ko_kr: "적용에 실패했습니다. 수동으로 다시 시도하세요",
                    tr_tr: "Uygulama başarısız; lütfen elle yeniden deneyin",
                    de_de: "Anwenden fehlgeschlagen; bitte manuell erneut versuchen",
                    es_es: "Error al aplicar; reintente manualmente",
                    ja_jp: "適用に失敗しました。手動で再試行してください",
                    pt_br: "Falha ao aplicar; tente novamente manualmente",
                }).into()))
            } else {
                ("Pending", Some(waiting_for_confirm.into()))
            };
            if actions.get(&id).is_some_and(|v| severity(&v.action) >= severity(action)) {
                continue;
            }
            let (up_bps, down_bps) = tun_bps.get(&id.0).copied().unwrap_or_default();
            actions.insert(id, RuleView { action: action.into(), reason, up_bps, down_bps });
        }
        // TUN 模式下 on_fault=Direct 的启用规则不下发给后端，直接由 TUN 转发状态补充展示。
        for r in model.process_routing.rules.iter().filter(|r| r.user_enabled) {
            if actions.contains_key(&r.id) {
                continue;
            }
            let why = reasons.get(&r.id).cloned().flatten();
            let (action, reason) = match why {
                None if tun_ready && matches!(r.target, Some(crate::model::RuleTarget::Direct)) => ("Direct", None),
                None if tun_ready => ("Proxy", None),
                None => ("Pending", Some(waiting_for_tun.into())),
                Some(msg) if msg == CONFIG_PENDING => ("Pending", Some(msg)),
                Some(msg) if tun_ready => ("Block", Some(msg)),
                Some(msg) => ("Direct", Some(msg)),
            };
            let (up_bps, down_bps) = tun_bps.get(&r.id.0).copied().unwrap_or_default();
            actions.insert(
                r.id.clone(),
                RuleView { action: action.into(), reason, up_bps, down_bps },
            );
        }
        let needs_guard = desired
            .rules
            .iter()
            .any(|r| r.on_fault == routa_procsvc_proto::FaultPolicy::Block);
        let guard_state = if !caps.supports_maintenance {
            GuardState::Unsupported
        } else if !needs_guard {
            GuardState::Inactive
        } else if desired.rules.iter().any(|r| r.on_fault == routa_procsvc_proto::FaultPolicy::Block
            && r.kind == routa_procsvc_proto::ProcessKind::Name && r.guard_paths.is_empty()) {
            GuardState::Degraded {
                reason: crate::i18n::t_in(lang, crate::i18n::Localized {
                    zh_cn: "部分应用尚未确认完整路径，暂时无法提供故障阻断",
                    zh_tw: "部分應用程式尚未確認完整路徑，暫時無法提供故障阻斷",
                    en_us: "Full path not yet learned for some apps; fault blocking is temporarily unavailable",
                    ru_ru: "Для некоторых приложений ещё не определён полный путь; блокировка при сбое временно недоступна",
                    fa_ir: "مسیر کامل برخی برنامه‌ها هنوز شناسایی نشده است؛ مسدودسازی در زمان خطا موقتاً در دسترس نیست",
                    tt_ru: "Кайбер кушымталарның тулы юлы әле ачыкланмаган; хата вакытында томаклау вакытлыча эшләми",
                    id_id: "Jalur lengkap beberapa aplikasi belum diketahui; pemblokiran saat gangguan sementara tidak tersedia",
                    ar: "لم يُعرف المسار الكامل لبعض التطبيقات بعد؛ الحظر عند الفشل غير متاح مؤقتًا",
                    ko_kr: "일부 앱의 전체 경로가 아직 학습되지 않아 장애 시 차단이 일시적으로 불가합니다",
                    tr_tr: "Bazı uygulamaların tam yolu henüz öğrenilmedi; hata engellemesi geçici olarak kullanılamıyor",
                    de_de: "Vollständiger Pfad für einige Apps noch nicht bekannt; Ausfallblockierung vorübergehend nicht verfügbar",
                    es_es: "Aún no se conoce la ruta completa de algunas aplicaciones; el bloqueo ante fallos no está disponible temporalmente",
                    ja_jp: "一部アプリのフルパスが未確認のため、障害時ブロックは一時的に利用できません",
                    pt_br: "O caminho completo de alguns aplicativos ainda não foi aprendido; o bloqueio em caso de falha está temporariamente indisponível",
                }).into(),
            }
        } else if confirmed && self.syncer.errors().is_empty() && self.svc.is_some() {
            GuardState::Active
        } else {
            let sep = crate::i18n::t_in(lang, crate::i18n::Localized {
                zh_cn: "；",
                zh_tw: "；",
                en_us: "; ",
                ru_ru: "; ",
                fa_ir: "؛ ",
                tt_ru: "; ",
                id_id: "; ",
                ar: "؛ ",
                ko_kr: "; ",
                tr_tr: "; ",
                de_de: "; ",
                es_es: "; ",
                ja_jp: "；",
                pt_br: "; ",
            });
            let reason = match &self.component {
                ComponentState::Error { message } => message.clone(),
                ComponentState::NotInstalled => crate::i18n::t_in(lang, crate::i18n::Localized {
                    zh_cn: "服务组件未安装",
                    zh_tw: "服務元件未安裝",
                    en_us: "Routing service is not installed",
                    ru_ru: "Служба маршрутизации не установлена",
                    fa_ir: "سرویس مسیریابی نصب نشده است",
                    tt_ru: "Маршрутизация хезмәте урнаштырылмаган",
                    id_id: "Layanan perutean belum terpasang",
                    ar: "خدمة التوجيه غير مثبتة",
                    ko_kr: "라우팅 서비스가 설치되지 않았습니다",
                    tr_tr: "Yönlendirme hizmeti kurulu değil",
                    de_de: "Routing-Dienst ist nicht installiert",
                    es_es: "El servicio de enrutamiento no está instalado",
                    ja_jp: "ルーティングサービスがインストールされていません",
                    pt_br: "O serviço de roteamento não está instalado",
                }).into(),
                ComponentState::NeedsUpdate => crate::i18n::t_in(lang, crate::i18n::Localized {
                    zh_cn: "服务组件需要更新",
                    zh_tw: "服務元件需要更新",
                    en_us: "Routing service needs an update",
                    ru_ru: "Службе маршрутизации требуется обновление",
                    fa_ir: "سرویس مسیریابی نیاز به به‌روزرسانی دارد",
                    tt_ru: "Маршрутизация хезмәтен яңартырга кирәк",
                    id_id: "Layanan perutean perlu diperbarui",
                    ar: "تحتاج خدمة التوجيه إلى تحديث",
                    ko_kr: "라우팅 서비스 업데이트가 필요합니다",
                    tr_tr: "Yönlendirme hizmetinin güncellenmesi gerekiyor",
                    de_de: "Routing-Dienst muss aktualisiert werden",
                    es_es: "El servicio de enrutamiento necesita una actualización",
                    ja_jp: "ルーティングサービスの更新が必要です",
                    pt_br: "O serviço de roteamento precisa ser atualizado",
                }).into(),
                ComponentState::OwnedByOtherUser => crate::i18n::t_in(lang, crate::i18n::Localized {
                    zh_cn: "服务组件属于其他用户",
                    zh_tw: "服務元件屬於其他使用者",
                    en_us: "Routing service belongs to another user",
                    ru_ru: "Служба маршрутизации принадлежит другому пользователю",
                    fa_ir: "سرویس مسیریابی متعلق به کاربر دیگری است",
                    tt_ru: "Маршрутизация хезмәте башка кулланучыныкы",
                    id_id: "Layanan perutean dimiliki oleh pengguna lain",
                    ar: "خدمة التوجيه مملوكة لمستخدم آخر",
                    ko_kr: "라우팅 서비스가 다른 사용자 소유입니다",
                    tr_tr: "Yönlendirme hizmeti başka bir kullanıcıya ait",
                    de_de: "Routing-Dienst gehört einem anderen Benutzer",
                    es_es: "El servicio de enrutamiento pertenece a otro usuario",
                    ja_jp: "ルーティングサービスは別のユーザーが所有しています",
                    pt_br: "O serviço de roteamento pertence a outro usuário",
                }).into(),
                ComponentState::Stopped => crate::i18n::t_in(lang, crate::i18n::Localized {
                    zh_cn: "分流服务未运行",
                    zh_tw: "分流服務未執行",
                    en_us: "Routing service is not running",
                    ru_ru: "Служба маршрутизации не запущена",
                    fa_ir: "سرویس مسیریابی در حال اجرا نیست",
                    tt_ru: "Маршрутизация хезмәте эшләми",
                    id_id: "Layanan perutean tidak berjalan",
                    ar: "خدمة التوجيه لا تعمل",
                    ko_kr: "라우팅 서비스가 실행 중이 아닙니다",
                    tr_tr: "Yönlendirme hizmeti çalışmıyor",
                    de_de: "Routing-Dienst wird nicht ausgeführt",
                    es_es: "El servicio de enrutamiento no está en ejecución",
                    ja_jp: "ルーティングサービスが実行されていません",
                    pt_br: "O serviço de roteamento não está em execução",
                }).into(),
                ComponentState::Running if self.syncer.errors().is_empty() => {
                    crate::i18n::t_in(lang, crate::i18n::Localized {
                        zh_cn: "等待服务确认防护状态",
                        zh_tw: "等待服務確認防護狀態",
                        en_us: "Waiting for service to confirm guard state",
                        ru_ru: "Ожидание подтверждения состояния защиты службой",
                        fa_ir: "در انتظار تأیید وضعیت حفاظت توسط سرویس",
                        tt_ru: "Хезмәтнең саклау халәтен раславы көтелә",
                        id_id: "Menunggu layanan memastikan status perlindungan",
                        ar: "في انتظار تأكيد الخدمة لحالة الحماية",
                        ko_kr: "서비스가 보호 상태를 확인하기를 기다리는 중",
                        tr_tr: "Hizmetin koruma durumunu doğrulaması bekleniyor",
                        de_de: "Warten auf Bestätigung des Schutzstatus durch den Dienst",
                        es_es: "Esperando a que el servicio confirme el estado de protección",
                        ja_jp: "サービスによる保護状態の確認を待機中",
                        pt_br: "Aguardando o serviço confirmar o estado de proteção",
                    }).into()
                }
                ComponentState::Running => self.syncer.errors().join(sep),
            };
            GuardState::Degraded { reason }
        };
        let svc = self.svc.as_ref();
        ProcRouteStatus {
            component: self.component.clone(),
            tun_ready,
            guard_state,
            actions,
            last_interruption: svc
                .and_then(|s| s.last_interruption.as_ref())
                .map(|i| InterruptionView { at_unix: i.at_unix, reason: i.reason }),
            conflicts: svc.map(|s| s.conflicts.clone()).unwrap_or_default(),
            apply_errors: self.syncer.errors().to_vec(),
        }
    }
}

// ---------------------------------------------------------------- ProcRouteManager

enum Command {
    Pause(oneshot::Sender<()>),
    Goodbye(oneshot::Sender<bool>),
    Cleanup(oneshot::Sender<Option<Result<(), String>>>),
    Reconnect,
    Retry(oneshot::Sender<Result<(), String>>),
}

/// 安装、卸载和清理共用一把锁；维护标志必须先于暂停命令设置，避免下一轮自动启动。
#[derive(Default)]
struct ServiceOperations {
    lock: tokio::sync::Mutex<()>,
    paused: AtomicBool,
}

pub struct ServiceOperation<'a> {
    operations: &'a ServiceOperations,
    notify: &'a Notify,
    commands: Option<&'a mpsc::Sender<Command>>,
    _lock: tokio::sync::MutexGuard<'a, ()>,
    paused: bool,
}

impl ServiceOperations {
    fn begin<'a>(
        &'a self,
        notify: &'a Notify,
        commands: Option<&'a mpsc::Sender<Command>>,
    ) -> Result<ServiceOperation<'a>, String> {
        let lock = self.lock.try_lock().map_err(|_| "分流服务操作正在进行，请稍后重试")?;
        Ok(ServiceOperation { operations: self, notify, commands, _lock: lock, paused: false })
    }
}

impl ServiceOperation<'_> {
    /// 等同步任务确认已关闭管道后才允许运行提权助手。失败/取消也由 Drop 恢复同步。
    pub async fn pause(&mut self) -> Result<(), String> {
        self.pause_with(self.commands).await
    }

    async fn pause_with(&mut self, tx: Option<&mpsc::Sender<Command>>) -> Result<(), String> {
        self.operations.paused.store(true, Ordering::SeqCst);
        self.paused = true;
        let Some(tx) = tx else { return Ok(()) };
        timeout(Duration::from_secs(20), async {
            let (done, wait) = oneshot::channel();
            tx.send(Command::Pause(done)).await.map_err(|_| "分流同步任务已结束")?;
            wait.await.map_err(|_| "分流同步任务未确认暂停")
        })
        .await
        .map_err(|_| "等待分流同步任务暂停超时，请重试".to_string())?
        .map_err(str::to_string)
    }
}

impl Drop for ServiceOperation<'_> {
    fn drop(&mut self) {
        if self.paused {
            self.operations.paused.store(false, Ordering::SeqCst);
            self.notify.notify_one();
        }
    }
}

fn hosted_state(
    applied: &BTreeMap<ProcessRuleId, tun::PlannedTunRule>,
    model: &Model,
    status: &crate::runtime::RuntimeStatus,
    pid: u32,
    unblock: bool,
    ready: bool,
) -> (DesiredState, HashMap<ProcessRuleId, Option<String>>) {
    let reasons = model
        .process_routing
        .rules
        .iter()
        .filter(|r| r.user_enabled)
        .map(|r| {
            let reason = if !matches!(status.core, crate::core::process::CoreState::Running) {
                Some("内核未运行")
            } else if !ready {
                Some("等待托管 TUN 就绪")
            } else if r.interface.as_ref().is_some_and(|guid| {
                !status.interfaces.iter().any(|nic| &nic.guid == guid && nic.is_usable())
            }) {
                Some("出站网卡不可用")
            } else {
                match applied.get(&r.id) {
                    Some(p) if p.matches(r) => {
                        if p.target == "REJECT" {
                            Some("节点或出站网卡不可用")
                        } else {
                            None
                        }
                    }
                    _ => Some(CONFIG_PENDING),
                }
            };
            (r.id.clone(), reason.map(str::to_owned))
        })
        .collect();
    let desired = if unblock {
        DesiredState {
            rules: vec![],
            routa_pid: pid,
        }
    } else {
        decide::hosted_rules(model, pid, &reasons)
    };
    (desired, reasons)
}

/// 进程分流协调管家：取代原 `client.rs` 全局单例，由 Tauri `app.manage(Arc<ProcRouteManager>)` 托管。
pub struct ProcRouteManager {
    backend: Arc<dyn PlatformBackend>,
    status: Mutex<ProcRouteStatus>,
    confirmed: Mutex<Option<DesiredState>>,
    commands: OnceLock<mpsc::Sender<Command>>,
    runtime_changed: Notify,
    /// 已开始退出（调用过 [`goodbye`]）：之后不再启动同步任务。
    exiting: AtomicBool,
    /// 本次退出临时解除阻断：不下发任何规则以撤除服务端阻断，且不改写磁盘上的规则启用状态。
    exit_unblock: AtomicBool,
    operations: ServiceOperations,
}

impl ProcRouteManager {
    pub fn new(backend: Arc<dyn PlatformBackend>) -> Self {
        let mut status = ProcRouteStatus::initial();
        if !backend.capabilities().supports_maintenance {
            status.guard_state = GuardState::Unsupported;
        }
        Self {
            backend,
            status: Mutex::new(status),
            confirmed: Mutex::new(None),
            commands: OnceLock::new(),
            runtime_changed: Notify::new(),
            exiting: AtomicBool::new(false),
            exit_unblock: AtomicBool::new(false),
            operations: ServiceOperations::default(),
        }
    }

    pub fn capabilities(&self) -> PlatformCapabilities {
        self.backend.capabilities()
    }

    pub async fn wait_for_current_rules(&self, rt:&Runtime) -> Result<(),String> {
        let caps = self.capabilities();
        if !caps.requires_helper_for_tun {
            return Ok(());
        }
        // 同步任务尚未启动时（如测试环境）不阻塞
        if self.commands.get().is_none() {
            return Ok(());
        }
        for _ in 0..50 {
            if self.current_rules_confirmed(rt) {
                return Ok(());
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        Err("分流服务未能确认模式切换，请检查组件状态".into())
    }

    /// 最近一次推送给前端的状态。
    pub fn status(&self) -> ProcRouteStatus {
        self.status.lock().unwrap_or_else(|e| e.into_inner()).clone()
    }

    pub fn is_running(&self) -> bool {
        matches!(self.status().component, ComponentState::Running)
    }

    /// The service acknowledged exactly the current targets, not a stale Proxy view.
    pub fn current_rules_confirmed(&self, rt: &Runtime) -> bool {
        let model = rt.model();
        let ready = rt.managed_tun_ready();
        let unblock = self.exit_unblock.load(Ordering::SeqCst);
        let applied = rt.applied_app_rules();
        let (desired, _) = hosted_state(
            &applied,
            &model,
            &rt.status(),
            std::process::id(),
            unblock,
            ready,
        );
        let active = model
            .process_routing
            .rules
            .iter()
            .filter(|r| r.user_enabled && !r.processes.is_empty());
        if !unblock
            && (applied.len() != active.clone().count()
                || active
                    .into_iter()
                    .any(|r| !ready || !applied.get(&r.id).is_some_and(|p| p.matches(r))))
        {
            return false;
        }
        self.is_running()
            && self
                .confirmed
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .as_ref()
                == Some(&desired)
    }

    /// 运行状态或模型变了：让同步任务立即重算并下发。
    pub fn runtime_changed(&self) {
        self.runtime_changed.notify_one();
    }

    /// 不等重连间隔，立即重新连接（例如刚安装完组件）。
    pub fn reconnect_now(&self) {
        if let Some(tx) = self.commands.get() {
            let _ = tx.try_send(Command::Reconnect);
        }
    }

    /// 切换「本次退出解除阻断」临时覆盖标志并立即触发同步。
    pub fn set_exit_unblock(&self, unblock: bool) {
        self.exit_unblock.store(unblock, Ordering::SeqCst);
        if unblock {
            self.reconnect_now();
        }
        self.runtime_changed();
    }

    pub fn service_operation(&self) -> Result<ServiceOperation<'_>, String> {
        self.operations.begin(&self.runtime_changed, self.commands.get())
    }

    /// 尽力在当前会话里发送 Goodbye（服务据此按"Routa 正常退出"处理），最多等 6 秒。
    /// 之后同步任务结束，不再下发任何状态。
    pub async fn goodbye(&self) -> GoodbyeOutcome {
        // 先置标志再看通道（spawn 的顺序相反）：要么同步任务收到 Goodbye，要么它根本不会启动。
        self.exiting.store(true, Ordering::SeqCst);
        let Some(tx) = self.commands.get() else {
            return GoodbyeOutcome::NotSpawned;
        };
        let delivered = timeout(GOODBYE_TIMEOUT, async {
            let (done, wait) = oneshot::channel();
            tx.send(Command::Goodbye(done)).await.is_ok() && wait.await.unwrap_or(false)
        })
        .await
        .unwrap_or(false);
        if delivered {
            GoodbyeOutcome::Delivered
        } else {
            GoodbyeOutcome::Failed
        }
    }

    /// 升级安装器启动前调用：独立连接并结算 Goodbye。
    pub async fn settle_graceful(&self, pid: u32) -> SettleOutcome {
        self.backend.settle_graceful(pid).await
    }

    /// 通过当前会话让服务清理残留阻断；没有连上服务（或同步任务不在）时为 `None`。
    async fn cleanup_online(&self) -> Option<Result<(), String>> {
        let tx = self.commands.get()?;
        let (done, wait) = oneshot::channel();
        tx.send(Command::Cleanup(done)).await.ok()?;
        wait.await.ok().flatten()
    }

    /// 用户主动重试，等待这一轮应用结果。
    pub async fn retry(&self) -> Result<(), String> {
        let tx = self.commands.get().ok_or("分流同步任务未启动")?;
        let (done, wait) = oneshot::channel();
        tx.send(Command::Retry(done)).await.map_err(|_| "分流同步任务已结束")?;
        wait.await.map_err(|_| "分流同步任务已结束")?
    }

    /// 独立任务持有维护锁直到提权助手退出，即使调用方不再等待，也不能提前恢复自动拉起。
    async fn run_service_command(self: &Arc<Self>, cmd: MaintenanceCmd) -> Result<(), String> {
        let mgr = Arc::clone(self);
        tauri::async_runtime::spawn(async move {
            let mut operation = mgr.service_operation()?;
            operation.pause().await?;
            mgr.backend.run_maintenance(cmd).await
        })
        .await
        .map_err(|e| format!("分流服务操作没有完成：{e}"))?
    }

    pub async fn install(self: &Arc<Self>) -> Result<(), String> {
        self.run_service_command(MaintenanceCmd::Install).await
    }

    pub async fn uninstall(self: &Arc<Self>) -> Result<(), String> {
        self.run_service_command(MaintenanceCmd::Uninstall).await
    }

    /// 优先通过已连接的在线会话清理残留阻断；未连上时暂停同步并提权执行一次性 `--cleanup`。
    pub async fn cleanup(self: &Arc<Self>) -> Result<(), String> {
        let mgr = Arc::clone(self);
        tauri::async_runtime::spawn(async move {
            let mut operation = mgr.service_operation()?;
            match mgr.cleanup_online().await {
                Some(res) => res,
                None => {
                    operation.pause().await?;
                    mgr.backend.run_maintenance(MaintenanceCmd::Cleanup).await
                }
            }
        })
        .await
        .map_err(|e| format!("分流清理没有完成：{e}"))?
    }

    /// 启动前只登记管理进程，首轮规则仍在内核启动后下发。
    pub async fn startup_session(&self, rt: &Runtime) -> Option<Box<dyn BackendSession>> {
        if self.exiting.load(Ordering::SeqCst) {
            return None;
        }
        let mut session = self.backend.connect().await.ok()?;
        session.attach(std::process::id()).await.ok()?;
        rt.set_core_channel(session.core_channel());
        Some(session)
    }

    pub fn spawn(
        self: &Arc<Self>,
        rt: Arc<Runtime>,
        app: AppHandle,
        initial: Option<Box<dyn BackendSession>>,
    ) -> JoinHandle<()> {
        let (tx, rx) = mpsc::channel(8);
        if self.commands.set(tx).is_err() {
            eprintln!("procroute: sync task already running");
        }
        if self.exiting.load(Ordering::SeqCst) {
            // 退出流程已经说过（或跳过了）Goodbye：不能再下发状态。
            return tauri::async_runtime::spawn(async {});
        }
        tauri::async_runtime::spawn(run(Arc::clone(self), rt, app, rx, initial))
    }
}

/// 启动时删掉文件已不存在的已知位置（有改动才保存）。
async fn drop_missing_learned(rt: &Runtime) {
    let exists = |p: &str| std::path::Path::new(p).is_file();
    if !learn::drop_missing(&mut rt.model().process_routing, &exists) {
        return;
    }
    if let Err(e) = rt.mutate_process_routing(|pr| { learn::drop_missing(pr, &exists); }).await {
        eprintln!("procroute: dropping missing learned paths failed: {e:?}");
    }
}

/// 把服务回报的位置并入模型；先在副本上比较，没有新内容时不保存（服务每轮都会回报，直到收到守护路径）。
/// 不在任何锁内调用：`mutate_process_routing` 要拿运行时的引擎锁。
async fn merge_learned(rt: &Runtime, reported: &[routa_procsvc_proto::LearnedPath]) {
    if reported.is_empty() || !learn::merge_reported(&mut rt.model().process_routing, reported) {
        return;
    }
    if let Err(e) = rt.mutate_process_routing(|pr| { learn::merge_reported(pr, reported); }).await {
        eprintln!("procroute: saving learned paths failed: {e:?}");
    }
}

/// 商店应用装好新版本后，把各学习中规则的已知位置映射到新目录（找到才保存）。
async fn learn_package(rt: &Runtime, full_name: &str, root: &str) {
    let exists = |p: &str| std::path::Path::new(p).is_file();
    let found = learn::from_package(&rt.model(), full_name, root, &exists);
    if found.is_empty() {
        return;
    }
    if let Err(e) = rt.mutate_process_routing(|pr| learn::add(pr, &found)).await {
        eprintln!("procroute: saving store app locations failed: {e:?}");
    }
}

async fn run(
    mgr: Arc<ProcRouteManager>,
    rt: Arc<Runtime>,
    app: AppHandle,
    mut commands: mpsc::Receiver<Command>,
    initial: Option<Box<dyn BackendSession>>,
) {
    let pid = std::process::id();
    drop_missing_learned(&rt).await;
    let mut pkg_watcher = mgr.backend.watch_package_updates();
    let mut link = Link::default();
    if let Some(session) = initial {
        link.attach(Ok(session));
        link.registered = true;
    }
    let mut tun_rates = Rates::default();
    let mut tun_bps: HashMap<String, (u64, u64)> = HashMap::new();
    let mut tun_flows: Vec<Flow> = Vec::new();
    let caps = mgr.capabilities();
    let mut tick = interval(TICK);
    tick.set_missed_tick_behavior(MissedTickBehavior::Delay);
    let mut reconnect = ReconnectSchedule::default();
    let mut emitted_flows: Option<Vec<Flow>> = None;
    loop {
        let mut retry_done = None;
        let poll = tokio::select! {
            // 命令优先：Goodbye 不能排在一轮同步之后。
            biased;
            cmd = commands.recv() => match cmd {
                None => return,
                Some(Command::Goodbye(done)) => {
                    let delivered = link.goodbye().await;
                    // 先释放唯一的管道会话：没送达时调用方要用 settle_graceful 重新连接。
                    link.disconnect(ComponentState::Stopped);
                    let _ = done.send(delivered);
                    return;
                }
                Some(Command::Pause(done)) => {
                    // ack 发送时唯一管道会话已经释放；后续循环由维护标志阻止重连。
                    reconnect.was_paused = true;
                    rt.set_core_channel(None);
                    link.pause_for_maintenance(&mgr.confirmed, done);
                    false
                }
                Some(Command::Cleanup(done)) => {
                    let _ = done.send(link.cleanup().await);
                    false
                }
                Some(Command::Retry(done)) => {
                    retry_done = Some(done);
                    reconnect.next = Instant::now();
                    true
                }
                Some(Command::Reconnect) => {
                    reconnect.next = Instant::now();
                    false
                }
            },
            Some((name, root)) = async {
                match pkg_watcher.as_mut() {
                    Some(w) => w.rx.recv().await,
                    None => std::future::pending().await,
                }
            } => {
                learn_package(&rt, &name, &root).await;
                false
            }
            _ = mgr.runtime_changed.notified() => false,
            _ = tick.tick() => true,
        };

        // goodbye() 已开始（可能已超时放弃等待）：不再连接或下发，只等 Goodbye 命令。
        if mgr.exiting.load(Ordering::SeqCst) {
            link.stop();
            if let Some(done) = retry_done {
                let _ = done.send(Err("程序正在退出".into()));
            }
            continue;
        }

        let paused = mgr.operations.paused.load(Ordering::SeqCst);
        link.reconnect_if_due(
            &mut reconnect,
            paused,
            || mgr.backend.connect(),
            || mgr.backend.start_service(),
        )
        .await;

        let (model, st) = (rt.model(), rt.status());
        let tun_ready = rt.managed_tun_ready();
        // 没有启用规则（或选择「本次退出解除阻断」）时下发空集合，服务据此撤掉已停用的规则。
        let (desired,reasons) = hosted_state(&rt.applied_app_rules(),&model,&st,pid,mgr.exit_unblock.load(Ordering::SeqCst),tun_ready);
        // After a hosted-core restart the service keeps the old blocks until this
        // session sends rules computed from the configuration actually in effect.
        if tun_ready && link.syncer.errors().is_empty() && link.svc.as_ref().is_some_and(|s| s.needs_guard_sync) {
            link.syncer.attempted = None;
        }
        if retry_done.is_some() {
            if link.connected() {
                link.syncer.manual_retry = true;
            } else {
                link.syncer.attempted = Some(desired.clone());
                link.syncer.errors = vec!["无法连接分流服务，请手动重试".into()];
            }
        }
        if link.connected() && (link.syncer.manual_retry || link.syncer.attempted.as_ref() != Some(&desired)) {
            link.svc = None;
            let pending = link.view_with_context(&desired, &reasons, &model, caps, tun_ready, &tun_bps);
            *mgr.status.lock().unwrap_or_else(|e| e.into_inner()) = pending.clone();
            let _ = app.emit("procroute-status", pending);
        }
        let was_connected = link.connected();
        if !paused {
            link.sync(desired.clone(), poll).await;
        }
        rt.set_core_channel(link.session.as_ref().filter(|_| link.registered).and_then(|s|s.core_channel()));
        if was_connected && !link.connected() {
            reconnect.next = Instant::now() + RECONNECT;
        }
        // Only the active mihomo TUN has application traffic to attribute.
        if !tun_ready {
            tun_rates = Rates::default();
            tun_bps.clear();
            tun_flows.clear();
        } else if poll {
            if let Some(snap) = rt.connections_snapshot().await {
                let flows = tun::conn_to_flows(&model, &snap.connections);
                tun_bps = tun_rates.update(&flows, Instant::now());
                tun_flows = flows;
                let learned = tun::learn_from_connections(&model, &snap.connections);
                merge_learned(&rt, &learned).await;
            } else {
                tun_rates = Rates::default();
                tun_bps.clear();
                tun_flows.clear();
            }
        }

        let view = link.view_with_context(&desired, &reasons, &model, caps, tun_ready, &tun_bps);
        let effective = link.svc.as_ref().is_some_and(|svc| {
            desired.rules.iter().all(|spec| {
                let action = match spec.action {
                    routa_procsvc_proto::Action::Tun => "Tun",
                    routa_procsvc_proto::Action::Block => "Block",
                    _ => return false,
                };
                svc.rules.iter().any(|r| r.id == spec.id && r.action.as_deref() == Some(action))
            })
        });
        *mgr.confirmed.lock().unwrap_or_else(|e| e.into_inner()) =
            (link.connected() && effective && link.syncer.errors().is_empty() && link.syncer.last_sent.as_ref() == Some(&desired))
                .then_some(desired.clone());
        let changed = {
            let mut cur = mgr.status.lock().unwrap_or_else(|e| e.into_inner());
            let changed = *cur != view;
            *cur = view.clone();
            changed
        };
        if changed {
            if let Err(e) = app.emit("procroute-status", view) {
                eprintln!("emit procroute-status failed: {e}");
            }
        }
        if let Some(done) = retry_done {
            let result = if !link.connected() {
                Err("无法连接分流服务，请手动重试".into())
            } else if link.syncer.errors.is_empty() {
                Ok(())
            } else {
                Err(link.syncer.errors.join("；"))
            };
            let _ = done.send(result);
        }
        let active_flows = &tun_flows;
        if emitted_flows.as_ref() != Some(active_flows) {
            if let Err(e) = app.emit("procroute-flows", active_flows) {
                eprintln!("emit procroute-flows failed: {e}");
            }
            emitted_flows = Some(active_flows.clone());
        }
    }
}

#[cfg(test)]
mod tests {
    use std::sync::{Arc, Mutex};

    use async_trait::async_trait;
    use routa_procsvc_proto::{Action, FaultPolicy, ProcessKind, RuleSpec, PROTO_VERSION};

    use super::*;
    use crate::procroute::platform::noop::NoopBackend;

    #[derive(Debug, Clone, PartialEq)]
    enum Op {
        Attach(u32),
        Apply(DesiredState, bool),
        GetStatus,
        Goodbye,
        Cleanup,
    }

    struct FakeSession {
        ops: Arc<Mutex<Vec<Op>>>,
        apply_replies: Vec<Result<BackendApplyResult, String>>,
        status_replies: Vec<Result<SvcStatus, String>>,
        attach_error: Option<String>,
        goodbye_reply: Result<bool, String>,
    }

    impl FakeSession {
        fn new(apply_replies: Vec<Result<BackendApplyResult, String>>) -> (Self, Arc<Mutex<Vec<Op>>>) {
            let ops = Arc::new(Mutex::new(Vec::new()));
            (
                Self {
                    ops: ops.clone(),
                    apply_replies,
                    status_replies: vec![],
                    attach_error: None,
                    goodbye_reply: Ok(true),
                },
                ops,
            )
        }
    }

    #[async_trait]
    impl BackendSession for FakeSession {
        async fn attach(&mut self, routa_pid: u32) -> Result<(), String> {
            self.ops.lock().unwrap().push(Op::Attach(routa_pid));
            match &self.attach_error {
                Some(e) => Err(e.clone()),
                None => Ok(()),
            }
        }

        async fn apply(&mut self, state: DesiredState, retry: bool) -> Result<BackendApplyResult, String> {
            self.ops.lock().unwrap().push(Op::Apply(state, retry));
            if self.apply_replies.is_empty() {
                return Err("no more replies".into());
            }
            self.apply_replies.remove(0)
        }

        async fn get_status(&mut self) -> Result<SvcStatus, String> {
            self.ops.lock().unwrap().push(Op::GetStatus);
            if self.status_replies.is_empty() {
                return Ok(SvcStatus {
                    needs_guard_sync: false,
                    core: Default::default(),
                    tun_luid: None,
                    version: PROTO_VERSION,
                    owner_sid: "test".into(),
                    last_interruption: None,
                    truncated_flows: false,
                    conflicts: vec![],
                    rules: vec![],
                    learned: vec![],
                });
            }
            self.status_replies.remove(0)
        }

        async fn goodbye(&mut self) -> Result<bool, String> {
            self.ops.lock().unwrap().push(Op::Goodbye);
            self.goodbye_reply.clone()
        }

        async fn cleanup_filters(&mut self) -> Result<Result<(), String>, String> {
            self.ops.lock().unwrap().push(Op::Cleanup);
            Ok(Ok(()))
        }
    }

    fn state(exe: &str) -> DesiredState {
        DesiredState {
            rules: vec![RuleSpec {
                id: "r1".into(),
                exe_path: exe.into(),
                kind: ProcessKind::Path,
                guard_paths: vec![],
                action: Action::Block,
                on_fault: FaultPolicy::Block,
                reset_on_change: false,
            }],
            routa_pid: 1,
        }
    }

    fn applies(ops: &Mutex<Vec<Op>>) -> usize {
        ops.lock().unwrap().iter().filter(|r| matches!(r, Op::Apply(_, false))).count()
    }

    /// 同步任务没启动（启动阶段就退出、或点了安装时客户端还没起来）：明确报告，交给调用方补救。
    #[tokio::test]
    async fn goodbye_without_sync_task_reports_not_spawned() {
        let mgr = ProcRouteManager::new(Arc::new(NoopBackend));
        assert_eq!(mgr.goodbye().await, GoodbyeOutcome::NotSpawned);
    }

    #[tokio::test]
    async fn multiple_managers_have_isolated_state() {
        let a = ProcRouteManager::new(Arc::new(NoopBackend));
        let b = ProcRouteManager::new(Arc::new(NoopBackend));

        a.set_exit_unblock(true);
        assert!(a.exit_unblock.load(Ordering::SeqCst));
        assert!(!b.exit_unblock.load(Ordering::SeqCst));

        let _op = a.service_operation().unwrap();
        assert!(a.service_operation().is_err());
        assert!(b.service_operation().is_ok());

        assert_eq!(a.goodbye().await, GoodbyeOutcome::NotSpawned);
        assert!(a.exiting.load(Ordering::SeqCst));
        assert!(!b.exiting.load(Ordering::SeqCst));
    }

    #[tokio::test]
    async fn goodbye_counts_only_on_a_registered_session() {
        let mut link = Link::default();
        assert!(!link.goodbye().await);
        let (session, ops) = FakeSession::new(vec![]);
        link.attach(Ok(Box::new(session)));
        // 握手过、未登记：服务不会把这个 Goodbye 算作在场 Routa 的道别。
        assert!(!link.goodbye().await);
        assert!(matches!(ops.lock().unwrap().last(), Some(Op::Goodbye)));

        let mut link = Link::default();
        let (session, _) = FakeSession::new(vec![Ok(BackendApplyResult::Partial { errors: vec![] })]);
        link.attach(Ok(Box::new(session)));
        link.sync(state(r"C:\a.exe"), false).await;
        assert!(link.registered);
        assert!(link.goodbye().await);
    }

    #[tokio::test]
    async fn maintenance_waits_for_pipe_release_and_serializes_operations() {
        struct DropSession(FakeSession, Arc<AtomicBool>);
        #[async_trait]
        impl BackendSession for DropSession {
            async fn attach(&mut self, pid: u32) -> Result<(), String> { self.0.attach(pid).await }
            async fn apply(&mut self, s: DesiredState, r: bool) -> Result<BackendApplyResult, String> { self.0.apply(s, r).await }
            async fn get_status(&mut self) -> Result<SvcStatus, String> { self.0.get_status().await }
            async fn goodbye(&mut self) -> Result<bool, String> { self.0.goodbye().await }
            async fn cleanup_filters(&mut self) -> Result<Result<(), String>, String> { self.0.cleanup_filters().await }
        }
        impl Drop for DropSession {
            fn drop(&mut self) { self.1.store(true, Ordering::SeqCst); }
        }
        let operations = ServiceOperations::default();
        let notify = Notify::new();
        let confirmed = Mutex::new(Some(state(r"C:\a.exe")));
        let mut operation = operations.begin(&notify, None).unwrap();
        assert!(operations.begin(&notify, None).is_err(), "install/uninstall/cleanup cannot overlap");
        let (tx, mut rx) = mpsc::channel(8);
        let (session, _) = FakeSession::new(vec![]);
        let mut link = Link::default();
        let dropped = Arc::new(AtomicBool::new(false));
        link.attach(Ok(Box::new(DropSession(session, dropped.clone()))));
        {
            let pause = operation.pause_with(Some(&tx));
            tokio::pin!(pause);
            tokio::select! {
                result = &mut pause => panic!("pause must await worker acknowledgement: {result:?}"),
                cmd = rx.recv() => {
                    assert!(operations.paused.load(Ordering::SeqCst));
                    let Command::Pause(done) = cmd.unwrap() else { panic!("expected Pause") };
                    link.pause_for_maintenance(&confirmed, done);
                }
            }
            pause.await.unwrap();
            assert!(!link.connected());
            assert!(confirmed.lock().unwrap().is_none());
            assert!(dropped.load(Ordering::SeqCst), "acknowledgement guarantees the pipe was dropped");
        }
        drop(operation);
        assert!(!operations.paused.load(Ordering::SeqCst));
        assert!(operations.begin(&notify, None).is_ok());
    }

    #[tokio::test(start_paused = true)]
    async fn maintenance_timeout_and_cancellation_leave_operation_retryable() {
        let operations = ServiceOperations::default();
        let notify = Notify::new();
        let (tx, mut rx) = mpsc::channel(8);
        {
            let mut operation = operations.begin(&notify, None).unwrap();
            assert!(operation.pause_with(Some(&tx)).await.unwrap_err().contains("超时"));
            assert!(operations.paused.load(Ordering::SeqCst));
        }
        assert!(!operations.paused.load(Ordering::SeqCst));
        // 丢弃未被处理的暂停消息（模拟原命令已取消/等待方已离开）。
        drop(rx.recv().await);
        {
            let mut operation = operations.begin(&notify, None).unwrap();
            let pause = operation.pause_with(Some(&tx));
            tokio::pin!(pause);
            tokio::select! {
                _ = &mut pause => panic!("worker has not acknowledged"),
                _ = rx.recv() => {}
            }
        }
        assert!(!operations.paused.load(Ordering::SeqCst));
        assert!(operations.begin(&notify, None).is_ok());
    }

    #[tokio::test(start_paused = true)]
    async fn maintenance_blocks_reconnect_and_auto_start_then_resets_start_attempt() {
        use std::cell::Cell;
        let mut link = Link::default();
        let mut schedule = ReconnectSchedule::default();
        let connections = Cell::new(0);
        let starts = Cell::new(0);
        let connect = || {
            connections.set(connections.get() + 1);
            async { Err(ComponentState::Stopped) }
        };
        let start = || {
            starts.set(starts.get() + 1);
            Ok(())
        };
        link.reconnect_if_due(&mut schedule, false, connect, start).await;
        assert_eq!(starts.get(), 1);
        for _ in 0..10 {
            tokio::time::advance(RECONNECT).await;
            link.reconnect_if_due(&mut schedule, true, connect, start).await;
        }
        assert_eq!((connections.get(), starts.get()), (1, 1));
        // 成功、取消或失败都走同一个恢复路径：立即重试连接，并允许再次启动服务。
        link.reconnect_if_due(&mut schedule, false, connect, start).await;
        assert_eq!((connections.get(), starts.get()), (2, 2));
    }

    #[tokio::test]
    async fn identical_state_is_not_resent() {
        let (mut session, ops) = FakeSession::new(vec![Ok(BackendApplyResult::Ok)]);
        let mut s = Syncer::default();
        assert_eq!(s.push(&mut session, state(r"C:\a.exe")).await, Ok(true));
        assert_eq!(s.push(&mut session, state(r"C:\a.exe")).await, Ok(false));
        assert_eq!(applies(&ops), 1);
    }

    #[tokio::test(start_paused = true)]
    async fn failures_wait_for_manual_retry_and_changed_settings_are_sent() {
        let (mut session, ops) = FakeSession::new(vec![
            Ok(BackendApplyResult::Partial { errors: vec!["代理失败".into()] }),
            Ok(BackendApplyResult::Rejected("拒绝".into())),
            Ok(BackendApplyResult::Ok),
        ]);
        let mut s = Syncer::default();
        let a = state(r"C:\a.exe");
        let b = state(r"C:\b.exe");
        assert_eq!(s.push(&mut session, a.clone()).await, Ok(true));
        tokio::time::advance(Duration::from_secs(60)).await;
        assert_eq!(s.push(&mut session, a).await, Ok(false));
        assert_eq!(s.errors(), ["代理失败"]);
        assert_eq!(s.push(&mut session, b.clone()).await, Ok(true));
        assert_eq!(s.push(&mut session, b.clone()).await, Ok(false));
        s.manual_retry = true;
        assert_eq!(s.push(&mut session, b.clone()).await, Ok(true));
        assert!(s.errors().is_empty());
        assert_eq!(s.last_sent, Some(b.clone()));
        assert_eq!(ops.lock().unwrap().last(), Some(&Op::Apply(b, true)));
    }

    #[tokio::test]
    async fn reconnect_resends_full_state() {
        let mut link = Link::default();
        let (session, ops) = FakeSession::new(vec![Ok(BackendApplyResult::Ok)]);
        link.attach(Ok(Box::new(session)));
        assert_eq!(link.component, ComponentState::Running);
        link.sync(state(r"C:\a.exe"), false).await;
        link.sync(state(r"C:\a.exe"), false).await;
        assert_eq!(applies(&ops), 1);

        let (session, ops) = FakeSession::new(vec![Ok(BackendApplyResult::Ok)]);
        link.attach(Ok(Box::new(session)));
        link.sync(state(r"C:\a.exe"), false).await;
        assert_eq!(applies(&ops), 1);
    }

    #[tokio::test]
    async fn rejected_registration_disconnects_without_applying_or_clearing_errors() {
        let mut link = Link::default();
        link.syncer.errors = vec!["原来的应用错误".into()];
        let (mut session, ops) = FakeSession::new(vec![]);
        session.attach_error = Some("进程已退出".into());
        link.attach(Ok(Box::new(session)));
        link.sync(state(r"C:\a.exe"), true).await;
        assert!(!link.connected());
        assert_eq!(applies(&ops), 0);
        assert_eq!(link.syncer.errors(), ["原来的应用错误"]);
    }

    #[tokio::test]
    async fn failed_state_is_not_retried_after_reconnect() {
        for reply in [
            Ok(BackendApplyResult::Rejected("拒绝".into())),
            Ok(BackendApplyResult::Partial { errors: vec!["部分失败".into()] }),
            Err("timeout".into()),
        ] {
            let mut link = Link::default();
            let (session, _) = FakeSession::new(vec![reply]);
            link.attach(Ok(Box::new(session)));
            link.sync(state(r"C:\a.exe"), false).await;
            let (session, ops) = FakeSession::new(vec![]);
            link.attach(Ok(Box::new(session)));
            link.sync(state(r"C:\a.exe"), false).await;
            assert_eq!(applies(&ops), 0);
            assert!(matches!(ops.lock().unwrap().as_slice(), [Op::Attach(1)]));
            link.goodbye().await;
            assert!(matches!(ops.lock().unwrap().last(), Some(Op::Goodbye)));
            assert!(!link.syncer.errors().is_empty());
        }
    }

    #[tokio::test]
    async fn stopped_link_sends_nothing_but_goodbye() {
        let mut link = Link::default();
        let (session, ops) = FakeSession::new(vec![]);
        link.attach(Ok(Box::new(session)));
        link.stop();
        link.sync(state(r"C: .exe"), true).await;
        link.goodbye().await;
        assert_eq!(*ops.lock().unwrap(), vec![Op::Goodbye]);
    }

    #[tokio::test]
    async fn transport_error_disconnects() {
        let mut link = Link::default();
        let (session, _) = FakeSession::new(vec![]);
        link.attach(Ok(Box::new(session)));
        link.sync(state(r"C:\a.exe"), false).await;
        assert!(!link.connected());
        assert!(matches!(link.component, ComponentState::Error { .. }));
    }

    fn flow(pid: u32, rule: Option<&str>, host: &str, sent: u64, received: u64) -> Flow {
        Flow {
            pid,
            rule_id: rule.map(str::to_string),
            exe_path: None,
            host: host.into(),
            port: 443,
            udp: false,
            age_ms: None,
            sent,
            received,
        }
    }

    #[test]
    fn rates_from_consecutive_flow_samples() {
        let t0 = Instant::now();
        let mut r = Rates::default();
        // 第一次样本只作基准。
        let first = r.update(&[flow(1, Some("r1"), "a", 1000, 2000), flow(9, None, "x", 50, 50)], t0);
        assert!(first.is_empty());
        let rates = r.update(
            &[
                flow(1, Some("r1"), "a", 3000, 2000), // +2000 / +0
                flow(1, Some("r1"), "b", 400, 600),   // 新连接，按 0 起算
                flow(2, Some("r2"), "c", 100, 0),
                flow(9, None, "x", 500, 500), // 不属于任何规则
            ],
            t0 + Duration::from_secs(2),
        );
        assert_eq!(rates.len(), 2);
        assert_eq!(rates["r1"], (1200, 300));
        assert_eq!(rates["r2"], (50, 0));
        // 计数变小（同键的一条连接关闭）不会算成负数。
        let rates = r.update(&[flow(1, Some("r1"), "a", 10, 10)], t0 + Duration::from_secs(3));
        assert_eq!(rates["r1"], (0, 0));
    }

    #[test]
    fn view_never_treats_desired_or_stale_state_as_confirmed() {
        let mut link = Link::default();
        let desired = state(r"C:\a.exe");
        let key = ProcessRuleId("r1".into());
        assert_eq!(link.view(&desired, &HashMap::new()).actions[&key].action, "Unknown");
        let (session, _) = FakeSession::new(vec![]);
        link.attach(Ok(Box::new(session)));
        assert_eq!(link.view(&desired, &HashMap::new()).actions[&key].action, "Pending");
        link.syncer.attempted = Some(desired.clone());
        link.syncer.errors = vec!["被拒绝".into()];
        assert_eq!(link.view(&desired, &HashMap::new()).actions[&key].action, "Failed");
        link.syncer.last_sent = Some(desired.clone());
        link.svc = Some(SvcStatus {
            needs_guard_sync: false,
            core: Default::default(),
            tun_luid: None,
            version: PROTO_VERSION,
            owner_sid: "test".into(),
            last_interruption: None,
            truncated_flows: false,
            conflicts: vec![],
            rules: vec![routa_procsvc_proto::RuleStatus {
                id: "r1".into(),
                action: Some("Block".into()),
                reason: Some(routa_procsvc_proto::RuleStatusReason::TunNotReadyBlocked),
            }],
            learned: vec![],
        });
        assert_eq!(link.view(&desired, &HashMap::new()).actions[&key].action, "Block");
        assert_eq!(link.view(&state(r"C:\b.exe"), &HashMap::new()).actions[&key].action, "Pending");
        link.disconnect(component_error("断开"));
        assert_eq!(link.view(&desired, &HashMap::new()).actions[&key].action, "Unknown");
    }

    #[tokio::test(start_paused = true)]
    async fn polling_failed_apply_only_reads_status_until_user_retries() {
        let desired = state(r"C:\a.exe");
        let (session, ops) = FakeSession::new(vec![
            Ok(BackendApplyResult::Partial { errors: vec!["部分失败".into()] }),
            Ok(BackendApplyResult::Ok),
        ]);
        let mut link = Link::default();
        link.attach(Ok(Box::new(session)));
        link.sync(desired.clone(), false).await;
        for _ in 0..2 {
            tokio::time::advance(Duration::from_secs(60)).await;
            link.sync(desired.clone(), true).await;
        }
        assert_eq!(applies(&ops), 1);
        link.syncer.manual_retry = true;
        link.sync(desired, false).await;
        assert!(link.syncer.errors().is_empty());
        assert_eq!(ops.lock().unwrap().iter().filter(|r| matches!(r, Op::Apply(_, true))).count(), 1);
    }

    #[test]
    fn view_reports_actions_rates_and_service_status() {
        let mut link = Link::default();
        let (session, _) = FakeSession::new(vec![]);
        link.attach(Ok(Box::new(session)));
        link.syncer.last_sent = Some(state(r"C:\a.exe"));
        link.syncer.attempted = link.syncer.last_sent.clone();
        link.bps.insert("r1".into(), (10, 20));
        link.svc = Some(SvcStatus {
            needs_guard_sync: false,
            core: Default::default(),
            tun_luid: None,
            version: PROTO_VERSION,
            owner_sid: "S-1-5-21-1".into(),
            last_interruption: Some(routa_procsvc_proto::Interruption { at_unix: 5, reason: routa_procsvc_proto::InterruptionReason::RoutaCrashed }),
            truncated_flows: true,
            conflicts: vec!["冲突".into()],
            rules: vec![routa_procsvc_proto::RuleStatus {
                id: "r1".into(),
                action: Some("Block".into()),
                reason: None,
            }],
            learned: vec![],
        });
        let why = HashMap::from([(ProcessRuleId("r1".into()), Some("内核崩溃".into()))]);
        let v = link.view(&state(r"C:\a.exe"), &why);
        assert_eq!(
            v.actions[&ProcessRuleId("r1".into())],
            RuleView { action: "Block".into(), reason: Some("内核崩溃".into()), up_bps: 10, down_bps: 20 }
        );
        assert_eq!(v.last_interruption, Some(InterruptionView { at_unix: 5, reason: routa_procsvc_proto::InterruptionReason::RoutaCrashed }));
        assert_eq!(v.conflicts, vec!["冲突".to_string()]);
    }

    #[test]
    fn view_merges_processes_of_one_rule() {
        let mut desired = state("a.exe");
        desired.rules[0].id = "r1|a.exe".into();
        let mut b = desired.rules[0].clone();
        (b.id, b.exe_path) = ("r1|b.exe".into(), "b.exe".into());
        desired.rules.push(b);
        let mut link = Link::default();
        let (session, _) = FakeSession::new(vec![]);
        link.attach(Ok(Box::new(session)));
        link.syncer.last_sent = Some(desired.clone());
        link.syncer.attempted = Some(desired.clone());
        link.bps.insert("r1".into(), (1, 2));
        let status = |id: &str, action: &str, reason: Option<routa_procsvc_proto::RuleStatusReason>| routa_procsvc_proto::RuleStatus {
            id: id.into(),
            action: Some(action.into()),
            reason,
        };
        link.svc = Some(SvcStatus {
            needs_guard_sync: false,
            core: Default::default(),
            tun_luid: None,
            version: PROTO_VERSION,
            owner_sid: "test".into(),
            last_interruption: None,
            truncated_flows: false,
            conflicts: vec![],
            rules: vec![
                status("r1|a.exe", "Proxy", None),
                status("r1|b.exe", "Block", Some(routa_procsvc_proto::RuleStatusReason::TunNotReadyBlocked)),
            ],
            learned: vec![],
        });
        let v = link.view(&desired, &HashMap::new());
        assert_eq!(v.actions.len(), 1);
        assert_eq!(
            v.actions[&ProcessRuleId("r1".into())],
            RuleView {
                action: "Block".into(),
                reason: Some(routa_procsvc_proto::RuleStatusReason::TunNotReadyBlocked.message_zh().into()),
                up_bps: 1,
                down_bps: 2,
            }
        );
    }

    #[test]
    fn exit_unblock_empties_desired_rules_without_mutating_model() {
        let mut model = crate::model::Model::default();
        model.process_routing.rules.push(crate::model::ProcessRule {
            name: "游戏".into(),
            processes: vec![crate::model::ProcessEntry::name("game.exe")],
            on_fault: routa_procsvc_proto::FaultPolicy::Block,
            user_enabled: true,
            ..Default::default()
        });
        let st = crate::runtime::RuntimeStatus {
            core: crate::core::process::CoreState::Stopped,
            core_version: None,
            tun_mode: crate::config_gen::TunMode::Off,
            tun_app_count: 0,
            tun_route_warning: None,
            last_apply: None,
            health: crate::model::health::Health { exits: HashMap::new(), listeners: HashMap::new() },
            delays: crate::stats::delay::DelayBook::default(),
            traffic: None,
            interfaces: vec![],
            failed_listeners: vec![],
            effective_listeners: vec![],
            startup_error: None,
            save_error: None,
            tailscale: HashMap::new(),
            tailscale_exit_errors: HashMap::new(),
            tailscale_exit_retrying: HashMap::new(),
            core_stop_reason: None,
            core_recovering: false,
            monitor: Default::default(),
        };
        assert_eq!(hosted_state(&BTreeMap::new(), &model, &st, 42, false, false).0.rules.len(), 1);
        assert!(hosted_state(&BTreeMap::new(), &model, &st, 42, true, false).0.rules.is_empty());
        assert!(model.process_routing.rules[0].user_enabled);

        let mut st = st;
        st.core = crate::core::process::CoreState::Running;
        let applied = tun::tun_rules(&model, |_, alias| (alias.into(), 1)).planned;
        let desired = |model: &Model, ready| hosted_state(&applied, model, &st, 42, false, ready).0;
        assert_eq!(desired(&model, true).rules[0].action, routa_procsvc_proto::Action::Tun);
        assert_eq!(desired(&model, false).rules[0].action, routa_procsvc_proto::Action::Block);
        model.process_routing.rules[0].interface = Some(crate::model::InterfaceGuid("different".into()));
        assert_eq!(desired(&model, true).rules[0].action, routa_procsvc_proto::Action::Block);
        model.process_routing.rules[0].on_fault = routa_procsvc_proto::FaultPolicy::Direct;
        assert!(desired(&model, true).rules.is_empty());
    }
}

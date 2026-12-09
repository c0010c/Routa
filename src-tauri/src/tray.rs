//! System tray: status / open window / capture mode / default exit switcher / exit,
//! plus an icon whose color follows the active global capture mode (TUN / system proxy / off).

use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use tauri::image::Image;
use tauri::menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem, Submenu};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager};

use crate::core::apply::ApplyOutcome;
use crate::core::process::CoreState;
use crate::desktop::{CaptureMode, Desktop, DesktopState};
use crate::i18n::{self, Localized, ResolvedLanguage};
use crate::model::health::{ExitStatus, ListenerStatus};
use crate::model::resolve::{self, Resolved};
use crate::model::{ExitId, ExitKind, FaultPolicy, GroupStrategy, Listener, ListenerId, Model, NodeRef, ProcessRule};
use crate::procroute::{ComponentState, ProcRouteManager, ProcRouteStatus};
use crate::runtime::{Runtime, RuntimeStatus};
use crate::stats::delay::DelayResult;

const TRAY_ID: &str = "main";
/// Maximum number of candidate nodes shown in the tray submenu.
const MAX_TRAY_NODES: usize = 30;
/// Upper bound on waiting for the service to confirm the disable before exiting.
const DISABLE_CONFIRM_WAIT: Duration = Duration::from_secs(3);
/// Re-checks procroute & desktop capture state, which raise no runtime event.
const POLL: Duration = Duration::from_secs(2);

// 32 px: Windows scales the tray image down at 100% / 150% DPI and shows it
// as is at 200%; macOS uses it at 16 pt @2x. Sources: designs/routa-icon-final/png/tray-*-32.png.
const ICON_OFF: &[u8] = include_bytes!("../icons/tray/tray-off.png");
const ICON_SYSTEM: &[u8] = include_bytes!("../icons/tray/tray-system.png");
const ICON_TUN: &[u8] = include_bytes!("../icons/tray/tray-tun.png");

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TrayIconState {
    /// Capture is off, or not yet effective (starting / stopped / failed).
    Off,
    /// Global system proxy capture is active.
    System,
    /// Global TUN capture is active.
    Tun,
}

/// Maps the desktop capture state to the tray icon color:
/// - `Tun` (green): global TUN capture is active.
/// - `System` (brand blue): system proxy capture is active.
/// - `Off` (grey-blue): capture is off or not effective (per-app auto-TUN is ignored).
pub fn tray_icon_state(desktop: Option<&DesktopState>) -> TrayIconState {
    match desktop.and_then(|d| d.connection) {
        Some(CaptureMode::Tun) => TrayIconState::Tun,
        Some(CaptureMode::System) => TrayIconState::System,
        None => TrayIconState::Off,
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TrayState {
    /// Before the first start finishes.
    Idle,
    Connected,
    /// The core runs but something configured is not in effect.
    Warning,
    Disconnected,
}

/// Three-state mapping (plus `Idle` for the initial start):
/// - Disconnected: the core is stopped, crashed or recovering from a crash, or
///   mihomo holds no config (last apply closed everything / stopped the core).
/// - Warning: the core runs, but the last apply was rejected (previous config
///   kept), a listener port is taken, an exit is broken (missing node, NIC
///   unavailable), an active listener is not in mihomo's config, a Tailscale
///   exit node failed, or process routing reports apply errors / failed rules.
/// - Connected: the core runs and none of the above.
pub fn tray_state(s: &RuntimeStatus, pr: &ProcRouteStatus) -> TrayState {
    match s.core {
        CoreState::Running => {}
        CoreState::Starting if !s.core_recovering => return TrayState::Idle,
        _ => return TrayState::Disconnected,
    }
    match &s.last_apply {
        Some(ApplyOutcome::FailedClosed { .. } | ApplyOutcome::FailedCoreStopped { .. } | ApplyOutcome::NotRunning { .. }) => {
            return TrayState::Disconnected
        }
        Some(ApplyOutcome::FailedKeptPrevious { .. }) => return TrayState::Warning,
        _ => {}
    }
    let exit_broken = s.health.exits.values().any(|h| h.status != ExitStatus::Ok);
    let listener_broken = s.health.listeners.iter().any(|(id, st)| match st {
        ListenerStatus::Active => !s.effective_listeners.contains(id),
        ListenerStatus::DisabledByUser => false,
        ListenerStatus::NoExit | ListenerStatus::ExitBroken { .. } => true,
    });
    let procroute_broken = !pr.apply_errors.is_empty() || pr.actions.values().any(|r| r.action == "Failed");
    if exit_broken
        || listener_broken
        || procroute_broken
        || !s.failed_listeners.is_empty()
        || !s.tailscale_exit_errors.is_empty()
    {
        TrayState::Warning
    } else {
        TrayState::Connected
    }
}

fn icon_for(state: TrayIconState) -> tauri::Result<Image<'static>> {
    Image::from_bytes(match state {
        TrayIconState::Off => ICON_OFF,
        TrayIconState::System => ICON_SYSTEM,
        TrayIconState::Tun => ICON_TUN,
    })
}

/// Icon currently shown, so unchanged polls do not touch the tray.
static SHOWN: Mutex<Option<TrayIconState>> = Mutex::new(None);

/// Recomputes the tray icon and menu from the runtime / procroute / desktop state; no-op when nothing changed or the tray is not built yet.
pub fn refresh(app: &AppHandle) {
    refresh_menu(app);
    refresh_icon(app);
}

fn current_icon_state(app: &AppHandle) -> TrayIconState {
    let desktop = app
        .try_state::<Arc<Runtime>>()
        .zip(app.try_state::<Arc<Desktop>>())
        .map(|(rt, dt)| dt.state(&rt));
    tray_icon_state(desktop.as_ref())
}

fn refresh_icon(app: &AppHandle) {
    let Some(tray) = app.tray_by_id(TRAY_ID) else { return };
    let state = current_icon_state(app);
    let mut shown = SHOWN.lock().unwrap_or_else(|e| e.into_inner());
    if *shown == Some(state) {
        return;
    }
    match icon_for(state).and_then(|icon| tray.set_icon(Some(icon))) {
        Ok(()) => *shown = Some(state),
        Err(e) => eprintln!("set tray icon failed: {e}"),
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct TrayNodeItem {
    pub node: NodeRef,
    pub label: String,
    pub proxy_name: String,
    pub selected: bool,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ExitSwitchTarget {
    /// Update an `ExitKind::Node` exit directly (or via `Desktop::select_node`).
    NodeExit(ExitId),
    /// Select a member of a `GroupStrategy::Select` exit.
    SelectGroup(ExitId),
    /// Default listener exists without an exit yet: create/update via `Desktop::select_node`.
    DesktopDefault,
}

/// Complete snapshot of the native tray menu, compared for equality so unchanged
/// refreshes do not rebuild the OS menu.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct TrayMenuView {
    pub lang: ResolvedLanguage,
    pub status_label: String,
    pub capture_mode: Option<CaptureMode>,
    pub default_port: Option<u16>,
    pub can_system: bool,
    pub can_tun: bool,
    pub switch_target: Option<ExitSwitchTarget>,
    pub nodes: Vec<TrayNodeItem>,
    pub testable_proxies: Vec<String>,
    pub can_test_delay: bool,
}

const UNKNOWN_NODE: Localized = Localized {
    zh_cn: "未知节点",
    zh_tw: "未知節點",
    en_us: "Unknown node",
    ru_ru: "Неизвестный узел",
    fa_ir: "گره ناشناس",
    tt_ru: "Билгесез төен",
    id_id: "Node tidak dikenal",
    ar: "عقدة غير معروفة",
    ko_kr: "알 수 없는 노드",
    tr_tr: "Bilinmeyen düğüm",
    de_de: "Unbekannter Knoten",
    es_es: "Nodo desconocido",
    ja_jp: "不明なノード",
    pt_br: "Nó desconhecido",
};

const TIMEOUT_LABEL: Localized = Localized {
    zh_cn: "超时",
    zh_tw: "逾時",
    en_us: "Timeout",
    ru_ru: "Тайм-аут",
    fa_ir: "اتمام زمان",
    tt_ru: "Вакыт чыкты",
    id_id: "Waktu habis",
    ar: "انتهت المهلة",
    ko_kr: "시간 초과",
    tr_tr: "Zaman aşımı",
    de_de: "Zeitüberschreitung",
    es_es: "Tiempo agotado",
    ja_jp: "タイムアウト",
    pt_br: "Tempo esgotado",
};

const STARTING_STATUS: Localized = Localized {
    zh_cn: "启动中 · 准备本地代理",
    zh_tw: "啟動中 · 準備本機代理",
    en_us: "Starting · Preparing proxy",
    ru_ru: "Запуск · Подготовка прокси",
    fa_ir: "در حال راه‌اندازی · آماده‌سازی پروکسی",
    tt_ru: "Эшләтеп җибәрү · Прокси әзерләнә",
    id_id: "Memulai · Menyiapkan proksi",
    ar: "جارٍ البدء · تجهيز الوكيل",
    ko_kr: "시작 중 · 프록시 준비 중",
    tr_tr: "Başlatılıyor · Vekil hazırlanıyor",
    de_de: "Wird gestartet · Proxy wird vorbereitet",
    es_es: "Iniciando · Preparando proxy",
    ja_jp: "起動中 · プロキシ準備中",
    pt_br: "Iniciando · Preparando proxy",
};

fn node_display_name(model: &Model, r: &NodeRef, lang: ResolvedLanguage) -> String {
    match r {
        NodeRef::Subscription { name, .. } => name.clone(),
        NodeRef::Manual { manual_id } => model
            .manual_nodes
            .iter()
            .find(|n| &n.id == manual_id)
            .map(|n| n.name.clone())
            .unwrap_or_else(|| i18n::t_in(lang, UNKNOWN_NODE).into()),
    }
}

fn proxy_name_of(model: &Model, r: &NodeRef) -> Option<String> {
    match resolve::resolve(model, r)? {
        Resolved::Copyable { base_name, .. } => Some(base_name),
        Resolved::Tailscale { node, .. } => Some(resolve::manual_proxy_name(node)),
    }
}

fn all_model_nodes(model: &Model) -> Vec<NodeRef> {
    let mut out = Vec::new();
    for s in &model.subscriptions {
        for n in &s.nodes {
            out.push(NodeRef::Subscription {
                subscription_id: s.id.clone(),
                name: n.name.clone(),
            });
        }
    }
    for n in &model.manual_nodes {
        out.push(NodeRef::Manual { manual_id: n.id.clone() });
    }
    out
}

fn cap_nodes(mut candidates: Vec<NodeRef>, selected: Option<&NodeRef>, max: usize) -> Vec<NodeRef> {
    if candidates.len() <= max {
        return candidates;
    }
    let selected_pos = selected.and_then(|sel| candidates.iter().position(|n| n == sel));
    if let Some(pos) = selected_pos {
        if pos >= max {
            let chosen = candidates.remove(pos);
            candidates.truncate(max.saturating_sub(1));
            candidates.insert(0, chosen);
            return candidates;
        }
    }
    candidates.truncate(max);
    candidates
}

fn format_delay_suffix(delay: Option<&DelayResult>, lang: ResolvedLanguage) -> String {
    match delay {
        Some(DelayResult { ms: Some(ms), .. }) => format!("  ({ms}ms)"),
        Some(DelayResult { ms: None, error: Some(_), .. }) => {
            format!("  ({})", i18n::t_in(lang, TIMEOUT_LABEL))
        }
        _ => String::new(),
    }
}

fn resolve_default_listener<'a>(model: &'a Model, desktop: Option<&DesktopState>) -> Option<&'a Listener> {
    let preferred: Option<&ListenerId> = desktop.and_then(|d| d.preferences.listener_id.as_ref());
    if let Some(id) = preferred {
        if let Some(found) = model.listeners.iter().find(|l| &l.id == id) {
            return Some(found);
        }
    }
    model.listeners.first()
}

pub fn build_menu_view(
    model: &Model,
    status: &RuntimeStatus,
    pr: &ProcRouteStatus,
    desktop: Option<&DesktopState>,
) -> TrayMenuView {
    let lang = i18n::current_lang();
    let state = tray_state(status, pr);
    let listener = resolve_default_listener(model, desktop);
    let exit = listener
        .and_then(|l| l.exit.as_ref())
        .and_then(|eid| model.exits.iter().find(|e| &e.id == eid));

    let (active_label, selected_ref, switch_target, candidate_refs, extra_testable): (
        String,
        Option<NodeRef>,
        Option<ExitSwitchTarget>,
        Vec<NodeRef>,
        Vec<NodeRef>,
    ) = match exit {
        Some(e) => match &e.kind {
            ExitKind::Node { node } => (
                node_display_name(model, node, lang),
                Some(node.clone()),
                Some(ExitSwitchTarget::NodeExit(e.id.clone())),
                all_model_nodes(model),
                vec![],
            ),
            ExitKind::Group { strategy: GroupStrategy::Select, members, selected } => {
                let expanded = resolve::expand(model, members).nodes;
                let label = selected
                    .as_ref()
                    .map(|r| node_display_name(model, r, lang))
                    .unwrap_or_else(|| {
                        i18n::t_in(
                            lang,
                            Localized {
                                zh_cn: "尚未选择节点",
                                zh_tw: "尚未選擇節點",
                                en_us: "No node selected",
                                ru_ru: "Узел не выбран",
                                fa_ir: "گره‌ای انتخاب نشده",
                                tt_ru: "Төен сайланмаган",
                                id_id: "Belum ada node dipilih",
                                ar: "لم يتم تحديد عقدة",
                                ko_kr: "선택된 노드 없음",
                                tr_tr: "Düğüm seçilmedi",
                                de_de: "Kein Knoten ausgewählt",
                                es_es: "Sin nodo seleccionado",
                                ja_jp: "ノード未選択",
                                pt_br: "Nenhum nó selecionado",
                            },
                        )
                        .into()
                    });
                (
                    label,
                    selected.clone(),
                    Some(ExitSwitchTarget::SelectGroup(e.id.clone())),
                    expanded,
                    vec![],
                )
            }
            ExitKind::Group { strategy, members, .. } => {
                let expanded = resolve::expand(model, members).nodes;
                let label = match strategy {
                    GroupStrategy::LoadBalance => i18n::t_in(
                        lang,
                        Localized {
                            zh_cn: "按连接均衡分配",
                            zh_tw: "依連線均衡分配",
                            en_us: "Load balanced",
                            ru_ru: "Балансировка нагрузки",
                            fa_ir: "توزیع متوازن بار",
                            tt_ru: "Йөкләнеш буенча бүлү",
                            id_id: "Penyeimbangan beban",
                            ar: "موازنة الحمل",
                            ko_kr: "부하 분산",
                            tr_tr: "Yük dengeleme",
                            de_de: "Lastausgleich",
                            es_es: "Balanceo de carga",
                            ja_jp: "負荷分散",
                            pt_br: "Balanceamento de carga",
                        },
                    )
                    .into(),
                    _ => i18n::t_in(
                        lang,
                        Localized {
                            zh_cn: "由内核自动优选",
                            zh_tw: "由核心自動優選",
                            en_us: "Auto-selected",
                            ru_ru: "Автовыбор ядром",
                            fa_ir: "انتخاب خودکار",
                            tt_ru: "Автоматик сайлау",
                            id_id: "Dipilih otomatis",
                            ar: "اختيار تلقائي",
                            ko_kr: "자동 선택",
                            tr_tr: "Otomatik seçim",
                            de_de: "Automatisch gewählt",
                            es_es: "Selección automática",
                            ja_jp: "自動選択",
                            pt_br: "Seleção automática",
                        },
                    )
                    .into(),
                };
                (label, None, None, vec![], expanded)
            }
            ExitKind::Direct => (
                i18n::t_in(
                    lang,
                    Localized {
                        zh_cn: "直连",
                        zh_tw: "直連",
                        en_us: "Direct",
                        ru_ru: "Напрямую",
                        fa_ir: "مستقیم",
                        tt_ru: "Турыдан-туры",
                        id_id: "Langsung",
                        ar: "مباشر",
                        ko_kr: "직접 연결",
                        tr_tr: "Doğrudan",
                        de_de: "Direkt",
                        es_es: "Directo",
                        ja_jp: "直接接続",
                        pt_br: "Direto",
                    },
                )
                .into(),
                None,
                None,
                vec![],
                vec![],
            ),
        },
        None => {
            let can_desktop_default = desktop
                .is_some_and(|d| d.preferences.listener_id.is_some() && d.preferences.exit_id.is_some());
            let (target, candidates) = if can_desktop_default {
                (Some(ExitSwitchTarget::DesktopDefault), all_model_nodes(model))
            } else {
                (None, vec![])
            };
            (
                i18n::t_in(
                    lang,
                    Localized {
                        zh_cn: "未选择出口",
                        zh_tw: "未選擇出口",
                        en_us: "No exit selected",
                        ru_ru: "Выход не выбран",
                        fa_ir: "خروجی انتخاب نشده",
                        tt_ru: "Чыгу ноктасы сайланмаган",
                        id_id: "Keluar belum dipilih",
                        ar: "لم يتم تحديد مخرج",
                        ko_kr: "선택된 출구 없음",
                        tr_tr: "Çıkış seçilmedi",
                        de_de: "Kein Ausgang ausgewählt",
                        es_es: "Sin salida seleccionada",
                        ja_jp: "出口未選択",
                        pt_br: "Nenhuma saída selecionada",
                    },
                )
                .into(),
                None,
                target,
                candidates,
                vec![],
            )
        }
    };

    let active_proxy_key = selected_ref
        .as_ref()
        .and_then(|r| proxy_name_of(model, r))
        .or_else(|| exit.map(|e| e.name.clone()));
    let active_delay = active_proxy_key
        .as_deref()
        .and_then(|k| status.delays.get(k))
        .or_else(|| exit.and_then(|e| status.delays.get(&e.name)));
    let active_delay_inline = match active_delay {
        Some(DelayResult { ms: Some(ms), .. }) => format!(" {ms}ms"),
        _ => String::new(),
    };

    let status_label = match state {
        TrayState::Disconnected => i18n::t_in(
            lang,
            Localized {
                zh_cn: "核心已停 · 已断开",
                zh_tw: "核心已停 · 已中斷",
                en_us: "Core stopped · Disconnected",
                ru_ru: "Ядро остановлено · Отключено",
                fa_ir: "هسته متوقف · قطع شده",
                tt_ru: "Төш туктатылган · Өзелгән",
                id_id: "Core berhenti · Terputus",
                ar: "توقفت النواة · غير متصل",
                ko_kr: "코어 중지됨 · 연결 끊김",
                tr_tr: "Çekirdek durdu · Bağlantı kesildi",
                de_de: "Kern gestoppt · Getrennt",
                es_es: "Núcleo detenido · Desconectado",
                ja_jp: "コア停止 · 未接続",
                pt_br: "Núcleo parado · Desconectado",
            },
        )
        .into(),
        TrayState::Idle => i18n::t_in(lang, STARTING_STATUS).into(),
        TrayState::Warning => format!(
            "{} · {active_label}{active_delay_inline}",
            i18n::t_in(
                lang,
                Localized {
                    zh_cn: "存在告警",
                    zh_tw: "存在警告",
                    en_us: "Warning",
                    ru_ru: "Предупреждение",
                    fa_ir: "هشدار",
                    tt_ru: "Кисәтү",
                    id_id: "Peringatan",
                    ar: "تحذير",
                    ko_kr: "경고",
                    tr_tr: "Uyarı",
                    de_de: "Warnung",
                    es_es: "Advertencia",
                    ja_jp: "警告あり",
                    pt_br: "Aviso",
                },
            )
        ),
        TrayState::Connected => format!(
            "{} · {active_label}{active_delay_inline}",
            i18n::t_in(
                lang,
                Localized {
                    zh_cn: "运行中",
                    zh_tw: "執行中",
                    en_us: "Running",
                    ru_ru: "Работает",
                    fa_ir: "در حال اجرا",
                    tt_ru: "Эшли",
                    id_id: "Berjalan",
                    ar: "يعمل",
                    ko_kr: "실행 중",
                    tr_tr: "Çalışıyor",
                    de_de: "Läuft",
                    es_es: "En ejecución",
                    ja_jp: "実行中",
                    pt_br: "Em execução",
                },
            )
        ),
    };

    let capped = cap_nodes(candidate_refs, selected_ref.as_ref(), MAX_TRAY_NODES);
    let mut nodes = Vec::with_capacity(capped.len());
    let mut testable_proxies = Vec::new();
    for r in capped {
        let Some(proxy_name) = proxy_name_of(model, &r) else { continue };
        let delay = status.delays.get(&proxy_name);
        let name = node_display_name(model, &r, lang);
        let suffix = format_delay_suffix(delay, lang);
        let label = if matches!(lang, ResolvedLanguage::Ar | ResolvedLanguage::FaIr) {
            format!("\u{2068}{name}\u{2069}{suffix}")
        } else {
            format!("{name}{suffix}")
        };
        let selected = selected_ref.as_ref() == Some(&r);
        testable_proxies.push(proxy_name.clone());
        nodes.push(TrayNodeItem { node: r, label, proxy_name, selected });
    }
    if testable_proxies.is_empty() {
        for r in extra_testable.into_iter().take(MAX_TRAY_NODES) {
            if let Some(proxy_name) = proxy_name_of(model, &r) {
                testable_proxies.push(proxy_name);
            }
        }
    }

    let capture_mode = desktop.and_then(|d| d.requested);
    let has_listener = listener.is_some();
    let core_running = matches!(status.core, CoreState::Running);

    TrayMenuView {
        lang,
        status_label,
        capture_mode,
        default_port: listener.map(|l| l.port),
        can_system: has_listener,
        can_tun: cfg!(windows) && (exit.is_some() || desktop.and_then(|d| d.preferences.exit_id.as_ref()).is_some_and(|id| model.exits.iter().any(|e| &e.id == id))),
        switch_target,
        nodes,
        can_test_delay: core_running && !testable_proxies.is_empty(),
        testable_proxies,
    }
}

/// Display name, same as the frontend's `ruleLabel`: the name, else the
/// programs (by file name) as "a.exe" / "a.exe 等 N 个".
pub fn rule_label(r: &ProcessRule) -> String {
    let name = r.name.trim();
    if !name.is_empty() {
        return name.to_string();
    }
    let mut programs: Vec<&str> = vec![];
    for p in &r.processes {
        let file = p.value.rsplit(['\\', '/']).next().filter(|f| !f.is_empty()).unwrap_or(&p.value);
        if !programs.iter().any(|x| x.to_lowercase() == file.to_lowercase()) {
            programs.push(file);
        }
    }
    match programs.as_slice() {
        [] => i18n::t(Localized {
            zh_cn: "未命名规则",
            zh_tw: "未命名規則",
            en_us: "Untitled rule",
            ru_ru: "Правило без названия",
            fa_ir: "قانون بی‌نام",
            tt_ru: "Исемсез кагыйдә",
            id_id: "Aturan tanpa nama",
            ar: "قاعدة بدون اسم",
            ko_kr: "이름 없는 규칙",
            tr_tr: "Adsız kural",
            de_de: "Unbenannte Regel",
            es_es: "Regla sin nombre",
            ja_jp: "無題のルール",
            pt_br: "Regra sem nome",
        })
        .into(),
        [one] => (*one).into(),
        [first, ..] => {
            let n = programs.len();
            let more = n - 1;
            match i18n::current_lang() {
                ResolvedLanguage::ZhCn => format!("{first} 等 {n} 个"),
                ResolvedLanguage::ZhTw => format!("{first} 等 {n} 個"),
                ResolvedLanguage::EnUs => format!("{first} +{more} more"),
                ResolvedLanguage::RuRu => format!("{first} и ещё {more}"),
                ResolvedLanguage::FaIr => format!("\u{2068}{first}\u{2069} و {more} مورد دیگر"),
                ResolvedLanguage::TtRu => format!("{first} һ.б. (+{more})"),
                ResolvedLanguage::IdId => format!("{first} +{more} lainnya"),
                ResolvedLanguage::Ar => format!("\u{2068}{first}\u{2069} و{more} أخرى"),
                ResolvedLanguage::KoKr => format!("{first} 외 {more}개"),
                ResolvedLanguage::TrTr => format!("{first} ve {more} diğer"),
                ResolvedLanguage::DeDe => format!("{first} +{more} weitere"),
                ResolvedLanguage::EsEs => format!("{first} y {more} más"),
                ResolvedLanguage::JaJp => format!("{first} ほか{more}件"),
                ResolvedLanguage::PtBr => format!("{first} e mais {more}"),
            }
        }
    }
}

fn blocking_rules(m: &Model) -> impl Iterator<Item = &ProcessRule> {
    m.process_routing.rules.iter().filter(move |r| r.user_enabled && r.on_fault == FaultPolicy::Block)
}

/// Names of the enabled rules that cut their programs off while Routa is not running.
pub fn blocking_rule_names(m: &Model) -> Vec<String> {
    blocking_rules(m).map(rule_label).collect()
}

/// Quitting would leave some programs offline and the user still wants to be asked.
pub fn exit_needs_confirm(m: &Model) -> bool {
    m.process_routing.exit_prompt && blocking_rules(m).next().is_some()
}

/// What "停用所有规则并退出" does after the disable was saved.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum DisableExit {
    /// Nothing is blocking any more (or no service is installed): exit.
    ExitNow,
    /// The service has not confirmed the new rules yet (it may still be
    /// starting: the client starts a stopped service by itself).
    Wait,
    /// Programs may still be blocked: do not exit. The reason, for the user.
    Fail(String),
}

/// Decides from the component state, whether the service confirmed the
/// current (disabled) rules, and whether the wait ran out.
pub fn disable_exit_decision(component: &ComponentState, confirmed: bool, timed_out: bool) -> DisableExit {
    match component {
        ComponentState::NotInstalled => DisableExit::ExitNow,
        // Stopped is also the state before the first connection and during a
        // maintenance pause, and a really stopped service leaves its WFP blocks
        // in place: only the service's confirmation makes exiting safe.
        ComponentState::Running | ComponentState::Stopped if confirmed => DisableExit::ExitNow,
        ComponentState::Running | ComponentState::Stopped if !timed_out => DisableExit::Wait,
        ComponentState::Running => DisableExit::Fail(
            i18n::t(Localized {
                zh_cn: "分流服务没有确认新的规则",
                zh_tw: "分流服務未確認新的規則",
                en_us: "Routing service did not confirm the updated rules",
                ru_ru: "Служба маршрутизации не подтвердила обновлённые правила",
                fa_ir: "سرویس مسیریابی قوانین جدید را تأیید نکرد",
                tt_ru: "Юнәлтү хезмәте яңартылган кагыйдәләрне расламады",
                id_id: "Layanan perutean tidak mengonfirmasi aturan yang diperbarui",
                ar: "لم تؤكد خدمة التوجيه القواعد المحدثة",
                ko_kr: "라우팅 서비스가 새 규칙을 확인하지 않았습니다",
                tr_tr: "Yönlendirme hizmeti güncellenmiş kuralları doğrulamadı",
                de_de: "Der Routing-Dienst hat die aktualisierten Regeln nicht bestätigt",
                es_es: "El servicio de enrutamiento no confirmó las reglas actualizadas",
                ja_jp: "ルーティングサービスが更新されたルールを確認できませんでした",
                pt_br: "O serviço de roteamento não confirmou as regras atualizadas",
            })
            .into(),
        ),
        ComponentState::Stopped => DisableExit::Fail(
            i18n::t(Localized {
                zh_cn: "分流服务没有运行，之前的阻断规则可能还在生效。可以在「设置 → 进程分流 → 清理残留阻断规则」中清理",
                zh_tw: "分流服務未執行，先前的阻斷規則可能仍在生效。可在「設定 → 處理程序分流 → 清理殘留阻斷規則」中清理",
                en_us: "Routing service is not running; previous block rules may still be active. You can clean them under Settings → Process Routing → Clean Up Residual Rules",
                ru_ru: "Служба маршрутизации не запущена; предыдущие правила блокировки могут ещё действовать. Очистить их можно в «Настройки → Маршрутизация процессов → Очистить остаточные правила»",
                fa_ir: "سرویس مسیریابی در حال اجرا نیست؛ قوانین مسدودسازی قبلی ممکن است همچنان فعال باشند. می‌توانید از مسیر «تنظیمات ← مسیریابی فرآیند ← پاک‌سازی قوانین باقیمانده» آن‌ها را پاک کنید",
                tt_ru: "Юнәлтү хезмәте эшләми; алдагы блоклау кагыйдәләре әле дә гамәлдә булырга мөмкин. Аларны «Көйләүләр → Процесс юнәлтүе → Калган кагыйдәләрне чистарту» бүлегендә чистарта аласыз",
                id_id: "Layanan perutean tidak berjalan; aturan pemblokiran sebelumnya mungkin masih aktif. Anda dapat membersihkannya di Pengaturan → Perutean Proses → Bersihkan Aturan Sisa",
                ar: "خدمة التوجيه لا تعمل؛ قد تظل قواعد الحظر السابقة نشطة. يمكنك تنظيفها من الإعدادات ← توجيه العمليات ← تنظيف القواعد المتبقية",
                ko_kr: "라우팅 서비스가 실행 중이지 않아 이전 차단 규칙이 계속 적용 중일 수 있습니다. 「설정 → 프로세스 라우팅 → 잔여 규칙 정리」에서 정리할 수 있습니다",
                tr_tr: "Yönlendirme hizmeti çalışmıyor; önceki engelleme kuralları hâlâ etkin olabilir. Bunları Ayarlar → İşlem Yönlendirme → Kalan Kuralları Temizle bölümünden temizleyebilirsiniz",
                de_de: "Der Routing-Dienst läuft nicht; frühere Blockierungsregeln sind möglicherweise noch aktiv. Sie können sie unter Einstellungen → Prozess-Routing → Verbleibende Regeln bereinigen entfernen",
                es_es: "El servicio de enrutamiento no está en ejecución; las reglas de bloqueo anteriores pueden seguir activas. Puede limpiarlas en Configuración → Enrutamiento de procesos → Limpiar reglas residuales",
                ja_jp: "ルーティングサービスが停止しているため、以前の遮断ルールが有効なままの場合があります。「設定 → プロセスルーティング → 残留ルールをクリーンアップ」から削除できます",
                pt_br: "O serviço de roteamento não está em execução; regras de bloqueio anteriores podem continuar ativas. Você pode limpá-las em Configurações → Roteamento de processos → Limpar regras residuais",
            })
            .into(),
        ),
        ComponentState::NeedsUpdate => DisableExit::Fail(
            i18n::t(Localized {
                zh_cn: "分流服务需要更新",
                zh_tw: "分流服務需要更新",
                en_us: "Routing service needs an update",
                ru_ru: "Службе маршрутизации требуется обновление",
                fa_ir: "سرویس مسیریابی نیاز به به‌روزرسانی دارد",
                tt_ru: "Юнәлтү хезмәтен яңартырга кирәк",
                id_id: "Layanan perutean perlu diperbarui",
                ar: "تحتاج خدمة التوجيه إلى تحديث",
                ko_kr: "라우팅 서비스 업데이트가 필요합니다",
                tr_tr: "Yönlendirme hizmetinin güncellenmesi gerekiyor",
                de_de: "Der Routing-Dienst muss aktualisiert werden",
                es_es: "El servicio de enrutamiento necesita una actualización",
                ja_jp: "ルーティングサービスの更新が必要です",
                pt_br: "O serviço de roteamento precisa ser atualizado",
            })
            .into(),
        ),
        ComponentState::OwnedByOtherUser => DisableExit::Fail(
            i18n::t(Localized {
                zh_cn: "分流服务属于其他 Windows 用户",
                zh_tw: "分流服務屬於其他 Windows 使用者",
                en_us: "Routing service belongs to another Windows user",
                ru_ru: "Служба маршрутизации принадлежит другому пользователю Windows",
                fa_ir: "سرویس مسیریابی متعلق به کاربر دیگری در Windows است",
                tt_ru: "Юнәлтү хезмәте башка Windows кулланучысына карый",
                id_id: "Layanan perutean milik pengguna Windows lain",
                ar: "تنتمي خدمة التوجيه إلى مستخدم Windows آخر",
                ko_kr: "라우팅 서비스가 다른 Windows 사용자에게 속해 있습니다",
                tr_tr: "Yönlendirme hizmeti başka bir Windows kullanıcısına ait",
                de_de: "Der Routing-Dienst gehört einem anderen Windows-Benutzer",
                es_es: "El servicio de enrutamiento pertenece a otro usuario de Windows",
                ja_jp: "ルーティングサービスは別の Windows ユーザーに属しています",
                pt_br: "O serviço de roteamento pertence a outro usuário do Windows",
            })
            .into(),
        ),
        ComponentState::Error { message } => DisableExit::Fail(message.clone()),
    }
}

fn not_disabled(reason: &str) -> String {
    match i18n::current_lang() {
        ResolvedLanguage::ZhCn => format!("进程分流还没有停用成功，暂不退出：{reason}"),
        ResolvedLanguage::ZhTw => format!("處理程序分流尚未成功停用，暫不結束：{reason}"),
        ResolvedLanguage::EnUs => format!("Failed to disable process routing; exit cancelled: {reason}"),
        ResolvedLanguage::RuRu => format!("Не удалось отключить маршрутизацию процессов; выход отменён: {reason}"),
        ResolvedLanguage::FaIr => format!("غیرفعال‌سازی مسیریابی فرآیند ناموفق بود؛ خروج لغو شد: {reason}"),
        ResolvedLanguage::TtRu => format!("Процесс юнәлтүен сүндереп булмады; чыгу кире кагылды: {reason}"),
        ResolvedLanguage::IdId => format!("Gagal menonaktifkan perutean proses; keluar dibatalkan: {reason}"),
        ResolvedLanguage::Ar => format!("فشل تعطيل توجيه العمليات؛ تم إلغاء الخروج: {reason}"),
        ResolvedLanguage::KoKr => format!("프로세스 라우팅을 비활성화하지 못해 종료가 취소되었습니다: {reason}"),
        ResolvedLanguage::TrTr => format!("İşlem yönlendirmesi devre dışı bırakılamadı; çıkış iptal edildi: {reason}"),
        ResolvedLanguage::DeDe => format!("Prozess-Routing konnte nicht deaktiviert werden; Beenden abgebrochen: {reason}"),
        ResolvedLanguage::EsEs => format!("No se pudo desactivar el enrutamiento de procesos; salida cancelada: {reason}"),
        ResolvedLanguage::JaJp => format!("プロセスルーティングを無効にできなかったため、終了を中止しました：{reason}"),
        ResolvedLanguage::PtBr => format!("Falha ao desativar o roteamento de processos; saída cancelada: {reason}"),
    }
}

/// Temporarily withdraws process routing rules on the service (without disabling
/// `user_enabled` in saved config) and exits once no program can stay blocked:
/// right away without a service (NotInstalled), otherwise after the service
/// confirmed the empty desired rules (at most `DISABLE_CONFIRM_WAIT`). Any other
/// outcome restores normal rule sync, returns the reason, and does not exit.
pub async fn disable_routing_and_quit(
    app: &AppHandle,
    rt: &Runtime,
    pr: &ProcRouteManager,
    dont_ask_again: bool,
) -> Result<(), String> {
    pr.set_exit_unblock(true);
    let deadline = tokio::time::Instant::now() + DISABLE_CONFIRM_WAIT;
    loop {
        let timed_out = tokio::time::Instant::now() >= deadline;
        match disable_exit_decision(&pr.status().component, pr.current_rules_confirmed(rt), timed_out) {
            DisableExit::ExitNow => break,
            DisableExit::Wait => tokio::time::sleep(Duration::from_millis(100)).await,
            DisableExit::Fail(reason) => {
                pr.set_exit_unblock(false);
                return Err(not_disabled(&reason));
            }
        }
    }
    if dont_ask_again {
        // Not asking next time is secondary; the user still wants to quit.
        if let Err(e) = rt.mutate_process_routing(|p| p.exit_prompt = false).await {
            eprintln!("set exit_prompt failed: {}", crate::desktop::validation(e));
        }
    }
    // Goes through RunEvent::ExitRequested, which runs the shutdown.
    app.exit(0);
    Ok(())
}

/// A second tray 退出 this soon after a confirm-exit prompt exits directly, so
/// the user can always quit (e.g. when the window never answers the prompt).
const REPROMPT_WINDOW: Duration = Duration::from_secs(30);

/// When the last confirm-exit prompt was sent.
static LAST_PROMPT: Mutex<Option<Instant>> = Mutex::new(None);

/// Whether tray 退出 skips the prompt because one was sent moments ago.
pub fn quit_without_prompt(last_prompt: Option<Instant>, now: Instant) -> bool {
    last_prompt.is_some_and(|t| now.saturating_duration_since(t) < REPROMPT_WINDOW)
}

/// Tray "退出" / window close: asks in the main window first when block rules would cut programs off.
pub(crate) fn request_quit(app: &AppHandle) {
    let now = Instant::now();
    let mut last = LAST_PROMPT.lock().unwrap_or_else(|e| e.into_inner());
    match app.try_state::<Arc<Runtime>>().map(|rt| rt.model()) {
        Some(m) if exit_needs_confirm(&m) && !quit_without_prompt(*last, now) => {
            show_main_window(app);
            match app.emit("confirm-exit", blocking_rule_names(&m)) {
                Ok(()) => *last = Some(now),
                Err(e) => {
                    eprintln!("emit confirm-exit failed: {e}");
                    app.exit(0);
                }
            }
        }
        // Goes through RunEvent::ExitRequested, which runs the shutdown.
        _ => app.exit(0),
    }
}

/// Snapshot of the menu currently shown, so unchanged refreshes keep the OS menu
/// and click handlers can resolve indexed node items.
static SHOWN_MENU: Mutex<Option<TrayMenuView>> = Mutex::new(None);

fn current_menu_view(app: &AppHandle) -> Option<TrayMenuView> {
    let rt = app.try_state::<Arc<Runtime>>()?;
    let model = rt.model();
    let status = rt.status();
    let pr = app
        .try_state::<Arc<ProcRouteManager>>()
        .map(|p| p.status())
        .unwrap_or_else(ProcRouteStatus::initial);
    let desktop = app.try_state::<Arc<Desktop>>().map(|dt| dt.state(&rt));
    Some(build_menu_view(&model, &status, &pr, desktop.as_ref()))
}

fn build_menu(app: &AppHandle, view: &TrayMenuView) -> tauri::Result<Menu<tauri::Wry>> {
    let lang = view.lang;
    let menu = Menu::new(app)?;

    // Group 1: read-only status + open main window
    menu.append(&MenuItem::with_id(app, "status", &view.status_label, false, None::<&str>)?)?;
    menu.append(&MenuItem::with_id(
        app,
        "open",
        i18n::t_in(
            lang,
            Localized {
                zh_cn: "打开主窗口",
                zh_tw: "開啟主視窗",
                en_us: "Open Routa",
                ru_ru: "Открыть Routa",
                fa_ir: "باز کردن Routa",
                tt_ru: "Routa тәрәзәсен ачу",
                id_id: "Buka Routa",
                ar: "فتح Routa",
                ko_kr: "Routa 열기",
                tr_tr: "Routa'yı Aç",
                de_de: "Routa öffnen",
                es_es: "Abrir Routa",
                ja_jp: "Routa を開く",
                pt_br: "Abrir Routa",
            },
        ),
        true,
        None::<&str>,
    )?)?;
    menu.append(&PredefinedMenuItem::separator(app)?)?;

    // Group 2: capture mode single-select
    let system_base = i18n::t_in(
        lang,
        Localized {
            zh_cn: "系统代理",
            zh_tw: "系統代理",
            en_us: "System Proxy",
            ru_ru: "Системный прокси",
            fa_ir: "پروکسی سیستم",
            tt_ru: "Система проксиы",
            id_id: "Proksi Sistem",
            ar: "وكيل النظام",
            ko_kr: "시스템 프록시",
            tr_tr: "Sistem Vekili",
            de_de: "Systemproxy",
            es_es: "Proxy del sistema",
            ja_jp: "システムプロキシ",
            pt_br: "Proxy do sistema",
        },
    );
    let system_label = view
        .default_port
        .map(|p| format!("{system_base} (:{p})"))
        .unwrap_or_else(|| system_base.into());
    menu.append(&CheckMenuItem::with_id(
        app,
        "capture-system",
        system_label,
        view.can_system,
        view.capture_mode == Some(CaptureMode::System),
        None::<&str>,
    )?)?;
    #[cfg(windows)]
    menu.append(&CheckMenuItem::with_id(
        app,
        "capture-tun",
        i18n::t_in(
            lang,
            Localized {
                zh_cn: "虚拟网卡 (TUN)",
                zh_tw: "虛擬網卡 (TUN)",
                en_us: "TUN Mode",
                ru_ru: "Режим TUN",
                fa_ir: "حالت TUN",
                tt_ru: "TUN режимы",
                id_id: "Mode TUN",
                ar: "وضع TUN",
                ko_kr: "TUN 모드",
                tr_tr: "TUN Modu",
                de_de: "TUN-Modus",
                es_es: "Modo TUN",
                ja_jp: "TUN モード",
                pt_br: "Modo TUN",
            },
        ),
        view.can_tun,
        view.capture_mode == Some(CaptureMode::Tun),
        None::<&str>,
    )?)?;
    menu.append(&CheckMenuItem::with_id(
        app,
        "capture-off",
        i18n::t_in(
            lang,
            Localized {
                zh_cn: "关闭系统接管",
                zh_tw: "關閉系統接管",
                en_us: "Disable Capture",
                ru_ru: "Отключить перехват",
                fa_ir: "غیرفعال کردن دریافت ترافیک",
                tt_ru: "Тотып алуны сүндерү",
                id_id: "Nonaktifkan Tangkapan",
                ar: "تعطيل الالتقاط",
                ko_kr: "트래픽 캡처 끄기",
                tr_tr: "Yakalamayı Kapat",
                de_de: "Erfassung deaktivieren",
                es_es: "Desactivar captura",
                ja_jp: "システムキャプチャを無効にする",
                pt_br: "Desativar captura",
            },
        ),
        true,
        view.capture_mode.is_none(),
        None::<&str>,
    )?)?;
    menu.append(&PredefinedMenuItem::separator(app)?)?;

    // Group 3: switch default exit submenu + delay test
    let exit_submenu = Submenu::with_id(
        app,
        "switch-exit",
        i18n::t_in(
            lang,
            Localized {
                zh_cn: "切换默认出口",
                zh_tw: "切換預設出口",
                en_us: "Switch Default Exit",
                ru_ru: "Сменить выход по умолчанию",
                fa_ir: "تغییر خروجی پیش‌فرض",
                tt_ru: "Килешү буенча чыгуны алмаштыру",
                id_id: "Ganti Keluar Default",
                ar: "تبديل المخرج الافتراضي",
                ko_kr: "기본 출구 전환",
                tr_tr: "Varsayılan Çıkışı Değiştir",
                de_de: "Standardausgang wechseln",
                es_es: "Cambiar salida predeterminada",
                ja_jp: "デフォルト出口を切り替え",
                pt_br: "Alternar saída padrão",
            },
        ),
        true,
    )?;
    if view.nodes.is_empty() {
        exit_submenu.append(&MenuItem::with_id(
            app,
            "node-empty",
            i18n::t_in(
                lang,
                Localized {
                    zh_cn: "暂无可切换节点",
                    zh_tw: "暫無可切換節點",
                    en_us: "No nodes available",
                    ru_ru: "Нет доступных узлов",
                    fa_ir: "گره‌ای در دسترس نیست",
                    tt_ru: "Күчү өчен төеннәр юк",
                    id_id: "Tidak ada node tersedia",
                    ar: "لا توجد عقد متاحة",
                    ko_kr: "사용 가능한 노드 없음",
                    tr_tr: "Kullanılabilir düğüm yok",
                    de_de: "Keine Knoten verfügbar",
                    es_es: "No hay nodos disponibles",
                    ja_jp: "切り替え可能なノードなし",
                    pt_br: "Nenhum nó disponível",
                },
            ),
            false,
            None::<&str>,
        )?)?;
    } else {
        for (idx, item) in view.nodes.iter().enumerate() {
            exit_submenu.append(&CheckMenuItem::with_id(
                app,
                format!("node:{idx}"),
                &item.label,
                true,
                item.selected,
                None::<&str>,
            )?)?;
        }
    }
    exit_submenu.append(&PredefinedMenuItem::separator(app)?)?;
    exit_submenu.append(&MenuItem::with_id(
        app,
        "test-delays",
        i18n::t_in(
            lang,
            Localized {
                zh_cn: "立即测速",
                zh_tw: "立即測速",
                en_us: "Test Latency",
                ru_ru: "Проверить задержку",
                fa_ir: "تست تأخیر",
                tt_ru: "Тоткарлыкны тикшерү",
                id_id: "Uji Latensi",
                ar: "اختبار زمن الاستجابة",
                ko_kr: "지연 시간 측정",
                tr_tr: "Gecikmeyi Test Et",
                de_de: "Latenz testen",
                es_es: "Probar latencia",
                ja_jp: "遅延を測定",
                pt_br: "Testar latência",
            },
        ),
        view.can_test_delay,
        None::<&str>,
    )?)?;
    menu.append(&exit_submenu)?;

    // Group 4: exit
    menu.append(&PredefinedMenuItem::separator(app)?)?;
    menu.append(&MenuItem::with_id(
        app,
        "quit",
        i18n::t_in(
            lang,
            Localized {
                zh_cn: "退出",
                zh_tw: "結束",
                en_us: "Quit",
                ru_ru: "Выход",
                fa_ir: "خروج",
                tt_ru: "Чыгу",
                id_id: "Keluar",
                ar: "خروج",
                ko_kr: "종료",
                tr_tr: "Çıkış",
                de_de: "Beenden",
                es_es: "Salir",
                ja_jp: "終了",
                pt_br: "Sair",
            },
        ),
        true,
        None::<&str>,
    )?)?;
    Ok(menu)
}

/// Rebuilds the menu when runtime, capture mode, exit selection, delays, or language changed.
fn refresh_menu(app: &AppHandle) {
    let Some(tray) = app.tray_by_id(TRAY_ID) else { return };
    let Some(view) = current_menu_view(app) else { return };
    let mut shown = SHOWN_MENU.lock().unwrap_or_else(|e| e.into_inner());
    if shown.as_ref() == Some(&view) {
        return;
    }
    let _ = tray.set_tooltip(Some(format!("Routa — {}", view.status_label)));
    match build_menu(app, &view).and_then(|menu| tray.set_menu(Some(menu))) {
        Ok(()) => *shown = Some(view),
        Err(e) => eprintln!("set tray menu failed: {e}"),
    }
}

fn switch_capture(app: &AppHandle, mode: Option<CaptureMode>) {
    let Some(rt) = app.try_state::<Arc<Runtime>>().map(|s| Arc::clone(&*s)) else { return };
    let Some(dt) = app.try_state::<Arc<Desktop>>().map(|s| Arc::clone(&*s)) else { return };
    let Some(pr) = app.try_state::<Arc<ProcRouteManager>>().map(|s| Arc::clone(&*s)) else { return };
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        if let Err(e) = dt.connect(&rt, &pr, mode).await {
            report_error(&app, e);
        }
        refresh(&app);
    });
}

fn switch_node(app: &AppHandle, idx: usize) {
    let picked = {
        let shown = SHOWN_MENU.lock().unwrap_or_else(|e| e.into_inner());
        let Some(view) = shown.as_ref() else { return };
        let Some(target) = view.switch_target.clone() else { return };
        let Some(item) = view.nodes.get(idx) else { return };
        (target, item.node.clone())
    };
    let Some(rt) = app.try_state::<Arc<Runtime>>().map(|s| Arc::clone(&*s)) else { return };
    let dt = app.try_state::<Arc<Desktop>>().map(|s| Arc::clone(&*s));
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let (target, node) = picked;
        let res: Result<(), String> = match target {
            ExitSwitchTarget::SelectGroup(exit_id) => {
                crate::commands::ops::select_group_member(&rt, exit_id, node)
                    .await
                    .map(|_| ())
                    .map_err(crate::desktop::validation)
            }
            ExitSwitchTarget::DesktopDefault => match dt {
                Some(dt) => dt.select_node(&rt, node).await,
                None => Err(i18n::t(Localized {
                    zh_cn: "默认代理服务未就绪",
                    zh_tw: "預設代理服務尚未就緒",
                    en_us: "Default proxy service is not ready",
                    ru_ru: "Служба прокси по умолчанию не готова",
                    fa_ir: "سرویس پروکسی پیش‌فرض آماده نیست",
                    tt_ru: "Килешү буенча прокси хезмәте әзер түгел",
                    id_id: "Layanan proksi default belum siap",
                    ar: "خدمة الوكيل الافتراضية غير جاهزة",
                    ko_kr: "기본 프록시 서비스가 준비되지 않았습니다",
                    tr_tr: "Varsayılan vekil hizmeti hazır değil",
                    de_de: "Standard-Proxy-Dienst ist nicht bereit",
                    es_es: "El servicio proxy predeterminado no está listo",
                    ja_jp: "デフォルトのプロキシサービスが準備できていません",
                    pt_br: "O serviço de proxy padrão não está pronto",
                })
                .into()),
            },
            ExitSwitchTarget::NodeExit(exit_id) => {
                let managed_by_desktop = dt
                    .as_ref()
                    .is_some_and(|d| d.state(&rt).preferences.exit_id.as_ref() == Some(&exit_id));
                if managed_by_desktop {
                    dt.unwrap().select_node(&rt, node).await
                } else {
                    rt.mutate(|m| {
                        if let Some(e) = m.exits.iter_mut().find(|e| e.id == exit_id) {
                            e.kind = ExitKind::Node { node };
                        }
                    })
                    .await
                    .map(|_| ())
                    .map_err(crate::desktop::validation)
                }
            }
        };
        if let Err(e) = res {
            report_error(&app, e);
        }
        refresh(&app);
    });
}

fn trigger_delay_test(app: &AppHandle) {
    let proxies = {
        let shown = SHOWN_MENU.lock().unwrap_or_else(|e| e.into_inner());
        let Some(view) = shown.as_ref() else { return };
        if !view.can_test_delay || view.testable_proxies.is_empty() {
            return;
        }
        view.testable_proxies.clone()
    };
    let Some(rt) = app.try_state::<Arc<Runtime>>().map(|s| Arc::clone(&*s)) else { return };
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let _ = rt.test_delays(proxies).await;
        refresh(&app);
    });
}

/// A tray action failed: open the window and show why there (the frontend's
/// result snackbar listens for "exit-error").
fn report_error(app: &AppHandle, message: String) {
    eprintln!("tray: {message}");
    show_main_window(app);
    if let Err(e) = app.emit("exit-error", message) {
        eprintln!("emit exit-error failed: {e}");
    }
}

pub fn show_main_window(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.show();
        let _ = w.unminimize();
        let _ = w.set_focus();
    }
}

pub fn setup(app: &AppHandle) -> tauri::Result<()> {
    let lang = i18n::current_lang();
    let view = current_menu_view(app).unwrap_or_else(|| TrayMenuView {
        lang,
        status_label: i18n::t_in(lang, STARTING_STATUS).into(),
        capture_mode: None,
        default_port: None,
        can_system: false,
        can_tun: false,
        switch_target: None,
        nodes: vec![],
        testable_proxies: vec![],
        can_test_delay: false,
    });
    let menu = build_menu(app, &view)?;

    let initial_icon = current_icon_state(app);
    TrayIconBuilder::with_id(TRAY_ID)
        .icon(icon_for(initial_icon)?)
        .tooltip("Routa")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "open" => show_main_window(app),
            "capture-system" => switch_capture(app, Some(CaptureMode::System)),
            "capture-tun" => switch_capture(app, Some(CaptureMode::Tun)),
            "capture-off" => switch_capture(app, None),
            "test-delays" => trigger_delay_test(app),
            "quit" => request_quit(app),
            id => {
                if let Some(idx) = id.strip_prefix("node:").and_then(|s| s.parse::<usize>().ok()) {
                    switch_node(app, idx);
                }
            }
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = event {
                show_main_window(tray.app_handle());
            }
        })
        .build(app)?;
    *SHOWN.lock().unwrap_or_else(|e| e.into_inner()) = Some(initial_icon);
    *SHOWN_MENU.lock().unwrap_or_else(|e| e.into_inner()) = Some(view);

    // Runtime status changes refresh immediately (see lib.rs); this catches
    // procroute & desktop capture state changes.
    let handle = app.clone();
    tauri::async_runtime::spawn(async move {
        let mut tick = tokio::time::interval(POLL);
        loop {
            tick.tick().await;
            refresh(&handle);
        }
    });
    Ok(())
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;

    use super::*;
    use crate::core::apply::FailedListener;
    use crate::model::ProcessEntry;
    use crate::model::health::Health;
    use crate::model::ListenerId;
    use crate::procroute::{ComponentState, RuleView};
    use crate::stats::delay::DelayBook;

    fn running() -> RuntimeStatus {
        RuntimeStatus {
            core: CoreState::Running,
            core_version: None,
            tun_mode: crate::config_gen::TunMode::Off,
            tun_app_count: 0,
            tun_route_warning: None,
            last_apply: Some(ApplyOutcome::Reloaded { cut: 0, uncut: 0, failed_listeners: vec![] }),
            health: Health { exits: HashMap::new(), listeners: HashMap::new() },
            delays: DelayBook::default(),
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
        }
    }

    fn pr() -> ProcRouteStatus {
        ProcRouteStatus {
            component: ComponentState::NotInstalled,
            tun_ready: false,
            guard_state: crate::procroute::GuardState::Inactive,
            actions: HashMap::new(),
            last_interruption: None,
            conflicts: vec![],
            apply_errors: vec![],
        }
    }

    fn lid(s: &str) -> ListenerId {
        serde_json::from_value(serde_json::json!(s)).unwrap()
    }

    #[test]
    fn core_state_maps_to_idle_or_disconnected() {
        let mut s = running();
        assert_eq!(tray_state(&s, &pr()), TrayState::Connected);
        s.core = CoreState::Starting;
        assert_eq!(tray_state(&s, &pr()), TrayState::Idle);
        s.core_recovering = true;
        assert_eq!(tray_state(&s, &pr()), TrayState::Disconnected);
        s.core = CoreState::Stopped;
        assert_eq!(tray_state(&s, &pr()), TrayState::Disconnected);
        s.core = CoreState::Crashed { exit_code: Some(1) };
        assert_eq!(tray_state(&s, &pr()), TrayState::Disconnected);
    }

    #[test]
    fn apply_outcome_maps() {
        let mut s = running();
        s.last_apply = Some(ApplyOutcome::FailedClosed { error: "x".into(), uncut: 0 });
        assert_eq!(tray_state(&s, &pr()), TrayState::Disconnected);
        s.last_apply = Some(ApplyOutcome::FailedKeptPrevious { error: "x".into() });
        assert_eq!(tray_state(&s, &pr()), TrayState::Warning);
        s.last_apply = None;
        assert_eq!(tray_state(&s, &pr()), TrayState::Connected);
    }

    #[test]
    fn listener_problems_warn() {
        let mut s = running();
        let id = lid("l1");
        s.health.listeners.insert(id.clone(), ListenerStatus::Active);
        assert_eq!(tray_state(&s, &pr()), TrayState::Warning, "active but not in mihomo's config");
        s.effective_listeners.push(id.clone());
        assert_eq!(tray_state(&s, &pr()), TrayState::Connected);
        s.failed_listeners.push(FailedListener { id: id.clone(), name: "l1".into(), port: 7890 });
        assert_eq!(tray_state(&s, &pr()), TrayState::Warning);
        s.failed_listeners.clear();
        s.health.listeners.insert(id, ListenerStatus::DisabledByUser);
        assert_eq!(tray_state(&s, &pr()), TrayState::Connected);
        s.tailscale_exit_errors.insert("手动/ts".into(), "bad".into());
        assert_eq!(tray_state(&s, &pr()), TrayState::Warning);
    }

    #[test]
    fn procroute_failures_warn() {
        let s = running();
        let mut p = pr();
        p.apply_errors.push("boom".into());
        assert_eq!(tray_state(&s, &p), TrayState::Warning);
        let mut p = pr();
        let rule = RuleView { action: "Failed".into(), reason: None, up_bps: 0, down_bps: 0 };
        p.actions.insert(serde_json::from_value(serde_json::json!("r1")).unwrap(), rule);
        assert_eq!(tray_state(&s, &p), TrayState::Warning);
    }

    fn block_rule(on_fault: FaultPolicy, user_enabled: bool) -> ProcessRule {
        ProcessRule {
            name: "游戏".into(),
            processes: vec![ProcessEntry::name("game.exe")],
            on_fault,
            user_enabled,
            ..ProcessRule::default()
        }
    }

    fn with_rules(rules: Vec<ProcessRule>) -> Model {
        let mut m = Model::default();
        m.process_routing.rules = rules;
        m
    }

    #[test]
    fn exit_needs_confirm_only_with_enabled_block_rules() {
        assert!(!exit_needs_confirm(&with_rules(vec![])), "no rules");
        assert!(!exit_needs_confirm(&with_rules(vec![block_rule(FaultPolicy::Direct, true)])), "direct only");
        assert!(!exit_needs_confirm(&with_rules(vec![block_rule(FaultPolicy::Block, false)])), "disabled block rule");
        let m = with_rules(vec![block_rule(FaultPolicy::Direct, true), block_rule(FaultPolicy::Block, true)]);
        assert!(exit_needs_confirm(&m), "enabled block rule");
        assert_eq!(blocking_rule_names(&m), vec!["游戏".to_string()]);
        let mut off = m.clone();
        off.process_routing.exit_prompt = false;
        assert!(!exit_needs_confirm(&off), "exit_prompt off");
        let mut off = m;
        for rule in &mut off.process_routing.rules { rule.user_enabled = false; }
        assert!(!exit_needs_confirm(&off), "all rules off");
    }

    #[test]
    fn disable_exit_waits_for_confirmation_and_never_exits_blocked() {
        use DisableExit::*;
        assert_eq!(disable_exit_decision(&ComponentState::NotInstalled, false, false), ExitNow);
        for c in [ComponentState::Running, ComponentState::Stopped] {
            assert_eq!(disable_exit_decision(&c, true, false), ExitNow, "{c:?}");
            assert_eq!(disable_exit_decision(&c, true, true), ExitNow, "{c:?}");
            assert_eq!(disable_exit_decision(&c, false, false), Wait, "{c:?}");
            assert!(matches!(disable_exit_decision(&c, false, true), Fail(_)), "{c:?}");
        }
        match disable_exit_decision(&ComponentState::Stopped, false, true) {
            Fail(reason) => assert!(reason.contains("清理残留阻断规则"), "{reason}"),
            other => panic!("{other:?}"),
        }
        let err = ComponentState::Error { message: "服务启动失败".into() };
        assert_eq!(disable_exit_decision(&err, true, false), Fail("服务启动失败".into()));
        for c in [ComponentState::NeedsUpdate, ComponentState::OwnedByOtherUser] {
            assert!(matches!(disable_exit_decision(&c, true, false), Fail(_)), "{c:?}");
        }
        assert_eq!(not_disabled("x"), "进程分流还没有停用成功，暂不退出：x");
    }

    #[test]
    fn second_quit_soon_after_a_prompt_exits_directly() {
        let now = Instant::now();
        assert!(!quit_without_prompt(None, now));
        assert!(quit_without_prompt(Some(now), now));
        assert!(quit_without_prompt(Some(now), now + Duration::from_secs(29)));
        assert!(!quit_without_prompt(Some(now), now + Duration::from_secs(30)));
        assert!(!quit_without_prompt(Some(now), now + Duration::from_secs(120)));
    }

    #[test]
    fn rule_label_falls_back_to_programs() {
        let mut r = block_rule(FaultPolicy::Block, true);
        assert_eq!(rule_label(&r), "游戏");
        r.name = "  ".into();
        assert_eq!(rule_label(&r), "game.exe");
        r.processes.push(ProcessEntry::path(r"C:\x\Game.exe"));
        r.processes.push(ProcessEntry::name("b.exe"));
        assert_eq!(rule_label(&r), "game.exe 等 2 个");
        r.processes.clear();
        assert_eq!(rule_label(&r), "未命名规则");
    }

    fn sample_desktop(listener_id: Option<ListenerId>, conn: Option<CaptureMode>) -> DesktopState {
        DesktopState {
            preferences: crate::desktop::UiPreferences {
                listener_id,
                ..Default::default()
            },
            resolved_language: crate::i18n::ResolvedLanguage::ZhCn,
            connection: conn,
            requested: conn,
            error: None,
            core_service_available: false,
            auto_tun: None,
            tun_block_reason: None,
            taskbar_status_supported: false,
        }
    }

    fn manual_node(name: &str) -> crate::model::ManualNode {
        crate::model::ManualNode {
            id: crate::model::ManualNodeId::new(),
            name: name.into(),
            kind: crate::model::ManualNodeKind::Proxy {
                raw: serde_json::json!({ "name": name, "type": "ss" }),
            },
            groups: vec![],
        }
    }

    #[test]
    fn menu_view_builds_status_capture_and_node_candidates() {
        let hk = manual_node("香港 HK-01");
        let sg = manual_node("新加坡 SG-02");
        let hk_ref = NodeRef::Manual { manual_id: hk.id.clone() };
        let sg_ref = NodeRef::Manual { manual_id: sg.id.clone() };
        let exit = crate::model::Exit {
            id: ExitId::new(),
            name: "默认代理".into(),
            kind: ExitKind::Node { node: hk_ref.clone() },
            interface: None,

        };
        let mut listener = Listener::new_default("默认监听器".into(), 7881);
        listener.exit = Some(exit.id.clone());

        let mut model = Model::default();
        model.manual_nodes = vec![hk, sg];
        model.exits = vec![exit.clone()];
        model.listeners = vec![listener.clone()];

        let mut s = running();
        s.delays.record("手动/香港 HK-01".into(), DelayResult { ms: Some(38), tested_at: 1, error: None, stale: false });
        s.delays.record("手动/新加坡 SG-02".into(), DelayResult::failed(crate::stats::delay::DelayError::Timeout, 1));

        let desktop = sample_desktop(Some(listener.id.clone()), Some(CaptureMode::System));
        let view = build_menu_view(&model, &s, &pr(), Some(&desktop));

        assert_eq!(view.status_label, "运行中 · 香港 HK-01 38ms");
        assert_eq!(view.capture_mode, Some(CaptureMode::System));
        assert_eq!(view.default_port, Some(7881));
        assert!(view.can_system && view.can_tun && view.can_test_delay);
        assert_eq!(view.switch_target, Some(ExitSwitchTarget::NodeExit(exit.id)));
        assert_eq!(view.nodes.len(), 2);
        assert_eq!(view.nodes[0].label, "香港 HK-01  (38ms)");
        assert!(view.nodes[0].selected);
        assert_eq!(view.nodes[1].node, sg_ref);
        assert_eq!(view.nodes[1].label, "新加坡 SG-02  (超时)");
        assert!(!view.nodes[1].selected);
        assert_eq!(view.testable_proxies, vec!["手动/香港 HK-01", "手动/新加坡 SG-02"]);

        // Disconnected state reflects in status_label and disables delay testing
        s.core = CoreState::Stopped;
        let off = build_menu_view(&model, &s, &pr(), Some(&desktop));
        assert_eq!(off.status_label, "核心已停 · 已断开");
        assert!(!off.can_test_delay);
    }

    #[test]
    fn menu_view_handles_select_group_and_caps_nodes_keeping_selected() {
        let mut model = Model::default();
        let mut members = Vec::new();
        for i in 0..(MAX_TRAY_NODES + 5) {
            let n = manual_node(&format!("节点 {i}"));
            members.push(crate::model::ExitMember::Node(NodeRef::Manual { manual_id: n.id.clone() }));
            model.manual_nodes.push(n);
        }
        let last_ref = NodeRef::Manual { manual_id: model.manual_nodes.last().unwrap().id.clone() };
        let exit = crate::model::Exit {
            id: ExitId::new(),
            name: "手动组".into(),
            kind: ExitKind::Group {
                strategy: GroupStrategy::Select,
                members,
                selected: Some(last_ref.clone()),
            },
            interface: None,

        };
        let mut listener = Listener::new_default("默认".into(), 7890);
        listener.exit = Some(exit.id.clone());
        model.exits = vec![exit.clone()];
        model.listeners = vec![listener];

        let view = build_menu_view(&model, &running(), &pr(), None);
        assert_eq!(view.switch_target, Some(ExitSwitchTarget::SelectGroup(exit.id)));
        assert_eq!(view.nodes.len(), MAX_TRAY_NODES);
        assert!(view.nodes.iter().any(|n| n.node == last_ref && n.selected));
        assert_eq!(view.capture_mode, None);
    }

    #[test]
    fn tray_keeps_user_intent_separate_from_auto_tun() {
        let mut model = Model::default();
        model.process_routing.rules.push(crate::model::ProcessRule { user_enabled: true, ..Default::default() });
        let mut status = running();
        status.tun_mode = crate::config_gen::TunMode::Auto;
        let mut desktop = sample_desktop(None, None);
        let auto = build_menu_view(&model, &status, &pr(), Some(&desktop));
        assert_eq!(auto.capture_mode, None);
        desktop.requested = Some(CaptureMode::Tun);
        let pending = build_menu_view(&model, &status, &pr(), Some(&desktop));
        assert_eq!(pending.capture_mode, Some(CaptureMode::Tun));
    }

    #[test]
    fn icon_state_follows_effective_global_capture_only() {
        assert_eq!(tray_icon_state(None), TrayIconState::Off);

        let mut desktop = sample_desktop(None, None);
        desktop.requested = Some(CaptureMode::Tun);
        desktop.auto_tun = Some(crate::desktop::AutoTun { apps: 2 });
        assert_eq!(tray_icon_state(Some(&desktop)), TrayIconState::Off);

        desktop.connection = Some(CaptureMode::System);
        assert_eq!(tray_icon_state(Some(&desktop)), TrayIconState::System);

        desktop.connection = Some(CaptureMode::Tun);
        assert_eq!(tray_icon_state(Some(&desktop)), TrayIconState::Tun);
    }

    #[test]
    fn icons_decode() {
        for state in [TrayIconState::Off, TrayIconState::System, TrayIconState::Tun] {
            let img = icon_for(state).unwrap();
            assert_eq!((img.width(), img.height()), (32, 32));
        }
    }

    #[test]
    fn menu_view_localizes_all_14_languages() {
        let model = Model::default();
        let mut stopped = running();
        stopped.core = CoreState::Stopped;
        for lang in ResolvedLanguage::ALL {
            i18n::with_lang(lang, || {
                let view = build_menu_view(&model, &stopped, &pr(), None);
                assert_eq!(view.lang, lang);
                assert!(!view.status_label.trim().is_empty());
                assert!(!rule_label(&ProcessRule::default()).trim().is_empty());
                assert!(!not_disabled("err").trim().is_empty());
            });
        }
    }
}

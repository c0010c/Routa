//! Per-target counters, round judging and notice copy.

use super::{MonitorFailure, MonitorFocus, MonitorNotice, MonitorTarget, TargetSpec};
use crate::i18n::{self, Localized, ResolvedLanguage};
use crate::model::NodeMonitorSettings;
use crate::stats::delay::{DelayError, DelayResult};

/// New downs in one round from which they merge into a single notice.
const MERGE_AT: usize = 3;
/// Names listed in a merged notice.
const MERGED_NAMES: usize = 5;

#[derive(Default)]
pub struct MonitorBook {
    targets: Vec<MonitorTarget>,
    /// Consecutive rounds in which every valid result had no latency.
    network_fails: u32,
    network_down: bool,
}

pub enum RoundOutcome {
    Applied(Vec<MonitorNotice>),
    /// The core failed mid-round, or every result went stale (the config
    /// was re-applied meanwhile); nothing changed.
    Voided,
}

/// What one result means for its target.
enum Verdict {
    Ok(u32),
    Fail(MonitorFailure),
}

impl Verdict {
    /// Timeout / connect failure, as opposed to merely over the limit.
    fn no_latency(&self) -> bool {
        matches!(self, Verdict::Fail(MonitorFailure::Timeout | MonitorFailure::Failed))
    }
}

fn reason(f: &MonitorFailure) -> String {
    let lang = i18n::current_lang();
    match (lang, f) {
        (ResolvedLanguage::ZhCn, MonitorFailure::Timeout) => "超时".into(),
        (ResolvedLanguage::ZhCn, MonitorFailure::Failed) => "连接失败".into(),
        (ResolvedLanguage::ZhCn, MonitorFailure::OverLimit(ms)) => format!("延迟 {ms} ms 超过上限"),
        (ResolvedLanguage::ZhTw, MonitorFailure::Timeout) => "逾時".into(),
        (ResolvedLanguage::ZhTw, MonitorFailure::Failed) => "連線失敗".into(),
        (ResolvedLanguage::ZhTw, MonitorFailure::OverLimit(ms)) => format!("延遲 {ms} ms 超過上限"),
        (ResolvedLanguage::EnUs, MonitorFailure::Timeout) => "Timeout".into(),
        (ResolvedLanguage::EnUs, MonitorFailure::Failed) => "Connection failed".into(),
        (ResolvedLanguage::EnUs, MonitorFailure::OverLimit(ms)) => format!("Latency {ms} ms exceeded limit"),
        (ResolvedLanguage::RuRu, MonitorFailure::Timeout) => "Тайм-аут".into(),
        (ResolvedLanguage::RuRu, MonitorFailure::Failed) => "Ошибка подключения".into(),
        (ResolvedLanguage::RuRu, MonitorFailure::OverLimit(ms)) => format!("Задержка {ms} мс превысила лимит"),
        (ResolvedLanguage::FaIr, MonitorFailure::Timeout) => "اتمام زمان".into(),
        (ResolvedLanguage::FaIr, MonitorFailure::Failed) => "خطا در اتصال".into(),
        (ResolvedLanguage::FaIr, MonitorFailure::OverLimit(ms)) => format!("تأخیر {ms} میلی‌ثانیه از حد مجاز فراتر رفت"),
        (ResolvedLanguage::TtRu, MonitorFailure::Timeout) => "Вакыт чыкты".into(),
        (ResolvedLanguage::TtRu, MonitorFailure::Failed) => "Тоташу хатасы".into(),
        (ResolvedLanguage::TtRu, MonitorFailure::OverLimit(ms)) => format!("Тоткарлык {ms} мс чиктән артты"),
        (ResolvedLanguage::IdId, MonitorFailure::Timeout) => "Waktu habis".into(),
        (ResolvedLanguage::IdId, MonitorFailure::Failed) => "Koneksi gagal".into(),
        (ResolvedLanguage::IdId, MonitorFailure::OverLimit(ms)) => format!("Latensi {ms} ms melebihi batas"),
        (ResolvedLanguage::Ar, MonitorFailure::Timeout) => "انتهت المهلة".into(),
        (ResolvedLanguage::Ar, MonitorFailure::Failed) => "فشل الاتصال".into(),
        (ResolvedLanguage::Ar, MonitorFailure::OverLimit(ms)) => format!("تجاوز زمن الاستجابة {ms} مللي ثانية الحد"),
        (ResolvedLanguage::KoKr, MonitorFailure::Timeout) => "시간 초과".into(),
        (ResolvedLanguage::KoKr, MonitorFailure::Failed) => "연결 실패".into(),
        (ResolvedLanguage::KoKr, MonitorFailure::OverLimit(ms)) => format!("지연 시간 {ms} ms가 상한을 초과함"),
        (ResolvedLanguage::TrTr, MonitorFailure::Timeout) => "Zaman aşımı".into(),
        (ResolvedLanguage::TrTr, MonitorFailure::Failed) => "Bağlantı başarısız".into(),
        (ResolvedLanguage::TrTr, MonitorFailure::OverLimit(ms)) => format!("{ms} ms gecikme sınırı aştı"),
        (ResolvedLanguage::DeDe, MonitorFailure::Timeout) => "Zeitüberschreitung".into(),
        (ResolvedLanguage::DeDe, MonitorFailure::Failed) => "Verbindung fehlgeschlagen".into(),
        (ResolvedLanguage::DeDe, MonitorFailure::OverLimit(ms)) => format!("Latenz {ms} ms überschreitet das Limit"),
        (ResolvedLanguage::EsEs, MonitorFailure::Timeout) => "Tiempo agotado".into(),
        (ResolvedLanguage::EsEs, MonitorFailure::Failed) => "Error de conexión".into(),
        (ResolvedLanguage::EsEs, MonitorFailure::OverLimit(ms)) => format!("La latencia de {ms} ms superó el límite"),
        (ResolvedLanguage::JaJp, MonitorFailure::Timeout) => "タイムアウト".into(),
        (ResolvedLanguage::JaJp, MonitorFailure::Failed) => "接続失敗".into(),
        (ResolvedLanguage::JaJp, MonitorFailure::OverLimit(ms)) => format!("遅延 {ms} ms が上限を超えました"),
        (ResolvedLanguage::PtBr, MonitorFailure::Timeout) => "Tempo esgotado".into(),
        (ResolvedLanguage::PtBr, MonitorFailure::Failed) => "Falha na conexão".into(),
        (ResolvedLanguage::PtBr, MonitorFailure::OverLimit(ms)) => format!("Latência de {ms} ms excedeu o limite"),
    }
}

fn focus_of(t: &MonitorTarget) -> MonitorFocus {
    t.node.clone().map_or(MonitorFocus::Listeners, MonitorFocus::Node)
}

/// "不到 1 分钟" / "约 15 分钟" / "约 2 小时 5 分钟".
pub fn format_down_for(secs: i64) -> String {
    let mins = secs.max(0) / 60;
    let h = mins / 60;
    let m = mins % 60;
    match i18n::current_lang() {
        ResolvedLanguage::ZhCn => match mins {
            0 => "不到 1 分钟".into(),
            1..=59 => format!("约 {mins} 分钟"),
            _ if m == 0 => format!("约 {h} 小时"),
            _ => format!("约 {h} 小时 {m} 分钟"),
        },
        ResolvedLanguage::ZhTw => match mins {
            0 => "不到 1 分鐘".into(),
            1..=59 => format!("約 {mins} 分鐘"),
            _ if m == 0 => format!("約 {h} 小時"),
            _ => format!("約 {h} 小時 {m} 分鐘"),
        },
        ResolvedLanguage::EnUs => match mins {
            0 => "under 1 min".into(),
            1..=59 => format!("~{mins} min"),
            _ if m == 0 => format!("~{h} hr"),
            _ => format!("~{h} hr {m} min"),
        },
        ResolvedLanguage::RuRu => match mins {
            0 => "менее 1 мин".into(),
            1..=59 => format!("~{mins} мин"),
            _ if m == 0 => format!("~{h} ч"),
            _ => format!("~{h} ч {m} мин"),
        },
        ResolvedLanguage::FaIr => match mins {
            0 => "کمتر از ۱ دقیقه".into(),
            1..=59 => format!("حدود {mins} دقیقه"),
            _ if m == 0 => format!("حدود {h} ساعت"),
            _ => format!("حدود {h} ساعت و {m} دقیقه"),
        },
        ResolvedLanguage::TtRu => match mins {
            0 => "1 минуттан кимрәк".into(),
            1..=59 => format!("~{mins} мин"),
            _ if m == 0 => format!("~{h} сәг"),
            _ => format!("~{h} сәг {m} мин"),
        },
        ResolvedLanguage::IdId => match mins {
            0 => "kurang dari 1 mnt".into(),
            1..=59 => format!("~{mins} mnt"),
            _ if m == 0 => format!("~{h} jam"),
            _ => format!("~{h} jam {m} mnt"),
        },
        ResolvedLanguage::Ar => match mins {
            0 => "أقل من دقيقة".into(),
            1..=59 => format!("~{mins} د"),
            _ if m == 0 => format!("~{h} س"),
            _ => format!("~{h} س و{m} د"),
        },
        ResolvedLanguage::KoKr => match mins {
            0 => "1분 미만".into(),
            1..=59 => format!("약 {mins}분"),
            _ if m == 0 => format!("약 {h}시간"),
            _ => format!("약 {h}시간 {m}분"),
        },
        ResolvedLanguage::TrTr => match mins {
            0 => "1 dk'dan az".into(),
            1..=59 => format!("~{mins} dk"),
            _ if m == 0 => format!("~{h} sa"),
            _ => format!("~{h} sa {m} dk"),
        },
        ResolvedLanguage::DeDe => match mins {
            0 => "unter 1 Min.".into(),
            1..=59 => format!("ca. {mins} Min."),
            _ if m == 0 => format!("ca. {h} Std."),
            _ => format!("ca. {h} Std. {m} Min."),
        },
        ResolvedLanguage::EsEs => match mins {
            0 => "menos de 1 min".into(),
            1..=59 => format!("~{mins} min"),
            _ if m == 0 => format!("~{h} h"),
            _ => format!("~{h} h {m} min"),
        },
        ResolvedLanguage::JaJp => match mins {
            0 => "1 分未満".into(),
            1..=59 => format!("約 {mins} 分"),
            _ if m == 0 => format!("約 {h} 時間"),
            _ => format!("約 {h} 時間 {m} 分"),
        },
        ResolvedLanguage::PtBr => match mins {
            0 => "menos de 1 min".into(),
            1..=59 => format!("~{mins} min"),
            _ if m == 0 => format!("~{h} h"),
            _ => format!("~{h} h {m} min"),
        },
    }
}

fn down_notice(t: &MonitorTarget) -> MonitorNotice {
    let lang = i18n::current_lang();
    let r = t.last_failure.as_ref().map(reason).unwrap_or_default();
    let label = &t.label;
    let fails = t.fails;
    let (title, mut body) = match lang {
        ResolvedLanguage::ZhCn => (
            format!("节点不可用：{label}"),
            format!("连续 {fails} 次探测失败（{r}）"),
        ),
        ResolvedLanguage::ZhTw => (
            format!("節點無法使用：{label}"),
            format!("連續 {fails} 次探測失敗（{r}）"),
        ),
        ResolvedLanguage::EnUs => (
            format!("Node unavailable: {label}"),
            format!("{fails} consecutive probe failures ({r})"),
        ),
        ResolvedLanguage::RuRu => (
            format!("Узел недоступен: {label}"),
            format!("{fails} неудачных проверок подряд ({r})"),
        ),
        ResolvedLanguage::FaIr => (
            format!("گره در دسترس نیست: {label}"),
            format!("{fails} بررسی ناموفق پیاپی ({r})"),
        ),
        ResolvedLanguage::TtRu => (
            format!("Төен эшләми: {label}"),
            format!("Рәттән {fails} тикшерү уңышсыз ({r})"),
        ),
        ResolvedLanguage::IdId => (
            format!("Node tidak tersedia: {label}"),
            format!("{fails} pemeriksaan gagal berturut-turut ({r})"),
        ),
        ResolvedLanguage::Ar => (
            format!("العقدة غير متاحة: {label}"),
            format!("{fails} محاولات فحص فاشلة متتالية ({r})"),
        ),
        ResolvedLanguage::KoKr => (
            format!("노드 사용 불가: {label}"),
            format!("{fails}회 연속 검사 실패 ({r})"),
        ),
        ResolvedLanguage::TrTr => (
            format!("Düğüm kullanılamıyor: {label}"),
            format!("Art arda {fails} yoklama başarısız ({r})"),
        ),
        ResolvedLanguage::DeDe => (
            format!("Knoten nicht verfügbar: {label}"),
            format!("{fails} fehlgeschlagene Prüfungen in Folge ({r})"),
        ),
        ResolvedLanguage::EsEs => (
            format!("Nodo no disponible: {label}"),
            format!("{fails} sondeos fallidos consecutivos ({r})"),
        ),
        ResolvedLanguage::JaJp => (
            format!("ノード利用不可：{label}"),
            format!("{fails} 回連続でテスト失敗（{r}）"),
        ),
        ResolvedLanguage::PtBr => (
            format!("Nó indisponível: {label}"),
            format!("{fails} verificações falharam consecutivamente ({r})"),
        ),
    };
    if !t.used_by.is_empty() {
        let quote_join = |open: &str, close: &str, sep: &str| {
            t.used_by.iter().map(|u| format!("{open}{u}{close}")).collect::<Vec<_>>().join(sep)
        };
        let suffix = match lang {
            ResolvedLanguage::ZhCn => format!(" · 正在被{}使用", quote_join("「", "」", "、")),
            ResolvedLanguage::ZhTw => format!(" · 正在被{}使用", quote_join("「", "」", "、")),
            ResolvedLanguage::EnUs => format!(" · Used by {}", quote_join("\"", "\"", ", ")),
            ResolvedLanguage::RuRu => format!(" · Используется: {}", quote_join("«", "»", ", ")),
            ResolvedLanguage::FaIr => format!(" · در حال استفاده توسط {}", quote_join("«", "»", "، ")),
            ResolvedLanguage::TtRu => format!(" · Куллана: {}", quote_join("«", "»", ", ")),
            ResolvedLanguage::IdId => format!(" · Digunakan oleh {}", quote_join("\"", "\"", ", ")),
            ResolvedLanguage::Ar => format!(" · قيد الاستخدام من قبل {}", quote_join("\"", "\"", "، ")),
            ResolvedLanguage::KoKr => format!(" · {}에서 사용 중", quote_join("\"", "\"", ", ")),
            ResolvedLanguage::TrTr => format!(" · Kullanan: {}", quote_join("\"", "\"", ", ")),
            ResolvedLanguage::DeDe => format!(" · Verwendet von {}", quote_join("„", "“", ", ")),
            ResolvedLanguage::EsEs => format!(" · Usado por {}", quote_join("\"", "\"", ", ")),
            ResolvedLanguage::JaJp => format!(" · {} が使用中", quote_join("「", "」", "、")),
            ResolvedLanguage::PtBr => format!(" · Usado por {}", quote_join("\"", "\"", ", ")),
        };
        body.push_str(&suffix);
    }
    MonitorNotice { title, body, focus: focus_of(t) }
}

fn merged_down_notice(downs: &[&MonitorTarget]) -> MonitorNotice {
    let lang = i18n::current_lang();
    let names: Vec<&str> = downs.iter().take(MERGED_NAMES).map(|t| t.label.as_str()).collect();
    let count = downs.len();
    let more = count > MERGED_NAMES;
    let join_with_etc = |sep: &str, etc: &str| {
        let mut s = names.join(sep);
        if more {
            s.push_str(etc);
        }
        s
    };
    let (title, body) = match lang {
        ResolvedLanguage::ZhCn => (format!("{count} 个节点不可用"), join_with_etc("、", "等")),
        ResolvedLanguage::ZhTw => (format!("{count} 個節點無法使用"), join_with_etc("、", "等")),
        ResolvedLanguage::EnUs => (format!("{count} nodes unavailable"), join_with_etc(", ", ", etc.")),
        ResolvedLanguage::RuRu => (format!("Недоступно узлов: {count}"), join_with_etc(", ", " и др.")),
        ResolvedLanguage::FaIr => (format!("{count} گره در دسترس نیست"), join_with_etc("، ", " و غیره")),
        ResolvedLanguage::TtRu => (format!("{count} төен эшләми"), join_with_etc(", ", " һ.б.")),
        ResolvedLanguage::IdId => (format!("{count} node tidak tersedia"), join_with_etc(", ", ", dll.")),
        ResolvedLanguage::Ar => (format!("{count} عقد غير متاحة"), join_with_etc("، ", "، إلخ.")),
        ResolvedLanguage::KoKr => (format!("{count}개 노드 사용 불가"), join_with_etc(", ", " 등")),
        ResolvedLanguage::TrTr => (format!("{count} düğüm kullanılamıyor"), join_with_etc(", ", " vb.")),
        ResolvedLanguage::DeDe => (format!("{count} Knoten nicht verfügbar"), join_with_etc(", ", " usw.")),
        ResolvedLanguage::EsEs => (format!("{count} nodos no disponibles"), join_with_etc(", ", ", etc.")),
        ResolvedLanguage::JaJp => (format!("{count} 件のノードが利用不可"), join_with_etc("、", " など")),
        ResolvedLanguage::PtBr => (format!("{count} nós indisponíveis"), join_with_etc(", ", ", etc.")),
    };
    let focus = downs.iter().find(|t| t.node.is_some()).map_or(MonitorFocus::Listeners, |t| focus_of(t));
    MonitorNotice { title, body, focus }
}

impl MonitorBook {
    /// Replaces the target set with `specs` (in their order). A target is kept
    /// (with its counters) only when both proxy and node match; anything else
    /// is a new target. Removed ones are dropped silently. Returns
    /// whether the set, its order or any metadata changed.
    pub fn reconcile(&mut self, specs: &[TargetSpec]) -> bool {
        let same = self.targets.len() == specs.len()
            && self.targets.iter().zip(specs).all(|(t, s)| {
                t.proxy == s.proxy && t.node == s.node && t.label == s.label && t.used_by == s.used_by
            });
        if same {
            return false;
        }
        let mut old = std::mem::take(&mut self.targets);
        for s in specs {
            let t = match old.iter().position(|t| t.proxy == s.proxy && t.node == s.node) {
                Some(j) => {
                    let mut t = old.swap_remove(j);
                    t.node = s.node.clone();
                    t.label = s.label.clone();
                    t.used_by = s.used_by.clone();
                    t
                }
                None => {
                    MonitorTarget {
                        proxy: s.proxy.clone(),
                        node: s.node.clone(),
                        label: s.label.clone(),
                        used_by: s.used_by.clone(),
                        fails: 0,
                        down: false,
                        down_since: None,
                        last_ms: None,
                        last_failure: None,
                        probed: false,
                        not_applied: false,
                    }
                }
            };
            self.targets.push(t);
        }
        true
    }

    /// `apply_round_with` when the OS cannot say whether it is online.
    pub fn apply_round(&mut self, results: &[(String, DelayResult)], cfg: &NodeMonitorSettings, now: i64) -> RoundOutcome {
        self.apply_round_with(results, cfg, now, None)
    }

    /// Judges one round of results keyed by proxy name (spec §4). Results
    /// for proxies not in the set are ignored. `internet` is the OS's own
    /// verdict: with it, a round is "network down" only when Windows sees no
    /// internet and nothing answered, so several nodes failing together while
    /// online count as node failures. Without it (`None`), every one of ≥2
    /// results failing to answer is taken as the network.
    pub fn apply_round_with(
        &mut self,
        results: &[(String, DelayResult)],
        cfg: &NodeMonitorSettings,
        now: i64,
        internet: Option<bool>,
    ) -> RoundOutcome {
        if results.iter().any(|(_, r)| matches!(r.error, Some(DelayError::NoCore | DelayError::CoreUnreachable(_)))) {
            return RoundOutcome::Voided;
        }
        // Every result for our targets is stale: nothing measured the current
        // config, so retry soon instead of counting the round as done.
        let mut ours = results.iter().filter(|(p, _)| self.targets.iter().any(|t| &t.proxy == p)).peekable();
        if ours.peek().is_some() && ours.all(|(_, r)| r.stale) {
            return RoundOutcome::Voided;
        }

        let mut verdicts: Vec<(usize, Verdict)> = Vec::new();
        for (i, t) in self.targets.iter_mut().enumerate() {
            let Some((_, r)) = results.iter().find(|(p, _)| *p == t.proxy) else { continue };
            if r.stale {
                continue;
            }
            if r.error == Some(DelayError::NotFound) {
                t.not_applied = true;
                continue;
            }
            t.not_applied = false;
            let v = match (r.ms, cfg.latency_limit_ms) {
                (Some(ms), Some(limit)) if ms > limit => Verdict::Fail(MonitorFailure::OverLimit(ms)),
                (Some(ms), _) => Verdict::Ok(ms),
                (None, _) if r.error == Some(DelayError::Timeout) => Verdict::Fail(MonitorFailure::Timeout),
                (None, _) => Verdict::Fail(MonitorFailure::Failed),
            };
            verdicts.push((i, v));
        }

        let mut notices = Vec::new();
        let all_no_latency = verdicts.iter().all(|(_, v)| v.no_latency());
        let network_round = !verdicts.is_empty()
            && all_no_latency
            && match internet {
                Some(online) => !online,
                None => verdicts.len() >= 2,
            };
        if network_round {
            self.network_fails += 1;
            if self.network_fails >= cfg.fail_threshold && !self.network_down {
                self.network_down = true;
                let lang = i18n::current_lang();
                let body = if internet == Some(false) {
                    i18n::t_in(
                        lang,
                        Localized {
                            zh_cn: "Windows 显示本机未连接互联网，节点状态暂不更新。",
                            zh_tw: "Windows 顯示本機未連線至網際網路，節點狀態暫不更新。",
                            en_us: "Windows reports no internet connection; node status updates paused.",
                            ru_ru: "Windows сообщает об отсутствии интернета; обновление статусов узлов приостановлено.",
                            fa_ir: "Windows عدم اتصال به اینترنت را گزارش می‌دهد؛ به‌روزرسانی وضعیت گره‌ها متوقف شد.",
                            tt_ru: "Windows интернетка тоташу юклыгын хәбәр итә; төен статусларын яңарту туктатылды.",
                            id_id: "Windows melaporkan tidak ada koneksi internet; pembaruan status node dijeda.",
                            ar: "يُبلغ Windows عن عدم وجود اتصال بالإنترنت؛ تم إيقاف تحديث حالة العقد مؤقتاً.",
                            ko_kr: "Windows에서 인터넷 연결 없음이 보고되어 노드 상태 업데이트가 일시 중지되었습니다.",
                            tr_tr: "Windows internet bağlantısı olmadığını bildiriyor; düğüm durumu güncellemeleri duraklatıldı.",
                            de_de: "Windows meldet keine Internetverbindung; Aktualisierung des Knotenstatus pausiert.",
                            es_es: "Windows informa que no hay conexión a internet; actualización de nodos en pausa.",
                            ja_jp: "Windows がインターネット未接続を報告しているため、ノード状態の更新を一時停止しました。",
                            pt_br: "O Windows informa sem conexão com a internet; atualizações de status dos nós pausadas.",
                        },
                    )
                    .to_string()
                } else {
                    let count = verdicts.len();
                    match lang {
                        ResolvedLanguage::ZhCn => format!("{count} 个监测节点同时探测失败，请检查本机网络。"),
                        ResolvedLanguage::ZhTw => format!("{count} 個監測節點同時探測失敗，請檢查本機網路。"),
                        ResolvedLanguage::EnUs => format!("{count} monitored nodes failed simultaneously; check your network."),
                        ResolvedLanguage::RuRu => format!("Одновременно отказали {count} отслеживаемых узлов; проверьте сеть."),
                        ResolvedLanguage::FaIr => format!("{count} گره پایش‌شده همزمان ناموفق بودند؛ شبکه را بررسی کنید."),
                        ResolvedLanguage::TtRu => format!("Берүк вакытта {count} күзәтелгән төен уңышсыз булды; челтәрне тикшерегез."),
                        ResolvedLanguage::IdId => format!("{count} node pantauan gagal bersamaan; periksa jaringan Anda."),
                        ResolvedLanguage::Ar => format!("فشلت {count} عقد مراقبة في وقت واحد؛ تحقق من شبكتك."),
                        ResolvedLanguage::KoKr => format!("모니터링 중인 노드 {count}개가 동시에 실패했습니다. 네트워크를 확인하세요."),
                        ResolvedLanguage::TrTr => format!("İzlenen {count} düğüm aynı anda başarısız oldu; ağınızı kontrol edin."),
                        ResolvedLanguage::DeDe => format!("{count} überwachte Knoten sind gleichzeitig fehlgeschlagen; Netzwerk prüfen."),
                        ResolvedLanguage::EsEs => format!("{count} nodos supervisados fallaron simultáneamente; comprueba tu red."),
                        ResolvedLanguage::JaJp => format!("監視中のノード {count} 件が同時に失敗しました。ネットワークを確認してください。"),
                        ResolvedLanguage::PtBr => format!("{count} nós monitorados falharam simultaneamente; verifique sua rede."),
                    }
                };
                notices.push(MonitorNotice {
                    title: i18n::t_in(
                        lang,
                        Localized {
                            zh_cn: "网络可能不可用",
                            zh_tw: "網路可能無法使用",
                            en_us: "Network may be offline",
                            ru_ru: "Сеть, возможно, недоступна",
                            fa_ir: "شبکه ممکن است قطع باشد",
                            tt_ru: "Челтәр өзелгән булырга мөмкин",
                            id_id: "Jaringan mungkin offline",
                            ar: "قد تكون الشبكة غير متصلة",
                            ko_kr: "네트워크가 오프라인일 수 있음",
                            tr_tr: "Ağ çevrimdışı olabilir",
                            de_de: "Netzwerk möglicherweise offline",
                            es_es: "La red podría estar desconectada",
                            ja_jp: "ネットワークがオフラインの可能性があります",
                            pt_br: "A rede pode estar offline",
                        },
                    )
                    .into(),
                    body,
                    focus: MonitorFocus::Settings,
                });
            }
            return RoundOutcome::Applied(notices);
        }
        // Nothing usable, or (without the OS verdict) too few results to tell
        // the network is back (a lone failure is still "all failed"): leave
        // every state as is.
        if verdicts.is_empty() || (self.network_down && all_no_latency && internet != Some(true)) {
            return RoundOutcome::Applied(notices);
        }
        if self.network_down && cfg.notify_recovery {
            let lang = i18n::current_lang();
            let body = if all_no_latency {
                i18n::t_in(
                    lang,
                    Localized {
                        zh_cn: "本机已重新连上互联网。",
                        zh_tw: "本機已重新連上網際網路。",
                        en_us: "Internet connection restored.",
                        ru_ru: "Подключение к интернету восстановлено.",
                        fa_ir: "اتصال به اینترنت برقرار شد.",
                        tt_ru: "Интернетка тоташу торгызылды.",
                        id_id: "Koneksi internet pulih.",
                        ar: "تم استعادة الاتصال بالإنترنت.",
                        ko_kr: "인터넷 연결이 복구되었습니다.",
                        tr_tr: "İnternet bağlantısı geri geldi.",
                        de_de: "Internetverbindung wiederhergestellt.",
                        es_es: "Conexión a internet restablecida.",
                        ja_jp: "インターネット接続が回復しました。",
                        pt_br: "Conexão com a internet restaurada.",
                    },
                )
            } else {
                i18n::t_in(
                    lang,
                    Localized {
                        zh_cn: "监测节点重新可以连通。",
                        zh_tw: "監測節點已重新恢復連線。",
                        en_us: "Monitored nodes are reachable again.",
                        ru_ru: "Отслеживаемые узлы снова доступны.",
                        fa_ir: "گره‌های پایش‌شده دوباره در دسترس هستند.",
                        tt_ru: "Күзәтелгән төеннәр кабат ачык.",
                        id_id: "Node pantauan dapat dijangkau kembali.",
                        ar: "أصبحت العقد المراقبة قابلة للوصول مرة أخرى.",
                        ko_kr: "모니터링 중인 노드에 다시 연결할 수 있습니다.",
                        tr_tr: "İzlenen düğümlere tekrar ulaşılabiliyor.",
                        de_de: "Überwachte Knoten sind wieder erreichbar.",
                        es_es: "Los nodos supervisados vuelven a estar accesibles.",
                        ja_jp: "監視中のノードに再び接続できるようになりました。",
                        pt_br: "Os nós monitorados estão acessíveis novamente.",
                    },
                )
            };
            notices.push(MonitorNotice {
                title: i18n::t_in(
                    lang,
                    Localized {
                        zh_cn: "网络已恢复",
                        zh_tw: "網路已恢復",
                        en_us: "Network restored",
                        ru_ru: "Сеть восстановлена",
                        fa_ir: "شبکه بازیابی شد",
                        tt_ru: "Челтәр торгызылды",
                        id_id: "Jaringan pulih",
                        ar: "تم استعادة الشبكة",
                        ko_kr: "네트워크 복구됨",
                        tr_tr: "Ağ geri geldi",
                        de_de: "Netzwerk wiederhergestellt",
                        es_es: "Red restablecida",
                        ja_jp: "ネットワーク復旧",
                        pt_br: "Rede restaurada",
                    },
                )
                .into(),
                body: body.into(),
                focus: MonitorFocus::Settings,
            });
        }
        self.network_down = false;
        self.network_fails = 0;

        let mut new_downs: Vec<usize> = Vec::new();
        for (i, v) in verdicts {
            let t = &mut self.targets[i];
            t.probed = true;
            match v {
                Verdict::Ok(ms) => {
                    t.fails = 0;
                    t.last_ms = Some(ms);
                    t.last_failure = None;
                    if t.down {
                        t.down = false;
                        let since = t.down_since.take().unwrap_or(now);
                        if cfg.notify_recovery {
                            let down_for = format_down_for(now - since);
                            let label = &t.label;
                            let (title, body) = match i18n::current_lang() {
                                ResolvedLanguage::ZhCn => (
                                    format!("节点已恢复：{label}"),
                                    format!("不可用{down_for}，当前延迟 {ms} ms"),
                                ),
                                ResolvedLanguage::ZhTw => (
                                    format!("節點已恢復：{label}"),
                                    format!("無法使用{down_for}，目前延遲 {ms} ms"),
                                ),
                                ResolvedLanguage::EnUs => (
                                    format!("Node recovered: {label}"),
                                    format!("Down for {down_for}, current latency {ms} ms"),
                                ),
                                ResolvedLanguage::RuRu => (
                                    format!("Узел восстановлен: {label}"),
                                    format!("Недоступен {down_for}, задержка {ms} мс"),
                                ),
                                ResolvedLanguage::FaIr => (
                                    format!("گره بازیابی شد: {label}"),
                                    format!("مدت قطعی {down_for}، تأخیر فعلی {ms} میلی‌ثانیه"),
                                ),
                                ResolvedLanguage::TtRu => (
                                    format!("Төен торгызылды: {label}"),
                                    format!("{down_for} эшләмәде, хәзерге тоткарлык {ms} мс"),
                                ),
                                ResolvedLanguage::IdId => (
                                    format!("Node pulih: {label}"),
                                    format!("Tidak aktif selama {down_for}, latensi saat ini {ms} ms"),
                                ),
                                ResolvedLanguage::Ar => (
                                    format!("تمت استعادة العقدة: {label}"),
                                    format!("توقفت لمدة {down_for}، زمن الاستجابة الحالي {ms} مللي ثانية"),
                                ),
                                ResolvedLanguage::KoKr => (
                                    format!("노드 복구됨: {label}"),
                                    format!("{down_for} 동안 중단됨, 현재 지연 {ms} ms"),
                                ),
                                ResolvedLanguage::TrTr => (
                                    format!("Düğüm düzeldi: {label}"),
                                    format!("{down_for} kesinti, güncel gecikme {ms} ms"),
                                ),
                                ResolvedLanguage::DeDe => (
                                    format!("Knoten wiederhergestellt: {label}"),
                                    format!("Ausfallzeit {down_for}, aktuelle Latenz {ms} ms"),
                                ),
                                ResolvedLanguage::EsEs => (
                                    format!("Nodo recuperado: {label}"),
                                    format!("Inactivo {down_for}, latencia actual {ms} ms"),
                                ),
                                ResolvedLanguage::JaJp => (
                                    format!("ノード復旧：{label}"),
                                    format!("停止時間 {down_for}、現在の遅延 {ms} ms"),
                                ),
                                ResolvedLanguage::PtBr => (
                                    format!("Nó recuperado: {label}"),
                                    format!("Indisponível por {down_for}, latência atual {ms} ms"),
                                ),
                            };
                            notices.push(MonitorNotice {
                                title,
                                body,
                                focus: focus_of(t),
                            });
                        }
                    }
                }
                Verdict::Fail(f) => {
                    t.fails += 1;
                    t.last_ms = match f {
                        MonitorFailure::OverLimit(ms) => Some(ms),
                        _ => None,
                    };
                    t.last_failure = Some(f);
                    if !t.down && t.fails >= cfg.fail_threshold {
                        t.down = true;
                        t.down_since = Some(now);
                        new_downs.push(i);
                    }
                }
            }
        }

        let downs: Vec<&MonitorTarget> = new_downs.iter().map(|&i| &self.targets[i]).collect();
        if downs.len() >= MERGE_AT {
            notices.push(merged_down_notice(&downs));
        } else {
            notices.extend(downs.into_iter().map(down_notice));
        }
        RoundOutcome::Applied(notices)
    }

    /// Monitoring turned off: forget everything, no notices.
    pub fn clear(&mut self) {
        *self = Self::default();
    }

    pub fn is_empty(&self) -> bool {
        self.targets.is_empty()
    }

    pub fn targets(&self) -> Vec<MonitorTarget> {
        self.targets.clone()
    }

    pub fn network_down(&self) -> bool {
        self.network_down
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::{NodeMonitorSettings, NodeRef, SubscriptionId};
    use crate::monitor::MonitorPause;
    use crate::stats::delay::{DelayError, DelayResult};

    fn nref(name: &str) -> NodeRef {
        NodeRef::Subscription { subscription_id: SubscriptionId("s".into()), name: name.into() }
    }

    fn spec(name: &str) -> TargetSpec {
        TargetSpec { proxy: format!("p/{name}"), node: Some(nref(name)), label: name.into(), used_by: vec![] }
    }

    fn book(specs: &[TargetSpec]) -> MonitorBook {
        let mut b = MonitorBook::default();
        b.reconcile(specs);
        b
    }

    fn ok(ms: u32) -> DelayResult {
        DelayResult { ms: Some(ms), tested_at: 0, error: None, stale: false }
    }

    fn err(e: DelayError) -> DelayResult {
        DelayResult::failed(e, 0)
    }

    fn all(specs: &[TargetSpec], r: DelayResult) -> Vec<(String, DelayResult)> {
        specs.iter().map(|s| (s.proxy.clone(), r.clone())).collect()
    }

    fn notices(o: RoundOutcome) -> Vec<MonitorNotice> {
        match o {
            RoundOutcome::Applied(n) => n,
            RoundOutcome::Voided => panic!("round voided"),
        }
    }

    fn cfg() -> NodeMonitorSettings {
        NodeMonitorSettings::default()
    }

    #[test]
    fn two_failures_mark_down_and_notify_once() {
        let s = vec![TargetSpec { used_by: vec!["工作代理 :7890".into()], ..spec("甲") }];
        let mut b = book(&s);
        let r = all(&s, err(DelayError::Timeout));
        assert!(notices(b.apply_round(&r, &cfg(), 10)).is_empty());
        let n = notices(b.apply_round(&r, &cfg(), 20));
        assert_eq!(
            n,
            vec![MonitorNotice {
                title: "节点不可用：甲".into(),
                body: "连续 2 次探测失败（超时） · 正在被「工作代理 :7890」使用".into(),
                focus: MonitorFocus::Node(nref("甲")),
            }]
        );
        let t = &b.targets()[0];
        assert!(t.down);
        assert_eq!(t.down_since, Some(20));
        assert_eq!(t.last_failure, Some(MonitorFailure::Timeout));
        assert!(notices(b.apply_round(&r, &cfg(), 30)).is_empty());
        assert_eq!(b.targets()[0].fails, 3);
    }

    #[test]
    fn down_notice_lists_every_user_and_none() {
        let s = vec![
            TargetSpec { used_by: vec!["A".into(), "B".into()], ..spec("甲") },
            TargetSpec { node: None, ..spec("自动") },
        ];
        let mut b = book(&s);
        let r = vec![(s[0].proxy.clone(), err(DelayError::Failed)), (s[1].proxy.clone(), ok(5000))];
        let c = NodeMonitorSettings { fail_threshold: 1, ..cfg() };
        let n = notices(b.apply_round(&r, &c, 0));
        assert_eq!(n[0].body, "连续 1 次探测失败（连接失败） · 正在被「A」、「B」使用");
        assert_eq!(n[1].body, "连续 1 次探测失败（延迟 5000 ms 超过上限）");
        assert_eq!(n[1].focus, MonitorFocus::Listeners);
    }

    #[test]
    fn recovery_notifies_with_duration() {
        let s = vec![spec("甲")];
        let mut b = book(&s);
        let fail = all(&s, err(DelayError::Timeout));
        b.apply_round(&fail, &cfg(), 0);
        b.apply_round(&fail, &cfg(), 0);
        assert_eq!(b.targets()[0].down_since, Some(0));
        let n = notices(b.apply_round(&all(&s, ok(48)), &cfg(), 900));
        assert_eq!(
            n,
            vec![MonitorNotice {
                title: "节点已恢复：甲".into(),
                body: "不可用约 15 分钟，当前延迟 48 ms".into(),
                focus: MonitorFocus::Node(nref("甲")),
            }]
        );
        let t = &b.targets()[0];
        assert!(!t.down && t.down_since.is_none() && t.fails == 0 && t.last_ms == Some(48));

        let quiet = NodeMonitorSettings { notify_recovery: false, ..cfg() };
        b.apply_round(&fail, &quiet, 0);
        b.apply_round(&fail, &quiet, 0);
        assert!(b.targets()[0].down);
        assert!(notices(b.apply_round(&all(&s, ok(48)), &quiet, 900)).is_empty());
        assert!(!b.targets()[0].down);
    }

    #[test]
    fn over_limit_counts_as_failure() {
        let s = vec![spec("甲")];
        let mut b = book(&s);
        let r = all(&s, ok(1280));
        b.apply_round(&r, &cfg(), 0);
        let n = notices(b.apply_round(&r, &cfg(), 0));
        assert_eq!(n[0].body, "连续 2 次探测失败（延迟 1280 ms 超过上限）");
        assert_eq!(b.targets()[0].last_failure, Some(MonitorFailure::OverLimit(1280)));

        // No limit: the same latency is fine.
        let mut b = book(&s);
        let unlimited = NodeMonitorSettings { latency_limit_ms: None, ..cfg() };
        b.apply_round(&r, &unlimited, 0);
        assert_eq!(b.targets()[0].fails, 0);
    }

    #[test]
    fn three_new_downs_merge_into_one() {
        let s: Vec<_> = ["甲", "乙", "丙"].map(spec).into();
        let mut b = book(&s);
        // One healthy target keeps this from being a network-down round.
        let mut r = all(&s, err(DelayError::Timeout));
        r.push(("其它".into(), ok(10)));
        let c = NodeMonitorSettings { fail_threshold: 1, ..cfg() };
        let mut specs = s.clone();
        specs.push(TargetSpec { proxy: "其它".into(), ..spec("其它") });
        b.reconcile(&specs);
        let n = notices(b.apply_round(&r, &c, 0));
        assert_eq!(
            n,
            vec![MonitorNotice { title: "3 个节点不可用".into(), body: "甲、乙、丙".into(), focus: MonitorFocus::Node(nref("甲")) }]
        );

        let names = ["一", "二", "三", "四", "五", "六", "七"];
        let mut s: Vec<_> = names.map(spec).into();
        s[0].node = None;
        let mut b = book(&s);
        let mut r = all(&s, ok(5000));
        r[6].1 = err(DelayError::Timeout);
        let n = notices(b.apply_round(&r, &c, 0));
        assert_eq!(n.len(), 1);
        assert_eq!(n[0].title, "7 个节点不可用");
        assert_eq!(n[0].body, "一、二、三、四、五等");
        assert_eq!(n[0].focus, MonitorFocus::Node(nref("二")));
    }

    #[test]
    fn all_failed_is_network_down_once() {
        let s: Vec<_> = ["甲", "乙", "丙"].map(spec).into();
        let mut b = book(&s);
        let r = all(&s, err(DelayError::Timeout));
        assert!(notices(b.apply_round(&r, &cfg(), 0)).is_empty());
        let n = notices(b.apply_round(&r, &cfg(), 0));
        assert_eq!(
            n,
            vec![MonitorNotice {
                title: "网络可能不可用".into(),
                body: "3 个监测节点同时探测失败，请检查本机网络。".into(),
                focus: MonitorFocus::Settings,
            }]
        );
        assert!(b.network_down());
        assert!(b.targets().iter().all(|t| t.fails == 0 && !t.down));
        assert!(notices(b.apply_round(&r, &cfg(), 0)).is_empty());

        let mut r = r;
        r[0].1 = ok(30);
        let n = notices(b.apply_round(&r, &cfg(), 0));
        assert_eq!(
            n,
            vec![MonitorNotice { title: "网络已恢复".into(), body: "监测节点重新可以连通。".into(), focus: MonitorFocus::Settings }]
        );
        assert!(!b.network_down());
        let fails: Vec<_> = b.targets().iter().map(|t| t.fails).collect();
        assert_eq!(fails, vec![0, 1, 1]);
    }

    #[test]
    fn online_os_turns_a_shared_outage_into_node_downs() {
        let s: Vec<_> = ["甲", "乙"].map(spec).into();
        let mut b = book(&s);
        let r = all(&s, err(DelayError::Timeout));
        b.apply_round_with(&r, &cfg(), 0, Some(true));
        let n = notices(b.apply_round_with(&r, &cfg(), 0, Some(true)));
        assert!(!b.network_down());
        assert_eq!(n.iter().map(|n| n.title.as_str()).collect::<Vec<_>>(), vec!["节点不可用：甲", "节点不可用：乙"]);
    }

    #[test]
    fn offline_os_is_network_down_even_for_one_target() {
        let s = vec![spec("甲")];
        let mut b = book(&s);
        let r = all(&s, err(DelayError::Failed));
        b.apply_round_with(&r, &cfg(), 0, Some(false));
        let n = notices(b.apply_round_with(&r, &cfg(), 0, Some(false)));
        assert_eq!(
            n,
            vec![MonitorNotice {
                title: "网络可能不可用".into(),
                body: "Windows 显示本机未连接互联网，节点状态暂不更新。".into(),
                focus: MonitorFocus::Settings,
            }]
        );
        assert_eq!(b.targets()[0].fails, 0);

        // Back online while the node still fails: the network recovers and the node starts counting.
        let n = notices(b.apply_round_with(&r, &cfg(), 0, Some(true)));
        assert_eq!(n[0], MonitorNotice { title: "网络已恢复".into(), body: "本机已重新连上互联网。".into(), focus: MonitorFocus::Settings });
        assert!(!b.network_down());
        assert_eq!(b.targets()[0].fails, 1);
    }

    #[test]
    fn offline_os_but_a_node_answers_is_not_network_down() {
        let s: Vec<_> = ["甲", "乙"].map(spec).into();
        let mut b = book(&s);
        let r = vec![(s[0].proxy.clone(), ok(30)), (s[1].proxy.clone(), err(DelayError::Timeout))];
        b.apply_round_with(&r, &cfg(), 0, Some(false));
        assert!(!b.network_down());
        assert_eq!(b.targets()[1].fails, 1);
    }

    #[test]
    fn single_target_has_no_network_detection() {
        let s = vec![spec("甲")];
        let mut b = book(&s);
        let r = all(&s, err(DelayError::Failed));
        b.apply_round(&r, &cfg(), 0);
        let n = notices(b.apply_round(&r, &cfg(), 0));
        assert_eq!(n[0].title, "节点不可用：甲");
        assert!(!b.network_down());
    }

    #[test]
    fn over_limit_only_round_is_not_network_down() {
        let s: Vec<_> = ["甲", "乙"].map(spec).into();
        let mut b = book(&s);
        let r = all(&s, ok(2000));
        b.apply_round(&r, &cfg(), 0);
        let n = notices(b.apply_round(&r, &cfg(), 0));
        assert!(!b.network_down());
        assert_eq!(n.len(), 2);
        assert!(b.targets().iter().all(|t| t.down));
    }

    #[test]
    fn core_errors_void_the_round() {
        let s: Vec<_> = ["甲", "乙"].map(spec).into();
        for core in [DelayError::NoCore, DelayError::CoreUnreachable("x".into())] {
            let mut b = book(&s);
            b.apply_round(&all(&s, err(DelayError::Failed)), &cfg(), 0);
            b.apply_round(&[(s[0].proxy.clone(), ok(10)), (s[1].proxy.clone(), err(DelayError::Failed))], &cfg(), 0);
            let before = b.targets();
            let r = vec![(s[0].proxy.clone(), err(DelayError::Timeout)), (s[1].proxy.clone(), err(core))];
            assert!(matches!(b.apply_round(&r, &cfg(), 0), RoundOutcome::Voided));
            assert_eq!(b.targets(), before);
        }
    }

    #[test]
    fn not_found_voids_only_that_target() {
        let s: Vec<_> = ["甲", "乙"].map(spec).into();
        let mut b = book(&s);
        let r = vec![(s[0].proxy.clone(), err(DelayError::NotFound)), (s[1].proxy.clone(), err(DelayError::Timeout))];
        assert!(notices(b.apply_round(&r, &cfg(), 0)).is_empty());
        let t = b.targets();
        assert!(t[0].not_applied && t[0].fails == 0 && !t[0].probed);
        assert!(!t[1].not_applied && t[1].fails == 1);
        // Applied again: the flag clears.
        b.apply_round(&all(&s, ok(10)), &cfg(), 0);
        assert!(!b.targets()[0].not_applied);
    }

    #[test]
    fn stale_result_is_ignored() {
        let s: Vec<_> = ["甲", "乙"].map(spec).into();
        let mut b = book(&s);
        let stale = DelayResult { stale: true, ..err(DelayError::Timeout) };
        let r = vec![(s[0].proxy.clone(), stale), (s[1].proxy.clone(), ok(10))];
        b.apply_round(&r, &cfg(), 0);
        let t = b.targets();
        assert!(!t[0].probed && t[0].fails == 0 && t[0].last_failure.is_none());
        assert!(t[1].probed);
    }

    #[test]
    fn all_stale_round_is_voided() {
        let s: Vec<_> = ["甲", "乙"].map(spec).into();
        let mut b = book(&s);
        let stale = DelayResult { stale: true, ..err(DelayError::Timeout) };
        // A result for a proxy outside the set does not count either way.
        let mut r = all(&s, stale);
        r.push(("其它".into(), ok(10)));
        assert!(matches!(b.apply_round(&r, &cfg(), 0), RoundOutcome::Voided));
        assert!(b.targets().iter().all(|t| !t.probed && t.fails == 0));
    }

    #[test]
    fn reconcile_drops_removed_target_silently() {
        let s: Vec<_> = ["甲", "乙"].map(spec).into();
        let mut b = book(&s);
        let r = vec![(s[0].proxy.clone(), err(DelayError::Failed)), (s[1].proxy.clone(), ok(10))];
        b.apply_round(&r, &cfg(), 0);
        b.apply_round(&r, &cfg(), 0);
        assert!(b.targets()[0].down);

        assert!(b.reconcile(&s[1..]));
        assert!(!b.reconcile(&s[1..]));
        // A late result for the removed proxy is ignored.
        let n = notices(b.apply_round(&r, &cfg(), 0));
        assert!(n.is_empty());
        let t = b.targets();
        assert_eq!(t.len(), 1);
        assert_eq!(t[0].proxy, "p/乙");

        // Metadata changes are reported and keep the counters.
        b.apply_round(&[(s[1].proxy.clone(), err(DelayError::Failed))], &cfg(), 0);
        let renamed = TargetSpec { label: "乙 · 经 默认网卡".into(), ..s[1].clone() };
        assert!(b.reconcile(&[renamed]));
        assert_eq!(b.targets()[0].fails, 1);
        assert_eq!(b.targets()[0].label, "乙 · 经 默认网卡");
    }

    #[test]
    fn repointed_exit_starts_fresh() {
        // A Node exit keeps its proxy name (exit.name) but now points at another node.
        let s = vec![TargetSpec { proxy: "出口".into(), ..spec("甲") }];
        let mut b = book(&s);
        let fail = all(&s, err(DelayError::Timeout));
        b.apply_round(&fail, &cfg(), 0);
        b.apply_round(&fail, &cfg(), 0);
        assert!(b.targets()[0].down);

        let moved = vec![TargetSpec { proxy: "出口".into(), ..spec("乙") }];
        assert!(b.reconcile(&moved));
        let t = &b.targets()[0];
        assert!(!t.down && t.fails == 0 && !t.probed && t.down_since.is_none());
        assert!(notices(b.apply_round(&all(&moved, ok(48)), &cfg(), 900)).is_empty());

        // Becoming an auto group under the same name also starts fresh.
        b.apply_round(&all(&moved, err(DelayError::Timeout)), &cfg(), 0);
        let auto = vec![TargetSpec { node: None, label: "出口".into(), ..moved[0].clone() }];
        assert!(b.reconcile(&auto));
        assert_eq!(b.targets()[0].fails, 0);
    }

    #[test]
    fn threshold_change_applies_next_round() {
        let s = vec![spec("甲")];
        let mut b = book(&s);
        let r = all(&s, err(DelayError::Timeout));
        b.apply_round(&r, &cfg(), 0);
        assert_eq!(b.targets()[0].fails, 1);
        let c = NodeMonitorSettings { fail_threshold: 1, ..cfg() };
        let n = notices(b.apply_round(&r, &c, 0));
        assert_eq!(n[0].body, "连续 2 次探测失败（超时）");
        assert!(b.targets()[0].down);
    }

    #[test]
    fn clear_resets_everything() {
        let s: Vec<_> = ["甲", "乙"].map(spec).into();
        let mut b = book(&s);
        let r = all(&s, err(DelayError::Timeout));
        b.apply_round(&r, &cfg(), 0);
        b.apply_round(&r, &cfg(), 0);
        assert!(b.network_down());
        b.clear();
        assert!(!b.network_down());
        assert!(b.targets().is_empty());
    }

    #[test]
    fn format_down_for_cases() {
        assert_eq!(format_down_for(30), "不到 1 分钟");
        assert_eq!(format_down_for(900), "约 15 分钟");
        assert_eq!(format_down_for(7500), "约 2 小时 5 分钟");
        assert_eq!(format_down_for(3600), "约 1 小时");
        assert_eq!(format_down_for(7200), "约 2 小时");
    }

    #[test]
    fn serialized_shapes() {
        assert_eq!(serde_json::to_value(MonitorPause::CoreNotRunning).unwrap(), serde_json::json!("CoreNotRunning"));
        assert_eq!(serde_json::to_value(MonitorFailure::OverLimit(5)).unwrap(), serde_json::json!({"OverLimit": 5}));
        assert_eq!(serde_json::to_value(MonitorFocus::Settings).unwrap(), serde_json::json!("Settings"));
    }

    #[test]
    fn notices_localize_across_all_14_languages() {
        let targets: Vec<_> = ["A", "B", "C", "D", "E", "F", "G"].map(spec).into();
        for lang in ResolvedLanguage::ALL {
            i18n::with_lang(lang, || {
                assert!(!format_down_for(0).trim().is_empty());
                assert!(!format_down_for(7500).trim().is_empty());
                assert!(!reason(&MonitorFailure::OverLimit(321)).trim().is_empty());

                let mut single = TargetSpec { ..targets[0].clone() };
                single.used_by = vec!["Default".into()];
                let mut book_single = book(&[single.clone()]);
                let fail_single = vec![(single.proxy.clone(), err(DelayError::Timeout))];
                book_single.apply_round(&fail_single, &cfg(), 0);
                let n_down = notices(book_single.apply_round(&fail_single, &cfg(), 0));
                assert_eq!(n_down.len(), 1);
                assert!(!n_down[0].title.trim().is_empty());
                assert!(!n_down[0].body.trim().is_empty());

                let ok_single = vec![(single.proxy.clone(), ok(42))];
                let n_up = notices(book_single.apply_round(&ok_single, &cfg(), 120));
                assert_eq!(n_up.len(), 1);
                assert!(!n_up[0].title.trim().is_empty());
                assert!(!n_up[0].body.trim().is_empty());

                // Fail 6 of 7 nodes with fail_threshold=1 so merged_down_notice formats the >MERGED_NAMES path
                let mut merged_book = book(&targets);
                let mut round = all(&targets, err(DelayError::Failed));
                round[6] = (targets[6].proxy.clone(), ok(20));
                let merged_cfg = NodeMonitorSettings { fail_threshold: 1, ..cfg() };
                let merged = notices(merged_book.apply_round(&round, &merged_cfg, 0));
                assert_eq!(merged.len(), 1);
                assert!(!merged[0].title.trim().is_empty());
                assert!(!merged[0].body.trim().is_empty());
            });
        }
    }
}

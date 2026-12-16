//! Backend internationalization base: language preference, cross-platform OS locale detection,
//! OS native shell dictionary (`src-tauri/locales/<tag>.json`), and test-isolated language state.

use std::sync::OnceLock;

use serde::{Deserialize, Serialize};
pub use routa_procsvc_proto::ResolvedLanguage;

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
#[allow(dead_code)]
pub struct NativeCatalog {
    pub admin_required: String,
    pub tray: TrayCatalog,
    pub taskbar: TaskbarCatalog,
    pub updater: UpdaterCatalog,
    pub file_picker: FilePickerCatalog,
    pub notifications: NotificationsCatalog,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
#[allow(dead_code)]
pub struct TrayCatalog {
    pub unknown_node: String,
    pub timeout: String,
    pub starting_status: String,
    pub no_node_selected: String,
    pub load_balanced: String,
    pub auto_selected: String,
    pub direct: String,
    pub no_exit_selected: String,
    pub core_stopped: String,
    pub warning_prefix: String,
    pub running_prefix: String,
    pub untitled_rule: String,
    pub rule_more: String,
    pub open_window: String,
    pub system_proxy: String,
    pub tun_mode: String,
    pub disable_capture: String,
    pub switch_default_exit: String,
    pub no_nodes_available: String,
    pub test_latency: String,
    pub quit: String,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
#[allow(dead_code)]
pub struct TaskbarCatalog {
    pub not_running: String,
    pub no_listeners: String,
    pub deleted_suffix: String,
    pub deleted_only: String,
    pub unset: String,
    pub direct: String,
    pub unselected: String,
    pub close_menu: String,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
#[allow(dead_code)]
pub struct UpdaterCatalog {
    pub dialog_title: String,
    pub uac_note: String,
    pub dialog_body: String,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
#[allow(dead_code)]
pub struct FilePickerCatalog {
    pub dialog_title: String,
    pub unix_dialog_title: String,
    pub exe_filter: String,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
#[allow(dead_code)]
pub struct NotificationsCatalog {
    pub system_proxy_disconnected_title: String,
    pub system_proxy_disconnected_body: String,
    pub monitor: MonitorCatalog,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
#[allow(dead_code)]
pub struct MonitorCatalog {
    pub process_routing_user: String,
    pub reason_timeout: String,
    pub reason_failed: String,
    pub reason_over_limit: String,
    pub down_under_one_min: String,
    pub down_minutes: String,
    pub down_hours: String,
    pub down_hours_minutes: String,
    pub node_down_title: String,
    pub node_down_body: String,
    pub used_by_quote_open: String,
    pub used_by_quote_close: String,
    pub used_by_sep: String,
    pub node_down_used_by_suffix: String,
    pub merged_down_title: String,
    pub merged_list_sep: String,
    pub merged_etc_suffix: String,
    pub network_offline_title: String,
    pub network_offline_os_body: String,
    pub network_offline_probes_body: String,
    pub network_restored_title: String,
    pub network_restored_os_body: String,
    pub network_restored_probes_body: String,
    pub node_recovered_title: String,
    pub node_recovered_body: String,
}

const fn raw_locale_json(lang: ResolvedLanguage) -> &'static str {
    match lang {
        ResolvedLanguage::ZhCn => include_str!("../locales/zh-CN.json"),
        ResolvedLanguage::ZhTw => include_str!("../locales/zh-TW.json"),
        ResolvedLanguage::EnUs => include_str!("../locales/en-US.json"),
        ResolvedLanguage::RuRu => include_str!("../locales/ru-RU.json"),
        ResolvedLanguage::FaIr => include_str!("../locales/fa-IR.json"),
        ResolvedLanguage::TtRu => include_str!("../locales/tt-RU.json"),
        ResolvedLanguage::IdId => include_str!("../locales/id-ID.json"),
        ResolvedLanguage::Ar => include_str!("../locales/ar.json"),
        ResolvedLanguage::KoKr => include_str!("../locales/ko-KR.json"),
        ResolvedLanguage::TrTr => include_str!("../locales/tr-TR.json"),
        ResolvedLanguage::DeDe => include_str!("../locales/de-DE.json"),
        ResolvedLanguage::EsEs => include_str!("../locales/es-ES.json"),
        ResolvedLanguage::JaJp => include_str!("../locales/ja-JP.json"),
        ResolvedLanguage::PtBr => include_str!("../locales/pt-BR.json"),
    }
}

/// Returns the parsed OS native shell catalog for `lang`.
pub fn catalog(lang: ResolvedLanguage) -> &'static NativeCatalog {
    static CATALOGS: [OnceLock<NativeCatalog>; 14] = [
        OnceLock::new(),
        OnceLock::new(),
        OnceLock::new(),
        OnceLock::new(),
        OnceLock::new(),
        OnceLock::new(),
        OnceLock::new(),
        OnceLock::new(),
        OnceLock::new(),
        OnceLock::new(),
        OnceLock::new(),
        OnceLock::new(),
        OnceLock::new(),
        OnceLock::new(),
    ];
    let slot = &CATALOGS[lang.to_u8() as usize];
    slot.get_or_init(|| {
        serde_json::from_str(raw_locale_json(lang))
            .unwrap_or_else(|e| panic!("invalid native locale catalog {}: {e}", lang.as_tag()))
    })
}

/// Returns the OS native shell catalog for the current global (or thread-local test) language.
#[inline]
pub fn native() -> &'static NativeCatalog {
    catalog(current_lang())
}

/// Single-pass `{name}` variable substitution without recursive re-expansion.
pub fn fmt_vars(tpl: &str, vars: &[(&str, &str)]) -> String {
    let mut out = String::with_capacity(tpl.len() + 16);
    let mut rest = tpl;
    while let Some(open) = rest.find('{') {
        out.push_str(&rest[..open]);
        let after_open = &rest[open + 1..];
        if let Some(close) = after_open.find('}') {
            let key = &after_open[..close];
            if !key.is_empty() && key.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_') {
                if let Some((_, val)) = vars.iter().find(|(k, _)| *k == key) {
                    out.push_str(val);
                    rest = &after_open[close + 1..];
                    continue;
                }
            }
        }
        out.push('{');
        rest = after_open;
    }
    out.push_str(rest);
    out
}

/// User-selected language preference persisted in `ui-preferences.json`.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash, Serialize, Deserialize, specta::Type)]
pub enum Language {
    #[default]
    Auto,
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

#[cfg(not(test))]
mod state {
    use super::ResolvedLanguage;
    use std::sync::atomic::{AtomicU8, Ordering};

    static GLOBAL_LANG: AtomicU8 = AtomicU8::new(ResolvedLanguage::ZhCn.to_u8());

    pub fn current_lang() -> ResolvedLanguage {
        ResolvedLanguage::from_u8(GLOBAL_LANG.load(Ordering::Relaxed))
    }

    pub fn set_global(lang: ResolvedLanguage) {
        GLOBAL_LANG.store(lang.to_u8(), Ordering::Relaxed);
    }
}

#[cfg(test)]
mod state {
    use super::ResolvedLanguage;
    use std::cell::Cell;

    thread_local! {
        static TEST_LANG: Cell<ResolvedLanguage> = const { Cell::new(ResolvedLanguage::ZhCn) };
    }

    pub fn current_lang() -> ResolvedLanguage {
        TEST_LANG.with(Cell::get)
    }

    pub fn set_global(lang: ResolvedLanguage) {
        TEST_LANG.with(|cell| cell.set(lang));
    }

    pub fn with_lang<R>(lang: ResolvedLanguage, f: impl FnOnce() -> R) -> R {
        TEST_LANG.with(|cell| {
            let prev = cell.replace(lang);
            struct Guard<'a>(&'a Cell<ResolvedLanguage>, ResolvedLanguage);
            impl Drop for Guard<'_> {
                fn drop(&mut self) {
                    self.0.set(self.1);
                }
            }
            let _guard = Guard(cell, prev);
            f()
        })
    }
}

pub use state::{current_lang, set_global};
#[cfg(test)]
pub use state::with_lang;

/// Maps any BCP-47 or POSIX locale tag to `ResolvedLanguage`.
/// Distinguishes `zh-Hans` (`ZhCn`) from `zh-Hant` / `zh-TW` / `zh-HK` / `zh-MO` (`ZhTw`),
/// maps all 14 supported languages, and falls back to `EnUs` for unsupported tags.
pub fn parse_locale_tag(tag: &str) -> ResolvedLanguage {
    ResolvedLanguage::from_tag(tag).unwrap_or(ResolvedLanguage::EnUs)
}

fn is_c_or_posix(value: &str) -> bool {
    let base = value
        .trim()
        .split(['.', '@'])
        .next()
        .unwrap_or("")
        .to_ascii_uppercase();
    base == "C" || base == "POSIX"
}

fn non_empty(value: Option<&str>) -> Option<&str> {
    value.map(str::trim).filter(|s| !s.is_empty())
}

/// Pure POSIX/Linux locale resolution following gettext precedence:
/// `LC_ALL` -> `LC_MESSAGES` -> `LANGUAGE` (colon-separated, ignored if `LC_ALL`/`LANG` is `C`/`POSIX`) -> `LANG`.
pub fn resolve_locale_from_env(
    lc_all: Option<&str>,
    lc_messages: Option<&str>,
    language: Option<&str>,
    lang: Option<&str>,
) -> Option<ResolvedLanguage> {
    if let Some(v) = non_empty(lc_all) {
        if is_c_or_posix(v) {
            return Some(ResolvedLanguage::EnUs);
        }
        return Some(parse_locale_tag(v));
    }

    let c_lang = non_empty(lang).is_some_and(is_c_or_posix);
    let effective_messages = non_empty(lc_messages);
    if let Some(v) = effective_messages {
        if is_c_or_posix(v) {
            return Some(ResolvedLanguage::EnUs);
        }
    }

    if !c_lang {
        if let Some(list) = non_empty(language) {
            let mut had_any = false;
            for item in list.split(':').map(str::trim).filter(|s| !s.is_empty()) {
                had_any = true;
                if is_c_or_posix(item) {
                    return Some(ResolvedLanguage::EnUs);
                }
                if let Some(resolved) = ResolvedLanguage::from_tag(item) {
                    return Some(resolved);
                }
            }
            if had_any && effective_messages.is_none() && non_empty(lang).is_none() {
                return Some(ResolvedLanguage::EnUs);
            }
        }
    }

    if let Some(v) = effective_messages {
        return Some(parse_locale_tag(v));
    }

    non_empty(lang).map(parse_locale_tag)
}

/// Detects the OS UI language across Windows, macOS, and Linux.
pub fn detect_system_language() -> ResolvedLanguage {
    #[cfg(target_os = "linux")]
    {
        let lc_all = std::env::var("LC_ALL").ok();
        let lc_messages = std::env::var("LC_MESSAGES").ok();
        let language = std::env::var("LANGUAGE").ok();
        let lang = std::env::var("LANG").ok();
        if let Some(resolved) = resolve_locale_from_env(
            lc_all.as_deref(),
            lc_messages.as_deref(),
            language.as_deref(),
            lang.as_deref(),
        ) {
            return resolved;
        }
    }

    sys_locale::get_locales()
        .find_map(|tag| ResolvedLanguage::from_tag(&tag))
        .unwrap_or(ResolvedLanguage::EnUs)
}

/// Resolves a user `Language` preference into a concrete `ResolvedLanguage`.
pub fn resolve_language(pref: Language) -> ResolvedLanguage {
    match pref {
        Language::Auto => detect_system_language(),
        Language::ZhCn => ResolvedLanguage::ZhCn,
        Language::ZhTw => ResolvedLanguage::ZhTw,
        Language::EnUs => ResolvedLanguage::EnUs,
        Language::RuRu => ResolvedLanguage::RuRu,
        Language::FaIr => ResolvedLanguage::FaIr,
        Language::TtRu => ResolvedLanguage::TtRu,
        Language::IdId => ResolvedLanguage::IdId,
        Language::Ar => ResolvedLanguage::Ar,
        Language::KoKr => ResolvedLanguage::KoKr,
        Language::TrTr => ResolvedLanguage::TrTr,
        Language::DeDe => ResolvedLanguage::DeDe,
        Language::EsEs => ResolvedLanguage::EsEs,
        Language::JaJp => ResolvedLanguage::JaJp,
        Language::PtBr => ResolvedLanguage::PtBr,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_locale_tag_handles_all_14_languages_and_chinese_scripts() {
        for zh_cn in ["zh", "zh-CN", "zh_CN", "zh_CN.UTF-8", "zh-Hans", "zh-Hans-CN", "zh-SG"] {
            assert_eq!(parse_locale_tag(zh_cn), ResolvedLanguage::ZhCn, "{zh_cn}");
        }
        for zh_tw in ["zh-Hant", "zh-Hant-TW", "zh-Hant-HK", "zh-TW", "zh_TW.UTF-8", "ZH-HK", "zh_MO"] {
            assert_eq!(parse_locale_tag(zh_tw), ResolvedLanguage::ZhTw, "{zh_tw}");
        }
        for (tag, want) in [
            ("en", ResolvedLanguage::EnUs),
            ("en-US", ResolvedLanguage::EnUs),
            ("en_US.UTF-8", ResolvedLanguage::EnUs),
            ("en-GB", ResolvedLanguage::EnUs),
            ("ru", ResolvedLanguage::RuRu),
            ("ru_RU.UTF-8", ResolvedLanguage::RuRu),
            ("fa", ResolvedLanguage::FaIr),
            ("fa-IR", ResolvedLanguage::FaIr),
            ("tt", ResolvedLanguage::TtRu),
            ("tt_RU.UTF-8", ResolvedLanguage::TtRu),
            ("id", ResolvedLanguage::IdId),
            ("id-ID", ResolvedLanguage::IdId),
            ("ar", ResolvedLanguage::Ar),
            ("ar-SA", ResolvedLanguage::Ar),
            ("ko", ResolvedLanguage::KoKr),
            ("ko_KR.UTF-8", ResolvedLanguage::KoKr),
            ("tr", ResolvedLanguage::TrTr),
            ("tr-TR", ResolvedLanguage::TrTr),
            ("de", ResolvedLanguage::DeDe),
            ("de_DE.UTF-8", ResolvedLanguage::DeDe),
            ("es", ResolvedLanguage::EsEs),
            ("es-419", ResolvedLanguage::EsEs),
            ("ja", ResolvedLanguage::JaJp),
            ("ja_JP.UTF-8", ResolvedLanguage::JaJp),
            ("pt", ResolvedLanguage::PtBr),
            ("pt-BR", ResolvedLanguage::PtBr),
            ("pt-PT", ResolvedLanguage::PtBr),
            ("fr-FR", ResolvedLanguage::EnUs),
            ("C", ResolvedLanguage::EnUs),
            ("POSIX", ResolvedLanguage::EnUs),
            ("C.UTF-8", ResolvedLanguage::EnUs),
            ("", ResolvedLanguage::EnUs),
        ] {
            assert_eq!(parse_locale_tag(tag), want, "{tag}");
        }
    }

    #[test]
    fn resolve_language_maps_all_explicit_preferences() {
        for (pref, want) in [
            (Language::ZhCn, ResolvedLanguage::ZhCn),
            (Language::ZhTw, ResolvedLanguage::ZhTw),
            (Language::EnUs, ResolvedLanguage::EnUs),
            (Language::RuRu, ResolvedLanguage::RuRu),
            (Language::FaIr, ResolvedLanguage::FaIr),
            (Language::TtRu, ResolvedLanguage::TtRu),
            (Language::IdId, ResolvedLanguage::IdId),
            (Language::Ar, ResolvedLanguage::Ar),
            (Language::KoKr, ResolvedLanguage::KoKr),
            (Language::TrTr, ResolvedLanguage::TrTr),
            (Language::DeDe, ResolvedLanguage::DeDe),
            (Language::EsEs, ResolvedLanguage::EsEs),
            (Language::JaJp, ResolvedLanguage::JaJp),
            (Language::PtBr, ResolvedLanguage::PtBr),
        ] {
            assert_eq!(resolve_language(pref), want, "{pref:?}");
        }
    }

    #[test]
    fn linux_env_precedence_and_posix_fallback() {
        assert_eq!(
            resolve_locale_from_env(Some("zh_CN.UTF-8"), Some("en_US.UTF-8"), Some("en"), Some("en_US")),
            Some(ResolvedLanguage::ZhCn)
        );
        // LC_ALL=C overrides LANGUAGE
        assert_eq!(
            resolve_locale_from_env(Some("C"), None, Some("zh_CN:en"), Some("zh_CN.UTF-8")),
            Some(ResolvedLanguage::EnUs)
        );
        // LANG=C.UTF-8 ignores LANGUAGE per gettext rules
        assert_eq!(
            resolve_locale_from_env(None, None, Some("zh_CN:en"), Some("C.UTF-8")),
            Some(ResolvedLanguage::EnUs)
        );
        // LANG=POSIX ignores LANGUAGE
        assert_eq!(
            resolve_locale_from_env(None, None, Some("zh_CN:en"), Some("POSIX")),
            Some(ResolvedLanguage::EnUs)
        );
        // Normal LANG allows LANGUAGE to win, skipping unsupported entries
        assert_eq!(
            resolve_locale_from_env(None, None, Some("fr:tt_RU:en"), Some("en_US.UTF-8")),
            Some(ResolvedLanguage::TtRu)
        );
        // Empty LANGUAGE falls through to LC_MESSAGES then LANG (distinguishing zh-TW)
        assert_eq!(
            resolve_locale_from_env(None, Some("zh_TW.UTF-8"), Some(""), Some("en_US.UTF-8")),
            Some(ResolvedLanguage::ZhTw)
        );
        assert_eq!(
            resolve_locale_from_env(None, None, None, Some("ja_JP.UTF-8")),
            Some(ResolvedLanguage::JaJp)
        );
        assert_eq!(resolve_locale_from_env(None, None, None, None), None);
    }

    #[test]
    fn test_lang_is_thread_local_and_defaults_to_zh_cn() {
        assert_eq!(current_lang(), ResolvedLanguage::ZhCn);
        for lang in ResolvedLanguage::ALL {
            let out = with_lang(lang, || {
                assert_eq!(current_lang(), lang);
                lang.as_tag()
            });
            assert_eq!(out, lang.as_tag());
            assert_eq!(current_lang(), ResolvedLanguage::ZhCn);
        }
    }

    fn extract_placeholders(s: &str) -> std::collections::BTreeSet<String> {
        let mut set = std::collections::BTreeSet::new();
        let mut rest = s;
        while let Some(open) = rest.find('{') {
            let after = &rest[open + 1..];
            if let Some(close) = after.find('}') {
                let key = &after[..close];
                if !key.is_empty() && key.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_') {
                    set.insert(key.to_string());
                    rest = &after[close + 1..];
                    continue;
                }
            }
            rest = after;
        }
        set
    }

    fn collect_leaves(val: &serde_json::Value, prefix: &str, out: &mut std::collections::BTreeMap<String, String>) {
        match val {
            serde_json::Value::Object(map) => {
                for (k, v) in map {
                    let next = if prefix.is_empty() { k.clone() } else { format!("{prefix}.{k}") };
                    collect_leaves(v, &next, out);
                }
            }
            serde_json::Value::String(s) => {
                out.insert(prefix.to_string(), s.clone());
            }
            other => panic!("unexpected non-string leaf at {prefix}: {other:?}"),
        }
    }

    #[test]
    fn all_14_native_catalogs_parse_non_empty_with_matching_placeholders() {
        let mut base_leaves = std::collections::BTreeMap::new();
        let base_json: serde_json::Value = serde_json::from_str(raw_locale_json(ResolvedLanguage::ZhCn)).unwrap();
        collect_leaves(&base_json, "", &mut base_leaves);
        assert!(!base_leaves.is_empty());

        for lang in ResolvedLanguage::ALL {
            // Forces strict NativeCatalog deserialization (#[serde(deny_unknown_fields)]).
            let parsed = catalog(lang);
            assert!(!parsed.admin_required.trim().is_empty(), "{lang:?}");

            let val: serde_json::Value = serde_json::from_str(raw_locale_json(lang)).unwrap();
            let mut leaves = std::collections::BTreeMap::new();
            collect_leaves(&val, "", &mut leaves);
            assert_eq!(
                leaves.keys().collect::<Vec<_>>(),
                base_leaves.keys().collect::<Vec<_>>(),
                "key mismatch in {}",
                lang.as_tag()
            );
            for (key, text) in &leaves {
                assert!(
                    !text.trim().is_empty(),
                    "empty value for {key} in {}",
                    lang.as_tag()
                );
                let got = extract_placeholders(text);
                if key == "tray.rule_more" {
                    assert!(
                        got.contains("first")
                            && (got.contains("count") || got.contains("more"))
                            && got.iter().all(|p| matches!(p.as_str(), "first" | "count" | "more")),
                        "invalid placeholders {got:?} for {key} in {}",
                        lang.as_tag()
                    );
                } else {
                    let want = extract_placeholders(&base_leaves[key]);
                    assert_eq!(
                        got,
                        want,
                        "placeholder mismatch for {key} in {}: got {got:?}, want {want:?}",
                        lang.as_tag()
                    );
                }
            }
        }
    }

    #[test]
    fn fmt_vars_substitutes_single_pass_without_recursion() {
        let rendered = fmt_vars(
            "Hello {name}, note: {note}, literal {unknown}!",
            &[("name", "{note}"), ("note", "UAC")],
        );
        assert_eq!(rendered, "Hello {note}, note: UAC, literal {unknown}!");
    }
}

//! Backend internationalization base: language preference, cross-platform OS locale detection,
//! and test-isolated current language state.

use serde::{Deserialize, Serialize};
pub use routa_procsvc_proto::{Localized, ResolvedLanguage};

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

/// Selects the localized string literal for the given `ResolvedLanguage`.
#[inline]
pub const fn t_in(lang: ResolvedLanguage, texts: Localized<&'static str>) -> &'static str {
    texts.get(lang)
}

/// Selects the localized string literal for the current global (or thread-local test) language.
#[inline]
pub fn t(texts: Localized<&'static str>) -> &'static str {
    t_in(current_lang(), texts)
}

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
}

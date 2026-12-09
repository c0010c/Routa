//! Backend internationalization base: language preference, cross-platform OS locale detection,
//! and test-isolated current language state.

use serde::{Deserialize, Serialize};
pub use routa_procsvc_proto::ResolvedLanguage;

/// User-selected language preference persisted in `ui-preferences.json`.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash, Serialize, Deserialize, specta::Type)]
pub enum Language {
    #[default]
    Auto,
    ZhCn,
    EnUs,
}

#[cfg(not(test))]
mod state {
    use super::ResolvedLanguage;
    use std::sync::atomic::{AtomicU8, Ordering};

    const ZH_CN: u8 = 0;
    const EN_US: u8 = 1;

    static GLOBAL_LANG: AtomicU8 = AtomicU8::new(ZH_CN);

    pub fn current_lang() -> ResolvedLanguage {
        match GLOBAL_LANG.load(Ordering::Relaxed) {
            EN_US => ResolvedLanguage::EnUs,
            _ => ResolvedLanguage::ZhCn,
        }
    }

    pub fn set_global(lang: ResolvedLanguage) {
        let code = match lang {
            ResolvedLanguage::ZhCn => ZH_CN,
            ResolvedLanguage::EnUs => EN_US,
        };
        GLOBAL_LANG.store(code, Ordering::Relaxed);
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
pub fn t_in(lang: ResolvedLanguage, zh: &'static str, en: &'static str) -> &'static str {
    match lang {
        ResolvedLanguage::ZhCn => zh,
        ResolvedLanguage::EnUs => en,
    }
}

/// Selects the localized string literal for the current global (or thread-local test) language.
#[inline]
pub fn t(zh: &'static str, en: &'static str) -> &'static str {
    t_in(current_lang(), zh, en)
}

/// Maps any BCP-47 or POSIX locale tag to `ResolvedLanguage`.
/// Chinese variants (`zh`, `zh-CN`, `zh_CN.UTF-8`, `zh-Hans`, `zh-Hant`, etc.) map to `ZhCn`;
/// all other locales map to `EnUs`.
pub fn parse_locale_tag(tag: &str) -> ResolvedLanguage {
    let trimmed = tag.trim();
    let base = trimmed
        .split(['.', '@'])
        .next()
        .unwrap_or("")
        .to_ascii_lowercase();
    if base == "zh" || base.starts_with("zh-") || base.starts_with("zh_") {
        ResolvedLanguage::ZhCn
    } else {
        ResolvedLanguage::EnUs
    }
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
            if let Some(first) = list.split(':').map(str::trim).find(|s| !s.is_empty()) {
                return Some(parse_locale_tag(first));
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

    sys_locale::get_locale()
        .as_deref()
        .map(parse_locale_tag)
        .unwrap_or(ResolvedLanguage::EnUs)
}

/// Resolves a user `Language` preference into a concrete `ResolvedLanguage`.
pub fn resolve_language(pref: Language) -> ResolvedLanguage {
    match pref {
        Language::Auto => detect_system_language(),
        Language::ZhCn => ResolvedLanguage::ZhCn,
        Language::EnUs => ResolvedLanguage::EnUs,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_locale_tag_handles_chinese_and_english_variants() {
        for zh in ["zh", "zh-CN", "zh_CN", "zh_CN.UTF-8", "zh-Hans", "zh-Hans-CN", "zh-Hant-TW", "ZH-HK"] {
            assert_eq!(parse_locale_tag(zh), ResolvedLanguage::ZhCn, "{zh}");
        }
        for en in ["en", "en-US", "en_US.UTF-8", "en-GB", "ja-JP", "C", "POSIX", "C.UTF-8", ""] {
            assert_eq!(parse_locale_tag(en), ResolvedLanguage::EnUs, "{en}");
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
        // Normal LANG allows LANGUAGE to win
        assert_eq!(
            resolve_locale_from_env(None, None, Some("zh_CN:en"), Some("en_US.UTF-8")),
            Some(ResolvedLanguage::ZhCn)
        );
        // Empty LANGUAGE falls through to LC_MESSAGES then LANG
        assert_eq!(
            resolve_locale_from_env(None, Some("zh_TW.UTF-8"), Some(""), Some("en_US.UTF-8")),
            Some(ResolvedLanguage::ZhCn)
        );
        assert_eq!(
            resolve_locale_from_env(None, None, None, Some("en_US.UTF-8")),
            Some(ResolvedLanguage::EnUs)
        );
        assert_eq!(resolve_locale_from_env(None, None, None, None), None);
    }

    #[test]
    fn test_lang_is_thread_local_and_defaults_to_zh_cn() {
        assert_eq!(current_lang(), ResolvedLanguage::ZhCn);
        let out = with_lang(ResolvedLanguage::EnUs, || {
            assert_eq!(current_lang(), ResolvedLanguage::EnUs);
            42
        });
        assert_eq!(out, 42);
        assert_eq!(current_lang(), ResolvedLanguage::ZhCn);
    }
}

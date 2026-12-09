import type { Locale } from "@douyinfe/semi-ui-19/lib/es/locale/interface";
import semiEnUs from "@douyinfe/semi-ui-19/lib/es/locale/source/en_US";
import semiZhCn from "@douyinfe/semi-ui-19/lib/es/locale/source/zh_CN";
import i18next from "i18next";
import { initReactI18next } from "react-i18next";
import type { ResolvedLanguage } from "../bindings";

import zhCnApps from "./locales/zh-CN/apps.json";
import zhCnCommon from "./locales/zh-CN/common.json";
import zhCnConnections from "./locales/zh-CN/connections.json";
import zhCnDiagnostics from "./locales/zh-CN/diagnostics.json";
import zhCnListeners from "./locales/zh-CN/listeners.json";
import zhCnLogs from "./locales/zh-CN/logs.json";
import zhCnNodes from "./locales/zh-CN/nodes.json";
import zhCnOverview from "./locales/zh-CN/overview.json";
import zhCnProcessRouting from "./locales/zh-CN/processRouting.json";
import zhCnSettings from "./locales/zh-CN/settings.json";
import zhCnSubscriptions from "./locales/zh-CN/subscriptions.json";
import zhCnValidation from "./locales/zh-CN/validation.json";

import enUsApps from "./locales/en-US/apps.json";
import enUsCommon from "./locales/en-US/common.json";
import enUsConnections from "./locales/en-US/connections.json";
import enUsDiagnostics from "./locales/en-US/diagnostics.json";
import enUsListeners from "./locales/en-US/listeners.json";
import enUsLogs from "./locales/en-US/logs.json";
import enUsNodes from "./locales/en-US/nodes.json";
import enUsOverview from "./locales/en-US/overview.json";
import enUsProcessRouting from "./locales/en-US/processRouting.json";
import enUsSettings from "./locales/en-US/settings.json";
import enUsSubscriptions from "./locales/en-US/subscriptions.json";
import enUsValidation from "./locales/en-US/validation.json";

export const RESOLVED_LANG_STORAGE_KEY = "routa.resolvedLang";

/**
 * Only zh-CN (test/default baseline) and en-US (fallback) are bundled in the
 * main entry chunk; the remaining 12 locales are preloaded on demand per
 * language chunk before first React mount or before switching languages.
 */
export const resources = {
  "zh-CN": {
    common: zhCnCommon,
    validation: zhCnValidation,
    overview: zhCnOverview,
    listeners: zhCnListeners,
    apps: zhCnApps,
    processRouting: zhCnProcessRouting,
    subscriptions: zhCnSubscriptions,
    nodes: zhCnNodes,
    connections: zhCnConnections,
    logs: zhCnLogs,
    settings: zhCnSettings,
    diagnostics: zhCnDiagnostics,
  },
  "en-US": {
    common: enUsCommon,
    validation: enUsValidation,
    overview: enUsOverview,
    listeners: enUsListeners,
    apps: enUsApps,
    processRouting: enUsProcessRouting,
    subscriptions: enUsSubscriptions,
    nodes: enUsNodes,
    connections: enUsConnections,
    logs: enUsLogs,
    settings: enUsSettings,
    diagnostics: enUsDiagnostics,
  },
} as const;

export const SUPPORTED_LOCALES = [
  "en-US",
  "ru-RU",
  "zh-CN",
  "fa-IR",
  "tt-RU",
  "id-ID",
  "ar",
  "ko-KR",
  "tr-TR",
  "de-DE",
  "es-ES",
  "ja-JP",
  "zh-TW",
  "pt-BR",
] as const;

export type AppLocale = (typeof SUPPORTED_LOCALES)[number];
export type AppNamespace = keyof (typeof resources)["zh-CN"];

export const APP_NAMESPACES = Object.keys(resources["zh-CN"]) as AppNamespace[];
export const RTL_LOCALES: ReadonlySet<AppLocale> = new Set(["ar", "fa-IR"]);

export const RESOLVED_TO_LOCALE: Record<ResolvedLanguage, AppLocale> = {
  ZhCn: "zh-CN",
  ZhTw: "zh-TW",
  EnUs: "en-US",
  RuRu: "ru-RU",
  FaIr: "fa-IR",
  TtRu: "tt-RU",
  IdId: "id-ID",
  Ar: "ar",
  KoKr: "ko-KR",
  TrTr: "tr-TR",
  DeDe: "de-DE",
  EsEs: "es-ES",
  JaJp: "ja-JP",
  PtBr: "pt-BR",
};

export const defaultNS: AppNamespace = "common";

type DynamicLocaleBundle = {
  messages: Record<AppNamespace, Record<string, unknown>>;
  semiLocale: Locale;
};

type DynamicLocale = Exclude<AppLocale, "zh-CN" | "en-US">;

const DYNAMIC_LOCALE_LOADERS: Record<DynamicLocale, () => Promise<DynamicLocaleBundle>> = {
  "ru-RU": () => import("./bundles/ru-RU"),
  "fa-IR": () => import("./bundles/fa-IR"),
  "tt-RU": () => import("./bundles/tt-RU"),
  "id-ID": () => import("./bundles/id-ID"),
  ar: () => import("./bundles/ar"),
  "ko-KR": () => import("./bundles/ko-KR"),
  "tr-TR": () => import("./bundles/tr-TR"),
  "de-DE": () => import("./bundles/de-DE"),
  "es-ES": () => import("./bundles/es-ES"),
  "ja-JP": () => import("./bundles/ja-JP"),
  "zh-TW": () => import("./bundles/zh-TW"),
  "pt-BR": () => import("./bundles/pt-BR"),
};

const semiLocaleRegistry: Partial<Record<AppLocale, Locale>> = {
  "zh-CN": semiZhCn,
  "en-US": semiEnUs,
};

const inFlightLoads: Partial<Record<AppLocale, Promise<void>>> = {};

export function isLocaleLoaded(locale: AppLocale): boolean {
  return Boolean(semiLocaleRegistry[locale]);
}

export function getSemiLocale(locale: string): Locale {
  return semiLocaleRegistry[locale as AppLocale] ?? semiZhCn;
}

export function ensureLocaleLoaded(locale: AppLocale): Promise<void> {
  if (isLocaleLoaded(locale)) {
    return Promise.resolve();
  }
  const existing = inFlightLoads[locale];
  if (existing) {
    return existing;
  }
  const loader = DYNAMIC_LOCALE_LOADERS[locale as DynamicLocale];
  if (!loader) {
    return Promise.resolve();
  }
  const promise = loader()
    .then((bundle) => {
      for (const ns of APP_NAMESPACES) {
        i18next.addResourceBundle(locale, ns, bundle.messages[ns], true, true);
      }
      semiLocaleRegistry[locale] = bundle.semiLocale;
    })
    .finally(() => {
      delete inFlightLoads[locale];
    });
  inFlightLoads[locale] = promise;
  return promise;
}

export function isRtlLocale(locale: string): boolean {
  const primary = locale.trim().toLowerCase().split(/[-_.@]/)[0];
  return primary === "ar" || primary === "fa";
}

export function isResolvedLanguage(value: unknown): value is ResolvedLanguage {
  return typeof value === "string" && Object.prototype.hasOwnProperty.call(RESOLVED_TO_LOCALE, value);
}

export function resolvedToLocale(lang: ResolvedLanguage): AppLocale {
  return RESOLVED_TO_LOCALE[lang] ?? "zh-CN";
}

function tryLocaleTagToResolved(locale: string): ResolvedLanguage | undefined {
  const base = locale.trim().split(/[.@]/)[0] ?? "";
  if (!base) return undefined;
  const parts = base
    .split(/[-_]/)
    .filter(Boolean)
    .map((s) => s.toLowerCase());
  const primary = parts[0];
  if (!primary) return undefined;
  const rest = parts.slice(1);
  switch (primary) {
    case "zh":
      if (rest.includes("hans")) return "ZhCn";
      if (rest.some((s) => s === "hant" || s === "tw" || s === "hk" || s === "mo")) {
        return "ZhTw";
      }
      return "ZhCn";
    case "en":
      return "EnUs";
    case "ru":
      return "RuRu";
    case "fa":
      return "FaIr";
    case "tt":
      return "TtRu";
    case "id":
    case "in":
      return "IdId";
    case "ar":
      return "Ar";
    case "ko":
      return "KoKr";
    case "tr":
      return "TrTr";
    case "de":
      return "DeDe";
    case "es":
      return "EsEs";
    case "ja":
      return "JaJp";
    case "pt":
      return "PtBr";
    default:
      return undefined;
  }
}

export function localeToResolved(locale: string): ResolvedLanguage {
  return tryLocaleTagToResolved(locale) ?? "EnUs";
}

const SUPPORTED_LOCALE_SET: ReadonlySet<string> = new Set(SUPPORTED_LOCALES);

function isSupportedLocale(value: string): value is AppLocale {
  return SUPPORTED_LOCALE_SET.has(value);
}

function detectInitialLocale(): AppLocale {
  if (typeof window !== "undefined") {
    try {
      const cached = window.localStorage.getItem(RESOLVED_LANG_STORAGE_KEY);
      if (cached) {
        if (isSupportedLocale(cached)) return cached;
        if (cached in RESOLVED_TO_LOCALE) {
          return RESOLVED_TO_LOCALE[cached as ResolvedLanguage];
        }
        const parsed = tryLocaleTagToResolved(cached);
        if (parsed) return RESOLVED_TO_LOCALE[parsed];
      }
    } catch {
      // Ignore storage errors (e.g. restricted webview or test environment).
    }
    const navList =
      window.navigator?.languages?.length
        ? window.navigator.languages
        : window.navigator?.language
          ? [window.navigator.language]
          : [];
    for (const tag of navList) {
      const matched = tryLocaleTagToResolved(tag);
      if (matched) return RESOLVED_TO_LOCALE[matched];
    }
    if (navList.length > 0) {
      return "en-US";
    }
  }
  return "zh-CN";
}

function applyDocumentLang(locale: AppLocale): void {
  if (typeof document !== "undefined" && document.documentElement) {
    document.documentElement.lang = locale;
    document.documentElement.dir = isRtlLocale(locale) ? "rtl" : "ltr";
  }
}

export const initialLocale: AppLocale = detectInitialLocale();
const syncInitLocale: AppLocale = isLocaleLoaded(initialLocale) ? initialLocale : "en-US";
applyDocumentLang(initialLocale);

void i18next.use(initReactI18next).init({
  resources: {
    "zh-CN": { ...resources["zh-CN"] },
    "en-US": { ...resources["en-US"] },
  },
  lng: syncInitLocale,
  fallbackLng: "en-US",
  defaultNS,
  ns: APP_NAMESPACES,
  interpolation: {
    escapeValue: false,
  },
  react: {
    useSuspense: false,
  },
});

let syncSeq = 0;

export async function ensureInitialLocaleLoaded(): Promise<void> {
  if (!isLocaleLoaded(initialLocale)) {
    await ensureLocaleLoaded(initialLocale);
  }
  if (syncSeq === 0) {
    applyDocumentLang(initialLocale);
    if (i18next.language !== initialLocale) {
      await i18next.changeLanguage(initialLocale);
    }
  }
}

export function syncResolvedLanguage(lang: ResolvedLanguage): Promise<void> {
  const seq = ++syncSeq;
  const locale = resolvedToLocale(lang);
  if (typeof window !== "undefined") {
    try {
      window.localStorage.setItem(RESOLVED_LANG_STORAGE_KEY, locale);
    } catch {
      // Ignore storage write errors.
    }
  }
  if (isLocaleLoaded(locale)) {
    applyDocumentLang(locale);
    if (i18next.language !== locale) {
      void i18next.changeLanguage(locale);
    }
    return Promise.resolve();
  }
  return ensureLocaleLoaded(locale).then(async () => {
    if (seq !== syncSeq) return;
    applyDocumentLang(locale);
    if (i18next.language !== locale) {
      await i18next.changeLanguage(locale);
    }
  });
}

export default i18next;

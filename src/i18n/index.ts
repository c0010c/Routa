import i18next from "i18next";
import { initReactI18next } from "react-i18next";
import type { ResolvedLanguage } from "../bindings";

import zhCommon from "./locales/zh-CN/common.json";
import zhValidation from "./locales/zh-CN/validation.json";
import zhOverview from "./locales/zh-CN/overview.json";
import zhListeners from "./locales/zh-CN/listeners.json";
import zhApps from "./locales/zh-CN/apps.json";
import zhProcessRouting from "./locales/zh-CN/processRouting.json";
import zhSubscriptions from "./locales/zh-CN/subscriptions.json";
import zhNodes from "./locales/zh-CN/nodes.json";
import zhConnections from "./locales/zh-CN/connections.json";
import zhLogs from "./locales/zh-CN/logs.json";
import zhSettings from "./locales/zh-CN/settings.json";
import zhDiagnostics from "./locales/zh-CN/diagnostics.json";

import enCommon from "./locales/en-US/common.json";
import enValidation from "./locales/en-US/validation.json";
import enOverview from "./locales/en-US/overview.json";
import enListeners from "./locales/en-US/listeners.json";
import enApps from "./locales/en-US/apps.json";
import enProcessRouting from "./locales/en-US/processRouting.json";
import enSubscriptions from "./locales/en-US/subscriptions.json";
import enNodes from "./locales/en-US/nodes.json";
import enConnections from "./locales/en-US/connections.json";
import enLogs from "./locales/en-US/logs.json";
import enSettings from "./locales/en-US/settings.json";
import enDiagnostics from "./locales/en-US/diagnostics.json";

export const RESOLVED_LANG_STORAGE_KEY = "routa.resolvedLang";

export const resources = {
  "zh-CN": {
    common: zhCommon,
    validation: zhValidation,
    overview: zhOverview,
    listeners: zhListeners,
    apps: zhApps,
    processRouting: zhProcessRouting,
    subscriptions: zhSubscriptions,
    nodes: zhNodes,
    connections: zhConnections,
    logs: zhLogs,
    settings: zhSettings,
    diagnostics: zhDiagnostics,
  },
  "en-US": {
    common: enCommon,
    validation: enValidation,
    overview: enOverview,
    listeners: enListeners,
    apps: enApps,
    processRouting: enProcessRouting,
    subscriptions: enSubscriptions,
    nodes: enNodes,
    connections: enConnections,
    logs: enLogs,
    settings: enSettings,
    diagnostics: enDiagnostics,
  },
} as const;

export type AppLocale = keyof typeof resources;
export type AppNamespace = keyof (typeof resources)["zh-CN"];

export const defaultNS: AppNamespace = "common";

export function resolvedToLocale(lang: ResolvedLanguage): AppLocale {
  return lang === "EnUs" ? "en-US" : "zh-CN";
}

export function localeToResolved(locale: string): ResolvedLanguage {
  return /^en/i.test(locale) ? "EnUs" : "ZhCn";
}

function detectInitialLocale(): AppLocale {
  if (typeof window !== "undefined") {
    try {
      const cached = window.localStorage.getItem(RESOLVED_LANG_STORAGE_KEY);
      if (cached === "zh-CN" || cached === "en-US") return cached;
      if (cached === "ZhCn") return "zh-CN";
      if (cached === "EnUs") return "en-US";
    } catch {
      // Ignore storage errors (e.g. restricted webview or test environment).
    }
    const nav = window.navigator?.language ?? "";
    if (nav) {
      return /^zh/i.test(nav) ? "zh-CN" : "en-US";
    }
  }
  return "zh-CN";
}

function applyDocumentLang(locale: AppLocale): void {
  if (typeof document !== "undefined" && document.documentElement) {
    document.documentElement.lang = locale;
  }
}

const initialLocale = detectInitialLocale();
applyDocumentLang(initialLocale);

void i18next.use(initReactI18next).init({
  resources,
  lng: initialLocale,
  fallbackLng: "zh-CN",
  defaultNS,
  ns: Object.keys(resources["zh-CN"]) as AppNamespace[],
  interpolation: {
    escapeValue: false,
  },
  react: {
    useSuspense: false,
  },
});

export function syncResolvedLanguage(lang: ResolvedLanguage): void {
  const locale = resolvedToLocale(lang);
  if (i18next.language !== locale) {
    void i18next.changeLanguage(locale);
  }
  applyDocumentLang(locale);
  if (typeof window !== "undefined") {
    try {
      window.localStorage.setItem(RESOLVED_LANG_STORAGE_KEY, locale);
    } catch {
      // Ignore storage write errors.
    }
  }
}

export default i18next;

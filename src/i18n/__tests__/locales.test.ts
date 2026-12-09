import { beforeAll, describe, expect, it } from "vitest";
import i18n, {
  APP_NAMESPACES,
  ensureLocaleLoaded,
  getSemiLocale,
  isLocaleLoaded,
  isRtlLocale,
  localeToResolved,
  RESOLVED_LANG_STORAGE_KEY,
  RESOLVED_TO_LOCALE,
  resolvedToLocale,
  resources,
  SUPPORTED_LOCALES,
  syncResolvedLanguage,
  type AppLocale,
  type AppNamespace,
} from "../index";
import type { ResolvedLanguage } from "../../bindings";
import { fieldErrors } from "../../lib/validation";
import { applyOutcomeMessages } from "../../lib/format";

const EXPECTED_LOCALES: AppLocale[] = [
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
];

const EXPECTED_AUTONYMS = {
  enUs: "English",
  ruRu: "Русский",
  zhCn: "简体中文",
  faIr: "فارسی",
  ttRu: "Татар",
  idId: "Bahasa Indonesia",
  ar: "العربية",
  koKr: "한국어",
  trTr: "Türkçe",
  deDe: "Deutsch",
  esEs: "Español",
  jaJp: "日本語",
  zhTw: "繁體中文",
  ptBr: "Português",
} as const;

function flattenStrings(obj: unknown, prefix = ""): Record<string, string> {
  const out: Record<string, string> = {};
  if (typeof obj === "string") {
    out[prefix] = obj;
    return out;
  }
  if (obj && typeof obj === "object" && !Array.isArray(obj)) {
    for (const [k, v] of Object.entries(obj)) {
      const next = prefix ? `${prefix}.${k}` : k;
      Object.assign(out, flattenStrings(v, next));
    }
  }
  return out;
}

function extractPlaceholders(value: string): string[] {
  const matches = value.matchAll(/\{\{\s*([^}\s]+)\s*\}\}/g);
  return Array.from(new Set(Array.from(matches, (m) => m[1]))).sort();
}

beforeAll(async () => {
  await Promise.all(SUPPORTED_LOCALES.map((locale) => ensureLocaleLoaded(locale)));
});

describe("i18n locale parity guard", () => {
  const zhNamespaces = [...APP_NAMESPACES].sort() as AppNamespace[];

  it("keeps only zh-CN and en-US in the static entry resources and loads all 14 locales on demand", () => {
    expect(Object.keys(resources).sort()).toEqual(["en-US", "zh-CN"]);
    expect([...SUPPORTED_LOCALES].sort()).toEqual([...EXPECTED_LOCALES].sort());
    expect(zhNamespaces.length).toBe(12);

    for (const locale of SUPPORTED_LOCALES) {
      expect(isLocaleLoaded(locale), `${locale} should be loaded`).toBe(true);
      expect(getSemiLocale(locale), `${locale} semiLocale missing`).toBeTruthy();
      for (const ns of zhNamespaces) {
        expect(
          i18n.hasResourceBundle(locale, ns),
          `${locale}:${ns} resource bundle missing`,
        ).toBe(true);
      }
    }
  });

  for (const ns of zhNamespaces) {
    it(`namespace "${ns}" has identical keys, non-empty values, and matching placeholders across all 14 locales`, () => {
      const zhFlat = flattenStrings(i18n.getResourceBundle("zh-CN", ns));
      const zhKeys = Object.keys(zhFlat).sort();
      expect(zhKeys.length).toBeGreaterThan(0);

      for (const key of zhKeys) {
        expect(zhFlat[key].trim(), `zh-CN:${ns}.${key} must not be empty`).not.toBe("");
      }

      for (const locale of SUPPORTED_LOCALES) {
        if (locale === "zh-CN") continue;
        const flat = flattenStrings(i18n.getResourceBundle(locale, ns));
        const keys = Object.keys(flat).sort();
        expect(keys, `${locale}:${ns} key tree mismatch`).toEqual(zhKeys);

        for (const key of zhKeys) {
          expect(flat[key].trim(), `${locale}:${ns}.${key} must not be empty`).not.toBe("");
          expect(
            extractPlaceholders(flat[key]),
            `placeholder mismatch on ${locale}:${ns}.${key}`,
          ).toEqual(extractPlaceholders(zhFlat[key]));
        }
      }
    });
  }

  it("preserves literal '手动' prefix requirement and native language autonyms in all 14 locales", () => {
    for (const locale of SUPPORTED_LOCALES) {
      const validation = i18n.getResourceBundle(locale, "validation") as (typeof resources)["zh-CN"]["validation"];
      const reservedMsg = validation.nameProblem.ReservedManualPrefix;
      expect(reservedMsg, `${locale} must preserve literal "手动"`).toContain("手动");

      const settings = i18n.getResourceBundle(locale, "settings") as (typeof resources)["zh-CN"]["settings"];
      const languageSection = settings.language;
      for (const [k, expectedAutonym] of Object.entries(EXPECTED_AUTONYMS)) {
        expect(
          languageSection[k as keyof typeof EXPECTED_AUTONYMS],
          `${locale} autonym mismatch for settings.language.${k}`,
        ).toBe(expectedAutonym);
      }
    }
  });
});

describe("locale mapping and RTL helpers", () => {
  it("distinguishes zh-Hans vs zh-Hant and maps all 14 locale tags consistently", () => {
    for (const zhCn of ["zh", "zh-CN", "zh_CN.UTF-8", "zh-Hans", "zh-Hans-CN", "zh-SG"]) {
      expect(localeToResolved(zhCn), zhCn).toBe("ZhCn");
    }
    for (const zhTw of ["zh-Hant", "zh-Hant-TW", "zh-Hant-HK", "zh-TW", "zh_TW.UTF-8", "zh-HK", "zh-MO"]) {
      expect(localeToResolved(zhTw), zhTw).toBe("ZhTw");
    }
    for (const [tag, resolved] of [
      ["en", "EnUs"],
      ["en-US", "EnUs"],
      ["ru-RU", "RuRu"],
      ["fa", "FaIr"],
      ["fa-IR", "FaIr"],
      ["tt", "TtRu"],
      ["tt-RU", "TtRu"],
      ["id-ID", "IdId"],
      ["in", "IdId"],
      ["ar", "Ar"],
      ["ar-SA", "Ar"],
      ["ko-KR", "KoKr"],
      ["tr-TR", "TrTr"],
      ["de-DE", "DeDe"],
      ["es-419", "EsEs"],
      ["ja-JP", "JaJp"],
      ["pt-PT", "PtBr"],
      ["fr-FR", "EnUs"],
    ] as const) {
      expect(localeToResolved(tag), tag).toBe(resolved);
    }

    for (const [resolved, locale] of Object.entries(RESOLVED_TO_LOCALE) as [
      ResolvedLanguage,
      AppLocale,
    ][]) {
      expect(resolvedToLocale(resolved)).toBe(locale);
      expect(localeToResolved(locale)).toBe(resolved);
    }
  });

  it("identifies RTL locales exclusively for ar and fa", () => {
    for (const rtl of ["ar", "ar-EG", "fa", "fa-IR", "fa_IR"]) {
      expect(isRtlLocale(rtl), rtl).toBe(true);
    }
    for (const ltr of [
      "en-US",
      "ru-RU",
      "zh-CN",
      "tt-RU",
      "id-ID",
      "ko-KR",
      "tr-TR",
      "de-DE",
      "es-ES",
      "ja-JP",
      "zh-TW",
      "pt-BR",
    ]) {
      expect(isRtlLocale(ltr), ltr).toBe(false);
    }
  });
});

describe("runtime language switching", () => {
  it("switches i18n, document lang/dir, localStorage, and helpers across all 14 languages", async () => {
    await syncResolvedLanguage("EnUs");
    expect(i18n.language).toBe("en-US");
    expect(document.documentElement.lang).toBe("en-US");
    expect(document.documentElement.dir).toBe("ltr");
    expect(window.localStorage.getItem(RESOLVED_LANG_STORAGE_KEY)).toBe("en-US");
    expect(i18n.t("common:nav.settings")).toBe("Settings");
    expect(fieldErrors([{ InvalidName: { name: "", reason: "Empty" } }]).name).toBe(
      "Name cannot be empty",
    );
    expect(applyOutcomeMessages({ NotRunning: { start_error: null } })).toEqual([
      "Saved; will take effect when core starts",
    ]);

    for (const [resolved, locale] of Object.entries(RESOLVED_TO_LOCALE) as [
      ResolvedLanguage,
      AppLocale,
    ][]) {
      await syncResolvedLanguage(resolved);
      expect(i18n.language).toBe(locale);
      expect(document.documentElement.lang).toBe(locale);
      expect(document.documentElement.dir).toBe(isRtlLocale(locale) ? "rtl" : "ltr");
      expect(window.localStorage.getItem(RESOLVED_LANG_STORAGE_KEY)).toBe(locale);
      expect(i18n.t("common:nav.settings").trim()).not.toBe("");
      expect(fieldErrors([{ InvalidName: { name: "", reason: "Empty" } }]).name?.trim()).not.toBe(
        "",
      );
    }

    await syncResolvedLanguage("ZhCn");
    expect(i18n.language).toBe("zh-CN");
    expect(document.documentElement.lang).toBe("zh-CN");
    expect(document.documentElement.dir).toBe("ltr");
    expect(window.localStorage.getItem(RESOLVED_LANG_STORAGE_KEY)).toBe("zh-CN");
    expect(i18n.t("common:nav.settings")).toBe("设置");
    expect(fieldErrors([{ InvalidName: { name: "", reason: "Empty" } }]).name).toBe(
      "名称不能为空",
    );
    expect(applyOutcomeMessages({ NotRunning: { start_error: null } })).toEqual([
      "已保存，启动内核后生效",
    ]);
  });
});

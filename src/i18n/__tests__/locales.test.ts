import { describe, expect, it } from "vitest";
import i18n, { resources, RESOLVED_LANG_STORAGE_KEY, syncResolvedLanguage } from "../index";
import { fieldErrors } from "../../lib/validation";
import { applyOutcomeMessages } from "../../lib/format";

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

describe("i18n locale parity guard", () => {
  const zhNamespaces = Object.keys(resources["zh-CN"]).sort();
  const enNamespaces = Object.keys(resources["en-US"]).sort();

  it("has identical namespace sets for zh-CN and en-US", () => {
    expect(enNamespaces).toEqual(zhNamespaces);
    expect(zhNamespaces.length).toBe(12);
  });

  for (const ns of zhNamespaces) {
    it(`namespace "${ns}" has identical keys, non-empty values, and matching placeholders`, () => {
      const zhFlat = flattenStrings(resources["zh-CN"][ns as keyof (typeof resources)["zh-CN"]]);
      const enFlat = flattenStrings(resources["en-US"][ns as keyof (typeof resources)["en-US"]]);

      const zhKeys = Object.keys(zhFlat).sort();
      const enKeys = Object.keys(enFlat).sort();

      expect(enKeys).toEqual(zhKeys);
      expect(zhKeys.length).toBeGreaterThan(0);

      for (const key of zhKeys) {
        expect(zhFlat[key].trim(), `zh-CN:${ns}.${key} must not be empty`).not.toBe("");
        expect(enFlat[key].trim(), `en-US:${ns}.${key} must not be empty`).not.toBe("");
        expect(
          extractPlaceholders(enFlat[key]),
          `placeholder mismatch on ${ns}.${key}`,
        ).toEqual(extractPlaceholders(zhFlat[key]));
      }
    });
  }
});

describe("runtime language switching", () => {
  it("switches i18n, document lang, localStorage, and pure helper outputs between zh-CN and en-US", () => {
    syncResolvedLanguage("EnUs");
    expect(i18n.language).toBe("en-US");
    expect(document.documentElement.lang).toBe("en-US");
    expect(window.localStorage.getItem(RESOLVED_LANG_STORAGE_KEY)).toBe("en-US");
    expect(i18n.t("common:nav.settings")).toBe("Settings");
    expect(fieldErrors([{ InvalidName: { name: "", reason: "Empty" } }]).name).toBe(
      "Name cannot be empty",
    );
    expect(applyOutcomeMessages({ NotRunning: { start_error: null } })).toEqual([
      "Saved; will take effect when core starts",
    ]);

    syncResolvedLanguage("ZhCn");
    expect(i18n.language).toBe("zh-CN");
    expect(document.documentElement.lang).toBe("zh-CN");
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

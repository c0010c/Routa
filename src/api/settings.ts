import { useMutation, useQueryClient } from "@tanstack/react-query";
import { commands, type Model, type Settings, type SettingsOpError } from "../bindings";
import i18n from "../i18n";
import { unwrap } from "./client";

const SETTINGS_OP_CODES: ReadonlySet<SettingsOpError> = new Set([
  "ShuttingDown",
  "AutostartFailed",
  "WriteFailed",
  "WriteAndRollbackFailed",
]);

export function settingsSaveMessage(error: unknown) {
  const code = error instanceof Error ? error.message : "";
  if (SETTINGS_OP_CODES.has(code as SettingsOpError)) {
    return i18n.t(`settings:saveOpError.${code as SettingsOpError}`);
  }
  return i18n.t("settings:saveOpError.fallback");
}

/** Merge only the submitted fields into the committed model, never a form's drafts. */
export function useSettingsSave() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (patch: Partial<Settings>) => {
      await qc.cancelQueries({ queryKey: ["model"] });
      const model = qc.getQueryData<Model>(["model"]);
      if (!model) throw new Error(i18n.t("settings:saveOpError.notLoaded"));
      const settings = { ...model.settings, ...patch };
      const outcome = unwrap(await commands.saveSettings(settings));
      await qc.cancelQueries({ queryKey: ["model"] });
      qc.setQueryData<Model>(["model"], (current) => current ? { ...current, settings } : current);
      void qc.invalidateQueries({ queryKey: ["status"] });
      return outcome;
    },
    retry: false,
    scope: { id: "settings-save" },
  });
}

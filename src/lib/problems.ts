import { formatBackendText } from "../api/client";
import type { CoreState, Model, RuntimeStatus } from "../bindings";
import i18n from "../i18n";
import { applyOutcomeMessages, exitStatusLabel } from "./format";

function coreText(c: CoreState): string {
  if (c === "Stopped") return i18n.t("common:problems.coreStopped");
  if (c === "Starting") return i18n.t("common:problems.coreStarting");
  if (c === "Running") return i18n.t("common:problems.coreRunning");
  return i18n.t("common:problems.coreCrashed", {
    code: c.Crashed.exit_code ?? i18n.t("common:problems.unknownCode"),
  });
}

export function collectProblems(model: Model, status: RuntimeStatus): string[] {
  const out: string[] = [];
  if (status.core === "Stopped" || typeof status.core === "object") {
    out.push(i18n.t("common:problems.coreLine", { status: coreText(status.core) }));
  }
  const a = status.last_apply;
  if (a !== null && !("Reloaded" in a)) out.push(...applyOutcomeMessages(a));
  for (const [id, h] of Object.entries(status.health.exits)) {
    if (!h || h.status === "Ok") continue;
    const name = model.exits.find((e) => e.id === id)?.name ?? id;
    out.push(i18n.t("common:problems.exitLine", { name, status: exitStatusLabel(h.status).text }));
  }
  for (const f of status.failed_listeners) {
    out.push(i18n.t("common:problems.listenerPortBusy", { name: f.name, port: f.port }));
  }
  for (const s of model.subscriptions) {
    if (s.last_result && "Failed" in s.last_result) {
      out.push(
        i18n.t("common:problems.subscriptionFailed", {
          name: s.name,
          reason: formatBackendText(s.last_result.Failed.reason),
        }),
      );
    }
  }
  if (status.startup_error) {
    out.push(i18n.t("common:problems.startupError", { error: formatBackendText(status.startup_error) }));
  }
  if (status.save_error) {
    out.push(i18n.t("common:problems.saveError", { error: formatBackendText(status.save_error) }));
  }
  return out;
}

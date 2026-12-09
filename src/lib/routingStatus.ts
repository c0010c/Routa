import { formatBackendText } from "../api/client";
import type { ComponentState, GuardState, ProcRouteStatus } from "../bindings";
import i18n from "../i18n";

export function serviceLabel(component?: ComponentState) {
  if (!component) return i18n.t("common:routingStatus.checking");
  if (typeof component === "object") {
    return i18n.t("common:routingStatus.error", { message: formatBackendText(component.Error.message) });
  }
  return i18n.t(`common:routingStatus.${component}`);
}

export function guardLabel(guard?: GuardState) {
  if (!guard) return i18n.t("common:routingStatus.checking");
  if (typeof guard === "object") {
    return i18n.t("common:routingStatus.guardDegraded", { reason: formatBackendText(guard.Degraded.reason) });
  }
  switch (guard) {
    case "Active": return i18n.t("common:routingStatus.guardActive");
    case "Inactive": return i18n.t("common:routingStatus.guardInactive");
    case "Unsupported": return i18n.t("common:routingStatus.unsupported");
  }
}

export function tunLabel(status?: ProcRouteStatus) {
  if (!status) return i18n.t("common:routingStatus.checking");
  if (status.guard_state === "Unsupported") return i18n.t("common:routingStatus.unsupported");
  return status.tun_ready ? i18n.t("common:routingStatus.tunReady") : i18n.t("common:routingStatus.tunNotReady");
}

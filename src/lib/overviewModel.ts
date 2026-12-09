import { formatBackendText } from "../api/client";
import type {
  CaptureMode,
  ComponentState,
  CoreState,
  DelayResult,
  DesktopState,
  Exit,
  ExitMember,
  GroupStrategy,
  Listener,
  Model,
  NodeRef,
  ProxyMode,
  RuntimeStatus,
} from "../bindings";
import i18n from "../i18n";
import { applyOutcomeMessages } from "./format";
import { expandMembers, nodeLabel, nodeMissing, proxyNameOf } from "./refs";

export function resolveDefaultListenerId(
  desktop: Pick<DesktopState, "preferences"> | undefined,
): string | null {
  return desktop?.preferences.listener_id ?? null;
}

export function strategyLabelOf(strategy: GroupStrategy): string {
  return i18n.t(`overview:strategy.${strategy}`);
}

export const TYPE_LABEL = {
  Mixed: "Mixed",
  Http: "HTTP",
  Socks: "SOCKS5",
} as const;

export function proposePort(existing: Listener[]): number {
  const used = new Set(existing.map((l) => l.port));
  for (let p = 7881; p <= 65535; p++) {
    if (!used.has(p)) return p;
  }
  return 7881;
}

export interface OverviewProblem {
  id: string;
  severity: "error" | "warning";
  category: "core" | "port" | "subscription" | "component" | "monitor";
  title: string;
  detail: string;
  actionLabel: string;
  targetPath?: string;
  subscriptionId?: string;
  listenerId?: string;
}

export function collectOverviewProblems(params: {
  model: Model | undefined;
  status: RuntimeStatus | undefined;
  component: ComponentState | undefined;
}): OverviewProblem[] {
  const { model, status, component } = params;
  const out: OverviewProblem[] = [];
  const core = status?.core;

  if (core === "Stopped") {
    out.push({
      id: "core-stopped",
      severity: "error",
      category: "core",
      title: i18n.t("overview:problems.coreStoppedTitle"),
      detail: i18n.t("overview:problems.coreStoppedDetail"),
      actionLabel: i18n.t("overview:problems.coreStoppedAction"),
    });
  } else if (typeof core === "object" && core !== null && "Crashed" in core) {
    out.push({
      id: "core-crashed",
      severity: "error",
      category: "core",
      title: i18n.t("overview:problems.coreCrashedTitle", {
        code: core.Crashed.exit_code ?? i18n.t("overview:problems.unknownCode"),
      }),
      detail: i18n.t("overview:problems.coreCrashedDetail"),
      actionLabel: i18n.t("overview:problems.coreCrashedAction"),
    });
  }

  if (status?.last_apply) {
    const msgs = applyOutcomeMessages(status.last_apply);
    if (msgs.length > 0 && !("Reloaded" in status.last_apply)) {
      out.push({
        id: "last-apply",
        severity: "warning",
        category: "port",
        title: i18n.t("overview:problems.lastApplyTitle"),
        detail: msgs.join(i18n.t("overview:problems.listSepSemi")),
        actionLabel: i18n.t("overview:problems.lastApplyAction"),
        targetPath: "/diagnostics",
      });
    }
  }

  for (const fl of status?.failed_listeners ?? []) {
    out.push({
      id: `port-${fl.id}`,
      severity: "error",
      category: "port",
      title: i18n.t("overview:problems.portBusyTitle", { name: fl.name, port: fl.port }),
      detail: i18n.t("overview:problems.portBusyDetail"),
      actionLabel: i18n.t("overview:problems.portBusyAction"),
      targetPath: "/listeners",
      listenerId: fl.id,
    });
  }

  const hasEnabledRoutingRules = (model?.process_routing.rules ?? []).some((r) => r.user_enabled);
  if (
    component &&
    component !== "Running" &&
    (component !== "NotInstalled" || hasEnabledRoutingRules)
  ) {
    const msg =
      component === "NotInstalled"
        ? i18n.t("overview:problems.componentNotInstalled")
        : component === "Stopped"
          ? i18n.t("overview:problems.componentStopped")
          : component === "NeedsUpdate"
            ? i18n.t("overview:problems.componentNeedsUpdate")
            : typeof component === "object" && "Error" in component
              ? i18n.t("overview:problems.componentError", {
                  message: formatBackendText(component.Error.message),
                })
              : i18n.t("overview:problems.componentOtherUser");
    out.push({
      id: "procroute-component",
      severity: typeof component === "object" ? "error" : "warning",
      category: "component",
      title: msg,
      detail: i18n.t("overview:problems.componentDetail"),
      actionLabel: i18n.t("overview:problems.componentAction"),
      targetPath: "/process-routing",
    });
  }

  for (const s of model?.subscriptions ?? []) {
    if (s.last_result && "Failed" in s.last_result) {
      out.push({
        id: `sub-${s.id}`,
        severity: "warning",
        category: "subscription",
        title: i18n.t("overview:problems.subFailedTitle", { name: s.name }),
        detail: formatBackendText(s.last_result.Failed.reason),
        actionLabel: i18n.t("overview:problems.subFailedAction"),
        subscriptionId: s.id,
        targetPath: "/subscriptions",
      });
    }
  }

  const downTargets = (status?.monitor.targets ?? []).filter((t) => t.down);
  if (downTargets.length > 0) {
    out.push({
      id: "monitor-down",
      severity: "warning",
      category: "monitor",
      title: i18n.t("overview:problems.monitorDownTitle", { count: downTargets.length }),
      detail: downTargets.map((t) => t.label).join(i18n.t("overview:problems.listSepComma")),
      actionLabel: i18n.t("overview:problems.monitorDownAction"),
      targetPath: "/settings?tab=network",
    });
  }

  return out;
}

export interface ActiveRouteSummary {
  listener: Listener | undefined;
  exit: Exit | undefined;
  nodeLabel: string;
  nodeMissing: boolean;
  sourceLabel: string;
  strategyLabel: string;
  strategyKind: "direct" | "fixed" | "group" | null;
  selectedRef: NodeRef | null;
  groupMembers?: ExitMember[];
  switchable: boolean;
  proxyMode: ProxyMode;
  modeLabel: string;
  valid: boolean;
  portListening: boolean;
  proxyKey: string | null;
  delayResult: DelayResult | undefined;
  systemReason: string;
  tunReason: string;
  effectiveCount: number;
}

export function resolveOverviewSummary(params: {
  model: Model | undefined;
  status: RuntimeStatus | undefined;
  defaultListenerId: string | null;
  defaultExitId?: string | null;
}): ActiveRouteSummary {
  const { model, status, defaultListenerId } = params;
  const allListeners = model?.listeners ?? [];
  const listeners = allListeners.filter((l) => !l.managed);
  const exits = model?.exits ?? [];
  const failedIds = new Set((status?.failed_listeners ?? []).map((f) => f.id));
  const effectiveIds = new Set(status?.effective_listeners ?? []);

  const listener = allListeners.find((l) => l.id === defaultListenerId) ?? allListeners.find((l) => l.managed);
  const proxyMode = listener?.managed?.mode ?? "Rule";
  const exit = exits.find((e) => e.id === (listener?.exit ?? params.defaultExitId));

  let label = i18n.t("overview:summary.noNodeSelected");
  let sourceLabel = "";
  let strategyLabel = "";
  let strategyKind: "direct" | "fixed" | "group" | null = null;
  let selectedRef: NodeRef | null = null;
  let missing = false;
  let groupMembers: ExitMember[] | undefined;
  let switchable = false;
  let valid = false;

  if (model && exit) {
    if (exit.kind === "Direct") {
      label = i18n.t("overview:summary.direct");
      sourceLabel = i18n.t("overview:summary.directSource");
      strategyLabel = i18n.t("overview:summary.directStrategy");
      strategyKind = "direct";
      valid = true;
    } else if ("Node" in exit.kind) {
      const ref = exit.kind.Node.node;
      selectedRef = ref;
      label = nodeLabel(model, ref);
      missing = nodeMissing(model, ref);
      sourceLabel =
        "subscription_id" in ref
          ? (model.subscriptions.find((s) => s.id === ref.subscription_id)?.name ??
            i18n.t("overview:summary.subNode"))
          : i18n.t("overview:summary.manualNode");
      strategyLabel = i18n.t("overview:summary.fixedNode");
      strategyKind = "fixed";
      switchable = true;
      valid = expandMembers(model, [ref]).length > 0;
    } else {
      const g = exit.kind.Group;
      strategyLabel = strategyLabelOf(g.strategy);
      strategyKind = "group";
      groupMembers = g.members;
      const expanded = expandMembers(model, g.members);
      valid = expanded.length > 0;
      if (g.strategy === "Select") {
        const sel = g.selected;
        selectedRef = sel;
        label = sel ? nodeLabel(model, sel) : i18n.t("overview:summary.noNodeSelected");
        missing = sel ? nodeMissing(model, sel) : false;
        sourceLabel =
          sel && "subscription_id" in sel
            ? (model.subscriptions.find((s) => s.id === sel.subscription_id)?.name ??
              i18n.t("overview:summary.subNode"))
            : sel
              ? i18n.t("overview:summary.manualNode")
              : i18n.t("overview:summary.policyGroup");
        switchable = true;
        valid = valid && (!sel || expandMembers(model, [sel]).length > 0);
      } else {
        label =
          g.strategy === "LoadBalance"
            ? i18n.t("overview:summary.loadBalanceLabel")
            : i18n.t("overview:summary.autoSelectLabel");
        sourceLabel = i18n.t("overview:summary.autoDispatchSource");
      }
    }
  }

  const isDirect = proxyMode === "Direct";
  if (isDirect) {
    label = i18n.t("overview:summary.direct");
    sourceLabel = i18n.t("overview:summary.directModeSource");
    strategyLabel = "";
    strategyKind = "direct";
    selectedRef = null;
    missing = false;
    groupMembers = undefined;
    valid = true;
  }
  const modeLabel = listener?.managed
    ? proxyMode === "Rule"
      ? i18n.t("overview:summary.modeRule")
      : proxyMode === "Global"
        ? i18n.t("overview:summary.modeGlobal")
        : ""
    : "";

  const proxyKey =
    model && selectedRef ? proxyNameOf(model, selectedRef) : (exit?.name ?? null);
  const delayResult =
    (proxyKey ? status?.delays[proxyKey] : undefined) ??
    (exit ? status?.delays[exit.name] : undefined);

  const coreRunning = status?.core === "Running";
  const portListening = Boolean(
    coreRunning && listener && effectiveIds.has(listener.id) && !failedIds.has(listener.id),
  );
  const validListener = Boolean(listener?.user_enabled && (isDirect || listener.exit) && valid && !failedIds.has(listener.id));
  const systemReason = !coreRunning
    ? i18n.t("overview:summary.reasonStartCore")
    : !validListener
      ? i18n.t("overview:summary.reasonSelectNode")
      : listener?.listener_type !== "Mixed"
        ? i18n.t("overview:summary.reasonMixedRequired")
        : "";
  const tunReason = !coreRunning
    ? i18n.t("overview:summary.reasonStartCore")
    : !valid || !exit
      ? i18n.t("overview:summary.reasonSelectExit")
      : status && status.tun_mode !== "Off"
        ? ""
        : formatBackendText(status?.tun_route_warning);

  const effectiveCount = coreRunning
    ? listeners.filter((l) => effectiveIds.has(l.id)).length
    : 0;

  return {
    listener,
    exit,
    nodeLabel: label,
    nodeMissing: missing,
    sourceLabel,
    strategyLabel,
    strategyKind,
    selectedRef,
    groupMembers,
    proxyMode,
    modeLabel,
    switchable: (switchable || !exit) && Boolean(listener) && proxyMode !== "Direct",
    valid,
    portListening,
    proxyKey,
    delayResult,
    systemReason,
    tunReason,
    effectiveCount,
  };
}

export function getHeroStateMeta(core: CoreState | undefined, connectionMode: CaptureMode | null) {
  if (core === "Starting") {
    return {
      title: i18n.t("overview:hero.startingTitle"),
      subText: i18n.t("overview:hero.startingSub"),
      shortBadge: i18n.t("overview:hero.startingBadge"),
      tone: "#D97706",
      titleColor: "#92400E",
      active: false,
    };
  }
  if (!core || core === "Stopped") {
    return {
      title: i18n.t("overview:hero.stoppedTitle"),
      subText: i18n.t("overview:hero.stoppedSub"),
      shortBadge: i18n.t("overview:hero.stoppedBadge"),
      tone: "#94A3B8",
      titleColor: "#4B5668",
      active: false,
    };
  }
  if (typeof core === "object") {
    return {
      title: i18n.t("overview:hero.crashedTitle"),
      subText: i18n.t("overview:hero.crashedSub", {
        code: core.Crashed.exit_code ?? i18n.t("overview:problems.unknownCode"),
      }),
      shortBadge: i18n.t("overview:hero.crashedBadge", {
        code: core.Crashed.exit_code ?? "?",
      }),
      tone: "#C42B1C",
      titleColor: "#B91C1C",
      active: false,
    };
  }
  if (connectionMode === "System") {
    return {
      title: i18n.t("overview:hero.systemTitle"),
      subText: "",
      shortBadge: i18n.t("overview:hero.systemBadge"),
      tone: "#0071E6",
      titleColor: "#0B1B33",
      active: true,
    };
  }
  if (connectionMode === "Tun") {
    return {
      title: i18n.t("overview:hero.tunTitle"),
      subText: "",
      shortBadge: i18n.t("overview:hero.tunBadge"),
      tone: "#0071E6",
      titleColor: "#0B1B33",
      active: true,
    };
  }
  return {
    title: i18n.t("overview:hero.offTitle"),
    subText: i18n.t("overview:hero.offSub"),
    shortBadge: i18n.t("overview:hero.offBadge"),
    tone: "#CBD5E1",
    titleColor: "#4B5668",
    active: false,
  };
}

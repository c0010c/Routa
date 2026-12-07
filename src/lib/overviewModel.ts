import type {
  CaptureMode,
  ComponentState,
  CoreState,
  DelayResult,
  DesktopState,
  Exit,
  ExitMember,
  Listener,
  Model,
  NodeRef,
  ProxyMode,
  RuntimeStatus,
} from "../bindings";
import { applyOutcomeMessages } from "./format";
import { expandMembers, nodeLabel, nodeMissing, proxyNameOf } from "./refs";

export function resolveDefaultListenerId(
  desktop: Pick<DesktopState, "preferences"> | undefined,
): string | null {
  return desktop?.preferences.listener_id ?? null;
}

export const STRATEGY_LABEL = {
  Select: "手动选择",
  UrlTest: "自动测速",
  Fallback: "故障转移",
  LoadBalance: "负载均衡",
} as const;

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
      title: "mihomo 内核已停止",
      detail: "所有本地代理与系统接管均暂停，启动内核后恢复。",
      actionLabel: "启动内核",
    });
  } else if (typeof core === "object" && core !== null && "Crashed" in core) {
    out.push({
      id: "core-crashed",
      severity: "error",
      category: "core",
      title: `mihomo 异常退出（退出码 ${core.Crashed.exit_code ?? "未知"}）`,
      detail: "内核进程意外终止，建议重启内核或查看日志排查。",
      actionLabel: "重启内核",
    });
  }

  if (status?.last_apply) {
    const msgs = applyOutcomeMessages(status.last_apply);
    if (msgs.length > 0 && !("Reloaded" in status.last_apply)) {
      out.push({
        id: "last-apply",
        severity: "warning",
        category: "port",
        title: "配置未能完全生效",
        detail: msgs.join("；"),
        actionLabel: "故障诊断",
        targetPath: "/diagnostics",
      });
    }
  }

  for (const fl of status?.failed_listeners ?? []) {
    out.push({
      id: `port-${fl.id}`,
      severity: "error",
      category: "port",
      title: `监听器「${fl.name}」端口 ${fl.port} 被占用`,
      detail: "本地端口冲突，导致该代理未生效。",
      actionLabel: "自动换端口",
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
        ? "服务组件未安装"
        : component === "Stopped"
          ? "服务组件已停止"
          : component === "NeedsUpdate"
            ? "服务组件需要更新"
            : typeof component === "object" && "Error" in component
              ? `服务组件异常：${component.Error.message}`
              : "服务组件被其他用户占用";
    out.push({
      id: "procroute-component",
      severity: typeof component === "object" ? "error" : "warning",
      category: "component",
      title: msg,
      detail: "应用与进程分流规则暂无法生效。",
      actionLabel: "前往处理",
      targetPath: "/process-routing",
    });
  }

  for (const s of model?.subscriptions ?? []) {
    if (s.last_result && "Failed" in s.last_result) {
      out.push({
        id: `sub-${s.id}`,
        severity: "warning",
        category: "subscription",
        title: `订阅「${s.name}」更新失败`,
        detail: s.last_result.Failed.reason,
        actionLabel: "立即重试",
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
      title: `${downTargets.length} 个监测节点超时不可用`,
      detail: downTargets.map((t) => t.label).join("、"),
      actionLabel: "查看监测",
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

  let label = "尚未选择节点";
  let sourceLabel = "";
  let strategyLabel = "";
  let selectedRef: NodeRef | null = null;
  let missing = false;
  let groupMembers: ExitMember[] | undefined;
  let switchable = false;
  let valid = false;

  if (model && exit) {
    if (exit.kind === "Direct") {
      label = "直连";
      sourceLabel = "不经节点";
      strategyLabel = "直连出口";
      valid = true;
    } else if ("Node" in exit.kind) {
      const ref = exit.kind.Node.node;
      selectedRef = ref;
      label = nodeLabel(model, ref);
      missing = nodeMissing(model, ref);
      sourceLabel =
        "subscription_id" in ref
          ? (model.subscriptions.find((s) => s.id === ref.subscription_id)?.name ?? "订阅节点")
          : "手动节点";
      strategyLabel = "固定节点";
      switchable = true;
      valid = expandMembers(model, [ref]).length > 0;
    } else {
      const g = exit.kind.Group;
      strategyLabel = STRATEGY_LABEL[g.strategy];
      groupMembers = g.members;
      const expanded = expandMembers(model, g.members);
      valid = expanded.length > 0;
      if (g.strategy === "Select") {
        const sel = g.selected;
        selectedRef = sel;
        label = sel ? nodeLabel(model, sel) : "尚未选择节点";
        missing = sel ? nodeMissing(model, sel) : false;
        sourceLabel =
          sel && "subscription_id" in sel
            ? (model.subscriptions.find((s) => s.id === sel.subscription_id)?.name ?? "订阅节点")
            : sel
              ? "手动节点"
              : "策略组";
        switchable = true;
        valid = valid && (!sel || expandMembers(model, [sel]).length > 0);
      } else {
        label = g.strategy === "LoadBalance" ? "按连接均衡分配" : "由内核自动优选";
        sourceLabel = "内核自动调度";
      }
    }
  }

  const isDirect = proxyMode === "Direct";
  if (isDirect) {
    label = "直连";
    sourceLabel = "所有流量不经过代理";
    strategyLabel = "";
    selectedRef = null;
    missing = false;
    groupMembers = undefined;
    valid = true;
  }
  const modeLabel = listener?.managed ? (proxyMode === "Rule" ? "按规则分流" : proxyMode === "Global" ? "全部流量走此节点" : "") : "";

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
    ? "请先启动 mihomo 内核"
    : !validListener
      ? "请先选择可用的节点"
      : listener?.listener_type !== "Mixed"
        ? "系统代理需要 Mixed 类型代理"
        : "";
  const tunReason = !coreRunning
    ? "请先启动 mihomo 内核"
    : !valid || !exit
      ? "请先选择可用出口"
      : status && status.tun_mode !== "Off" ? "" : status?.tun_route_warning ?? "";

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
      title: "内核启动中…",
      subText: "正在准备本地代理服务",
      shortBadge: "启动中",
      tone: "#D97706",
      titleColor: "#92400E",
      active: false,
    };
  }
  if (!core || core === "Stopped") {
    return {
      title: "内核已停止",
      subText: "代理与接管暂未运行",
      shortBadge: "已停止",
      tone: "#94A3B8",
      titleColor: "#4B5668",
      active: false,
    };
  }
  if (typeof core === "object") {
    return {
      title: "内核异常退出",
      subText: `退出码 ${core.Crashed.exit_code ?? "未知"}`,
      shortBadge: `退出码 ${core.Crashed.exit_code ?? "?"}`,
      tone: "#C42B1C",
      titleColor: "#B91C1C",
      active: false,
    };
  }
  if (connectionMode === "System") {
    return {
      title: "系统代理已开启",
      subText: "",
      shortBadge: "系统代理",
      tone: "#0071E6",
      titleColor: "#0B1B33",
      active: true,
    };
  }
  if (connectionMode === "Tun") {
    return {
      title: "TUN 已开启",
      subText: "",
      shortBadge: "TUN 全局",
      tone: "#0071E6",
      titleColor: "#0B1B33",
      active: true,
    };
  }
  return {
    title: "未开启",
    subText: "仅本地端口生效",
    shortBadge: "未开启",
    tone: "#CBD5E1",
    titleColor: "#4B5668",
    active: false,
  };
}

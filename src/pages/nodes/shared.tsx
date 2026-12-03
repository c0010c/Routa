import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
} from "react";
import {
  Button,
  Checkbox,
  Collapse,
  Dropdown,
  Input,
  Modal,
  Radio,
  RadioGroup,
  Select,
  Spin,
  Steps,
  Switch,
  Tag,
  TextArea,
  Toast,
  Tooltip,
  Typography,
} from "@douyinfe/semi-ui-19";
import {
  IconActivity,
  IconAlertTriangle,
  IconChevronDown,
  IconChevronRight,
  IconPlus,
  IconRefresh,
} from "@douyinfe/semi-icons";
import { useQueryClient } from "@tanstack/react-query";
import {
  commands,
  type DelayResult,
  type ExitMember,
  type JsonValue,
  type ManualNode,
  type Model,
  type NodeGroup,
  type NodeRef,
  type ParsedProxy,
  type RuntimeStatus,
  type Subscription,
  type TailscaleState,
} from "../../bindings";
import {
  errorMessage,
  isValidationError,
  useDeleteNodeGroup,
  useModel,
  useSaveManualNode,
  useSaveNodeGroup,
  useStatus,
  useTestDelays,
  validationText,
} from "../../api/client";
import { delayText, delayTone } from "../../lib/format";
import { visibleExits, visibleListeners } from "../../lib/hidden";
import { isAppRule, ruleLabel } from "../../lib/processRule";
import { subscriptionProblem } from "../../lib/subscriptions";
import { expandMembers, MANUAL_PREFIX, nodeKey } from "../../lib/refs";
import { exitCandidates, useTailnetPeers } from "../../lib/tailnet";
import {
  isRealityVision,
  publicKeyError,
  shortIdError,
  splitHostPort,
} from "../../lib/vlessReality";
import {
  getWindowBodyContainer,
  InlineAlert,
  scrollExpandedIntoView,
} from "../../components/Primitives";
import { useApplyResult } from "../../components/ApplyResultSnackbar";

export interface NodeVM {
  ref: NodeRef;
  key: string;
  name: string;
  sourceKind: "sub" | "manual" | "tailscale";
  sourceId: string;
  sourceName: string;
  protocol: string;
  endpoint: string;
  proxy: string;
  delay?: DelayResult;
  delayPending: boolean;
  monitored: boolean;
  monitorDown: boolean;
  monitorFails: number;
  canTestDelay: boolean;
  tsLocalOnly: boolean;
  customGroups: { id: string; name: string }[];
  usedBy: string[];
  manual?: ManualNode;
  sub?: Subscription;
  subFailed?: boolean;
  tsLoginState?: "LoggedIn" | "NeedsLogin" | "Failed";
  tsLoginUrl?: string | null;
  tsIp?: string | null;
  tsHostname?: string;
  tsExitNode?: string;
  isIssue: boolean;
  isFast: boolean;
}

export interface NodeSectionVM {
  id: string;
  name: string;
  kind: "custom" | "sub" | "manual";
  group?: NodeGroup;
  sub?: Subscription;
  nodes: NodeVM[];
  failCount: number;
}

export type DeleteTarget =
  | { kind: "node"; node: ManualNode }
  | { kind: "group"; group: NodeGroup };

export interface NodeModalCallbacks {
  showBackToSubs: boolean;
  onBackToSubs: () => void;
  onNewManual: () => void;
  onNewTailscale: () => void;
  onImportYaml: () => void;
  onNewGroup: () => void;
  onCreateProxyFromNode: (node: NodeVM) => void;
  onEditManual: (node: ManualNode) => void;
  onEditTailscale: (node: ManualNode) => void;
  onEditGroup: (group: NodeGroup) => void;
  onRequestDeleteNode: (node: ManualNode) => void;
  onRequestDeleteGroup: (group: NodeGroup) => void;
}

export function tsStateMeta(state?: "LoggedIn" | "NeedsLogin" | "Failed") {
  if (state === "LoggedIn") return { text: "已登录", cls: "ok" as const, color: "green" as const };
  if (state === "Failed") return { text: "异常", cls: "err" as const, color: "red" as const };
  return { text: "待登录", cls: "warn" as const, color: "amber" as const };
}

function parseTailscaleState(st?: TailscaleState): {
  state: "LoggedIn" | "NeedsLogin" | "Failed";
  ip: string | null;
  url: string | null;
} {
  if (!st || st === "Unknown") return { state: "NeedsLogin", ip: null, url: null };
  if ("LoggedIn" in st) return { state: "LoggedIn", ip: st.LoggedIn.ip, url: null };
  if ("NeedsLogin" in st) return { state: "NeedsLogin", ip: null, url: st.NeedsLogin.url };
  return { state: "Failed", ip: null, url: null };
}

export function resolveManualNodeGroupIds(node: ManualNode, nodeGroups: NodeGroup[]): string[] {
  return nodeGroups
    .filter(
      (g) =>
        node.groups.includes(g.id) ||
        (g.members ?? []).some((m) => "manual_id" in m && m.manual_id === node.id),
    )
    .map((g) => g.id);
}

export function manualNodeUsages(model: Model, manualNode: ManualNode): string[] {
  const manualId = manualNode.id;
  const isManual = (r: NodeRef) => "manual_id" in r && r.manual_id === manualId;
  const isManualMem = (m: ExitMember) => !("group" in m) && isManual(m);
  const used = new Set<string>();
  const listeners = visibleListeners(model);

  for (const exit of visibleExits(model)) {
    const k = exit.kind;
    if (
      typeof k === "object" &&
      ("Node" in k
        ? isManual(k.Node.node)
        : k.Group.members.some(isManualMem) ||
          (!!k.Group.selected && isManual(k.Group.selected)))
    ) {
      listeners.filter((l) => l.exit === exit.id).forEach((l) => used.add(`代理「${l.name}」`));
    }
  }
  for (const r of model.process_routing.rules) {
    if (r.node && isManual(r.node)) {
      used.add(isAppRule(r) ? `应用「${ruleLabel(r)}」` : `规则「${ruleLabel(r)}」`);
    }
  }
  model.node_groups
    .filter(
      (g) => (g.members ?? []).some(isManual) || Boolean(manualNode.groups.includes(g.id)),
    )
    .forEach((g) => used.add(`分组「${g.name}」`));
  if (model.settings.node_monitor.members.some(isManualMem)) used.add("节点监测");

  return Array.from(used);
}

export function nodeGroupUsages(model: Model, groupId: string): string[] {
  const isCustomGrp = (m: ExitMember) =>
    "group" in m && "Custom" in m.group && m.group.Custom === groupId;
  const used = new Set<string>();
  const listeners = visibleListeners(model);

  for (const exit of visibleExits(model)) {
    if (
      typeof exit.kind === "object" &&
      "Group" in exit.kind &&
      exit.kind.Group.members.some(isCustomGrp)
    ) {
      listeners.filter((l) => l.exit === exit.id).forEach((l) => used.add(`代理「${l.name}」`));
    }
  }
  if (model.settings.node_monitor.members.some(isCustomGrp)) used.add("节点监测");

  return Array.from(used);
}

export function useNodeInventory(params: {
  model: Model | undefined;
  status: RuntimeStatus | undefined;
  waiting?: (proxy: string, result?: DelayResult) => boolean;
  testing?: boolean;
}) {
  const { model, status, waiting, testing } = params;
  const delays = status?.delays ?? {};
  const monitorTargets = status?.monitor.targets ?? [];

  const isTesting = useMemo(() => {
    if (testing) return true;
    if (!waiting) return false;
    return Object.entries(delays).some(([p, r]) => waiting(p, r));
  }, [testing, waiting, delays]);

  const frozenDelaysRef = useRef<Partial<Record<string, DelayResult>>>(delays);
  if (!isTesting) {
    frozenDelaysRef.current = delays;
  }
  const sortDelays = isTesting ? frozenDelaysRef.current : delays;

  const monitoredKeys = useMemo(() => {
    if (!model) return new Set<string>();
    const expanded = expandMembers(model, model.settings.node_monitor.members);
    return new Set(expanded.map(nodeKey));
  }, [model]);

  const monitorMap = useMemo(() => {
    const map = new Map<string, { down: boolean; fails: number }>();
    for (const t of monitorTargets) {
      if (t.node) map.set(nodeKey(t.node), { down: t.down, fails: t.fails });
    }
    return map;
  }, [monitorTargets]);

  const groupMemberships = useMemo(() => {
    if (!model) return [];
    return model.node_groups.map((g) => ({
      group: g,
      keys: new Set(expandMembers(model, [{ group: { Custom: g.id } }]).map(nodeKey)),
    }));
  }, [model]);

  const usageMap = useMemo(() => {
    const map = new Map<string, string[]>();
    if (!model) return map;
    const add = (ref: NodeRef | null | undefined, label: string) => {
      if (!ref) return;
      const k = nodeKey(ref);
      const cur = map.get(k) ?? [];
      if (!cur.includes(label)) map.set(k, [...cur, label]);
    };

    const exits = visibleExits(model);
    for (const l of visibleListeners(model)) {
      if (!l.exit) continue;
      const ex = exits.find((e) => e.id === l.exit);
      if (!ex || typeof ex.kind !== "object") continue;
      if ("Node" in ex.kind && ex.kind.Node.node) add(ex.kind.Node.node, l.name);
      else if ("Group" in ex.kind && ex.kind.Group.selected) {
        add(ex.kind.Group.selected, l.name);
      }
    }
    for (const r of model.process_routing.rules) {
      if (r.node) add(r.node, ruleLabel(r));
    }
    return map;
  }, [model]);

  const allNodes = useMemo<NodeVM[]>(() => {
    if (!model) return [];
    const subVms: NodeVM[] = model.subscriptions.flatMap((s) => {
      const subFailed = Boolean(subscriptionProblem(s, status));
      return s.nodes.map((n) => {
        const ref: NodeRef = { subscription_id: s.id, name: n.name };
        const key = nodeKey(ref);
        const proxy = `${s.name}/${n.name}`;
        const delay = delays[proxy];
        const monInfo = monitorMap.get(key);
        const monitorDown = Boolean(monitoredKeys.has(key) && monInfo?.down);
        const isIssue = (delay != null && delay.ms === null && !delay.stale) || monitorDown;
        const isFast = delay != null && !delay.stale && delay.ms != null && delay.ms <= 100;
        return {
          ref,
          key,
          name: n.name,
          sourceKind: "sub",
          sourceId: s.id,
          sourceName: s.name,
          protocol: (n.proxy_type || "PROXY").toUpperCase(),
          endpoint: n.server || "",
          proxy,
          delay,
          delayPending: waiting ? waiting(proxy, delay) : false,
          monitored: monitoredKeys.has(key),
          monitorDown,
          monitorFails: monInfo?.fails ?? 0,
          canTestDelay: true,
          tsLocalOnly: false,
          customGroups: groupMemberships
            .filter((m) => m.keys.has(key))
            .map((m) => ({ id: m.group.id, name: m.group.name })),
          usedBy: usageMap.get(key) ?? [],
          sub: s,
          subFailed,
          isIssue,
          isFast,
        };
      });
    });

    const manualVms: NodeVM[] = model.manual_nodes.map((n) => {
      const ref: NodeRef = { manual_id: n.id };
      const key = nodeKey(ref);
      const proxy = `${MANUAL_PREFIX}/${n.name}`;
      const delay = delays[proxy];
      const isTs = typeof n.kind === "object" && "Tailscale" in n.kind;
      const ts =
        isTs && typeof n.kind === "object" && "Tailscale" in n.kind
          ? n.kind.Tailscale
          : undefined;
      const tsParsed = isTs ? parseTailscaleState(status?.tailscale[proxy]) : undefined;
      const tsExitNode = ts?.exit_node ?? "";
      const tsLocalOnly = isTs && tsParsed?.state === "LoggedIn" && !tsExitNode.trim();
      const canTestDelay =
        !isTs || (tsParsed?.state === "LoggedIn" && Boolean(tsExitNode.trim()));
      const monInfo = monitorMap.get(key);
      const monitorDown = Boolean(monitoredKeys.has(key) && monInfo?.down);
      const isIssue =
        (canTestDelay && delay != null && delay.ms === null && !delay.stale) ||
        monitorDown ||
        tsParsed?.state === "Failed" ||
        tsParsed?.state === "NeedsLogin";
      const isFast =
        canTestDelay && delay != null && !delay.stale && delay.ms != null && delay.ms <= 100;

      const rawObj =
        !isTs && typeof n.kind === "object" && "Proxy" in n.kind ? n.kind.Proxy.raw : null;
      const proto = isTs
        ? "Tailscale"
        : String(
            (rawObj && typeof rawObj === "object" && "type" in rawObj
              ? (rawObj as Record<string, unknown>).type
              : null) ?? "PROXY",
          ).toUpperCase();
      const server =
        rawObj && typeof rawObj === "object" && "server" in rawObj
          ? String((rawObj as Record<string, unknown>).server ?? "")
          : "";
      const port =
        rawObj && typeof rawObj === "object" && "port" in rawObj
          ? String((rawObj as Record<string, unknown>).port ?? "")
          : "";

      return {
        ref,
        key,
        name: n.name,
        sourceKind: isTs ? "tailscale" : "manual",
        sourceId: isTs ? "tailscale" : "manual",
        sourceName: isTs ? "Tailscale" : "手动节点",
        protocol: proto,
        endpoint: isTs
          ? tsParsed?.ip || ts?.hostname || "Tailnet"
          : server
            ? port
              ? `${server}:${port}`
              : server
            : "YAML 自定义",
        proxy,
        delay,
        delayPending: waiting ? waiting(proxy, delay) : false,
        monitored: monitoredKeys.has(key),
        monitorDown,
        monitorFails: monInfo?.fails ?? 0,
        canTestDelay,
        tsLocalOnly,
        customGroups: groupMemberships
          .filter((m) => m.keys.has(key))
          .map((m) => ({ id: m.group.id, name: m.group.name })),
        usedBy: usageMap.get(key) ?? [],
        manual: n,
        tsLoginState: tsParsed?.state,
        tsLoginUrl: tsParsed?.url,
        tsIp: tsParsed?.ip,
        tsHostname: ts?.hostname,
        tsExitNode,
        isIssue,
        isFast,
      };
    });

    return [...subVms, ...manualVms];
  }, [model, status, delays, waiting, monitoredKeys, monitorMap, groupMemberships, usageMap]);

  const countFailures = (list: NodeVM[]) => list.filter((n) => n.isIssue).length;

  return {
    allNodes,
    sortDelays,
    monitoredKeys,
    groupMemberships,
    countFailures,
  };
}

export function sortNodesByDelay(
  list: NodeVM[],
  delaySnapshot?: Partial<Record<string, DelayResult>>,
): NodeVM[] {
  return [...list].sort((a, b) => {
    const ra = delaySnapshot ? delaySnapshot[a.proxy] : a.delay;
    const rb = delaySnapshot ? delaySnapshot[b.proxy] : b.delay;
    const da = a.canTestDelay && ra && !ra.stale && ra.ms != null ? ra.ms : Infinity;
    const db = b.canTestDelay && rb && !rb.stale && rb.ms != null ? rb.ms : Infinity;
    return da - db;
  });
}

export function testableProxies(list: NodeVM[]): string[] {
  return Array.from(new Set(list.filter((n) => n.canTestDelay).map((n) => n.proxy)));
}

export function matchesSearch(
  n: NodeVM,
  query: string,
  extraText = "",
  includeEndpoint = false,
): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  const groupText = n.customGroups.map((g) => g.name).join(" ");
  const ep = includeEndpoint ? n.endpoint : "";
  return `${n.name} ${n.sourceName} ${n.protocol} ${groupText} ${extraText} ${ep}`
    .toLowerCase()
    .includes(q);
}

export function NodeDelayButton({
  node,
  running,
  variant = "inline",
  onTest,
  onTailscaleSetup,
}: {
  node: NodeVM;
  running: boolean;
  variant?: "inline" | "pill";
  onTest: () => void;
  onTailscaleSetup?: () => void;
}) {
  if (
    node.sourceKind === "tailscale" &&
    (node.tsLoginState === "NeedsLogin" || node.tsLoginState === "Failed")
  ) {
    if (!onTailscaleSetup) {
      const label = node.tsLoginState === "Failed" ? "授权异常" : "未登录";
      return (
        <span className="nd-ts-local-label" aria-label={`${node.name} ${label}`}>
          {label}
        </span>
      );
    }
    return (
      <button
        type="button"
        className="nd-ts-login-btn"
        aria-label={`前往完成 ${node.name} 登录授权`}
        onClick={(e) => {
          e.stopPropagation();
          onTailscaleSetup();
        }}
      >
        去登录
      </button>
    );
  }

  if (node.tsLocalOnly) {
    return (
      <span className="nd-ts-local-label" aria-label={`${node.name} 仅内网访问`}>
        仅内网
      </span>
    );
  }

  const d = node.delay;
  const pending = node.delayPending;
  const numeric = !pending && running && !d?.stale && d?.ms != null;
  const text = pending
    ? "测速中"
    : !running
      ? "未运行"
      : d?.stale
        ? "待重测"
        : d
          ? delayText(d)
          : "未测试";
  const tone = pending || !running || !d || d.stale ? "muted" : delayTone(d.ms);
  const color =
    tone === "green"
      ? "#0F7B0F"
      : tone === "amber"
        ? "#B45309"
        : tone === "red"
          ? "#C42B1C"
          : "#647082";
  const canClick = running && !pending && node.canTestDelay;

  return (
    <button
      type="button"
      disabled={!running || !node.canTestDelay}
      aria-disabled={!canClick}
      className={`nd-delay-btn tabular-nums ${variant === "pill" ? `pill tone-${tone}` : ""} ${numeric ? "numeric" : ""}`}
      style={{ color }}
      aria-label={
        canClick ? `重新测量 ${node.name} 延迟，当前 ${text}` : `${node.name} 延迟 ${text}`
      }
      onClick={(e) => {
        e.stopPropagation();
        if (canClick) onTest();
      }}
    >
      {pending && <Spin size="small" />}
      <span>{text}</span>
    </button>
  );
}

export function NodeMonitorBadge({
  node,
  size = "small",
}: {
  node: NodeVM;
  size?: "extra-small" | "small";
}) {
  if (!node.monitored) return null;
  if (node.monitorDown) {
    const fails = Math.max(1, node.monitorFails);
    return (
      <Tooltip content={`不可用 · 连续失败 ${fails} 次`}>
        <span className="nd-monitored-alert">
          <IconAlertTriangle size="extra-small" />
          <span>不可用</span>
        </span>
      </Tooltip>
    );
  }
  return (
    <Tooltip content="已加入节点监测">
      <span className="nd-monitored-mark">
        <IconActivity size={size} />
      </span>
    </Tooltip>
  );
}

export type RawNodeSection = Omit<NodeSectionVM, "failCount">;

export function buildRawNodeSections({
  nodes,
  nodeGroups,
  subscriptions,
  includeEmpty = true,
}: {
  nodes: NodeVM[];
  nodeGroups: NodeGroup[];
  subscriptions: Subscription[];
  includeEmpty?: boolean;
}): RawNodeSection[] {
  const manualNodes = nodes.filter((n) => n.sourceKind !== "sub");
  const customSections = nodeGroups
    .map((g) => ({
      id: `grp:${g.id}`,
      name: g.name,
      kind: "custom" as const,
      group: g,
      nodes: nodes.filter((n) => n.customGroups.some((cg) => cg.id === g.id)),
    }))
    .filter((sec) => includeEmpty || sec.nodes.length > 0);

  const subSections = subscriptions
    .map((s) => ({
      id: `sub:${s.id}`,
      name: s.name,
      kind: "sub" as const,
      sub: s,
      nodes: nodes.filter((n) => n.sourceKind === "sub" && n.sourceId === s.id),
    }))
    .filter((sec) => includeEmpty || sec.nodes.length > 0);

  const manualSections =
    manualNodes.length > 0
      ? [
          {
            id: "manual",
            name: "手动节点",
            kind: "manual" as const,
            nodes: manualNodes,
          },
        ]
      : [];

  return [...customSections, ...subSections, ...manualSections];
}

export function NodeFilterChips({
  effectiveFilter,
  hasSearch,
  allCount,
  customPills,
  sourcePills,
  onSelect,
}: {
  effectiveFilter: string;
  hasSearch: boolean;
  allCount: number;
  customPills: { id: string; name: string; matched: NodeVM[] }[];
  sourcePills: { id: string; name: string; matched: NodeVM[] }[];
  onSelect: (id: string) => void;
}) {
  return (
    <div className="nd-filter-bar" role="tablist" aria-label="按自定义分组与订阅筛选">
      <button
        type="button"
        role="tab"
        aria-selected={effectiveFilter === "all"}
        className={`nd-filter-chip ${effectiveFilter === "all" ? "active" : ""} ${hasSearch && allCount === 0 ? "is-zero" : ""}`}
        onClick={() => onSelect("all")}
      >
        <span>全部</span>
        <span className="nd-filter-count tabular-nums">{allCount}</span>
      </button>

      {customPills.map((sec) => {
        const count = sec.matched.length;
        return (
          <button
            key={sec.id}
            type="button"
            role="tab"
            title={`自建分组（引用节点）：${sec.name}`}
            aria-selected={effectiveFilter === sec.id}
            className={`nd-filter-chip ${effectiveFilter === sec.id ? "active" : ""} ${hasSearch && count === 0 ? "is-zero" : ""}`}
            onClick={() => onSelect(sec.id)}
          >
            <svg
              width="12"
              height="12"
              viewBox="0 0 16 16"
              fill="none"
              aria-hidden="true"
              style={{ flexShrink: 0, opacity: 0.78 }}
            >
              <path
                d="M8 2L1.8 5.2 8 8.4l6.2-3.2L8 2Z"
                stroke="currentColor"
                strokeWidth="1.4"
                strokeLinejoin="round"
              />
              <path
                d="M2.2 8.2L8 11.2l5.8-3M2.2 11.2L8 14.2l5.8-3"
                stroke="currentColor"
                strokeWidth="1.4"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
            <span>{sec.name}</span>
            <span className="nd-filter-count tabular-nums">{count}</span>
          </button>
        );
      })}

      {customPills.length > 0 && sourcePills.length > 0 && (
        <span className="nd-filter-sep" aria-hidden="true" />
      )}

      {sourcePills.map((sec) => {
        const count = sec.matched.length;
        return (
          <button
            key={sec.id}
            type="button"
            role="tab"
            aria-selected={effectiveFilter === sec.id}
            className={`nd-filter-chip ${effectiveFilter === sec.id ? "active" : ""} ${hasSearch && count === 0 ? "is-zero" : ""}`}
            onClick={() => onSelect(sec.id)}
          >
            <span>{sec.name}</span>
            <span className="nd-filter-count tabular-nums">{count}</span>
          </button>
        );
      })}
    </div>
  );
}

export function NodeSectionHeader({
  section,
  open,
  coreRunning,
  secPending,
  onToggle,
  onTestGroup,
  extraTool,
}: {
  section: NodeSectionVM;
  open: boolean;
  coreRunning: boolean;
  secPending: boolean;
  onToggle: () => void;
  onTestGroup: (proxies: string[]) => void;
  extraTool?: ReactNode;
}) {
  const { data: status } = useStatus();
  const accent =
    section.kind === "custom"
      ? "#0071E6"
      : section.kind === "sub"
        ? "#10A37F"
        : "#64748B";
  const secProxies = testableProxies(section.nodes);
  const subFailed = Boolean(section.sub && subscriptionProblem(section.sub, status));

  return (
    <div className={`nd-a-sec-head ${open ? "open" : ""}`}>
      <button
        type="button"
        aria-expanded={open}
        className="nd-a-sec-trigger"
        onClick={onToggle}
      >
        {open ? (
          <IconChevronDown size="small" style={{ color: "#647082" }} />
        ) : (
          <IconChevronRight size="small" style={{ color: "#647082" }} />
        )}
        <span className="nd-a-sec-accent" style={{ background: accent }} />
        <span className="nd-a-sec-title">{section.name}</span>
        <span className="nd-a-sec-meta tabular-nums">
          <span>· {section.nodes.length}</span>
          {section.failCount > 0 && (
            <Tag size="small" color="red">
              {section.failCount} 异常
            </Tag>
          )}
          {subFailed && (
            <Tag size="small" color="amber">
              同步失败
            </Tag>
          )}
        </span>
      </button>

      <div className="nd-a-sec-tools">
        <button
          type="button"
          className="nd-sec-ping"
          aria-label={`测量 ${section.name} 延迟`}
          disabled={!coreRunning || secPending || secProxies.length === 0}
          onClick={() => onTestGroup(secProxies)}
        >
          <IconRefresh size="extra-small" />
          <span>{secPending ? "测速中" : "测本组"}</span>
        </button>

        {extraTool !== undefined && (
          <span
            style={{
              width: 28,
              height: 24,
              display: "inline-flex",
              alignItems: "center",
              justifyContent: "center",
              flexShrink: 0,
            }}
          >
            {extraTool}
          </span>
        )}
      </div>
    </div>
  );
}

export function NodeGlowCard({
  node,
  showSource,
  coreRunning,
  onTestDelay,
  onTailscaleSetup,
  selectable = false,
  selected = false,
  highlighted = false,
  ariaSelected,
  role,
  tabIndex = 0,
  onClick,
  onKeyDown,
  onContextMenu,
  actions,
}: {
  node: NodeVM;
  showSource: boolean;
  coreRunning: boolean;
  onTestDelay: () => void;
  onTailscaleSetup?: () => void;
  selectable?: boolean;
  selected?: boolean;
  highlighted?: boolean;
  ariaSelected?: boolean;
  role?: "option";
  tabIndex?: number;
  onClick?: () => void;
  onKeyDown?: (e: KeyboardEvent<HTMLElement>) => void;
  onContextMenu?: (e: MouseEvent<HTMLElement>) => void;
  actions?: ReactNode;
}) {
  const isTs = node.sourceKind === "tailscale";
  const tsMeta = tsStateMeta(node.tsLoginState);
  const cardTone = node.isIssue
    ? "tone-err"
    : isTs
      ? "tone-ts"
      : node.monitored
        ? "tone-monitored"
        : "";

  return (
    <article
      role={role}
      aria-selected={ariaSelected}
      tabIndex={tabIndex}
      data-node-key={node.key}
      className={`nd-a-card ${cardTone} ${selectable ? "selectable" : ""} ${selected ? "selected" : ""}`}
      style={
        highlighted
          ? {
              boxShadow: "0 0 0 2px #0071e6, 0 4px 16px rgba(0, 113, 230, 0.22)",
              borderColor: "#0071e6",
            }
          : undefined
      }
      onClick={onClick}
      onKeyDown={onKeyDown}
      onContextMenu={onContextMenu}
    >
      <div className="nd-a-card-top">
        <span className="nd-a-card-name" title={node.name}>
          {node.name}
        </span>

        <NodeDelayButton
          node={node}
          running={coreRunning}
          onTest={onTestDelay}
          onTailscaleSetup={onTailscaleSetup}
        />
      </div>

      <div className="nd-a-card-bottom">
        <div className="nd-a-card-tags">
          <span className={`nd-proto-chip ${isTs ? "ts" : ""}`}>{node.protocol}</span>
          {isTs ? (
            <span className={`nd-ts-pill ${tsMeta.cls}`}>{tsMeta.text}</span>
          ) : showSource ? (
            <span className="nd-source-muted" title={node.sourceName}>
              {node.sourceName}
            </span>
          ) : null}
          <NodeMonitorBadge node={node} size="extra-small" />
        </div>

        {actions && <div className="nd-a-card-actions">{actions}</div>}
      </div>
    </article>
  );
}

export function toggleMonitorMembers(
  model: Model,
  members: ExitMember[],
  ref: NodeRef,
): { watched: boolean; nextMembers: ExitMember[] } {
  const k = nodeKey(ref);
  const watched = expandMembers(model, members).some((r) => nodeKey(r) === k);
  if (!watched) {
    return { watched: false, nextMembers: [...members, ref] };
  }
  const seenSingle = new Set<string>();
  const nextMembers: ExitMember[] = [];
  for (const m of members) {
    if (!("group" in m)) {
      const mk = nodeKey(m);
      if (mk !== k && !seenSingle.has(mk)) {
        seenSingle.add(mk);
        nextMembers.push(m);
      }
    } else {
      const groupNodes = expandMembers(model, [m]);
      if (!groupNodes.some((r) => nodeKey(r) === k)) {
        nextMembers.push(m);
      } else {
        for (const gn of groupNodes) {
          const gk = nodeKey(gn);
          if (gk !== k && !seenSingle.has(gk)) {
            seenSingle.add(gk);
            nextMembers.push(gn);
          }
        }
      }
    }
  }
  return { watched: true, nextMembers };
}

export function AddNodeMenu({
  onNewManual,
  onNewTailscale,
  onImportYaml,
  onNewGroup,
}: Pick<
  NodeModalCallbacks,
  "onNewManual" | "onNewTailscale" | "onImportYaml" | "onNewGroup"
>) {
  return (
    <Dropdown
      trigger="click"
      clickToHide
      position="bottomRight"
      render={
        <Dropdown.Menu>
          <Dropdown.Item onClick={onNewManual}>新增手动节点</Dropdown.Item>
          <Dropdown.Item onClick={onNewTailscale}>新增 Tailscale 实例</Dropdown.Item>
          <Dropdown.Item onClick={onImportYaml}>导入 YAML</Dropdown.Item>
          <Dropdown.Divider />
          <Dropdown.Item onClick={onNewGroup}>新建分组</Dropdown.Item>
        </Dropdown.Menu>
      }
    >
      <span style={{ display: "inline-flex" }}>
        <Button theme="solid" type="primary" icon={<IconPlus />}>
          新增
        </Button>
      </span>
    </Dropdown>
  );
}

type RawMap = Partial<{ [key in string]: JsonValue }>;

function isRawMap(v: JsonValue | undefined): v is RawMap {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function formatYamlScalar(v: JsonValue): string {
  if (typeof v === "boolean" || typeof v === "number") return String(v);
  if (v === null) return "null";
  if (typeof v === "string") {
    if (
      v === "" ||
      /[:#{}[\],&*!|>'"%@`]/.test(v) ||
      /^\s|\s$/.test(v) ||
      /^(true|false|null|yes|no|on|off|\d+)$/i.test(v)
    ) {
      return JSON.stringify(v);
    }
    return v;
  }
  return JSON.stringify(v);
}

function formatProxyYaml(raw: JsonValue, indent = 0): string {
  if (!isRawMap(raw)) return "";
  const pad = " ".repeat(indent);
  const lines: string[] = [];
  for (const [k, v] of Object.entries(raw)) {
    if (v === undefined) continue;
    if (isRawMap(v)) {
      lines.push(`${pad}${k}:`);
      lines.push(formatProxyYaml(v, indent + 2));
    } else if (Array.isArray(v)) {
      lines.push(`${pad}${k}: ${JSON.stringify(v)}`);
    } else {
      lines.push(`${pad}${k}: ${formatYamlScalar(v)}`);
    }
  }
  return lines.join("\n");
}

function isSimpleFormProxy(raw: RawMap | undefined): boolean {
  if (!raw) return true;
  const t = String(raw.type ?? "").toLowerCase();
  if (isRealityVision(raw)) return true;
  if (t === "socks5" || t === "http") return true;
  return false;
}

export function ManualNodeModal({
  node,
  onClose,
}: {
  node: ManualNode | null;
  onClose: () => void;
}) {
  const { data: model } = useModel();
  const saveManual = useSaveManualNode({ errorFeedback: "local" });
  const saveGroup = useSaveNodeGroup({ errorFeedback: "local" });

  const nodeGroups = model?.node_groups ?? [];
  const manualNodes = model?.manual_nodes ?? [];
  const isEdit = Boolean(node && manualNodes.some((x) => x.id === node.id));

  const initialRaw: RawMap | undefined =
    node && typeof node.kind === "object" && "Proxy" in node.kind && isRawMap(node.kind.Proxy.raw)
      ? node.kind.Proxy.raw
      : undefined;

  const canUseForm = !initialRaw || isSimpleFormProxy(initialRaw);
  const initialProto = initialRaw
    ? String(initialRaw.type ?? "vless").toLowerCase()
    : "vless";
  const initialReality =
    initialRaw && isRawMap(initialRaw["reality-opts"])
      ? initialRaw["reality-opts"]
      : undefined;

  const [mode, setMode] = useState<"form" | "yaml">(canUseForm ? "form" : "yaml");
  const [linkInput, setLinkInput] = useState("");
  const [linkErr, setLinkErr] = useState("");
  const [name, setName] = useState(node?.name ?? "");
  const [protocol, setProtocol] = useState(
    initialProto === "socks5" || initialProto === "http" ? initialProto : "vless",
  );
  const [server, setServer] = useState(String(initialRaw?.server ?? ""));
  const [port, setPort] = useState(
    initialRaw?.port != null ? String(initialRaw.port) : "443",
  );
  const [uuid, setUuid] = useState(String(initialRaw?.uuid ?? ""));
  const [sni, setSni] = useState(String(initialRaw?.servername ?? ""));
  const [pbk, setPbk] = useState(String(initialReality?.["public-key"] ?? ""));
  const [sid, setSid] = useState(String(initialReality?.["short-id"] ?? ""));
  const [fp] = useState(String(initialRaw?.["client-fingerprint"] ?? "chrome"));
  const [username, setUsername] = useState(String(initialRaw?.username ?? ""));
  const [password, setPassword] = useState(String(initialRaw?.password ?? ""));
  const [tls, setTls] = useState(Boolean(initialRaw?.tls ?? false));
  const [udp, setUdp] = useState(Boolean(initialRaw?.udp ?? true));
  const [yamlText, setYamlText] = useState(() =>
    initialRaw ? formatProxyYaml(initialRaw) : "",
  );
  const [groups, setGroups] = useState<string[]>(() =>
    node ? resolveManualNodeGroupIds(node, nodeGroups) : [],
  );

  const [error, setError] = useState("");
  const [nameErr, setNameErr] = useState("");
  const [serverErr, setServerErr] = useState("");
  const nameRef = useRef<HTMLInputElement>(null);
  const serverRef = useRef<HTMLInputElement>(null);

  const applyRawToForm = (raw: RawMap) => {
    const rawName = raw.name != null ? String(raw.name) : "";
    if (!name.trim() && rawName) setName(rawName);
    setYamlText(formatProxyYaml(raw));

    const t = String(raw.type ?? "").toLowerCase();
    if (isRealityVision(raw)) {
      const rOpts = isRawMap(raw["reality-opts"]) ? raw["reality-opts"] : undefined;
      setProtocol("vless");
      setServer(String(raw.server ?? ""));
      setPort(String(raw.port ?? "443"));
      setUuid(String(raw.uuid ?? ""));
      setSni(String(raw.servername ?? ""));
      setPbk(String(rOpts?.["public-key"] ?? ""));
      setSid(String(rOpts?.["short-id"] ?? ""));
      setUdp(Boolean(raw.udp ?? true));
      return true;
    }
    if (t === "socks5" || t === "http") {
      setProtocol(t);
      setServer(String(raw.server ?? ""));
      setPort(String(raw.port ?? (t === "socks5" ? "1080" : "8080")));
      setUsername(String(raw.username ?? ""));
      setPassword(String(raw.password ?? ""));
      setTls(Boolean(raw.tls ?? false));
      setUdp(Boolean(raw.udp ?? t === "socks5"));
      return true;
    }
    return false;
  };

  const handleShareLinkChange = async (text: string) => {
    setLinkInput(text);
    const trimmed = text.trim();
    if (!trimmed) {
      setLinkErr("");
      return;
    }
    const res = await commands.parseShareLink(trimmed);
    if (res.status === "error") {
      setLinkErr(res.error);
      return;
    }
    setLinkErr("");
    if (isRawMap(res.data.raw)) {
      const strippedSuffix =
        res.data.stripped.length > 0
          ? `（已忽略不支持的字段：${res.data.stripped.join("、")}）`
          : "";
      const filledForm = applyRawToForm(res.data.raw);
      if (filledForm) {
        Toast.success({
          content: `已从分享链接解析节点参数${strippedSuffix}`,
          duration: res.data.stripped.length > 0 ? 2.4 : 1.5,
          showClose: false,
        });
      } else {
        setMode("yaml");
        Toast.info({
          content: `已解析该协议分享链接并切换至 YAML 模式${strippedSuffix}`,
          duration: res.data.stripped.length > 0 ? 2.6 : 2,
          showClose: false,
        });
      }
    }
  };

  const syncCustomGroupRemovals = async (nodeId: string, selectedGroupIds: string[]) => {
    for (const g of nodeGroups) {
      const inMembers = (g.members ?? []).some(
        (m) => "manual_id" in m && m.manual_id === nodeId,
      );
      if (inMembers && !selectedGroupIds.includes(g.id)) {
        await saveGroup.mutateAsync({
          ...g,
          members: (g.members ?? []).filter(
            (m) => !("manual_id" in m && m.manual_id === nodeId),
          ),
        });
      }
    }
  };

  const submit = async () => {
    setError("");
    setNameErr("");
    setServerErr("");

    let rawToSave: JsonValue;
    let finalName = name.trim();
    let strippedKeys: string[] = [];

    if (mode === "form") {
      if (!finalName) {
        setNameErr("请输入节点名称");
        nameRef.current?.focus();
        return;
      }
      if (!server.trim()) {
        setServerErr("请输入服务器地址（域名或 IP）");
        serverRef.current?.focus();
        return;
      }
      const p = Number(port);
      if (!Number.isInteger(p) || p < 1 || p > 65535) {
        setError("端口需为 1–65535 的整数");
        return;
      }
      if (protocol === "vless") {
        if (!uuid.trim()) {
          setError("VLESS + REALITY 节点需填写 UUID");
          return;
        }
        if (!sni.trim()) {
          setError("VLESS + REALITY 节点需填写 SNI");
          return;
        }
        if (!pbk.trim()) {
          setError("VLESS + REALITY 节点需填写 Public Key");
          return;
        }
        const pbkErr = publicKeyError(pbk);
        if (pbkErr) {
          setError(`Public Key 格式错误：${pbkErr}`);
          return;
        }
        const sidErr = shortIdError(sid);
        if (sidErr) {
          setError(`Short ID 格式错误：${sidErr}`);
          return;
        }
        rawToSave = {
          name: finalName,
          type: "vless",
          server: server.trim(),
          port: p,
          uuid: uuid.trim(),
          network: "tcp",
          tls: true,
          udp,
          flow: "xtls-rprx-vision",
          servername: sni.trim(),
          "client-fingerprint": fp || "chrome",
          "reality-opts": {
            "public-key": pbk.trim(),
            ...(sid.trim() ? { "short-id": sid.trim() } : {}),
          },
        };
      } else {
        rawToSave = {
          name: finalName,
          type: protocol,
          server: server.trim(),
          port: p,
          ...(username.trim() ? { username: username.trim() } : {}),
          ...(password ? { password } : {}),
          ...(tls ? { tls: true } : {}),
          ...(protocol === "socks5" ? { udp } : {}),
        };
      }
    } else {
      if (!yamlText.trim()) {
        setError("请粘贴节点 YAML 内容");
        return;
      }
      const parsed = await commands.parseProxyYaml(yamlText);
      if (parsed.status === "error") {
        setError(parsed.error);
        return;
      }
      if (!finalName && isRawMap(parsed.data.raw) && parsed.data.raw.name) {
        finalName = String(parsed.data.raw.name).trim();
      }
      if (!finalName) {
        setNameErr("请输入节点名称");
        nameRef.current?.focus();
        return;
      }
      rawToSave = parsed.data.raw;
      strippedKeys = parsed.data.stripped;
    }

    const nextId = node?.id ?? `man-${Date.now()}`;
    try {
      await saveManual.mutateAsync({
        id: nextId,
        name: finalName,
        groups,
        kind: { Proxy: { raw: rawToSave } },
      });
      if (isEdit) {
        await syncCustomGroupRemovals(nextId, groups);
      }
      if (strippedKeys.length > 0) {
        Toast.warning({
          content: `${isEdit ? "节点已更新" : "手动节点已添加"}（已忽略不支持的字段：${strippedKeys.join("、")}）`,
          duration: 2.6,
          showClose: false,
        });
      } else {
        Toast.success({
          content: isEdit ? "节点已更新" : "手动节点已添加",
          duration: 1.6,
          showClose: false,
        });
      }
      onClose();
    } catch (e) {
      setError(isValidationError(e) ? validationText(e.errors) : errorMessage(e));
    }
  };

  return (
    <Modal
      visible
      title={
        <div style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
          <span>{isEdit ? "编辑节点" : "新增节点"}</span>
        </div>
      }
      onCancel={saveManual.isPending ? undefined : onClose}
      width={580}
      className="routa-fixed-modal routa-modal-h-lg"
      getPopupContainer={getWindowBodyContainer}
      footer={
        <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
          <Button
            className="routa-btn-neutral"
            disabled={saveManual.isPending}
            onClick={onClose}
          >
            取消
          </Button>
          <Button
            theme="solid"
            type="primary"
            loading={saveManual.isPending}
            onClick={() => void submit()}
          >
            保存
          </Button>
        </div>
      }
    >
      <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
        {error && <InlineAlert type="danger" description={error} />}

        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
          <Typography.Text strong size="small">
            配置方式
          </Typography.Text>
          <RadioGroup
            type="button"
            value={mode}
            onChange={(e) => {
              const nextMode = e.target.value as "form" | "yaml";
              if (nextMode === "yaml" && !yamlText.trim() && server.trim()) {
                const p = Number(port) || 443;
                const previewObj: RawMap =
                  protocol === "vless"
                    ? {
                        name: name.trim() || "未命名节点",
                        type: "vless",
                        server: server.trim(),
                        port: p,
                        uuid: uuid.trim(),
                        network: "tcp",
                        tls: true,
                        udp,
                        flow: "xtls-rprx-vision",
                        servername: sni.trim(),
                        "client-fingerprint": fp || "chrome",
                        "reality-opts": {
                          "public-key": pbk.trim(),
                          ...(sid.trim() ? { "short-id": sid.trim() } : {}),
                        },
                      }
                    : {
                        name: name.trim() || "未命名节点",
                        type: protocol,
                        server: server.trim(),
                        port: p,
                      };
                setYamlText(formatProxyYaml(previewObj));
              }
              setMode(nextMode);
            }}
          >
            <Radio value="form">表单配置</Radio>
            <Radio value="yaml">YAML</Radio>
          </RadioGroup>
        </div>

        {mode === "form" && (
          <div>
            <Typography.Text strong size="small" style={{ display: "block", marginBottom: 4 }}>
              分享链接自动填写（支持 vless:// 等分享链接）
            </Typography.Text>
            <Input
              placeholder="粘贴 vless://... 分享链接可自动填入表单"
              value={linkInput}
              onChange={(v) => void handleShareLinkChange(v)}
            />
            {linkErr && (
              <Typography.Text
                type="danger"
                size="small"
                style={{ display: "block", marginTop: 4 }}
              >
                {linkErr}
              </Typography.Text>
            )}
          </div>
        )}

        <div>
          <Typography.Text strong size="small" style={{ display: "block", marginBottom: 4 }}>
            名称
          </Typography.Text>
          <Input
            ref={nameRef}
            placeholder="例如：日本备用 VLESS"
            value={name}
            validateStatus={nameErr ? "error" : "default"}
            onChange={(v) => {
              setName(v);
              if (nameErr) setNameErr("");
            }}
          />
          {nameErr && (
            <Typography.Text
              type="danger"
              size="small"
              style={{ display: "block", marginTop: 4 }}
            >
              {nameErr}
            </Typography.Text>
          )}
        </div>

        {mode === "form" ? (
          <>
            <div
              style={{
                display: "grid",
                gridTemplateColumns: "176px minmax(0, 1fr) 96px",
                gap: 10,
              }}
            >
              <div>
                <Typography.Text size="small" style={{ display: "block", marginBottom: 4 }}>
                  协议类型
                </Typography.Text>
                <Select
                  style={{ width: "100%" }}
                  value={protocol}
                  onChange={(v) => setProtocol(String(v))}
                  optionList={[
                    { value: "vless", label: "VLESS + REALITY" },
                    { value: "socks5", label: "SOCKS5" },
                    { value: "http", label: "HTTP" },
                  ]}
                />
              </div>
              <div>
                <Typography.Text size="small" style={{ display: "block", marginBottom: 4 }}>
                  服务器
                </Typography.Text>
                <Input
                  ref={serverRef}
                  value={server}
                  validateStatus={serverErr ? "error" : "default"}
                  onChange={(v) => {
                    const split = splitHostPort(v);
                    if (split) {
                      setServer(split.host);
                      setPort(split.port);
                    } else {
                      setServer(v);
                    }
                    if (serverErr) setServerErr("");
                  }}
                  placeholder="example.com"
                />
                {serverErr && (
                  <Typography.Text
                    type="danger"
                    size="small"
                    style={{ display: "block", marginTop: 4 }}
                  >
                    {serverErr}
                  </Typography.Text>
                )}
              </div>
              <div>
                <Typography.Text size="small" style={{ display: "block", marginBottom: 4 }}>
                  端口
                </Typography.Text>
                <Input value={port} onChange={setPort} />
              </div>
            </div>

            {protocol === "vless" ? (
              <>
                <div>
                  <Typography.Text size="small" style={{ display: "block", marginBottom: 4 }}>
                    UUID
                  </Typography.Text>
                  <Input
                    value={uuid}
                    onChange={setUuid}
                    style={{ fontFamily: "Consolas, monospace" }}
                  />
                </div>
                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
                  <div>
                    <Typography.Text size="small" style={{ display: "block", marginBottom: 4 }}>
                      SNI
                    </Typography.Text>
                    <Input value={sni} onChange={setSni} placeholder="www.microsoft.com" />
                  </div>
                  <div>
                    <Typography.Text size="small" style={{ display: "block", marginBottom: 4 }}>
                      Short ID
                    </Typography.Text>
                    <Input value={sid} onChange={setSid} placeholder="可留空" />
                  </div>
                </div>
                <div>
                  <Typography.Text size="small" style={{ display: "block", marginBottom: 4 }}>
                    Public Key
                  </Typography.Text>
                  <Input
                    value={pbk}
                    onChange={setPbk}
                    style={{ fontFamily: "Consolas, monospace" }}
                  />
                </div>
                <div
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                  }}
                >
                  <Typography.Text size="small">转发 UDP</Typography.Text>
                  <Switch size="small" aria-label="转发 UDP" checked={udp} onChange={setUdp} />
                </div>
              </>
            ) : (
              <>
                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
                  <div>
                    <Typography.Text size="small" style={{ display: "block", marginBottom: 4 }}>
                      用户名（可选）
                    </Typography.Text>
                    <Input
                      value={username}
                      onChange={setUsername}
                      placeholder="留空表示无认证"
                    />
                  </div>
                  <div>
                    <Typography.Text size="small" style={{ display: "block", marginBottom: 4 }}>
                      密码（可选）
                    </Typography.Text>
                    <Input
                      mode="password"
                      value={password}
                      onChange={setPassword}
                      placeholder="可选"
                    />
                  </div>
                </div>
                <div style={{ display: "flex", gap: 24, alignItems: "center", paddingTop: 2 }}>
                  <div style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
                    <Typography.Text size="small">TLS 加密</Typography.Text>
                    <Switch size="small" aria-label="TLS 加密" checked={tls} onChange={setTls} />
                  </div>
                  {protocol === "socks5" && (
                    <div style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
                      <Typography.Text size="small">转发 UDP</Typography.Text>
                      <Switch
                        size="small"
                        aria-label="转发 UDP"
                        checked={udp}
                        onChange={setUdp}
                      />
                    </div>
                  )}
                </div>
              </>
            )}
          </>
        ) : (
          <div>
            <Typography.Text size="small" style={{ display: "block", marginBottom: 4 }}>
              mihomo 节点 YAML
            </Typography.Text>
            <TextArea
              rows={8}
              value={yamlText}
              onChange={setYamlText}
              placeholder={"- name: 示例节点\n  type: vless\n  server: example.com\n  port: 443"}
              style={{ fontFamily: "Consolas, monospace" }}
            />
          </div>
        )}

        {nodeGroups.length > 0 && (
          <div>
            <Typography.Text strong size="small" style={{ display: "block", marginBottom: 6 }}>
              所属分组
            </Typography.Text>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 12 }}>
              {nodeGroups.map((g) => (
                <Checkbox
                  key={g.id}
                  checked={groups.includes(g.id)}
                  onChange={(e) =>
                    setGroups((gs) =>
                      e.target.checked ? [...gs, g.id] : gs.filter((x) => x !== g.id),
                    )
                  }
                >
                  {g.name}
                </Checkbox>
              ))}
            </div>
          </div>
        )}
      </div>
    </Modal>
  );
}

export function NodeGroupModal({
  group,
  onClose,
}: {
  group: NodeGroup | null;
  onClose: () => void;
}) {
  const { data: model } = useModel();
  const saveGroup = useSaveNodeGroup({ errorFeedback: "local" });
  const saveManual = useSaveManualNode({ errorFeedback: "local" });

  const subscriptions = model?.subscriptions ?? [];
  const manualNodes = model?.manual_nodes ?? [];
  const nodeGroups = model?.node_groups ?? [];
  const isEdit = Boolean(group && nodeGroups.some((g) => g.id === group.id));

  const [name, setName] = useState(group?.name ?? "");
  const [nameErr, setNameErr] = useState("");
  const [error, setError] = useState("");
  const nameRef = useRef<HTMLInputElement>(null);

  const [members, setMembers] = useState<NodeRef[]>(() => {
    if (!isEdit || !group || !model) return group?.members ?? [];
    return expandMembers(model, [{ group: { Custom: group.id } }]);
  });

  const options = useMemo(
    () => [
      ...subscriptions.flatMap((s) =>
        s.nodes.map((n) => ({
          ref: { subscription_id: s.id, name: n.name } as NodeRef,
          label: `${n.name} · ${s.name}`,
        })),
      ),
      ...manualNodes.map((n) => ({
        ref: { manual_id: n.id } as NodeRef,
        label: `${n.name} · 手动`,
      })),
    ],
    [subscriptions, manualNodes],
  );

  const submit = async () => {
    setError("");
    if (!name.trim()) {
      setNameErr("请输入分组名称");
      nameRef.current?.focus();
      return;
    }
    setNameErr("");

    const groupId = group?.id ?? `grp-${Date.now()}`;
    try {
      await saveGroup.mutateAsync({
        id: groupId,
        name: name.trim(),
        members,
      });
      // If editing, remove groupId from any manual node whose membership was deselected
      if (isEdit) {
        const selectedManualIds = new Set(
          members
            .filter((m): m is Extract<NodeRef, { manual_id: string }> => "manual_id" in m)
            .map((m) => m.manual_id),
        );
        for (const mn of manualNodes) {
          if (mn.groups.includes(groupId) && !selectedManualIds.has(mn.id)) {
            await saveManual.mutateAsync({
              ...mn,
              groups: mn.groups.filter((gid) => gid !== groupId),
            });
          }
        }
      }
      Toast.success({
        content: isEdit ? "分组已更新" : "分组已创建",
        duration: 1.6,
        showClose: false,
      });
      onClose();
    } catch (e) {
      setError(isValidationError(e) ? validationText(e.errors) : errorMessage(e));
    }
  };

  return (
    <Modal
      visible
      title={isEdit ? "编辑分组" : "新建分组"}
      onCancel={saveGroup.isPending ? undefined : onClose}
      width={480}
      className="routa-fixed-modal routa-modal-h-sm"
      getPopupContainer={getWindowBodyContainer}
      footer={
        <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
          <Button
            className="routa-btn-neutral"
            disabled={saveGroup.isPending}
            onClick={onClose}
          >
            取消
          </Button>
          <Button
            theme="solid"
            type="primary"
            loading={saveGroup.isPending}
            onClick={() => void submit()}
          >
            保存
          </Button>
        </div>
      }
    >
      <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
        {error && <InlineAlert type="danger" description={error} />}
        <div>
          <Typography.Text strong size="small" style={{ display: "block", marginBottom: 6 }}>
            分组名称
          </Typography.Text>
          <Input
            ref={nameRef}
            placeholder="例如：低延迟备用组"
            value={name}
            validateStatus={nameErr ? "error" : "default"}
            onChange={(v) => {
              setName(v);
              if (nameErr) setNameErr("");
            }}
          />
          {nameErr && (
            <Typography.Text
              type="danger"
              size="small"
              style={{ display: "block", marginTop: 4 }}
            >
              {nameErr}
            </Typography.Text>
          )}
        </div>
        <div>
          <Typography.Text strong size="small" style={{ display: "block", marginBottom: 6 }}>
            分组成员
          </Typography.Text>
          <Select
            multiple
            filter
            placeholder="选择节点加入分组"
            style={{ width: "100%" }}
            value={members.map(nodeKey)}
            onChange={(vals) => {
              const keys = Array.isArray(vals) ? vals.map(String) : [];
              setMembers(
                keys
                  .map((k) => options.find((o) => nodeKey(o.ref) === k)?.ref)
                  .filter((r): r is NodeRef => !!r),
              );
            }}
            optionList={options.map((o) => ({ value: nodeKey(o.ref), label: o.label }))}
          />
        </div>
      </div>
    </Modal>
  );
}

export function TailscaleModal({
  node,
  onClose,
}: {
  node: ManualNode | null;
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const { data: model } = useModel();
  const { data: status } = useStatus();
  const saveManual = useSaveManualNode({ errorFeedback: "local" });
  const testDelays = useTestDelays();

  const manualNodes = model?.manual_nodes ?? [];
  const nodeGroups = model?.node_groups ?? [];
  const interfaces = status?.interfaces ?? [];

  const [isWizard] = useState(
    () => !(node && manualNodes.some((n) => n.id === node.id)),
  );
  const [nodeId] = useState(() => node?.id ?? `man-ts-${Date.now()}`);
  const [persistedInWizard, setPersistedInWizard] = useState(false);

  const initialTs =
    node && typeof node.kind === "object" && "Tailscale" in node.kind
      ? node.kind.Tailscale
      : null;

  const [step, setStep] = useState(0);
  const [name, setName] = useState(node?.name ?? "");
  const [hostname, setHostname] = useState(initialTs?.hostname ?? "mihomo-ts");
  const [exitNode, setExitNode] = useState(initialTs?.exit_node ?? "");
  const [loginMethod, setLoginMethod] = useState<"browser" | "key">(
    initialTs?.auth_key ? "key" : "browser",
  );
  const [authKey, setAuthKey] = useState(initialTs?.auth_key ?? "");
  const [udp, setUdp] = useState(initialTs?.udp ?? true);
  const [ephemeral, setEphemeral] = useState(initialTs?.ephemeral ?? false);
  const [iface, setIface] = useState<string | null>(initialTs?.interface ?? null);
  const [groups, setGroups] = useState<string[]>(() =>
    node ? resolveManualNodeGroupIds(node, nodeGroups) : [],
  );

  const [authBusy, setAuthBusy] = useState(false);
  const [probeBusy, setProbeBusy] = useState(false);
  const [probeMs, setProbeMs] = useState<number | null>(null);
  const [nameErr, setNameErr] = useState("");
  const [keyErr, setKeyErr] = useState("");
  const [error, setError] = useState("");
  const nameRef = useRef<HTMLInputElement>(null);
  const keyRef = useRef<HTMLInputElement>(null);
  const tsAdvRef = useRef<HTMLDivElement>(null);

  const { peers, error: peersError } = useTailnetPeers(!isWizard || step === 2);
  const candidates = useMemo(() => exitCandidates(peers), [peers]);

  const proxyKey = name.trim() ? `${MANUAL_PREFIX}/${name.trim()}` : null;
  const tsRuntime = proxyKey ? status?.tailscale[proxyKey] : undefined;
  const parsedRuntime = parseTailscaleState(tsRuntime);
  const loggedIn = parsedRuntime.state === "LoggedIn";
  const loginUrl = parsedRuntime.url;
  const loggedInIp = parsedRuntime.ip;

  // Auto-advance wizard Step 1 -> Step 2 once backend reports LoggedIn
  useEffect(() => {
    if (isWizard && step === 1 && loggedIn) {
      Toast.success({ content: "Tailscale 登录授权成功", duration: 1.6, showClose: false });
      setStep(2);
    }
  }, [isWizard, step, loggedIn]);

  const validateStep0 = () => {
    if (!name.trim()) {
      setNameErr("请输入实例名称");
      nameRef.current?.focus();
      return false;
    }
    if (loginMethod === "key" && !authKey.trim()) {
      setKeyErr("请输入 Tailscale Auth Key");
      keyRef.current?.focus();
      return false;
    }
    setNameErr("");
    setKeyErr("");
    return true;
  };

  const buildNode = (): ManualNode => ({
    id: nodeId,
    name: name.trim() || "Tailscale 实例",
    groups,
    kind: {
      Tailscale: {
        hostname: hostname.trim() || "mihomo-ts",
        exit_node: exitNode.trim(),
        ephemeral,
        udp,
        auth_key: loginMethod === "key" ? authKey.trim() || null : null,
        interface: iface,
      },
    },
  });

  const handleStep0Next = async () => {
    if (!validateStep0()) return;
    setError("");
    setAuthBusy(true);
    try {
      await saveManual.mutateAsync(buildNode());
      setPersistedInWizard(true);
      setStep(1);
    } catch (e) {
      setError(isValidationError(e) ? validationText(e.errors) : errorMessage(e));
    } finally {
      setAuthBusy(false);
    }
  };

  const handleTriggerAuth = async () => {
    setError("");
    if (loginMethod === "browser" && loginUrl) {
      await commands.openLoginUrl(loginUrl);
      return;
    }
    setAuthBusy(true);
    try {
      await saveManual.mutateAsync(buildNode());
      setPersistedInWizard(true);
      const fresh = await commands.getStatus();
      const pk = name.trim() ? `${MANUAL_PREFIX}/${name.trim()}` : null;
      const st = pk ? fresh.tailscale[pk] : undefined;
      if (st && typeof st === "object" && "NeedsLogin" in st && st.NeedsLogin.url) {
        await commands.openLoginUrl(st.NeedsLogin.url);
      } else {
        Toast.info({
          content:
            loginMethod === "key"
              ? "已提交 Auth Key，正在等待内核连接 Tailnet…"
              : "已通知内核请求授权链接，请确保内核处于运行状态",
          duration: 2.2,
          showClose: false,
        });
      }
    } catch (e) {
      setError(isValidationError(e) ? validationText(e.errors) : errorMessage(e));
    } finally {
      setAuthBusy(false);
    }
  };

  const handleCancelModal = async () => {
    // Clean up temporary wizard node if user cancels before completing or choosing "稍后授权"
    if (isWizard && persistedInWizard) {
      await commands.deleteManualNode(nodeId);
      await Promise.all([
        qc.invalidateQueries({ queryKey: ["model"] }),
        qc.invalidateQueries({ queryKey: ["status"] }),
      ]);
    }
    onClose();
  };

  const handleApplyAndProbe = async () => {
    if (!name.trim()) return;
    setProbeBusy(true);
    setProbeMs(null);
    setError("");
    try {
      await saveManual.mutateAsync(buildNode());
      setPersistedInWizard(true);
      const pk = `${MANUAL_PREFIX}/${name.trim()}`;
      const res = await testDelays.mutateAsync([pk]);
      const pair = res.find(([k]) => k === pk);
      if (pair && pair[1].ms != null) {
        setProbeMs(pair[1].ms);
        Toast.success({ content: "出口节点连通性验证通过", duration: 1.6, showClose: false });
      } else {
        setError("出口节点探测超时，请检查对端设备是否在线且开启了 Exit Node");
      }
    } catch (e) {
      setError(isValidationError(e) ? validationText(e.errors) : errorMessage(e));
    } finally {
      setProbeBusy(false);
    }
  };

  const handleFinalSave = async () => {
    if (!name.trim()) {
      setNameErr("请输入实例名称");
      nameRef.current?.focus();
      return;
    }
    setError("");
    try {
      await saveManual.mutateAsync(buildNode());
      Toast.success({
        content: isWizard ? "Tailscale 实例已创建" : "Tailscale 设置已保存",
        duration: 1.6,
        showClose: false,
      });
      onClose();
    } catch (e) {
      setError(isValidationError(e) ? validationText(e.errors) : errorMessage(e));
    }
  };

  const tsAdvSummary = `${hostname.trim() || "mihomo-ts"} · ${udp ? "UDP 开启" : "仅 TCP"}`;

  return (
    <Modal
      visible
      title={
        <div style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
          <span>{isWizard ? "新建 Tailscale 实例" : "Tailscale 登录与出口设置"}</span>
        </div>
      }
      onCancel={saveManual.isPending || authBusy ? undefined : () => void handleCancelModal()}
      width={560}
      className="routa-fixed-modal routa-modal-h-md"
      getPopupContainer={getWindowBodyContainer}
      footer={
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
          <div>
            {isWizard && step > 0 && (
              <Button
                className="routa-btn-neutral"
                disabled={saveManual.isPending || authBusy}
                onClick={() => setStep(step - 1)}
              >
                上一步
              </Button>
            )}
          </div>
          <div style={{ display: "flex", gap: 8 }}>
            <Button
              className="routa-btn-neutral"
              disabled={saveManual.isPending || authBusy}
              onClick={() => void handleCancelModal()}
            >
              取消
            </Button>
            {isWizard && step === 0 && (
              <Button
                theme="solid"
                type="primary"
                loading={authBusy || saveManual.isPending}
                onClick={() => void handleStep0Next()}
              >
                下一步：登录授权
              </Button>
            )}
            {isWizard && step === 1 && (
              <>
                <Button
                  className="routa-btn-neutral"
                  disabled={authBusy}
                  onClick={() => {
                    Toast.info({
                      content: "已保存实例，稍后可点击卡片「去登录」完成授权",
                      duration: 2,
                      showClose: false,
                    });
                    onClose();
                  }}
                >
                  稍后授权
                </Button>
                <Button
                  theme="solid"
                  type="primary"
                  loading={authBusy}
                  onClick={() => void handleTriggerAuth()}
                >
                  {loginMethod === "key"
                    ? "重试 Auth Key 登录"
                    : loginUrl
                      ? "打开浏览器授权"
                      : "请求授权链接"}
                </Button>
              </>
            )}
            {(!isWizard || step === 2) && (
              <Button
                theme="solid"
                type="primary"
                loading={saveManual.isPending}
                onClick={() => void handleFinalSave()}
              >
                保存完成
              </Button>
            )}
          </div>
        </div>
      }
    >
      <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
        {error && <InlineAlert type="danger" description={error} />}

        {isWizard && (
          <Steps type="basic" size="small" current={step} style={{ marginBottom: 4 }}>
            <Steps.Step title="命名配置" />
            <Steps.Step title="登录授权" />
            <Steps.Step title="出口与验证" />
          </Steps>
        )}

        {!isWizard && (
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 10,
              padding: "10px 12px",
              borderRadius: 9,
              background: "#f8fafc",
              border: "1px solid #e5e8ef",
            }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <Tag color={loggedIn ? "green" : "amber"}>{loggedIn ? "已登录" : "待登录"}</Tag>
              <Typography.Text size="small" type="secondary" className="tabular-nums">
                {loggedIn
                  ? `Tailnet IP · ${loggedInIp ?? "已分配"}`
                  : "完成授权后可使用出口节点"}
              </Typography.Text>
            </div>
            {!loggedIn && (
              <Button
                size="small"
                className="routa-btn-neutral"
                loading={authBusy}
                onClick={() => void handleTriggerAuth()}
              >
                立即授权
              </Button>
            )}
          </div>
        )}

        {(!isWizard || step === 0) && (
          <>
            <div>
              <Typography.Text strong size="small" style={{ display: "block", marginBottom: 4 }}>
                名称
              </Typography.Text>
              <Input
                ref={nameRef}
                placeholder="例如：家里 NAS、公司内网"
                value={name}
                validateStatus={nameErr ? "error" : "default"}
                onChange={(v) => {
                  setName(v);
                  if (nameErr) setNameErr("");
                  if (isWizard) setHostname(`mihomo-${v.trim() || "ts"}`);
                }}
              />
              {nameErr && (
                <Typography.Text
                  type="danger"
                  size="small"
                  style={{ display: "block", marginTop: 4 }}
                >
                  {nameErr}
                </Typography.Text>
              )}
            </div>
            <div>
              <Typography.Text strong size="small" style={{ display: "block", marginBottom: 6 }}>
                登录方式
              </Typography.Text>
              <RadioGroup
                value={loginMethod}
                onChange={(e) => {
                  setLoginMethod(e.target.value as "browser" | "key");
                  setKeyErr("");
                }}
              >
                <Radio value="browser">浏览器授权（推荐）</Radio>
                <Radio value="key">使用 auth key</Radio>
              </RadioGroup>
            </div>
            {loginMethod === "key" && (
              <div>
                <Input
                  ref={keyRef}
                  mode="password"
                  placeholder="tskey-auth-..."
                  value={authKey}
                  validateStatus={keyErr ? "error" : "default"}
                  onChange={(v) => {
                    setAuthKey(v);
                    if (keyErr) setKeyErr("");
                  }}
                />
                {keyErr && (
                  <Typography.Text
                    type="danger"
                    size="small"
                    style={{ display: "block", marginTop: 4 }}
                  >
                    {keyErr}
                  </Typography.Text>
                )}
              </div>
            )}
            <div ref={tsAdvRef}>
              <Collapse
                onChange={(keys) => {
                  if (Array.isArray(keys) ? keys.length > 0 : Boolean(keys)) {
                    scrollExpandedIntoView(tsAdvRef.current);
                  }
                }}
              >
                <Collapse.Panel
                  header={
                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        width: "100%",
                        paddingRight: 8,
                      }}
                    >
                      <span>高级选项</span>
                      <span style={{ fontSize: 12, fontWeight: 400, color: "#647082" }}>
                        {tsAdvSummary}
                      </span>
                    </div>
                  }
                  itemKey="ts-adv"
                >
                  <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                    <Input addonBefore="机器名" value={hostname} onChange={setHostname} />
                    <Select
                      style={{ width: "100%" }}
                      value={iface ?? ""}
                      onChange={(v) => setIface(v ? String(v) : null)}
                      optionList={[
                        { value: "", label: "系统默认网卡" },
                        ...interfaces.map((i) => ({
                          value: i.guid,
                          label: i.friendly_name,
                        })),
                      ]}
                    />
                    <div style={{ display: "flex", justifyContent: "space-between" }}>
                      <span>转发 UDP</span>
                      <Switch checked={udp} onChange={setUdp} />
                    </div>
                    <div style={{ display: "flex", justifyContent: "space-between" }}>
                      <span>临时节点（ephemeral）</span>
                      <Switch checked={ephemeral} onChange={setEphemeral} />
                    </div>
                  </div>
                </Collapse.Panel>
              </Collapse>
            </div>
          </>
        )}

        {isWizard && step === 1 && (
          <div
            style={{
              display: "flex",
              flexDirection: "column",
              gap: 12,
              padding: 16,
              borderRadius: 10,
              background: "#f8fafc",
              border: "1px solid #e5e8ef",
            }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <Tag color={loggedIn ? "green" : "amber"}>
                {loggedIn ? "已登录" : "等待授权"}
              </Tag>
              <Typography.Text type="secondary" size="small">
                实例「{name}」· {loginMethod === "key" ? "Auth Key 验证" : "浏览器 OAuth 授权"}
              </Typography.Text>
            </div>
            {loginMethod === "browser" && loginUrl && (
              <Typography.Text size="small" style={{ wordBreak: "break-all" }}>
                授权地址：
                <span style={{ fontFamily: "Consolas, monospace", color: "#0071E6" }}>
                  {loginUrl}
                </span>
              </Typography.Text>
            )}
            <Typography.Text type="tertiary" size="small">
              授权完成后将自动进入下一步；中途取消不会产生孤儿节点。
            </Typography.Text>
          </div>
        )}

        {(!isWizard || step === 2) && (
          <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            <Typography.Text strong size="small">
              选择 Tailnet 出口节点（Exit Node）
            </Typography.Text>
            {candidates.length > 0 ? (
              <RadioGroup
                direction="vertical"
                value={exitNode}
                onChange={(e) => {
                  setExitNode(String(e.target.value));
                  setProbeMs(null);
                }}
              >
                {candidates.map((p) => (
                  <Radio key={p.ips[0]} value={p.ips[0]}>
                    <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
                      <span>{p.host_name}</span>
                      <span
                        style={{
                          fontFamily: "Consolas, monospace",
                          color: "#647082",
                          fontSize: 12,
                        }}
                      >
                        {p.ips[0]}
                      </span>
                      <Tag size="small" color={p.online ? "green" : "grey"}>
                        {p.online ? "在线" : "离线"}
                      </Tag>
                    </span>
                  </Radio>
                ))}
                <Radio value="">不使用出口节点（只访问 tailnet 内设备）</Radio>
              </RadioGroup>
            ) : (
              <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                <Input
                  value={exitNode}
                  onChange={(v) => {
                    setExitNode(v);
                    setProbeMs(null);
                  }}
                  placeholder="输入 Exit Node 主机名或 Tailnet IP（留空只访问内网）"
                />
                {peersError && (
                  <Typography.Text type="tertiary" size="small">
                    {peersError}（可直接手动输入 Exit Node 地址）
                  </Typography.Text>
                )}
              </div>
            )}

            {exitNode.trim() ? (
              <div style={{ display: "flex", alignItems: "center", gap: 10, marginTop: 4 }}>
                <Button
                  size="small"
                  className="routa-btn-neutral"
                  loading={probeBusy}
                  disabled={status?.core !== "Running"}
                  onClick={() => void handleApplyAndProbe()}
                >
                  应用并测速
                </Button>
                {probeMs !== null && <Tag color="green">出口节点已生效 · {probeMs} ms</Tag>}
              </div>
            ) : (
              <Typography.Text type="tertiary" size="small">
                仅转发 Tailnet 内网流量，卡片将标记为「仅内网」且不参与公网延迟测试。
              </Typography.Text>
            )}

            {nodeGroups.length > 0 && (
              <div style={{ paddingTop: 4 }}>
                <Typography.Text
                  strong
                  size="small"
                  style={{ display: "block", marginBottom: 6 }}
                >
                  所属分组
                </Typography.Text>
                <div style={{ display: "flex", flexWrap: "wrap", gap: 12 }}>
                  {nodeGroups.map((g) => (
                    <Checkbox
                      key={g.id}
                      checked={groups.includes(g.id)}
                      onChange={(e) =>
                        setGroups((gs) =>
                          e.target.checked ? [...gs, g.id] : gs.filter((x) => x !== g.id),
                        )
                      }
                    >
                      {g.name}
                    </Checkbox>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </Modal>
  );
}

const YAML_IMPORT_PLACEHOLDER =
  "proxies:\n  - name: 新加坡专线\n    type: vless\n    server: sg-demo.example.com\n    port: 443\n  - name: 东京调试\n    type: socks5\n    server: 127.0.0.1\n    port: 10809";

export function BatchYamlModal({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient();
  const { show: showOutcome } = useApplyResult();

  const [text, setText] = useState("");
  const [parsed, setParsed] = useState<ParsedProxy[] | null>(null);
  const [parseErr, setParseErr] = useState("");
  const [busy, setBusy] = useState(false);

  const handleParse = async () => {
    setParseErr("");
    setBusy(true);
    try {
      const res = await commands.parseProxyYamlBatch(text);
      if (res.status === "error") {
        setParsed(null);
        setParseErr(res.error);
        return;
      }
      if (res.data.length === 0) {
        setParsed(null);
        setParseErr("未识别到有效节点定义，请检查 YAML 格式");
        return;
      }
      setParsed(res.data);
    } finally {
      setBusy(false);
    }
  };

  const handleSave = async () => {
    if (!parsed?.length) return;
    setParseErr("");
    setBusy(true);
    try {
      const nodes: ManualNode[] = parsed.map((p, idx) => {
        const rawObj = isRawMap(p.raw) ? p.raw : {};
        const rawName = rawObj.name != null ? String(rawObj.name).trim() : "";
        return {
          id: `man-${Date.now()}-${idx}`,
          name: rawName || `导入节点 ${idx + 1}`,
          groups: [],
          kind: { Proxy: { raw: p.raw } },
        };
      });
      const saved = await commands.saveManualNodes(nodes);
      if (saved.status === "error") {
        setParseErr(validationText(saved.error));
        return;
      }
      showOutcome(saved.data);
      await Promise.all([
        qc.invalidateQueries({ queryKey: ["model"] }),
        qc.invalidateQueries({ queryKey: ["status"] }),
      ]);
      Toast.success({
        content: `已批量导入 ${nodes.length} 个手动节点`,
        duration: 1.8,
        showClose: false,
      });
      onClose();
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      visible
      title={
        <div style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
          <span>导入 YAML</span>
        </div>
      }
      onCancel={busy ? undefined : onClose}
      width={560}
      className="routa-fixed-modal routa-modal-h-md"
      getPopupContainer={getWindowBodyContainer}
      footer={
        <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
          <Button className="routa-btn-neutral" disabled={busy} onClick={onClose}>
            取消
          </Button>
          <Button
            theme="solid"
            type="primary"
            loading={busy && Boolean(parsed?.length)}
            disabled={!parsed?.length}
            onClick={() => void handleSave()}
          >
            全部保存
          </Button>
        </div>
      }
    >
      <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        {parseErr && <InlineAlert type="danger" description={parseErr} />}
        <TextArea
          rows={9}
          value={text}
          placeholder={YAML_IMPORT_PLACEHOLDER}
          onChange={(v) => {
            setText(v);
            setParsed(null);
            setParseErr("");
          }}
          style={{ fontFamily: "Consolas, monospace" }}
        />
        <div>
          <Button
            className="routa-btn-neutral"
            loading={busy && !parsed}
            disabled={!text.trim()}
            onClick={() => void handleParse()}
          >
            解析预览
          </Button>
        </div>
        {parsed && (
          <div
            style={{
              padding: 12,
              borderRadius: 8,
              background: "#f8fafc",
              border: "1px solid #e5e8ef",
              maxHeight: 160,
              overflowY: "auto",
            }}
          >
            <Typography.Text strong size="small" style={{ display: "block", marginBottom: 6 }}>
              共解析 {parsed.length} 个节点
            </Typography.Text>
            {parsed.map((p, i) => {
              const rawObj = isRawMap(p.raw) ? p.raw : {};
              const pName = String(rawObj.name ?? `节点 ${i + 1}`);
              const pType = String(rawObj.type ?? "proxy");
              const pServer = String(rawObj.server ?? "");
              const pPort = rawObj.port != null ? `:${rawObj.port}` : "";
              return (
                <div key={i} style={{ fontSize: 13, color: "#3b4656", padding: "2px 0" }}>
                  {pName} · {pType} ({pServer}
                  {pPort})
                  {p.stripped.length > 0 && (
                    <span style={{ fontSize: 12, color: "#b45309", marginLeft: 6 }}>
                      · 已忽略字段：{p.stripped.join("、")}
                    </span>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </Modal>
  );
}

export function DeleteNodeResourceModal({
  target,
  onClose,
}: {
  target: DeleteTarget;
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const { data: model } = useModel();
  const deleteGroup = useDeleteNodeGroup({ errorFeedback: "local" });
  const { show: showOutcome } = useApplyResult();

  const [replacementKey, setReplacementKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");

  const isNode = target.kind === "node";
  const targetName = isNode ? target.node.name : target.group.name;

  const usages = useMemo(() => {
    if (!model) return [];
    if (target.kind === "node") {
      return manualNodeUsages(model, target.node);
    }
    return nodeGroupUsages(model, target.group.id);
  }, [model, target]);

  const replacementOptions = useMemo(() => {
    if (!model || target.kind !== "node") return [];
    return [
      ...model.subscriptions.flatMap((s) =>
        s.nodes.map((n) => ({
          ref: { subscription_id: s.id, name: n.name } as NodeRef,
          label: `${s.name} / ${n.name}`,
        })),
      ),
      ...model.manual_nodes
        .filter((n) => n.id !== target.node.id)
        .map((n) => ({
          ref: { manual_id: n.id } as NodeRef,
          label: `手动 / ${n.name}`,
        })),
    ];
  }, [model, target]);

  const hasUsages = usages.length > 0;
  const canConfirm = !hasUsages || (isNode && Boolean(replacementKey));

  const handleConfirm = async () => {
    if (!canConfirm) return;
    setBusy(true);
    setErr("");
    try {
      if (target.kind === "node") {
        const rep = hasUsages
          ? (replacementOptions.find((o) => nodeKey(o.ref) === replacementKey)?.ref ?? null)
          : null;
        const res = await commands.deleteManualNodeReplacing(target.node.id, rep);
        if (res.status === "error") {
          setErr(validationText(res.error));
          return;
        }
        showOutcome(res.data);
        await Promise.all([
          qc.invalidateQueries({ queryKey: ["model"] }),
          qc.invalidateQueries({ queryKey: ["status"] }),
        ]);
      } else {
        await deleteGroup.mutateAsync(target.group.id);
      }
      Toast.success({
        content: isNode ? `已删除节点「${targetName}」` : `已删除分组「${targetName}」`,
        duration: 1.6,
        showClose: false,
      });
      onClose();
    } catch (e) {
      setErr(isValidationError(e) ? validationText(e.errors) : errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      visible
      title={isNode ? `删除「${targetName}」？` : `删除分组「${targetName}」？`}
      onCancel={busy ? undefined : onClose}
      width={460}
      className="routa-fixed-modal routa-modal-h-delete"
      getPopupContainer={getWindowBodyContainer}
      footer={
        <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
          <Button className="routa-btn-neutral" disabled={busy} onClick={onClose}>
            取消
          </Button>
          <Button
            theme="solid"
            type="danger"
            loading={busy}
            disabled={!canConfirm}
            onClick={() => void handleConfirm()}
          >
            {hasUsages && isNode ? "替换引用并删除" : "删除"}
          </Button>
        </div>
      }
    >
      <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        {!hasUsages ? (
          <Typography.Text style={{ lineHeight: 1.65 }}>
            {isNode
              ? `确定删除「${targetName}」吗？`
              : `确定删除分组「${targetName}」吗？组内节点本身不会被删除。`}
          </Typography.Text>
        ) : isNode ? (
          <>
            <InlineAlert
              type="warning"
              description={`以下位置正在使用「${targetName}」：${usages.join("、")}。请选择替代节点后删除。`}
            />
            {replacementOptions.length > 0 ? (
              <Select
                placeholder="选择替代节点"
                value={replacementKey || undefined}
                onChange={(v) => setReplacementKey(String(v))}
                style={{ width: "100%" }}
                optionList={replacementOptions.map((o) => ({
                  value: nodeKey(o.ref),
                  label: o.label,
                }))}
              />
            ) : (
              <Typography.Text type="secondary" size="small">
                当前暂无其他可用替代节点，请先解除上述引用后再删除。
              </Typography.Text>
            )}
          </>
        ) : (
          <InlineAlert
            type="warning"
            description={`以下位置正在使用分组「${targetName}」：${usages.join("、")}。请先在对应配置中移除该分组引用后再删除。`}
          />
        )}
        {err && <InlineAlert type="danger" description={err} />}
      </div>
    </Modal>
  );
}

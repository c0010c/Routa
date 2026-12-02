import { useMemo, useRef, type KeyboardEvent, type MouseEvent, type ReactNode } from "react";
import { Spin, Tag, Tooltip } from "@douyinfe/semi-ui-19";
import {
  IconActivity,
  IconAlertTriangle,
  IconChevronDown,
  IconChevronRight,
  IconRefresh,
} from "@douyinfe/semi-icons";
import type {
  DelayResult,
  ExitMember,
  ManualNode,
  Model,
  NodeGroup,
  NodeRef,
  RuntimeStatus,
  Subscription,
  TailscaleState,
} from "../../bindings";
import { delayText, delayTone } from "../../lib/format";
import { visibleExits, visibleListeners } from "../../lib/hidden";
import { expandMembers, MANUAL_PREFIX, nodeKey } from "../../lib/refs";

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

export function useNodeInventory(params: {
  model: Model | undefined;
  status: RuntimeStatus | undefined;
  waiting?: (proxy: string, result?: DelayResult) => boolean;
}) {
  const { model, status, waiting } = params;
  const delays = status?.delays ?? {};
  const monitorTargets = status?.monitor.targets ?? [];

  const isTesting = useMemo(() => {
    if (!waiting) return false;
    return Object.entries(delays).some(([p, r]) => waiting(p, r));
  }, [waiting, delays]);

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
      keys: new Set(
        expandMembers(model, [{ group: { Custom: g.id } }]).map(nodeKey),
      ),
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
      if (r.node) add(r.node, r.name || r.processes[0]?.value || "分流规则");
    }
    return map;
  }, [model]);

  const allNodes = useMemo<NodeVM[]>(() => {
    if (!model) return [];
    const subVms: NodeVM[] = model.subscriptions.flatMap((s) => {
      const subFailed = Boolean(s.last_result && "Failed" in s.last_result);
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
      const ts = isTs && typeof n.kind === "object" && "Tailscale" in n.kind ? n.kind.Tailscale : undefined;
      const tsParsed = isTs ? parseTailscaleState(status?.tailscale[proxy]) : undefined;
      const tsExitNode = ts?.exit_node ?? "";
      const tsLocalOnly = isTs && tsParsed?.state === "LoggedIn" && !tsExitNode.trim();
      const canTestDelay = !isTs || (tsParsed?.state === "LoggedIn" && Boolean(tsExitNode.trim()));
      const monInfo = monitorMap.get(key);
      const monitorDown = Boolean(monitoredKeys.has(key) && monInfo?.down);
      const isIssue =
        (canTestDelay && delay != null && delay.ms === null && !delay.stale) ||
        monitorDown ||
        tsParsed?.state === "Failed" ||
        tsParsed?.state === "NeedsLogin";
      const isFast =
        canTestDelay && delay != null && !delay.stale && delay.ms != null && delay.ms <= 100;

      const rawObj = !isTs && typeof n.kind === "object" && "Proxy" in n.kind ? n.kind.Proxy.raw : null;
      const proto =
        isTs
          ? "Tailscale"
          : String((rawObj && typeof rawObj === "object" && "type" in rawObj ? (rawObj as Record<string, unknown>).type : null) ?? "PROXY").toUpperCase();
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
  const accent =
    section.kind === "custom"
      ? "#0071E6"
      : section.kind === "sub"
        ? "#10A37F"
        : "#64748B";
  const secProxies = testableProxies(section.nodes);
  const subFailed = Boolean(section.sub?.last_result && "Failed" in section.sub.last_result);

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
  members: ExitMember[],
  ref: NodeRef,
): { watched: boolean; nextMembers: ExitMember[] } {
  const k = nodeKey(ref);
  const watched = members.some((m) => !("group" in m) && nodeKey(m) === k);
  const nextMembers = watched
    ? members.filter((m) => "group" in m || nodeKey(m) !== k)
    : [...members, ref];
  return { watched, nextMembers };
}

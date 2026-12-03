import { useMemo, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react';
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
} from '@douyinfe/semi-ui';
import {
  IconActivity,
  IconAlertTriangle,
  IconChevronDown,
  IconChevronRight,
  IconPlus,
  IconRefresh,
} from '@douyinfe/semi-icons';
import { useRouta } from '../../store/RoutaStore';
import type {
  AiAppItem,
  DelayResult,
  Exit,
  ExitMember,
  Listener,
  ManualNode,
  NodeGroup,
  NodeRef,
  ProcessRule,
  Subscription,
  TailscaleOpts,
} from '../../types/routa';
import { delayText, delayTone } from '../../lib/format';
import { expandMembers, memberKey, nodeKey, ruleLabel } from '../../lib/refs';
import { getWindowBodyContainer, InlineAlert, scrollExpandedIntoView, type ActionMenuItem } from '../../components/Primitives';


export interface NodeVM {
  ref: NodeRef;
  key: string;
  name: string;
  sourceKind: 'sub' | 'manual' | 'tailscale';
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
  tsLoginState?: 'LoggedIn' | 'NeedsLogin' | 'Failed';
  tsIp?: string | null;
  tsHostname?: string;
  tsExitNode?: string;
  isIssue: boolean;
  isFast: boolean;
}

export interface NodeSectionVM {
  id: string;
  name: string;
  kind: 'custom' | 'sub' | 'manual';
  group?: NodeGroup;
  sub?: Subscription;
  nodes: NodeVM[];
  failCount: number;
}

export type DeleteTarget =
  | { kind: 'node'; node: ManualNode }
  | { kind: 'group'; group: NodeGroup };

export interface NodeModalCallbacks {
  showBackToSubs: boolean;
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

export function createEmptyManualNode(): ManualNode {
  return {
    id: `man-${Date.now()}`,
    name: '',
    groups: [],
    kind: { Proxy: { protocol: 'vless', server: '', port: 443, udp: true } },
  };
}

export function createEmptyTailscaleNode(): ManualNode {
  return {
    id: `man-ts-${Date.now()}`,
    name: '',
    groups: [],
    kind: {
      Tailscale: {
        hostname: 'mihomo-ts',
        exit_node: '',
        ephemeral: false,
        udp: true,
        auth_key: null,
        interface: null,
        login_state: 'NeedsLogin',
      },
    },
  };
}

export function createEmptyNodeGroup(): NodeGroup {
  return {
    id: `grp-${Date.now()}`,
    name: '',
    members: [],
  };
}

export function tsStateMeta(state?: 'LoggedIn' | 'NeedsLogin' | 'Failed') {
  if (state === 'LoggedIn') return { text: '已登录', cls: 'ok' as const, color: 'green' as const };
  if (state === 'Failed') return { text: '异常', cls: 'err' as const, color: 'red' as const };
  return { text: '待登录', cls: 'warn' as const, color: 'amber' as const };
}

/** Resolve actual custom group IDs containing a given manual node (unified across both sides). */
export function resolveManualNodeGroupIds(node: ManualNode, nodeGroups: NodeGroup[]): string[] {
  return nodeGroups
    .filter(
      (g) =>
        node.groups.includes(g.id) ||
        g.members.some((m) => 'manual_id' in m && m.manual_id === node.id),
    )
    .map((g) => g.id);
}

/** Scan all references to a manual node across listeners/exits, processRules, aiApps, nodeGroups, and node_monitor. */
export function manualNodeUsages(
  manualId: string,
  manualNode: ManualNode | undefined,
  listeners: Listener[],
  exits: Exit[],
  processRules: ProcessRule[],
  aiApps: AiAppItem[],
  nodeGroups: NodeGroup[],
  monitorMembers: ExitMember[],
): string[] {
  const isManual = (r: NodeRef) => 'manual_id' in r && r.manual_id === manualId;
  const isManualMem = (m: ExitMember) => !('group' in m) && isManual(m);
  const used = new Set<string>();

  for (const exit of exits) {
    if (exit.hidden) continue;
    const k = exit.kind;
    if (
      typeof k === 'object' &&
      ('Node' in k
        ? isManual(k.Node.node)
        : k.Group.members.some(isManualMem) || (!!k.Group.selected && isManual(k.Group.selected)))
    ) {
      listeners.filter((l) => l.exit === exit.id).forEach((l) => used.add(`代理「${l.name}」`));
    }
  }
  processRules.filter((r) => r.node && isManual(r.node)).forEach((r) => used.add(`规则「${ruleLabel(r)}」`));
  aiApps.filter((a) => !a.hidden && a.node && isManual(a.node)).forEach((a) => used.add(`应用「${a.name}」`));
  nodeGroups
    .filter((g) => g.members.some(isManual) || Boolean(manualNode?.groups.includes(g.id)))
    .forEach((g) => used.add(`分组「${g.name}」`));
  if (monitorMembers.some(isManualMem)) used.add('节点监测');

  return Array.from(used);
}

/** Scan all external references to a custom NodeGroup across listeners/exits and node_monitor. */
export function nodeGroupUsages(
  groupId: string,
  listeners: Listener[],
  exits: Exit[],
  monitorMembers: ExitMember[],
): string[] {
  const isCustomGrp = (m: ExitMember) =>
    'group' in m && 'Custom' in m.group && m.group.Custom === groupId;
  const used = new Set<string>();

  for (const exit of exits) {
    if (exit.hidden) continue;
    if (typeof exit.kind === 'object' && 'Group' in exit.kind && exit.kind.Group.members.some(isCustomGrp)) {
      listeners.filter((l) => l.exit === exit.id).forEach((l) => used.add(`代理「${l.name}」`));
    }
  }
  if (monitorMembers.some(isCustomGrp)) used.add('节点监测');

  return Array.from(used);
}

export function useNodeInventory() {
  const {
    subscriptions,
    manualNodes,
    nodeGroups,
    delays,
    pendingDelays,
    settings,
    monitorTargets,
    listeners,
    exits,
    processRules,
    aiApps,
  } = useRouta();

  // Freeze sort delay snapshot while any delay test is in flight (P1-4)
  const isTesting = pendingDelays.size > 0;
  const frozenDelaysRef = useRef<Record<string, DelayResult>>(delays);
  if (!isTesting) {
    frozenDelaysRef.current = delays;
  }
  const sortDelays = isTesting ? frozenDelaysRef.current : delays;

  const monitoredKeys = useMemo(
    () =>
      new Set(
        settings.node_monitor.members
          .filter((m): m is NodeRef => !('group' in m))
          .map(nodeKey),
      ),
    [settings.node_monitor.members],
  );

  const monitorMap = useMemo(() => {
    const map = new Map<string, { down: boolean; fails: number }>();
    for (const t of monitorTargets) {
      map.set(nodeKey(t.node), { down: t.down, fails: t.fails });
    }
    return map;
  }, [monitorTargets]);

  const groupMemberships = useMemo(
    () =>
      nodeGroups.map((g) => ({
        group: g,
        keys: new Set(
          expandMembers(subscriptions, manualNodes, nodeGroups, [{ group: { Custom: g.id } }]).map(nodeKey),
        ),
      })),
    [nodeGroups, subscriptions, manualNodes],
  );

  const usageMap = useMemo(() => {
    const map = new Map<string, string[]>();
    const add = (ref: NodeRef | null | undefined, label: string) => {
      if (!ref) return;
      const k = nodeKey(ref);
      const cur = map.get(k) ?? [];
      if (!cur.includes(label)) map.set(k, [...cur, label]);
    };

    for (const l of listeners) {
      if (!l.exit) continue;
      const ex = exits.find((e) => e.id === l.exit);
      if (!ex || ex.hidden || typeof ex.kind !== 'object') continue;
      if ('Node' in ex.kind) add(ex.kind.Node.node, l.name);
      else if ('Group' in ex.kind && ex.kind.Group.selected) add(ex.kind.Group.selected, l.name);
    }
    for (const r of processRules) {
      if (r.node) add(r.node, ruleLabel(r));
    }
    for (const a of aiApps) {
      if (!a.hidden && a.node) add(a.node, a.name);
    }
    return map;
  }, [listeners, exits, processRules, aiApps]);

  const allNodes = useMemo<NodeVM[]>(() => {
    const subVms: NodeVM[] = subscriptions.flatMap((s) => {
      const subFailed = Boolean(s.last_result && 'Failed' in s.last_result);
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
          sourceKind: 'sub',
          sourceId: s.id,
          sourceName: s.name,
          protocol: n.proxy_type,
          endpoint: n.port ? `${n.server}:${n.port}` : n.server,
          proxy,
          delay,
          delayPending: pendingDelays.has(proxy),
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

    const manualVms: NodeVM[] = manualNodes.map((n) => {
      const ref: NodeRef = { manual_id: n.id };
      const key = nodeKey(ref);
      const proxy = `手动/${n.name}`;
      const delay = delays[proxy];
      const ts: TailscaleOpts | undefined = 'Tailscale' in n.kind ? n.kind.Tailscale : undefined;
      const px = 'Proxy' in n.kind ? n.kind.Proxy : undefined;
      const isTs = Boolean(ts);
      const tsLoginState = ts?.login_state;
      const tsExitNode = ts?.exit_node ?? '';
      const tsLocalOnly = isTs && tsLoginState === 'LoggedIn' && !tsExitNode.trim();
      const canTestDelay = !isTs || (tsLoginState === 'LoggedIn' && Boolean(tsExitNode.trim()));
      const monInfo = monitorMap.get(key);
      const monitorDown = Boolean(monitoredKeys.has(key) && monInfo?.down);
      const isIssue =
        (canTestDelay && delay != null && delay.ms === null && !delay.stale) ||
        monitorDown ||
        tsLoginState === 'Failed' ||
        tsLoginState === 'NeedsLogin';
      const isFast = canTestDelay && delay != null && !delay.stale && delay.ms != null && delay.ms <= 100;

      return {
        ref,
        key,
        name: n.name,
        sourceKind: isTs ? 'tailscale' : 'manual',
        sourceId: isTs ? 'tailscale' : 'manual',
        sourceName: isTs ? 'Tailscale' : '手动节点',
        protocol: isTs ? 'Tailscale' : (px?.protocol || 'PROXY').toUpperCase(),
        endpoint: isTs
          ? ts?.ip || ts?.hostname || 'Tailnet'
          : px?.server
            ? `${px.server}:${px.port || 443}`
            : 'YAML 自定义',
        proxy,
        delay,
        delayPending: pendingDelays.has(proxy),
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
        tsLoginState,
        tsIp: ts?.ip,
        tsHostname: ts?.hostname,
        tsExitNode,
        isIssue,
        isFast,
      };
    });

    return [...subVms, ...manualVms];
  }, [subscriptions, manualNodes, delays, pendingDelays, monitoredKeys, monitorMap, groupMemberships, usageMap]);

  const countFailures = (list: NodeVM[]) => list.filter((n) => n.isIssue).length;

  return {
    allNodes,
    sortDelays,
    monitoredKeys,
    groupMemberships,
    countFailures,
  };
}

export function toggleMonitorMembers(
  members: ExitMember[],
  ref: NodeRef,
): { watched: boolean; nextMembers: ExitMember[] } {
  const k = nodeKey(ref);
  const watched = members.some((m) => !('group' in m) && nodeKey(m) === k);
  const nextMembers = watched
    ? members.filter((m) => 'group' in m || nodeKey(m) !== k)
    : [...members, ref];
  return { watched, nextMembers };
}

export function useNodeActions(callbacks: NodeModalCallbacks) {
  const { core, settings, updateSettings, testDelays } = useRouta();
  const coreRunning = core === 'Running';

  const toggleMonitor = (n: NodeVM) => {
    const nm = settings.node_monitor;
    const { watched, nextMembers } = toggleMonitorMembers(nm.members, n.ref);
    updateSettings({ node_monitor: { ...nm, enabled: true, members: nextMembers } });
    Toast.success(watched ? `已将「${n.name}」移出监测` : `已将「${n.name}」加入监测`);
  };

  const buildNodeMenuItems = (n: NodeVM): ActionMenuItem[] => {
    const isTs = n.sourceKind === 'tailscale';
    return [
      {
        label: '用于新代理',
        onClick: () => callbacks.onCreateProxyFromNode(n),
      },
      {
        label: '测延迟',
        disabled: !coreRunning || !n.canTestDelay,
        onClick: () => testDelays([n.proxy]),
      },
      {
        label: n.monitored ? '移出监测' : '加入监测',
        onClick: () => toggleMonitor(n),
      },
      ...(n.manual
        ? [
            {
              label: isTs ? '登录与出口设置' : '编辑节点',
              dividerBefore: true,
              onClick: () =>
                isTs ? callbacks.onEditTailscale(n.manual!) : callbacks.onEditManual(n.manual!),
            },
            {
              label: '删除节点',
              danger: true,
              onClick: () => callbacks.onRequestDeleteNode(n.manual!),
            },
          ]
        : []),
    ];
  };

  return { coreRunning, toggleMonitor, buildNodeMenuItems };
}

export function sortNodesByDelay(
  list: NodeVM[],
  delaySnapshot?: Record<string, DelayResult>,
): NodeVM[] {
  return [...list].sort((a, b) => {
    const ra = delaySnapshot ? delaySnapshot[a.proxy] : a.delay;
    const rb = delaySnapshot ? delaySnapshot[b.proxy] : b.delay;
    const da = a.canTestDelay && ra && !ra.stale && ra.ms != null ? ra.ms : Infinity;
    const db = b.canTestDelay && rb && !rb.stale && rb.ms != null ? rb.ms : Infinity;
    return da - db;
  });
}

/** Deduplicated proxy names eligible for public latency probing (excludes Tailscale NeedsLogin / local-only). */
export function testableProxies(list: NodeVM[]): string[] {
  return Array.from(new Set(list.filter((n) => n.canTestDelay).map((n) => n.proxy)));
}

export function matchesSearch(
  n: NodeVM,
  query: string,
  extraText = '',
  includeEndpoint = false,
): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  const groupText = n.customGroups.map((g) => g.name).join(' ');
  const ep = includeEndpoint ? n.endpoint : '';
  return `${n.name} ${n.sourceName} ${n.protocol} ${groupText} ${extraText} ${ep}`
    .toLowerCase()
    .includes(q);
}

/**
 * 节点延迟交互位：
 * - Tailscale 待登录显示可点击「去登录」；
 * - Tailscale 已登录未选出口节点显示静态「仅内网」；
 * - 其余节点显示延迟（严格无 Tooltip，保留点击重测与无障碍 aria-label）。
 */
export function NodeDelayButton({
  node,
  running,
  variant = 'inline',
  onTest,
  onTailscaleSetup,
}: {
  node: NodeVM;
  running: boolean;
  variant?: 'inline' | 'pill';
  onTest: () => void;
  onTailscaleSetup?: () => void;
}) {
  if (node.sourceKind === 'tailscale' && (node.tsLoginState === 'NeedsLogin' || node.tsLoginState === 'Failed')) {
    if (!onTailscaleSetup) {
      const label = node.tsLoginState === 'Failed' ? '授权异常' : '未登录';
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
    ? '测速中'
    : !running
      ? '未运行'
      : d?.stale
        ? '待重测'
        : d
          ? delayText(d)
          : '未测试';
  const tone = pending || !running || !d || d.stale ? 'muted' : delayTone(d.ms);
  const color =
    tone === 'green'
      ? '#0F7B0F'
      : tone === 'amber'
        ? '#B45309'
        : tone === 'red'
          ? '#C42B1C'
          : '#647082';
  const canClick = running && !pending && node.canTestDelay;

  return (
    <button
      type="button"
      disabled={!running || !node.canTestDelay}
      aria-disabled={!canClick}
      className={`nd-delay-btn tabular-nums ${variant === 'pill' ? `pill tone-${tone}` : ''} ${numeric ? 'numeric' : ''}`}
      style={{ color }}
      aria-label={canClick ? `重新测量 ${node.name} 延迟，当前 ${text}` : `${node.name} 延迟 ${text}`}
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

/** 节点监测状态徽章：正常为蓝色心电图标，连续探测失败（down）展示醒目红色告警胶囊 */
export function NodeMonitorBadge({
  node,
  size = 'small',
}: {
  node: NodeVM;
  size?: 'extra-small' | 'small';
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

export type RawNodeSection = Omit<NodeSectionVM, 'failCount'>;

/** Build ordered raw node sections (custom groups, subscriptions, manual nodes) with optional empty-section pruning. */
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
  const manualNodes = nodes.filter((n) => n.sourceKind !== 'sub');
  const customSections = nodeGroups
    .map((g) => ({
      id: `grp:${g.id}`,
      name: g.name,
      kind: 'custom' as const,
      group: g,
      nodes: nodes.filter((n) => n.customGroups.some((cg) => cg.id === g.id)),
    }))
    .filter((sec) => includeEmpty || sec.nodes.length > 0);

  const subSections = subscriptions
    .map((s) => ({
      id: `sub:${s.id}`,
      name: s.name,
      kind: 'sub' as const,
      sub: s,
      nodes: nodes.filter((n) => n.sourceKind === 'sub' && n.sourceId === s.id),
    }))
    .filter((sec) => includeEmpty || sec.nodes.length > 0);

  const manualSections =
    manualNodes.length > 0
      ? [
          {
            id: 'manual',
            name: '手动节点',
            kind: 'manual' as const,
            nodes: manualNodes,
          },
        ]
      : [];

  return [...customSections, ...subSections, ...manualSections];
}

/** Shared filter-chip bar for SchemeGlowGrid and NodePickerModal. */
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
        aria-selected={effectiveFilter === 'all'}
        className={`nd-filter-chip ${effectiveFilter === 'all' ? 'active' : ''} ${hasSearch && allCount === 0 ? 'is-zero' : ''}`}
        onClick={() => onSelect('all')}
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
            className={`nd-filter-chip ${effectiveFilter === sec.id ? 'active' : ''} ${hasSearch && count === 0 ? 'is-zero' : ''}`}
            onClick={() => onSelect(sec.id)}
          >
            <svg width="12" height="12" viewBox="0 0 16 16" fill="none" aria-hidden="true" style={{ flexShrink: 0, opacity: 0.78 }}>
              <path d="M8 2L1.8 5.2 8 8.4l6.2-3.2L8 2Z" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />
              <path d="M2.2 8.2L8 11.2l5.8-3M2.2 11.2L8 14.2l5.8-3" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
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
            className={`nd-filter-chip ${effectiveFilter === sec.id ? 'active' : ''} ${hasSearch && count === 0 ? 'is-zero' : ''}`}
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

/** Shared collapsible section header with accent bar, status tags, and per-group delay probe button (no Tooltip). */
export function NodeSectionHeader({
  section,
  open,
  coreRunning,
  pendingDelays,
  onToggle,
  onTestGroup,
  extraTool,
}: {
  section: NodeSectionVM;
  open: boolean;
  coreRunning: boolean;
  pendingDelays: Set<string>;
  onToggle: () => void;
  onTestGroup: (proxies: string[]) => void;
  extraTool?: ReactNode;
}) {
  const accent =
    section.kind === 'custom'
      ? '#0071E6'
      : section.kind === 'sub'
        ? '#10A37F'
        : '#64748B';
  const secProxies = testableProxies(section.nodes);
  const secPending = secProxies.some((p) => pendingDelays.has(p));
  const subFailed = Boolean(section.sub?.last_result && 'Failed' in section.sub.last_result);

  return (
    <div className={`nd-a-sec-head ${open ? 'open' : ''}`}>
      <button
        type="button"
        aria-expanded={open}
        className="nd-a-sec-trigger"
        onClick={onToggle}
      >
        {open ? (
          <IconChevronDown size="small" style={{ color: '#647082' }} />
        ) : (
          <IconChevronRight size="small" style={{ color: '#647082' }} />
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
          <span>{secPending ? '测速中' : '测本组'}</span>
        </button>

        {extraTool !== undefined && (
          <span style={{ width: 28, height: 24, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
            {extraTool}
          </span>
        )}
      </div>
    </div>
  );
}

/** Shared 72px micro-glow node card used by both SchemeGlowGrid and NodePickerModal. */
export function NodeGlowCard({
  node,
  showSource,
  coreRunning,
  onTestDelay,
  onTailscaleSetup,
  selectable = false,
  selected = false,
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
  ariaSelected?: boolean;
  role?: 'option';
  tabIndex?: number;
  onClick?: () => void;
  onKeyDown?: (e: KeyboardEvent<HTMLElement>) => void;
  onContextMenu?: (e: MouseEvent<HTMLElement>) => void;
  actions?: ReactNode;
}) {
  const isTs = node.sourceKind === 'tailscale';
  const tsMeta = tsStateMeta(node.tsLoginState);
  const cardTone = node.isIssue
    ? 'tone-err'
    : isTs
      ? 'tone-ts'
      : node.monitored
        ? 'tone-monitored'
        : '';

  return (
    <article
      role={role}
      aria-selected={ariaSelected}
      tabIndex={tabIndex}
      className={`nd-a-card ${cardTone} ${selectable ? 'selectable' : ''} ${selected ? 'selected' : ''}`}
      onClick={onClick}
      onKeyDown={onKeyDown}
      onContextMenu={onContextMenu}
    >
      <div className="nd-a-card-glow" aria-hidden="true" />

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
          <span className={`nd-proto-chip ${isTs ? 'ts' : ''}`}>{node.protocol}</span>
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

export function AddNodeMenu({
  onNewManual,
  onNewTailscale,
  onImportYaml,
  onNewGroup,
}: Pick<NodeModalCallbacks, 'onNewManual' | 'onNewTailscale' | 'onImportYaml' | 'onNewGroup'>) {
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
      <span style={{ display: 'inline-flex' }}>
        <Button theme="solid" type="primary" icon={<IconPlus />}>
          新增
        </Button>
      </span>
    </Dropdown>
  );
}

export function ManualNodeModal({
  node,
  onClose,
}: {
  node: ManualNode;
  onClose: () => void;
}) {
  const { nodeGroups, manualNodes, saveManualNode } = useRouta();
  const isEdit = manualNodes.some((x) => x.id === node.id);
  const proxy =
    'Proxy' in node.kind
      ? node.kind.Proxy
      : { protocol: 'vless', server: '', port: 443, udp: true };

  const [mode, setMode] = useState<'form' | 'yaml'>(proxy.yamlText ? 'yaml' : 'form');
  const [linkInput, setLinkInput] = useState('');
  const [linkErr, setLinkErr] = useState('');
  const [name, setName] = useState(node.name);
  const [protocol, setProtocol] = useState(proxy.protocol || 'vless');
  const [server, setServer] = useState(proxy.server || '');
  const [port, setPort] = useState(proxy.port ? String(proxy.port) : '443');
  const [uuid, setUuid] = useState(proxy.uuid ?? '');
  const [sni, setSni] = useState(proxy.sni ?? '');
  const [pbk, setPbk] = useState(proxy.pbk ?? '');
  const [sid, setSid] = useState(proxy.sid ?? '');
  const [username, setUsername] = useState(proxy.username ?? '');
  const [password, setPassword] = useState(proxy.password ?? '');
  const [tls, setTls] = useState(Boolean(proxy.tls));
  const [udp, setUdp] = useState(proxy.udp ?? true);
  const [yamlText, setYamlText] = useState(proxy.yamlText ?? '');
  const [groups, setGroups] = useState<string[]>(() => resolveManualNodeGroupIds(node, nodeGroups));
  const [error, setError] = useState('');
  const [nameErr, setNameErr] = useState('');
  const [serverErr, setServerErr] = useState('');
  const nameRef = useRef<HTMLInputElement>(null);
  const serverRef = useRef<HTMLInputElement>(null);

  const parseShareLink = (text: string) => {
    setLinkInput(text);
    const trimmed = text.trim();
    if (!trimmed) {
      setLinkErr('');
      return;
    }
    if (!trimmed.startsWith('vless://')) {
      setLinkErr('仅支持 vless:// 分享链接自动填表，其他协议请切换至 YAML 模式');
      return;
    }
    try {
      const u = new URL(trimmed);
      if (!u.hostname) throw new Error('missing host');
      setProtocol('vless');
      setServer(u.hostname);
      setPort(u.port || '443');
      setUuid(u.username);
      setSni(u.searchParams.get('sni') ?? '');
      setPbk(u.searchParams.get('pbk') ?? '');
      setSid(u.searchParams.get('sid') ?? '');
      if (!name && u.hash) setName(decodeURIComponent(u.hash.slice(1)));
      setLinkErr('');
      Toast.success('已从分享链接解析节点参数');
    } catch {
      setLinkErr('链接格式无效，请检查是否包含完整主机名与参数');
    }
  };

  const submit = () => {
    setError('');
    setNameErr('');
    setServerErr('');
    if (!name.trim()) {
      setNameErr('请输入节点名称');
      nameRef.current?.focus();
      return;
    }
    if (mode === 'form') {
      if (!server.trim()) {
        setServerErr('请输入服务器地址（域名或 IP）');
        serverRef.current?.focus();
        return;
      }
      const p = Number(port);
      if (!Number.isInteger(p) || p < 1 || p > 65535) {
        setError('端口需为 1–65535 的整数');
        return;
      }
      if (protocol === 'vless') {
        if (!uuid.trim()) {
          setError('VLESS + REALITY 节点需填写 UUID');
          return;
        }
        if (!sni.trim()) {
          setError('VLESS + REALITY 节点需填写 SNI');
          return;
        }
        if (!pbk.trim()) {
          setError('VLESS + REALITY 节点需填写 Public Key');
          return;
        }
      }
    } else if (!yamlText.trim()) {
      setError('请粘贴节点 YAML 内容');
      return;
    }

    saveManualNode({
      ...node,
      name: name.trim(),
      groups,
      kind: {
        Proxy: {
          protocol,
          server: server.trim(),
          port: Number(port) || 443,
          uuid: protocol === 'vless' ? uuid.trim() : undefined,
          sni: protocol === 'vless' ? sni.trim() : undefined,
          pbk: protocol === 'vless' ? pbk.trim() : undefined,
          sid: protocol === 'vless' ? sid.trim() : undefined,
          username: protocol !== 'vless' && username.trim() ? username.trim() : undefined,
          password: protocol !== 'vless' && password ? password : undefined,
          tls: protocol !== 'vless' ? tls : undefined,
          udp: protocol === 'http' ? false : udp,
          yamlText: mode === 'yaml' ? yamlText : undefined,
        },
      },
    });
    onClose();
  };

  return (
    <Modal
      visible
      title={
        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
          <span>{isEdit ? '编辑节点' : '新增节点'}</span>
        </div>
      }
      onCancel={onClose}
      width={580}
      className="routa-fixed-modal routa-modal-h-lg"
      getPopupContainer={getWindowBodyContainer}
      footer={
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
          <Button className="routa-btn-neutral" onClick={onClose}>
            取消
          </Button>
          <Button theme="solid" type="primary" onClick={submit}>
            保存
          </Button>
        </div>
      }
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        {error && <InlineAlert type="danger" description={error} />}

        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <Typography.Text strong size="small">
            配置方式
          </Typography.Text>
          <RadioGroup type="button" value={mode} onChange={(e) => setMode(e.target.value as 'form' | 'yaml')}>
            <Radio value="form">表单配置</Radio>
            <Radio value="yaml">YAML</Radio>
          </RadioGroup>
        </div>

        {mode === 'form' && (
          <div>
            <Typography.Text strong size="small" style={{ display: 'block', marginBottom: 4 }}>
              分享链接自动填写（支持 vless://）
            </Typography.Text>
            <Input placeholder="粘贴 vless://... 分享链接可自动填入表单" value={linkInput} onChange={parseShareLink} />
            {linkErr && (
              <Typography.Text type="danger" size="small" style={{ display: 'block', marginTop: 4 }}>
                {linkErr}
              </Typography.Text>
            )}
          </div>
        )}

        <div>
          <Typography.Text strong size="small" style={{ display: 'block', marginBottom: 4 }}>
            名称
          </Typography.Text>
          <Input
            ref={nameRef}
            placeholder="例如：日本备用 VLESS"
            value={name}
            validateStatus={nameErr ? 'error' : 'default'}
            onChange={(v) => {
              setName(v);
              if (nameErr) setNameErr('');
            }}
          />
          {nameErr && (
            <Typography.Text type="danger" size="small" style={{ display: 'block', marginTop: 4 }}>
              {nameErr}
            </Typography.Text>
          )}
        </div>

        {mode === 'form' ? (
          <>
            <div style={{ display: 'grid', gridTemplateColumns: '176px minmax(0, 1fr) 96px', gap: 10 }}>
              <div>
                <Typography.Text size="small" style={{ display: 'block', marginBottom: 4 }}>
                  协议类型
                </Typography.Text>
                <Select
                  style={{ width: '100%' }}
                  value={protocol}
                  onChange={(v) => setProtocol(String(v))}
                  optionList={[
                    { value: 'vless', label: 'VLESS + REALITY' },
                    { value: 'socks5', label: 'SOCKS5' },
                    { value: 'http', label: 'HTTP' },
                  ]}
                />
              </div>
              <div>
                <Typography.Text size="small" style={{ display: 'block', marginBottom: 4 }}>
                  服务器
                </Typography.Text>
                <Input
                  ref={serverRef}
                  value={server}
                  validateStatus={serverErr ? 'error' : 'default'}
                  onChange={(v) => {
                    setServer(v);
                    if (serverErr) setServerErr('');
                  }}
                  placeholder="example.com"
                />
                {serverErr && (
                  <Typography.Text type="danger" size="small" style={{ display: 'block', marginTop: 4 }}>
                    {serverErr}
                  </Typography.Text>
                )}
              </div>
              <div>
                <Typography.Text size="small" style={{ display: 'block', marginBottom: 4 }}>
                  端口
                </Typography.Text>
                <Input value={port} onChange={setPort} />
              </div>
            </div>

            {protocol === 'vless' ? (
              <>
                <div>
                  <Typography.Text size="small" style={{ display: 'block', marginBottom: 4 }}>
                    UUID
                  </Typography.Text>
                  <Input value={uuid} onChange={setUuid} style={{ fontFamily: 'Consolas, monospace' }} />
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                  <div>
                    <Typography.Text size="small" style={{ display: 'block', marginBottom: 4 }}>
                      SNI
                    </Typography.Text>
                    <Input value={sni} onChange={setSni} placeholder="www.microsoft.com" />
                  </div>
                  <div>
                    <Typography.Text size="small" style={{ display: 'block', marginBottom: 4 }}>
                      Short ID
                    </Typography.Text>
                    <Input value={sid} onChange={setSid} placeholder="可留空" />
                  </div>
                </div>
                <div>
                  <Typography.Text size="small" style={{ display: 'block', marginBottom: 4 }}>
                    Public Key
                  </Typography.Text>
                  <Input value={pbk} onChange={setPbk} style={{ fontFamily: 'Consolas, monospace' }} />
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <Typography.Text size="small">转发 UDP</Typography.Text>
                  <Switch size="small" aria-label="转发 UDP" checked={udp} onChange={setUdp} />
                </div>
              </>
            ) : (
              <>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                  <div>
                    <Typography.Text size="small" style={{ display: 'block', marginBottom: 4 }}>
                      用户名（可选）
                    </Typography.Text>
                    <Input value={username} onChange={setUsername} placeholder="留空表示无认证" />
                  </div>
                  <div>
                    <Typography.Text size="small" style={{ display: 'block', marginBottom: 4 }}>
                      密码（可选）
                    </Typography.Text>
                    <Input mode="password" value={password} onChange={setPassword} placeholder="可选" />
                  </div>
                </div>
                <div style={{ display: 'flex', gap: 24, alignItems: 'center', paddingTop: 2 }}>
                  <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                    <Typography.Text size="small">TLS 加密</Typography.Text>
                    <Switch size="small" aria-label="TLS 加密" checked={tls} onChange={setTls} />
                  </div>
                  {protocol === 'socks5' && (
                    <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                      <Typography.Text size="small">转发 UDP</Typography.Text>
                      <Switch size="small" aria-label="转发 UDP" checked={udp} onChange={setUdp} />
                    </div>
                  )}
                </div>
              </>
            )}
          </>
        ) : (
          <div>
            <Typography.Text size="small" style={{ display: 'block', marginBottom: 4 }}>
              mihomo 节点 YAML
            </Typography.Text>
            <TextArea
              rows={8}
              value={yamlText}
              onChange={setYamlText}
              placeholder={'- name: 示例节点\n  type: vless\n  server: example.com\n  port: 443'}
              style={{ fontFamily: 'Consolas, monospace' }}
            />
          </div>
        )}

        {nodeGroups.length > 0 && (
          <div>
            <Typography.Text strong size="small" style={{ display: 'block', marginBottom: 6 }}>
              所属分组
            </Typography.Text>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12 }}>
              {nodeGroups.map((g) => (
                <Checkbox
                  key={g.id}
                  checked={groups.includes(g.id)}
                  onChange={(e) =>
                    setGroups((gs) => (e.target.checked ? [...gs, g.id] : gs.filter((x) => x !== g.id)))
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

export function NodeGroupModal({ group, onClose }: { group: NodeGroup; onClose: () => void }) {
  const { subscriptions, manualNodes, nodeGroups, saveNodeGroup } = useRouta();
  const isEdit = nodeGroups.some((g) => g.id === group.id);
  const [name, setName] = useState(group.name);
  const [nameErr, setNameErr] = useState('');
  const nameRef = useRef<HTMLInputElement>(null);
  const [members, setMembers] = useState<NodeRef[]>(() => {
    if (!isEdit) return group.members;
    return expandMembers(subscriptions, manualNodes, nodeGroups, [{ group: { Custom: group.id } }]);
  });

  const options = [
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
  ];

  const submit = () => {
    if (!name.trim()) {
      setNameErr('请输入分组名称');
      nameRef.current?.focus();
      return;
    }
    setNameErr('');
    saveNodeGroup({ ...group, name: name.trim(), members });
    onClose();
  };

  return (
    <Modal
      visible
      title={isEdit ? '编辑分组' : '新建分组'}
      onCancel={onClose}
      width={480}
      className="routa-fixed-modal routa-modal-h-sm"
      getPopupContainer={getWindowBodyContainer}
      footer={
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
          <Button className="routa-btn-neutral" onClick={onClose}>
            取消
          </Button>
          <Button theme="solid" type="primary" onClick={submit}>
            保存
          </Button>
        </div>
      }
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        <div>
          <Typography.Text strong size="small" style={{ display: 'block', marginBottom: 6 }}>
            分组名称
          </Typography.Text>
          <Input
            ref={nameRef}
            placeholder="例如：低延迟备用组"
            value={name}
            validateStatus={nameErr ? 'error' : 'default'}
            onChange={(v) => {
              setName(v);
              if (nameErr) setNameErr('');
            }}
          />
          {nameErr && (
            <Typography.Text type="danger" size="small" style={{ display: 'block', marginTop: 4 }}>
              {nameErr}
            </Typography.Text>
          )}
        </div>
        <div>
          <Typography.Text strong size="small" style={{ display: 'block', marginBottom: 6 }}>
            分组成员
          </Typography.Text>
          <Select
            multiple
            filter
            placeholder="选择节点加入分组"
            style={{ width: '100%' }}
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

export function TailscaleModal({ node, onClose }: { node: ManualNode; onClose: () => void }) {
  const { manualNodes, nodeGroups, tailnetPeers, interfaces, saveManualNode } = useRouta();
  const [isWizard] = useState(() => !manualNodes.some((n) => n.id === node.id));
  const initial =
    'Tailscale' in node.kind
      ? node.kind.Tailscale
      : {
          hostname: 'mihomo-ts',
          exit_node: '',
          ephemeral: false,
          udp: true,
          auth_key: null,
          interface: null,
          login_state: 'NeedsLogin' as const,
        };

  const [step, setStep] = useState(0);
  const [name, setName] = useState(node.name);
  const [hostname, setHostname] = useState(initial.hostname);
  const [exitNode, setExitNode] = useState(initial.exit_node);
  const [loginMethod, setLoginMethod] = useState<'browser' | 'key'>(initial.auth_key ? 'key' : 'browser');
  const [authKey, setAuthKey] = useState(initial.auth_key ?? '');
  const [loggedIn, setLoggedIn] = useState(initial.login_state === 'LoggedIn');
  const [authBusy, setAuthBusy] = useState(false);
  const [udp, setUdp] = useState(initial.udp);
  const [ephemeral, setEphemeral] = useState(initial.ephemeral);
  const [iface, setIface] = useState<string | null>(initial.interface);
  const [groups, setGroups] = useState<string[]>(() => resolveManualNodeGroupIds(node, nodeGroups));
  const [probeMs, setProbeMs] = useState<number | null>(null);
  const [nameErr, setNameErr] = useState('');
  const [keyErr, setKeyErr] = useState('');
  const nameRef = useRef<HTMLInputElement>(null);
  const keyRef = useRef<HTMLInputElement>(null);
  const tsAdvRef = useRef<HTMLDivElement>(null);

  const validateStep0 = () => {
    if (!name.trim()) {
      setNameErr('请输入实例名称');
      nameRef.current?.focus();
      return false;
    }
    if (loginMethod === 'key' && !authKey.trim()) {
      setKeyErr('请输入 Tailscale Auth Key');
      keyRef.current?.focus();
      return false;
    }
    setNameErr('');
    setKeyErr('');
    return true;
  };

  const buildNode = (nextLoggedIn = loggedIn): ManualNode => ({
    ...node,
    name: name.trim() || 'Tailscale 实例',
    groups,
    kind: {
      Tailscale: {
        hostname: hostname.trim() || 'mihomo-ts',
        exit_node: exitNode.trim(),
        ephemeral,
        udp,
        auth_key: loginMethod === 'key' ? authKey.trim() || null : null,
        interface: iface,
        login_state: nextLoggedIn ? 'LoggedIn' : 'NeedsLogin',
        ip: nextLoggedIn ? initial.ip || '100.64.0.42' : null,
      },
    },
  });

  const simulateAuth = () => {
    setAuthBusy(true);
    Toast.info(
      loginMethod === 'key'
        ? '正在使用 Auth Key 注册 Tailscale 实例…'
        : '已在浏览器打开 Tailscale 授权页，正在等待完成…',
    );
    setTimeout(() => {
      setAuthBusy(false);
      setLoggedIn(true);
      if (isWizard) {
        setStep(2);
      } else {
        // Persist login state immediately in edit mode so closing modal doesn't lose auth (P2-11)
        saveManualNode(buildNode(true), { silent: true });
      }
      Toast.success('Tailscale 登录授权成功');
    }, 550);
  };

  const simulateCheck = () => {
    setProbeMs(58 + Math.round(Math.random() * 25));
    Toast.success('出口节点连通性验证通过');
  };

  const tsAdvSummary = `${hostname.trim() || 'mihomo-ts'} · ${udp ? 'UDP 开启' : '仅 TCP'}`;

  return (
    <Modal
      visible
      title={
        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
          <span>{isWizard ? '新建 Tailscale 实例' : 'Tailscale 登录与出口设置'}</span>
        </div>
      }
      onCancel={onClose}
      width={560}
      className="routa-fixed-modal routa-modal-h-md"
      getPopupContainer={getWindowBodyContainer}
      footer={
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <div>
            {isWizard && step > 0 && (
              <Button className="routa-btn-neutral" onClick={() => setStep(step - 1)}>
                上一步
              </Button>
            )}
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <Button className="routa-btn-neutral" onClick={onClose}>
              取消
            </Button>
            {isWizard && step === 0 && (
              <Button
                theme="solid"
                type="primary"
                onClick={() => {
                  if (!validateStep0()) return;
                  setStep(1);
                  if (loginMethod === 'key') simulateAuth();
                }}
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
                    saveManualNode(buildNode(false));
                    onClose();
                  }}
                >
                  稍后授权
                </Button>
                <Button theme="solid" type="primary" loading={authBusy} onClick={simulateAuth}>
                  {loginMethod === 'key' ? '重试 Auth Key 登录' : '模拟完成浏览器授权'}
                </Button>
              </>
            )}
            {(!isWizard || step === 2) && (
              <Button
                theme="solid"
                type="primary"
                onClick={() => {
                  if (!name.trim()) {
                    setNameErr('请输入实例名称');
                    nameRef.current?.focus();
                    return;
                  }
                  saveManualNode(buildNode());
                  onClose();
                }}
              >
                保存完成
              </Button>
            )}
          </div>
        </div>
      }
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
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
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 10,
              padding: '10px 12px',
              borderRadius: 9,
              background: '#f8fafc',
              border: '1px solid #e5e8ef',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <Tag color={loggedIn ? 'green' : 'amber'}>{loggedIn ? '已登录' : '待登录'}</Tag>
              <Typography.Text size="small" type="secondary" className="tabular-nums">
                {loggedIn ? `Tailnet IP · ${initial.ip ?? '100.64.0.42'}` : '完成授权后可使用出口节点'}
              </Typography.Text>
            </div>
            {!loggedIn && (
              <Button size="small" className="routa-btn-neutral" loading={authBusy} onClick={simulateAuth}>
                立即授权
              </Button>
            )}
          </div>
        )}

        {(!isWizard || step === 0) && (
          <>
            <div>
              <Typography.Text strong size="small" style={{ display: 'block', marginBottom: 4 }}>
                名称
              </Typography.Text>
              <Input
                ref={nameRef}
                placeholder="例如：家里 NAS、公司内网"
                value={name}
                validateStatus={nameErr ? 'error' : 'default'}
                onChange={(v) => {
                  setName(v);
                  if (nameErr) setNameErr('');
                  if (isWizard) setHostname(`mihomo-${v.trim() || 'ts'}`);
                }}
              />
              {nameErr && (
                <Typography.Text type="danger" size="small" style={{ display: 'block', marginTop: 4 }}>
                  {nameErr}
                </Typography.Text>
              )}
            </div>
            <div>
              <Typography.Text strong size="small" style={{ display: 'block', marginBottom: 6 }}>
                登录方式
              </Typography.Text>
              <RadioGroup
                value={loginMethod}
                onChange={(e) => {
                  setLoginMethod(e.target.value as 'browser' | 'key');
                  setKeyErr('');
                }}
              >
                <Radio value="browser">浏览器授权（推荐）</Radio>
                <Radio value="key">使用 auth key</Radio>
              </RadioGroup>
            </div>
            {loginMethod === 'key' && (
              <div>
                <Input
                  ref={keyRef}
                  mode="password"
                  placeholder="tskey-auth-..."
                  value={authKey}
                  validateStatus={keyErr ? 'error' : 'default'}
                  onChange={(v) => {
                    setAuthKey(v);
                    if (keyErr) setKeyErr('');
                  }}
                />
                {keyErr && (
                  <Typography.Text type="danger" size="small" style={{ display: 'block', marginTop: 4 }}>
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
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', width: '100%', paddingRight: 8 }}>
                      <span>高级选项</span>
                      <span style={{ fontSize: 12, fontWeight: 400, color: '#647082' }}>{tsAdvSummary}</span>
                    </div>
                  }
                  itemKey="ts-adv"
                >
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                    <Input addonBefore="机器名" value={hostname} onChange={setHostname} />
                    <Select
                      style={{ width: '100%' }}
                      value={iface ?? ''}
                      onChange={(v) => setIface(v ? String(v) : null)}
                      optionList={[
                        { value: '', label: '系统默认网卡' },
                        ...interfaces.map((i) => ({ value: i.guid, label: i.friendly_name })),
                      ]}
                    />
                    <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                      <span>转发 UDP</span>
                      <Switch checked={udp} onChange={setUdp} />
                    </div>
                    <div style={{ display: 'flex', justifyContent: 'space-between' }}>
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
              display: 'flex',
              flexDirection: 'column',
              gap: 12,
              padding: 16,
              borderRadius: 10,
              background: '#f8fafc',
              border: '1px solid #e5e8ef',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <Tag color={loggedIn ? 'green' : 'amber'}>{loggedIn ? '已登录' : '等待授权'}</Tag>
              <Typography.Text type="secondary" size="small">
                实例「{name}」· {loginMethod === 'key' ? 'Auth Key 验证' : '浏览器 OAuth 授权'}
              </Typography.Text>
            </div>
            {loginMethod === 'browser' && (
              <Typography.Text size="small">
                授权地址：
                <span style={{ fontFamily: 'Consolas, monospace', color: '#0071E6' }}>
                  https://login.tailscale.com/a/routa-demo-891a
                </span>
              </Typography.Text>
            )}
            <Typography.Text type="tertiary" size="small">
              授权完成后将自动进入下一步；中途取消不会产生孤儿节点。
            </Typography.Text>
          </div>
        )}

        {(!isWizard || step === 2) && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <Typography.Text strong size="small">
              选择 Tailnet 出口节点（Exit Node）
            </Typography.Text>
            <RadioGroup direction="vertical" value={exitNode} onChange={(e) => setExitNode(String(e.target.value))}>
              {tailnetPeers.map((p) => (
                <Radio key={p.ips[0]} value={p.ips[0]}>
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                    <span>{p.host_name}</span>
                    <span style={{ fontFamily: 'Consolas, monospace', color: '#647082', fontSize: 12 }}>
                      {p.ips[0]}
                    </span>
                    <Tag size="small" color={p.online ? 'green' : 'grey'}>
                      {p.online ? '在线' : '离线'}
                    </Tag>
                  </span>
                </Radio>
              ))}
              <Radio value="">不使用出口节点（只访问 tailnet 内设备）</Radio>
            </RadioGroup>

            {exitNode ? (
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginTop: 4 }}>
                <Button size="small" className="routa-btn-neutral" onClick={simulateCheck}>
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
                <Typography.Text strong size="small" style={{ display: 'block', marginBottom: 6 }}>
                  所属分组
                </Typography.Text>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12 }}>
                  {nodeGroups.map((g) => (
                    <Checkbox
                      key={g.id}
                      checked={groups.includes(g.id)}
                      onChange={(e) =>
                        setGroups((gs) => (e.target.checked ? [...gs, g.id] : gs.filter((x) => x !== g.id)))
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
  'proxies:\n  - name: 新加坡专线\n    type: vless\n    server: sg-demo.example.com\n    port: 443\n  - name: 东京调试\n    type: socks5\n    server: 127.0.0.1\n    port: 10809';

export function BatchYamlModal({ onClose }: { onClose: () => void }) {
  const { saveManualNodesBatch } = useRouta();
  const [text, setText] = useState('');
  const [parsed, setParsed] = useState<{ name: string; protocol: string; server: string; port: number }[] | null>(null);
  const [parseErr, setParseErr] = useState('');

  const handleParse = () => {
    setParseErr('');
    const names = Array.from(text.matchAll(/name:\s*(.+)/g)).map((m) => m[1].trim());
    const types = Array.from(text.matchAll(/type:\s*(.+)/g)).map((m) => m[1].trim());
    const servers = Array.from(text.matchAll(/server:\s*(.+)/g)).map((m) => m[1].trim());
    const ports = Array.from(text.matchAll(/port:\s*(\d+)/g)).map((m) => Number(m[1]));

    if (names.length === 0 || servers.length === 0) {
      setParsed(null);
      setParseErr('未识别到有效节点定义，请检查 YAML 是否包含 name、type、server 与 port 字段');
      return;
    }

    const list = names.map((n, i) => ({
      name: n,
      protocol: types[i] || 'vless',
      server: servers[i] || servers[0],
      port: ports[i] || 443,
    }));
    setParsed(list);
  };

  const handleSave = () => {
    if (!parsed?.length) return;
    saveManualNodesBatch(
      parsed.map((p, idx) => ({
        id: `man-${Date.now()}-${idx}`,
        name: p.name,
        groups: [],
        kind: { Proxy: { protocol: p.protocol, server: p.server, port: p.port, udp: true } },
      })),
    );
    onClose();
  };

  return (
    <Modal
      visible
      title={
        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
          <span>导入 YAML</span>
        </div>
      }
      onCancel={onClose}
      width={560}
      className="routa-fixed-modal routa-modal-h-md"
      getPopupContainer={getWindowBodyContainer}
      footer={
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
          <Button className="routa-btn-neutral" onClick={onClose}>
            取消
          </Button>
          <Button theme="solid" type="primary" disabled={!parsed?.length} onClick={handleSave}>
            全部保存
          </Button>
        </div>
      }
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        {parseErr && <InlineAlert type="danger" description={parseErr} />}
        <TextArea
          rows={9}
          value={text}
          placeholder={YAML_IMPORT_PLACEHOLDER}
          onChange={(v) => {
            setText(v);
            setParsed(null);
            setParseErr('');
          }}
          style={{ fontFamily: 'Consolas, monospace' }}
        />
        <div>
          <Button className="routa-btn-neutral" disabled={!text.trim()} onClick={handleParse}>
            解析预览
          </Button>
        </div>
        {parsed && (
          <div style={{ padding: 12, borderRadius: 8, background: '#f8fafc', border: '1px solid #e5e8ef' }}>
            <Typography.Text strong size="small" style={{ display: 'block', marginBottom: 6 }}>
              共解析 {parsed.length} 个节点
            </Typography.Text>
            {parsed.map((p, i) => (
              <div key={i} style={{ fontSize: 13, color: '#3b4656', padding: '2px 0' }}>
                {p.name} · {p.protocol} ({p.server}:{p.port})
              </div>
            ))}
          </div>
        )}
      </div>
    </Modal>
  );
}

/** Reference-aware deletion modal for manual nodes and custom node groups (P0-2). */
export function DeleteNodeResourceModal({
  target,
  onClose,
}: {
  target: DeleteTarget;
  onClose: () => void;
}) {
  const {
    subscriptions,
    manualNodes,
    listeners,
    exits,
    processRules,
    aiApps,
    nodeGroups,
    settings,
    deleteManualNode,
    deleteNodeGroup,
  } = useRouta();
  const [replacementKey, setReplacementKey] = useState('');

  const isNode = target.kind === 'node';
  const targetName = isNode ? target.node.name : target.group.name;

  const usages = useMemo(() => {
    if (target.kind === 'node') {
      return manualNodeUsages(
        target.node.id,
        target.node,
        listeners,
        exits,
        processRules,
        aiApps,
        nodeGroups,
        settings.node_monitor.members,
      );
    }
    return nodeGroupUsages(target.group.id, listeners, exits, settings.node_monitor.members);
  }, [target, listeners, exits, processRules, aiApps, nodeGroups, settings.node_monitor.members]);

  const replacementOptions = useMemo(() => {
    if (target.kind !== 'node') return [];
    return [
      ...subscriptions.flatMap((s) =>
        s.nodes.map((n) => ({
          ref: { subscription_id: s.id, name: n.name } as NodeRef,
          label: `${s.name} / ${n.name}`,
        })),
      ),
      ...manualNodes
        .filter((n) => n.id !== target.node.id)
        .map((n) => ({
          ref: { manual_id: n.id } as NodeRef,
          label: `手动 / ${n.name}`,
        })),
    ];
  }, [target, subscriptions, manualNodes]);

  const hasUsages = usages.length > 0;
  const canConfirm = !hasUsages || (isNode && Boolean(replacementKey));

  const handleConfirm = () => {
    if (!canConfirm) return;
    if (target.kind === 'node') {
      const rep = hasUsages
        ? replacementOptions.find((o) => nodeKey(o.ref) === replacementKey)?.ref ?? null
        : null;
      deleteManualNode(target.node.id, rep);
    } else {
      deleteNodeGroup(target.group.id);
    }
    onClose();
  };

  return (
    <Modal
      visible
      title={isNode ? `删除「${targetName}」？` : `删除分组「${targetName}」？`}
      onCancel={onClose}
      width={460}
      className="routa-fixed-modal routa-modal-h-delete"
      getPopupContainer={getWindowBodyContainer}
      footer={
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
          <Button className="routa-btn-neutral" onClick={onClose}>
            取消
          </Button>
          <Button theme="solid" type="danger" disabled={!canConfirm} onClick={handleConfirm}>
            {hasUsages && isNode ? '替换引用并删除' : '删除'}
          </Button>
        </div>
      }
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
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
              description={`以下位置正在使用「${targetName}」：${usages.join('、')}。请选择替代节点后删除。`}
            />
            {replacementOptions.length > 0 ? (
              <Select
                placeholder="选择替代节点"
                value={replacementKey || undefined}
                onChange={(v) => setReplacementKey(String(v))}
                style={{ width: '100%' }}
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
            description={`以下位置正在使用分组「${targetName}」：${usages.join('、')}。请先在对应配置中移除该分组引用后再删除。`}
          />
        )}
      </div>
    </Modal>
  );
}

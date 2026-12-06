import type {
  CaptureMode,
  ComponentState,
  CoreState,
  DelayResult,
  Exit,
  ExitMember,
  Listener,
  ManualNode,
  MonitorTarget,
  NavRoute,
  NodeRef,
  Subscription,
} from '../types/routa';
import { nodeLabel, proxyNameOf } from './refs';

export const STRATEGY_LABEL = {
  Select: '手动选择',
  UrlTest: '自动测速',
  Fallback: '故障转移',
  LoadBalance: '负载均衡',
} as const;

export const TYPE_LABEL = {
  Mixed: 'Mixed',
  Http: 'HTTP',
  Socks: 'SOCKS5',
} as const;

export interface OverviewProblem {
  id: string;
  severity: 'error' | 'warning';
  category: 'core' | 'port' | 'subscription' | 'component' | 'monitor';
  title: string;
  detail: string;
  actionLabel: string;
  targetRoute?: NavRoute;
  subscriptionId?: string;
  listenerId?: string;
}

export function collectOverviewProblems(params: {
  core: CoreState;
  component: ComponentState;
  listeners: Listener[];
  subscriptions: Subscription[];
  monitorTargets: MonitorTarget[];
  lastApplyWarning: string | null;
}): OverviewProblem[] {
  const { core, component, listeners, subscriptions, monitorTargets, lastApplyWarning } = params;
  const out: OverviewProblem[] = [];

  if (core === 'Stopped') {
    out.push({
      id: 'core-stopped',
      severity: 'error',
      category: 'core',
      title: 'mihomo 内核已停止',
      detail: '所有本地代理与系统接管均暂停，启动内核后恢复。',
      actionLabel: '启动内核',
    });
  } else if (typeof core === 'object') {
    out.push({
      id: 'core-crashed',
      severity: 'error',
      category: 'core',
      title: `mihomo 异常退出（退出码 ${core.Crashed.exit_code ?? '未知'}）`,
      detail: '内核进程意外终止，建议重启内核或查看日志排查。',
      actionLabel: '重启内核',
    });
  }

  if (lastApplyWarning) {
    out.push({
      id: 'last-apply',
      severity: 'warning',
      category: 'port',
      title: '配置部分生效',
      detail: lastApplyWarning,
      actionLabel: '故障诊断',
      targetRoute: 'diagnostics',
    });
  }

  listeners.forEach((l) => {
    if (l.failed_port) {
      out.push({
        id: `port-${l.id}`,
        severity: 'error',
        category: 'port',
        title: `监听器「${l.name}」端口 ${l.port} 被占用`,
        detail: '本地端口冲突，导致该代理未生效。',
        actionLabel: '自动换端口',
        listenerId: l.id,
      });
    }
  });

  if (component !== 'Running') {
    const msg =
      component === 'NotInstalled'
        ? '进程分流组件未安装'
        : component === 'Stopped'
          ? '进程分流组件已停止'
          : component === 'NeedsUpdate'
            ? '进程分流组件需要更新'
            : typeof component === 'object'
              ? `分流组件异常：${component.Error.message}`
              : '分流组件被其他用户占用';
    out.push({
      id: 'procroute-component',
      severity: typeof component === 'object' ? 'error' : 'warning',
      category: 'component',
      title: msg,
      detail: '应用与进程分流规则暂无法生效。',
      actionLabel: '前往处理',
      targetRoute: 'process-routing',
    });
  }

  subscriptions.forEach((s) => {
    if (s.last_result && 'Failed' in s.last_result) {
      out.push({
        id: `sub-${s.id}`,
        severity: 'warning',
        category: 'subscription',
        title: `订阅「${s.name}」更新失败`,
        detail: s.last_result.Failed.reason,
        actionLabel: '立即重试',
        subscriptionId: s.id,
        targetRoute: 'subscriptions',
      });
    }
  });

  const downTargets = monitorTargets.filter((t) => t.down);
  if (downTargets.length > 0) {
    out.push({
      id: 'monitor-down',
      severity: 'warning',
      category: 'monitor',
      title: `${downTargets.length} 个监测节点超时不可用`,
      detail: downTargets.map((t) => t.label).join('、'),
      actionLabel: '查看监测',
      targetRoute: 'settings',
    });
  }

  return out;
}

export interface ActiveRouteSummary {
  listener: Listener | undefined;
  exit: Exit | undefined;
  nodeLabel: string;
  sourceLabel: string;
  strategyLabel: string;
  selectedRef: NodeRef | null;
  groupMembers?: ExitMember[];
  switchable: boolean;
  valid: boolean;
  proxyKey: string | null;
  delayResult: DelayResult | undefined;
  activeSub: Subscription | undefined;
  systemReason: string;
  tunReason: string;
  effectiveCount: number;
}

export function resolveOverviewSummary(params: {
  core: CoreState;
  listeners: Listener[];
  exits: Exit[];
  subscriptions: Subscription[];
  manualNodes: ManualNode[];
  delays: Record<string, DelayResult>;
  defaultListenerId: string | null;
}): ActiveRouteSummary {
  const { core, listeners, exits, subscriptions, manualNodes, delays, defaultListenerId } = params;
  const listener = listeners.find((l) => l.id === defaultListenerId) ?? listeners[0];
  const exit = exits.find((e) => e.id === listener?.exit);

  let label = '尚未选择默认代理';
  let sourceLabel = '';
  let strategyLabel = '';
  let selectedRef: NodeRef | null = null;
  let groupMembers: ExitMember[] | undefined;
  let switchable = false;
  let valid = false;

  if (listener && exit) {
    if (exit.kind === 'Direct') {
      label = '直连';
      sourceLabel = '不经节点';
      strategyLabel = '直连出口';
      valid = true;
    } else if ('Node' in exit.kind) {
      const ref = exit.kind.Node.node;
      selectedRef = ref;
      label = nodeLabel(subscriptions, manualNodes, ref);
      sourceLabel =
        'subscription_id' in ref
          ? subscriptions.find((s) => s.id === ref.subscription_id)?.name ?? '订阅节点'
          : '手动节点';
      strategyLabel = '固定节点';
      switchable = true;
      valid = true;
    } else {
      const g = exit.kind.Group;
      strategyLabel = STRATEGY_LABEL[g.strategy];
      groupMembers = g.members;
      valid = g.members.length > 0;
      if (g.strategy === 'Select') {
        const sel = g.selected;
        selectedRef = sel;
        label = sel ? nodeLabel(subscriptions, manualNodes, sel) : '尚未选择节点';
        sourceLabel =
          sel && 'subscription_id' in sel
            ? subscriptions.find((s) => s.id === sel.subscription_id)?.name ?? '订阅节点'
            : sel
              ? '手动节点'
              : '策略组';
        switchable = true;
      } else {
        label = g.strategy === 'LoadBalance' ? '按连接均衡分配' : '香港 02 · IEPL（自动优选）';
        sourceLabel = '内核自动调度';
      }
    }
  }

  const proxyKey = selectedRef
    ? proxyNameOf(subscriptions, manualNodes, selectedRef)
    : exit?.name ?? null;
  const delayResult =
    (proxyKey ? delays[proxyKey] : undefined) ?? (exit ? delays[exit.name] : undefined);

  const subId = selectedRef && 'subscription_id' in selectedRef ? selectedRef.subscription_id : null;
  const activeSub = subId ? subscriptions.find((s) => s.id === subId) : subscriptions[0];

  const validListener = !!listener?.user_enabled && valid && !listener.failed_port;
  const systemReason =
    core !== 'Running'
      ? '请先启动 mihomo 内核'
      : !validListener
        ? '请先选择可用的默认代理和节点'
        : listener?.listener_type !== 'Mixed'
          ? '系统代理需要 Mixed 类型代理'
          : '';
  const tunReason =
    core !== 'Running'
      ? '请先启动 mihomo 内核'
      : !validListener
        ? '请先选择可用的默认代理和节点'
        : '';

  const effectiveCount =
    core === 'Running'
      ? listeners.filter((l) => !l.managed && l.user_enabled && l.exit && !l.failed_port).length
      : 0;

  return {
    listener,
    exit,
    nodeLabel: label,
    sourceLabel,
    strategyLabel,
    selectedRef,
    groupMembers,
    switchable,
    valid,
    proxyKey,
    delayResult,
    activeSub,
    systemReason,
    tunReason,
    effectiveCount,
  };
}

export function getHeroStateMeta(core: CoreState, connectionMode: CaptureMode | null) {
  if (core === 'Starting') {
    return {
      title: '内核启动中…',
      subText: '正在准备本地代理服务',
      shortBadge: '启动中',
      tone: '#D97706',
      titleColor: '#92400E',
      softBg: '#FFFBEB',
      border: '#FDE68A',
      active: false,
    };
  }
  if (core === 'Stopped') {
    return {
      title: '内核已停止',
      subText: '代理与接管暂未运行',
      shortBadge: '已停止',
      tone: '#94A3B8',
      titleColor: '#4B5668',
      softBg: '#F8FAFC',
      border: '#E2E8F0',
      active: false,
    };
  }
  if (typeof core === 'object') {
    return {
      title: '内核异常退出',
      subText: `退出码 ${core.Crashed.exit_code ?? '未知'}`,
      shortBadge: `退出码 ${core.Crashed.exit_code ?? '?'}`,
      tone: '#C42B1C',
      titleColor: '#B91C1C',
      softBg: '#FEF2F2',
      border: '#FECACA',
      active: false,
    };
  }
  if (connectionMode === 'System') {
    return {
      title: '系统代理已开启',
      subText: '',
      shortBadge: '系统代理',
      tone: '#0071E6',
      titleColor: '#0B1B33',
      softBg: '#EFF6FF',
      border: '#BFDBFE',
      active: true,
    };
  }
  if (connectionMode === 'Tun') {
    return {
      title: 'TUN 已开启',
      subText: '',
      shortBadge: 'TUN 全局',
      tone: '#0071E6',
      titleColor: '#0B1B33',
      softBg: '#EFF6FF',
      border: '#BFDBFE',
      active: true,
    };
  }
  return {
    title: '未开启',
    subText: '仅本地端口生效',
    shortBadge: '未开启',
    tone: '#CBD5E1',
    titleColor: '#4B5668',
    softBg: '#F8FAFC',
    border: '#E2E8F0',
    active: false,
  };
}

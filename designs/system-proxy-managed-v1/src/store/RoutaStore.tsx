import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { Toast } from '@douyinfe/semi-ui';
import type {
  AiAppItem,
  AppConfigDraft,
  CaptureMode,
  ComponentState,
  ConnectionItem,
  CoreLogItem,
  CoreState,
  DelayResult,
  Exit,
  FlowItem,
  Listener,
  ManualNode,
  MonitorTarget,
  NavRoute,
  NodeGroup,
  NodeRef,
  ProcessRule,
  RateSample,
  RuleStatusView,
  SettingsModel,
  Subscription,
  UiPreferences,
  UpdateState,
} from '../types/routa';
import {
  INITIAL_AI_APPS,
  INITIAL_CONNECTIONS,
  INITIAL_DELAYS,
  INITIAL_EXITS,
  INITIAL_FLOWS,
  INITIAL_INTERFACES,
  INITIAL_LISTENERS,
  INITIAL_LOGS,
  INITIAL_MANUAL_NODES,
  INITIAL_MONITOR_TARGETS,
  INITIAL_NODE_GROUPS,
  INITIAL_PREFERENCES,
  INITIAL_PROCESS_RULES,
  INITIAL_RULE_STATUS,
  INITIAL_RUNNING_PROCESSES,
  INITIAL_SETTINGS,
  INITIAL_SUBSCRIPTIONS,
  INITIAL_TAILNET_PEERS,
} from '../data/mockData';
import { deriveAiAppConflicts, fileName, memberKey, nodeKey, nodeLabel, proxyNameOf } from '../lib/refs';
import { getWindowBodyContainer } from '../components/Primitives';

const INITIAL_UPDATE_READY: UpdateState = {
  kind: 'Ready',
  version: '0.9.0',
  notes:
    '• 自定义窗口标题栏集成一键升级与 GitHub 入口\n• 重构应用加速卡片与概览工作台交互体验\n• 提升 mihomo v1.19.33 并发延迟测试速度',
};

function buildInitialHistory(): RateSample[] {
  const now = Date.now();
  const baseDown = [
    420000, 560000, 690000, 510000, 780000, 1120000, 940000, 860000,
    1260000, 1480000, 1180000, 980000, 1340000, 1620000, 1410000, 1150000,
    1290000, 1520000, 1380000, 1080000, 1210000, 1490000, 1360000, 1420000,
  ];
  const baseUp = [
    32000, 48000, 41000, 36000, 54000, 82000, 64000, 58000,
    74000, 96000, 71000, 62000, 84000, 108000, 79000, 66000,
    72000, 91000, 68000, 59000, 65000, 86000, 74000, 72400,
  ];
  return baseDown.map((down, i) => ({
    ts: now - (baseDown.length - 1 - i) * 2000,
    up: baseUp[i],
    down,
  }));
}

export interface ConfigState {
  route: NavRoute;
  prevRoute: NavRoute;
  nodeSourceFilter: string | null;
  settingsTab: 'general' | 'network' | 'procroute' | 'about';
  core: CoreState;
  lastApplyWarning: string | null;
  component: ComponentState;
  componentBusy: boolean;
  isAdmin: boolean;
  connectionMode: CaptureMode | null;
  captureSwitching: CaptureMode | null;
  preferences: UiPreferences;
  settings: SettingsModel;
  subscriptions: Subscription[];
  canRestoreSub: boolean;
  manualNodes: ManualNode[];
  nodeGroups: NodeGroup[];
  listeners: Listener[];
  exits: Exit[];
  delays: Record<string, DelayResult>;
  pendingDelays: Set<string>;
  aiApps: AiAppItem[];
  pendingAiDelays: Set<string>;
  busyAiApps: Set<string>;
  processRules: ProcessRule[];
  ruleStatus: Record<string, RuleStatusView>;
  flows: FlowItem[];
  monitorTargets: MonitorTarget[];
  probingMonitor: boolean;
  appVersion: string;
  windowMaximized: boolean;
  updateState: UpdateState;
  interfaces: typeof INITIAL_INTERFACES;
  runningProcesses: typeof INITIAL_RUNNING_PROCESSES;
  tailnetPeers: typeof INITIAL_TAILNET_PEERS;
}

export interface TelemetryState {
  connections: ConnectionItem[];
  logs: CoreLogItem[];
  totalTraffic: { up: number; down: number };
  totalRate: { up: number; down: number };
  rateHistory: RateSample[];
  perListenerRate: Record<string, { up: number; down: number }>;
  perListenerBytes: Record<string, { up: number; down: number }>;
  perRuleRate: Record<string, { up: number; down: number }>;
}

export interface ActionsState {
  setRoute: (r: NavRoute, sourceFilter?: string | null) => void;
  setNodeSourceFilter: (id: string | null) => void;
  setSettingsTab: (t: 'general' | 'network' | 'procroute' | 'about') => void;
  setCoreAction: (action: 'start' | 'stop' | 'restart') => void;
  setComponent: (c: ComponentState) => void;
  installComponent: () => void;
  retryComponent: () => void;
  cleanupBlockingRules: () => void;
  uninstallComponent: () => void;
  setIsAdmin: (v: boolean) => void;
  setCaptureMode: (mode: CaptureMode | null) => void;
  updatePreferences: (patch: Partial<UiPreferences>) => void;
  updateSettings: (patch: Partial<SettingsModel>, restartCore?: boolean) => void;
  saveSubscription: (sub: Subscription) => void;
  refreshSubscription: (id: string) => Promise<{ added: string[]; removed: string[] }>;
  deleteSubscription: (id: string, replacement: NodeRef | null) => void;
  restoreLastDeletedSub: () => void;
  saveManualNode: (n: ManualNode, options?: { silent?: boolean }) => void;
  saveManualNodesBatch: (nodes: ManualNode[]) => void;
  deleteManualNode: (id: string, replacement?: NodeRef | null) => void;
  saveNodeGroup: (g: NodeGroup) => void;
  deleteNodeGroup: (id: string) => void;
  saveProxy: (l: Listener, e: Exit) => void;
  toggleListenerEnabled: (id: string, enabled: boolean) => void;
  setSystemListener: (id: string | null) => void;
  selectGroupMember: (exitId: string, node: NodeRef) => void;
  changeFixedExitNode: (exitId: string, node: NodeRef) => void;
  deleteListener: (id: string) => void;
  resolvePortConflict: (listenerId: string) => void;
  setSystemProxyPort: (port: number) => boolean;
  testDelays: (proxyNames: string[]) => void;
  toggleAiApp: (id: string, enabled: boolean, node?: NodeRef) => void;
  changeAiAppNode: (id: string, node: NodeRef) => void;
  launchAiApp: (id: string, options?: { node?: NodeRef; enableProxy?: boolean }) => void;
  testAiAppDelay: (id: string) => void;
  testAllAiAppDelays: () => void;
  saveAppConfig: (draft: AppConfigDraft, options?: { editingId?: string; fromRuleId?: string }) => string;
  deleteOrHideApp: (id: string) => void;
  restoreHiddenApp: (id: string) => void;
  resetBuiltinApp: (id: string) => void;
  saveProcessRule: (rule: ProcessRule) => void;
  toggleProcessRule: (id: string, enabled: boolean) => void;
  changeProcessRuleNode: (id: string, node: NodeRef) => void;
  deleteProcessRule: (id: string) => void;
  removeLearnedPath: (ruleId: string, path: string) => void;
  closeConnection: (id: string) => void;
  closeAllConnections: () => void;
  refreshLogs: () => void;
  resetTraffic: () => void;
  probeMonitorNow: () => void;
  setWindowMaximized: (v: boolean) => void;
  checkForUpdate: () => void;
  installUpdate: () => void;
  setUpdateReadyDemo: () => void;
  resetAllDemo: () => void;
}

const ConfigContext = createContext<ConfigState | null>(null);
const TelemetryContext = createContext<TelemetryState | null>(null);
const ActionsContext = createContext<ActionsState | null>(null);

export function RoutaProvider({ children }: { children: React.ReactNode }) {
  useEffect(() => {
    Toast.config({ getPopupContainer: getWindowBodyContainer, duration: 1.8 });
  }, []);

  const [route, setRouteRaw] = useState<NavRoute>('overview');
  const [prevRoute, setPrevRoute] = useState<NavRoute>('overview');
  const [nodeSourceFilter, setNodeSourceFilter] = useState<string | null>(null);
  const [settingsTab, setSettingsTab] = useState<'general' | 'network' | 'procroute' | 'about'>('general');

  const [core, setCore] = useState<CoreState>('Running');
  const [lastApplyWarning, setLastApplyWarning] = useState<string | null>(null);
  const [component, setComponent] = useState<ComponentState>('Running');
  const [componentBusy, setComponentBusy] = useState(false);
  const [isAdmin, setIsAdmin] = useState(true);
  const [connectionMode, setConnectionMode] = useState<CaptureMode | null>('System');
  const [captureSwitching, setCaptureSwitching] = useState<CaptureMode | null>(null);

  const [preferences, setPreferences] = useState<UiPreferences>(INITIAL_PREFERENCES);
  const [settings, setSettings] = useState<SettingsModel>(INITIAL_SETTINGS);
  const [subscriptions, setSubscriptions] = useState<Subscription[]>(INITIAL_SUBSCRIPTIONS);
  const [manualNodes, setManualNodes] = useState<ManualNode[]>(INITIAL_MANUAL_NODES);
  const [nodeGroups, setNodeGroups] = useState<NodeGroup[]>(INITIAL_NODE_GROUPS);
  const [listeners, setListeners] = useState<Listener[]>(INITIAL_LISTENERS);
  const [exits, setExits] = useState<Exit[]>(INITIAL_EXITS);
  const [delays, setDelays] = useState<Record<string, DelayResult>>(INITIAL_DELAYS);
  const [pendingDelays, setPendingDelays] = useState<Set<string>>(new Set());

  const [rawAiApps, setRawAiApps] = useState<AiAppItem[]>(INITIAL_AI_APPS);
  const [pendingAiDelays, setPendingAiDelays] = useState<Set<string>>(new Set());
  const [busyAiApps, setBusyAiApps] = useState<Set<string>>(new Set());

  const [processRules, setProcessRules] = useState<ProcessRule[]>(INITIAL_PROCESS_RULES);
  const [ruleStatus, setRuleStatus] = useState<Record<string, RuleStatusView>>(INITIAL_RULE_STATUS);
  const [flows, setFlows] = useState<FlowItem[]>(INITIAL_FLOWS);

  const [connections, setConnections] = useState<ConnectionItem[]>(INITIAL_CONNECTIONS);
  const [logs, setLogs] = useState<CoreLogItem[]>(INITIAL_LOGS);

  const [totalTraffic, setTotalTraffic] = useState({ up: 184 * 1024 * 1024, down: 1.42 * 1024 ** 3 });
  const [totalRate, setTotalRate] = useState({ up: 72400, down: 1420000 });
  const [rateHistory, setRateHistory] = useState<RateSample[]>(() => buildInitialHistory());
  const [perListenerRate, setPerListenerRate] = useState<Record<string, { up: number; down: number }>>({
    'lis-main': { up: 18400, down: 614000 },
    'lis-rules': { up: 24100, down: 92400 },
    'lis-dev': { up: 8100, down: 342000 },
    'lis-direct': { up: 0, down: 0 },
  });
  const [perListenerBytes, setPerListenerBytes] = useState<Record<string, { up: number; down: number }>>({
    'lis-main': { up: 94 * 1024 ** 2, down: 880 * 1024 ** 2 },
    'lis-rules': { up: 48 * 1024 ** 2, down: 260 * 1024 ** 2 },
    'lis-dev': { up: 22 * 1024 ** 2, down: 190 * 1024 ** 2 },
    'lis-direct': { up: 1.2 * 1024 ** 2, down: 8.4 * 1024 ** 2 },
  });
  const [perRuleRate, setPerRuleRate] = useState<Record<string, { up: number; down: number }>>({
    'rule-dev': { up: 18400, down: 245000 },
    'rule-research': { up: 4200, down: 38900 },
    'rule-media': { up: 0, down: 0 },
  });

  const [monitorTargets, setMonitorTargets] = useState<MonitorTarget[]>(INITIAL_MONITOR_TARGETS);
  const [probingMonitor, setProbingMonitor] = useState(false);
  const [appVersion, setAppVersion] = useState('0.8.6');
  const [windowMaximized, setWindowMaximized] = useState(true);
  const [updateState, setUpdateState] = useState<UpdateState>(INITIAL_UPDATE_READY);

  // Single Source of Truth: derive AI app held conflicts from enabled processRules (P0-4)
  const aiApps = useMemo(
    () =>
      rawAiApps.map((app) => ({
        ...app,
        held: app.enabled ? deriveAiAppConflicts(app, processRules) : [],
      })),
    [rawAiApps, processRules],
  );

  // Keep refs for stable callbacks without recreating ActionsContext unnecessarily
  const stateRef = useRef({
    core,
    component,
    listeners,
    exits,
    subscriptions,
    manualNodes,
    nodeGroups,
    processRules,
    ruleStatus,
    rawAiApps,
    settings,
    preferences,
    connectionMode,
    updateState,
    route,
  });
  stateRef.current = {
    core,
    component,
    listeners,
    exits,
    subscriptions,
    manualNodes,
    nodeGroups,
    processRules,
    ruleStatus,
    rawAiApps,
    settings,
    preferences,
    connectionMode,
    updateState,
    route,
  };

  const deletedSubBackup = useRef<{
    sub: Subscription;
    listeners: Listener[];
    exits: Exit[];
    rules: ProcessRule[];
    aiApps: AiAppItem[];
    groups: NodeGroup[];
    monitorMembers: SettingsModel['node_monitor']['members'];
  } | null>(null);
  const [canRestoreSub, setCanRestoreSub] = useState(false);

  // Dynamic traffic heartbeat across all active listeners (P2-5)
  useEffect(() => {
    if (core !== 'Running') {
      setTotalRate({ up: 0, down: 0 });
      setRateHistory((prev) => [...prev.slice(-23), { ts: Date.now(), up: 0, down: 0 }]);
      setPerListenerRate((prev) => {
        const z: typeof prev = {};
        for (const k of Object.keys(prev)) z[k] = { up: 0, down: 0 };
        return z;
      });
      setPerRuleRate((prev) => {
        const z: typeof prev = {};
        for (const k of Object.keys(prev)) z[k] = { up: 0, down: 0 };
        return z;
      });
      return;
    }
    const timer = setInterval(() => {
      const factor = connectionMode ? 1 : 0.35;
      const nextRates: Record<string, { up: number; down: number }> = {};
      let sumUp = 0;
      let sumDown = 0;

      for (const l of listeners) {
        if (!l.user_enabled || !l.exit || l.failed_port) {
          nextRates[l.id] = { up: 0, down: 0 };
          continue;
        }
        const scale = l.id === preferences.system_listener_id ? 1.4 : 0.65;
        const up = Math.round((6000 + Math.random() * 18000) * factor * scale);
        const down = Math.round((80000 + Math.random() * 320000) * factor * scale);
        nextRates[l.id] = { up, down };
        sumUp += up;
        sumDown += down;
      }

      setTotalRate({ up: sumUp, down: sumDown });
      setRateHistory((prev) => [...prev.slice(-23), { ts: Date.now(), up: sumUp, down: sumDown }]);
      setTotalTraffic((t) => ({ up: t.up + sumUp * 2, down: t.down + sumDown * 2 }));
      setPerListenerRate(nextRates);
      setPerListenerBytes((b) => {
        const next = { ...b };
        for (const [id, r] of Object.entries(nextRates)) {
          next[id] = {
            up: (b[id]?.up ?? 0) + r.up * 2,
            down: (b[id]?.down ?? 0) + r.down * 2,
          };
        }
        return next;
      });
      setPerRuleRate((prev) => {
        if (stateRef.current.component !== 'Running') {
          const z: typeof prev = {};
          for (const r of stateRef.current.processRules) z[r.id] = { up: 0, down: 0 };
          return z;
        }
        const next: typeof prev = {};
        for (const r of stateRef.current.processRules) {
          const st = stateRef.current.ruleStatus[r.id];
          if (!r.user_enabled || !r.node || (st && st.action !== 'Proxy')) {
            next[r.id] = { up: 0, down: 0 };
            continue;
          }
          const baseUp = prev[r.id]?.up || st?.up_bps || 3200;
          const baseDown = prev[r.id]?.down || st?.down_bps || 28000;
          next[r.id] = {
            up: Math.max(800, Math.round(baseUp * (0.76 + Math.random() * 0.48))),
            down: Math.max(4000, Math.round(baseDown * (0.72 + Math.random() * 0.56))),
          };
        }
        return next;
      });
      setConnections((prev) =>
        prev.map((c) => {
          const u = Math.max(400, Math.round(c.uploadRate * (0.7 + Math.random() * 0.6)));
          const d = Math.max(1200, Math.round(c.downloadRate * (0.65 + Math.random() * 0.7)));
          return {
            ...c,
            uploadRate: u,
            downloadRate: d,
            uploaded: c.uploaded + u * 2,
            downloaded: c.downloaded + d * 2,
          };
        }),
      );
      const liveMessages = [
        '[TCP] 127.0.0.1:54812 --> api.github.com:443 match GeoSite using 香港 01 · BGP',
        '[TCP] 127.0.0.1:54819 --> api.openai.com:443 match Process(Codex.exe) using 日本 01 · IIJ',
        '[UDP] 127.0.0.1:54825 --> dns.google:443 match Rule using 新加坡 02 · AWS',
        '[TCP] 127.0.0.1:54831 --> api.anthropic.com:443 match Process(Claude.exe) using 美国 01 · 洛杉矶',
      ];
      const msg = liveMessages[Math.floor(Math.random() * liveMessages.length)];
      const ts = new Date().toISOString();
      setLogs((prev) => [
        ...prev.slice(-119),
        {
          id: `log-live-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          timestamp: ts,
          level: 'info',
          message: msg,
          raw: `time="${ts}" level=info msg="${msg}"`,
        },
      ]);
    }, 2000);
    return () => clearInterval(timer);
  }, [core, connectionMode, listeners, preferences.system_listener_id]);

  // Sync monitorTargets when monitor members change
  useEffect(() => {
    const refs = settings.node_monitor.members.filter((m): m is NodeRef => !('group' in m));
    setMonitorTargets((prev) =>
      refs.map((ref) => {
        const proxy = proxyNameOf(subscriptions, manualNodes, ref) ?? nodeKey(ref);
        const existing = prev.find((t) => t.proxy === proxy);
        if (existing) return existing;
        const d = delays[proxy];
        return {
          proxy,
          node: ref,
          label: nodeLabel(subscriptions, manualNodes, ref),
          used_by: [],
          fails: d?.ms === null ? 1 : 0,
          down: d?.ms === null,
          last_ms: d?.ms ?? null,
          last_failure: d?.ms === null ? 'Timeout' : null,
          probed: !!d,
        };
      }),
    );
  }, [settings.node_monitor.members, subscriptions, manualNodes, delays]);

  const appendLog = useCallback((level: CoreLogItem['level'], message: string) => {
    const ts = new Date().toISOString();
    setLogs((prev) => [
      ...prev.slice(-80),
      {
        id: `log-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        timestamp: ts,
        level,
        message,
        raw: `time="${ts}" level=${level} msg="${message}"`,
      },
    ]);
  }, []);

  const setRoute = useCallback((r: NavRoute, sourceFilter?: string | null) => {
    setRouteRaw((cur) => {
      if (cur !== r && cur !== 'diagnostics') setPrevRoute(cur);
      return r;
    });
    if (sourceFilter !== undefined) setNodeSourceFilter(sourceFilter);
    else if (r !== 'nodes') setNodeSourceFilter(null);
  }, []);

  const setCoreAction = useCallback(
    (action: 'start' | 'stop' | 'restart') => {
      if (action === 'stop') {
        setCore('Stopped');
        setConnectionMode(null);
        appendLog('warning', 'mihomo 内核已由用户停止');
        Toast.info('内核已停止');
        return;
      }
      setCore('Starting');
      appendLog('info', action === 'restart' ? '正在重启 mihomo 内核…' : '正在启动 mihomo 内核…');
      setTimeout(() => {
        setCore('Running');
        appendLog('info', 'mihomo 内核运行正常');
        Toast.success(action === 'restart' ? '内核已重启' : '内核已启动');
      }, 650);
    },
    [appendLog],
  );

  const installComponent = useCallback(() => {
    if (componentBusy) return;
    setComponentBusy(true);
    Toast.info('正在安装/修复进程分流组件…');
    setTimeout(() => {
      setComponent('Running');
      setComponentBusy(false);
      Toast.success('进程分流组件已安装并启动');
      appendLog('info', 'Routa 进程分流服务已就绪');
    }, 700);
  }, [appendLog, componentBusy]);

  const retryComponent = useCallback(() => {
    if (componentBusy) return;
    setComponentBusy(true);
    setTimeout(() => {
      setComponent('Running');
      setComponentBusy(false);
      Toast.success('进程分流服务已恢复运行');
    }, 450);
  }, [componentBusy]);

  const cleanupBlockingRules = useCallback(() => {
    Toast.success('已清理系统残留阻断规则');
  }, []);

  const uninstallComponent = useCallback(() => {
    setComponent('NotInstalled');
    Toast.success('分流组件已卸载');
  }, []);

  const setCaptureMode = useCallback((mode: CaptureMode | null) => {
    if (stateRef.current.core !== 'Running' && mode !== null) {
      Toast.warning({ content: '请先启动 mihomo 内核', duration: 1.8, showClose: false });
      return;
    }
    if (mode === stateRef.current.connectionMode) return;
    if (mode === 'Tun') {
      setCaptureSwitching('Tun');
      setTimeout(() => {
        setCaptureSwitching(null);
        setConnectionMode('Tun');
        setPreferences((p) => ({ ...p, capture_mode: 'Tun' }));
        Toast.success({ content: 'TUN 虚拟网卡已就绪并开启接管', duration: 1.5, showClose: false });
      }, 380);
      return;
    }
    setCaptureSwitching(null);
    setConnectionMode(mode);
    if (mode) {
      setPreferences((p) => ({
        ...p,
        capture_mode: mode,
        system_listener_id: mode === 'System' ? p.listener_id : p.system_listener_id,
      }));
    }
    Toast.success({
      content: mode === 'System' ? '系统代理已开启' : '已关闭系统接管',
      duration: 1.5,
      showClose: false,
    });
  }, []);

  const updatePreferences = useCallback((patch: Partial<UiPreferences>) => {
    setPreferences((prev) => ({ ...prev, ...patch }));
  }, []);

  const updateSettings = useCallback(
    (patch: Partial<SettingsModel>, restartCore = false) => {
      setSettings((prev) => ({ ...prev, ...patch }));
      if (restartCore && stateRef.current.core === 'Running') {
        setCoreAction('restart');
      }
    },
    [setCoreAction],
  );

  const testDelays = useCallback((proxyNames: string[]) => {
    if (stateRef.current.core !== 'Running') {
      Toast.warning('内核未运行，无法测延迟');
      return;
    }
    const unique = Array.from(new Set(proxyNames));
    if (!unique.length) return;
    setPendingDelays((prev) => new Set([...prev, ...unique]));
    unique.forEach((name, idx) => {
      setTimeout(() => {
        const isTimeout = name.includes('德国') || Math.random() < 0.08;
        const base = name.includes('直连')
          ? 8
          : name.includes('香港') || name.includes('台湾')
            ? 35
            : name.includes('日本') || name.includes('新加坡') || name.includes('韩国')
              ? 78
              : 135;
        const ms = isTimeout ? null : Math.round(base + Math.random() * 55);
        setDelays((d) => ({
          ...d,
          [name]: {
            ms,
            error: isTimeout ? 'Timeout' : null,
            tested_at: Math.floor(Date.now() / 1000),
            stale: false,
          },
        }));
        setPendingDelays((prev) => {
          const next = new Set(prev);
          next.delete(name);
          return next;
        });
      }, 220 + idx * 120);
    });
  }, []);

  const runSingleAiDelay = useCallback((id: string) => {
    setPendingAiDelays((prev) => new Set([...prev, id]));
    setTimeout(() => {
      const app = stateRef.current.rawAiApps.find((a) => a.id === id);
      const nodeName = app?.node
        ? nodeLabel(stateRef.current.subscriptions, stateRef.current.manualNodes, app.node)
        : '';
      const base = nodeName.includes('香港') ? 54 : nodeName.includes('日本') ? 82 : 122;
      const ms = Math.round(base + Math.random() * 48);
      setRawAiApps((prev) =>
        prev.map((a) =>
          a.id === id
            ? { ...a, delay: { ms, tested_at: Math.floor(Date.now() / 1000), stale: false } }
            : a,
        ),
      );
      setPendingAiDelays((prev) => {
        const next = new Set(prev);
        next.delete(id);
        return next;
      });
    }, 420);
  }, []);

  const testAiAppDelay = useCallback(
    (id: string) => {
      if (stateRef.current.core !== 'Running') {
        Toast.warning('内核未运行，无法测延迟');
        return;
      }
      runSingleAiDelay(id);
    },
    [runSingleAiDelay],
  );

  const testAllAiAppDelays = useCallback(() => {
    if (stateRef.current.core !== 'Running') {
      Toast.warning('内核未运行，无法进行测速');
      return;
    }
    const targets = stateRef.current.rawAiApps
      .filter((a) => a.installed && !a.hidden && a.node)
      .map((a) => a.id);
    if (!targets.length) {
      Toast.info('暂无已配置节点的应用');
      return;
    }
    targets.forEach((id) => runSingleAiDelay(id));
    Toast.success(`已发起 ${targets.length} 个应用的延迟测试`);
  }, [runSingleAiDelay]);

  const clearConflictsForProcesses = useCallback((processes: string[]) => {
    const procSet = new Set(processes.map((p) => p.toLowerCase()));
    setProcessRules((prev) =>
      prev
        .map((r) => ({
          ...r,
          processes: r.processes.filter((e) => !procSet.has(fileName(e.value).toLowerCase())),
        }))
        .filter((r) => r.processes.length > 0),
    );
  }, []);

  const toggleAiApp = useCallback(
    (id: string, enabled: boolean, node?: NodeRef) => {
      const targetApp = stateRef.current.rawAiApps.find((a) => a.id === id);
      if (!targetApp) return;
      setBusyAiApps((prev) => new Set([...prev, id]));
      setTimeout(() => {
        if (enabled) clearConflictsForProcesses(targetApp.processes);
        const ruleId = targetApp.rule_id ?? `ai-${id}`;
        setRawAiApps((prev) =>
          prev.map((a) =>
            a.id === id
              ? { ...a, enabled, rule_id: ruleId, node: node ?? a.node }
              : a,
          ),
        );
        setRuleStatus((prev) => ({
          ...prev,
          [ruleId]: {
            action: enabled ? 'Proxy' : 'Direct',
            reason: null,
            up_bps: enabled ? 4200 : 0,
            down_bps: enabled ? 28000 : 0,
          },
        }));
        setBusyAiApps((prev) => {
          const next = new Set(prev);
          next.delete(id);
          return next;
        });
        if (enabled && (node || targetApp.node) && stateRef.current.core === 'Running') {
          runSingleAiDelay(id);
        }
        Toast.success(enabled ? `已启用 ${targetApp.name} 代理` : `已关闭 ${targetApp.name} 代理`);
      }, 320);
    },
    [clearConflictsForProcesses, runSingleAiDelay],
  );

  const changeAiAppNode = useCallback(
    (id: string, node: NodeRef) => {
      setBusyAiApps((prev) => new Set([...prev, id]));
      setTimeout(() => {
        setRawAiApps((prev) => prev.map((a) => (a.id === id ? { ...a, node, delay: undefined } : a)));
        setBusyAiApps((prev) => {
          const next = new Set(prev);
          next.delete(id);
          return next;
        });
        if (stateRef.current.core === 'Running') runSingleAiDelay(id);
        Toast.success('已切换节点并应用');
      }, 260);
    },
    [runSingleAiDelay],
  );

  // Supports direct/normal launch or atomic enable-proxy-and-launch for Block-protected apps
  const launchAiApp = useCallback(
    (id: string, options?: { node?: NodeRef; enableProxy?: boolean }) => {
      const targetApp = stateRef.current.rawAiApps.find((a) => a.id === id);
      if (!targetApp) return;
      const enableProxy = Boolean(options?.enableProxy);
      const chosenNode = options?.node ?? targetApp.node;
      setBusyAiApps((prev) => new Set([...prev, id]));
      setTimeout(() => {
        if (enableProxy) {
          clearConflictsForProcesses(targetApp.processes);
          const ruleId = targetApp.rule_id ?? `ai-${id}`;
          setRawAiApps((prev) =>
            prev.map((a) =>
              a.id === id
                ? { ...a, enabled: true, rule_id: ruleId, running: true, node: chosenNode ?? a.node }
                : a,
            ),
          );
          setRuleStatus((prev) => ({
            ...prev,
            [ruleId]: {
              action: 'Proxy',
              reason: null,
              up_bps: 4200,
              down_bps: 28000,
            },
          }));
          if (chosenNode && stateRef.current.core === 'Running') {
            runSingleAiDelay(id);
          }
        } else {
          setRawAiApps((prev) =>
            prev.map((a) =>
              a.id === id ? { ...a, running: true, node: chosenNode ?? a.node } : a,
            ),
          );
        }
        setBusyAiApps((prev) => {
          const next = new Set(prev);
          next.delete(id);
          return next;
        });
        if (targetApp.running) {
          Toast.info(`已将 ${targetApp.name} 窗口置于前台`);
        } else if (enableProxy) {
          Toast.success(`已开启代理并启动 ${targetApp.name}`);
        } else {
          Toast.success(
            targetApp.enabled
              ? `已通过代理启动 ${targetApp.name}`
              : `已直接启动 ${targetApp.name}（代理开关未开启）`,
          );
        }
      }, 360);
    },
    [clearConflictsForProcesses, runSingleAiDelay],
  );

  const saveAppConfig = useCallback(
    (draft: AppConfigDraft, options?: { editingId?: string; fromRuleId?: string }) => {
      const editingId = options?.editingId;
      const fromRuleId = options?.fromRuleId;
      const cleanName = draft.name.trim();
      const cleanPath = draft.launch_path.trim() || null;
      const cleanTestUrl = draft.test_url.trim();
      const cleanProcs = draft.processes.map((p) => p.trim()).filter(Boolean);

      if (editingId) {
        setRawAiApps((prev) =>
          prev.map((a) => {
            if (a.id !== editingId) return a;
            const isBuiltin = a.source !== 'custom';
            return {
              ...a,
              name: cleanName,
              launch_path: cleanPath,
              processes: cleanProcs,
              test_url: cleanTestUrl,
              on_fault: draft.on_fault,
              reset_on_change: draft.reset_on_change,
              interface: draft.interface,
              customized: isBuiltin ? true : a.customized,
            };
          }),
        );
        Toast.success(`已保存「${cleanName}」的配置`);
        return editingId;
      }

      const id = `custom-${Date.now()}`;
      const ruleId = `ai-${id}`;
      const enabled = Boolean(draft.enabled && draft.node);
      const newApp: AiAppItem = {
        id,
        name: cleanName,
        source: 'custom',
        launch_path: cleanPath,
        download_url: '',
        test_url: cleanTestUrl,
        processes: cleanProcs,
        on_fault: draft.on_fault,
        reset_on_change: draft.reset_on_change,
        interface: draft.interface,
        installed: true,
        running: false,
        rule_id: enabled ? ruleId : null,
        enabled,
        node: draft.node ?? null,
        held: [],
      };

      if (fromRuleId) {
        setProcessRules((prev) => prev.filter((r) => r.id !== fromRuleId));
      }
      setRawAiApps((prev) => [...prev, newApp]);
      if (enabled) {
        setRuleStatus((prev) => ({
          ...prev,
          [ruleId]: { action: 'Proxy', reason: null, up_bps: 2400, down_bps: 16200 },
        }));
      }
      if (newApp.node && stateRef.current.core === 'Running') {
        setTimeout(() => runSingleAiDelay(id), 120);
      }
      Toast.success(fromRuleId ? `已将规则转为应用「${cleanName}」` : `已添加应用「${cleanName}」`);
      return id;
    },
    [runSingleAiDelay],
  );

  const deleteOrHideApp = useCallback((id: string) => {
    const target = stateRef.current.rawAiApps.find((a) => a.id === id);
    if (!target) return;
    if (target.source === 'custom') {
      setRawAiApps((prev) => prev.filter((a) => a.id !== id));
      Toast.success(`已删除应用「${target.name}」`);
    } else {
      setRawAiApps((prev) =>
        prev.map((a) => (a.id === id ? { ...a, hidden: true, enabled: false } : a)),
      );
      Toast.info(`已隐藏内置应用「${target.name}」，可从底部恢复`);
    }
  }, []);

  const restoreHiddenApp = useCallback((id: string) => {
    const target = stateRef.current.rawAiApps.find((a) => a.id === id);
    if (!target) return;
    setRawAiApps((prev) => prev.map((a) => (a.id === id ? { ...a, hidden: false } : a)));
    Toast.success(`已恢复显示「${target.name}」`);
  }, []);

  const resetBuiltinApp = useCallback((id: string) => {
    const initial = INITIAL_AI_APPS.find((a) => a.id === id);
    if (!initial) return;
    setRawAiApps((prev) =>
      prev.map((a) =>
        a.id === id
          ? {
              ...a,
              name: initial.name,
              launch_path: initial.launch_path,
              processes: [...initial.processes],
              test_url: initial.test_url,
              on_fault: initial.on_fault,
              reset_on_change: initial.reset_on_change,
              interface: initial.interface,
              customized: false,
            }
          : a,
      ),
    );
    Toast.success(`已将「${initial.name}」恢复默认配置`);
  }, []);

  const saveProcessRule = useCallback((rule: ProcessRule) => {
    setProcessRules((prev) => {
      const exists = prev.some((r) => r.id === rule.id);
      return exists ? prev.map((r) => (r.id === rule.id ? rule : r)) : [...prev, rule];
    });
    setRuleStatus((prev) => ({
      ...prev,
      [rule.id]: {
        action: rule.user_enabled ? 'Proxy' : 'Direct',
        reason: null,
        up_bps: rule.user_enabled ? 2400 : 0,
        down_bps: rule.user_enabled ? 18500 : 0,
      },
    }));
    setPerRuleRate((prev) => ({
      ...prev,
      [rule.id]: { up: rule.user_enabled ? 2400 : 0, down: rule.user_enabled ? 18500 : 0 },
    }));
    Toast.success('分流规则已保存并生效');
  }, []);

  const toggleProcessRule = useCallback((id: string, enabled: boolean) => {
    setProcessRules((prev) => prev.map((r) => (r.id === id ? { ...r, user_enabled: enabled } : r)));
    setRuleStatus((prev) => ({
      ...prev,
      [id]: { action: enabled ? 'Proxy' : 'Direct', reason: null, up_bps: 0, down_bps: 0 },
    }));
    setPerRuleRate((prev) => ({
      ...prev,
      [id]: enabled ? { up: 3600, down: 32400 } : { up: 0, down: 0 },
    }));
  }, []);

  const changeProcessRuleNode = useCallback((id: string, node: NodeRef) => {
    setProcessRules((prev) => prev.map((r) => (r.id === id ? { ...r, node } : r)));
    Toast.success('规则出口节点已更新');
  }, []);

  const deleteProcessRule = useCallback((id: string) => {
    setProcessRules((prev) => prev.filter((r) => r.id !== id));
    Toast.success('已删除分流规则');
  }, []);

  const removeLearnedPath = useCallback((ruleId: string, path: string) => {
    setProcessRules((prev) =>
      prev.map((r) => (r.id === ruleId ? { ...r, learned: r.learned.filter((p) => p !== path) } : r)),
    );
    Toast.success('已移除记录路径');
  }, []);

  const saveProxy = useCallback((l: Listener, e: Exit) => {
    const nextListener: Listener = { ...l, exit: e.id };
    setExits((prev) => (prev.some((x) => x.id === e.id) ? prev.map((x) => (x.id === e.id ? e : x)) : [...prev, e]));
    setListeners((prev) =>
      prev.some((x) => x.id === nextListener.id)
        ? prev.map((x) => (x.id === nextListener.id ? nextListener : x))
        : [...prev, nextListener],
    );
    setDelays((d) => ({ ...d, [e.name]: { ms: 48, tested_at: Math.floor(Date.now() / 1000) } }));
    Toast.success(`代理「${nextListener.name}」已保存`);
  }, []);

  const toggleListenerEnabled = useCallback((id: string, enabled: boolean) => {
    setListeners((prev) => prev.map((l) => (l.id === id ? { ...l, user_enabled: enabled } : l)));
  }, []);

  const setSystemListener = useCallback((id: string | null) => {
    if (id === null) {
      setConnectionMode(null);
      Toast.info('已关闭系统代理');
      return;
    }
    if (stateRef.current.core !== 'Running') {
      Toast.warning('内核未运行，无法开启系统代理');
      return;
    }
    setConnectionMode('System');
    setPreferences((p) => ({ ...p, system_listener_id: id }));
    const name = stateRef.current.listeners.find((l) => l.id === id)?.name ?? '';
    Toast.success(`已将「${name}」设为系统代理`);
  }, []);

  const selectGroupMember = useCallback((exitId: string, node: NodeRef) => {
    const snap = stateRef.current;
    setExits((prev) =>
      prev.map((e) => {
        if (e.id !== exitId || typeof e.kind !== 'object' || !('Group' in e.kind)) return e;
        const memExists = e.kind.Group.members.some((m) => memberKey(m) === nodeKey(node));
        return {
          ...e,
          kind: {
            Group: {
              ...e.kind.Group,
              members: memExists ? e.kind.Group.members : [...e.kind.Group.members, node],
              selected: node,
            },
          },
        };
      }),
    );
    const targetExit = snap.exits.find((e) => e.id === exitId);
    const pName = proxyNameOf(snap.subscriptions, snap.manualNodes, node);
    if (targetExit && pName) {
      setDelays((d) => (d[pName] ? { ...d, [targetExit.name]: d[pName] } : d));
    }
    Toast.success(`已切换节点为「${nodeLabel(snap.subscriptions, snap.manualNodes, node)}」`);
  }, []);

  const changeFixedExitNode = useCallback((exitId: string, node: NodeRef) => {
    const snap = stateRef.current;
    setExits((prev) => prev.map((e) => (e.id === exitId ? { ...e, kind: { Node: { node } } } : e)));
    const targetExit = snap.exits.find((e) => e.id === exitId);
    const pName = proxyNameOf(snap.subscriptions, snap.manualNodes, node);
    if (targetExit && pName) {
      setDelays((d) => (d[pName] ? { ...d, [targetExit.name]: d[pName] } : d));
    }
    Toast.success(`已切换节点为「${nodeLabel(snap.subscriptions, snap.manualNodes, node)}」`);
  }, []);

  const setSystemProxyPort = useCallback((port: number) => {
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      Toast.warning('端口需在 1–65535 之间');
      return false;
    }
    const conflict = stateRef.current.listeners.find((l) => !l.managed && l.port === port);
    if (conflict) {
      Toast.warning(`端口 ${port} 已被代理「${conflict.name}」占用`);
      return false;
    }
    setListeners((prev) => prev.map((l) => (l.managed ? { ...l, port } : l)));
    Toast.success(`系统代理端口已改为 ${port}`);
    return true;
  }, []);

  const resolvePortConflict = useCallback((listenerId: string) => {
    const used = new Set(stateRef.current.listeners.map((l) => l.port));
    let nextPort = 7890;
    while (used.has(nextPort)) nextPort++;
    setListeners((prev) =>
      prev.map((l) => (l.id === listenerId ? { ...l, port: nextPort, failed_port: false } : l)),
    );
    setLastApplyWarning(null);
    Toast.success(`已自动切换为可用端口 ${nextPort}`);
  }, []);

  // Cleans up subscription fallback_listener & preferences default references (P2-5)
  const deleteListener = useCallback((id: string) => {
    const target = stateRef.current.listeners.find((l) => l.id === id);
    const remaining = stateRef.current.listeners.filter((l) => l.id !== id);
    setListeners(remaining);
    if (target?.exit) setExits((prev) => prev.filter((e) => e.id !== target.exit));
    setSubscriptions((prev) =>
      prev.map((s) =>
        s.fallback_listener === id || (target?.exit && s.fallback_exit === target.exit)
          ? { ...s, fallback_listener: null, fallback_exit: null }
          : s,
      ),
    );
    setPreferences((p) => ({
      ...p,
      listener_id: p.listener_id === id ? (remaining.find((l) => l.listener_type !== 'Http' && !l.auth)?.id ?? null) : p.listener_id,
      system_listener_id: p.system_listener_id === id ? null : p.system_listener_id,
    }));
    if (stateRef.current.preferences.system_listener_id === id && stateRef.current.connectionMode === 'System') {
      setConnectionMode(null);
    }
    Toast.success(`已删除代理「${target?.name ?? ''}」`);
  }, []);

  const saveSubscription = useCallback((sub: Subscription) => {
    setSubscriptions((prev) =>
      prev.some((s) => s.id === sub.id) ? prev.map((s) => (s.id === sub.id ? sub : s)) : [...prev, sub],
    );
  }, []);

  const refreshSubscription = useCallback(async (id: string) => {
    await new Promise((r) => setTimeout(r, 500));
    const target = stateRef.current.subscriptions.find((s) => s.id === id);
    if (!target) return { added: [], removed: [] };
    const updatedSub: Subscription = {
      ...target,
      last_updated: Math.floor(Date.now() / 1000),
      last_result: { Ok: { node_count: target.nodes.length } },
    };
    setSubscriptions((prev) => prev.map((s) => (s.id === id ? updatedSub : s)));
    return { added: [], removed: [] };
  }, []);

  // Full reference migration & undo snapshot including aiApps & node_monitor (P0-3)
  const deleteSubscription = useCallback((id: string, replacement: NodeRef | null) => {
    const snap = stateRef.current;
    const sub = snap.subscriptions.find((s) => s.id === id);
    if (!sub) return;
    deletedSubBackup.current = {
      sub,
      listeners: snap.listeners,
      exits: snap.exits,
      rules: snap.processRules,
      aiApps: snap.rawAiApps,
      groups: snap.nodeGroups,
      monitorMembers: snap.settings.node_monitor.members,
    };
    setCanRestoreSub(true);
    const isSubNode = (n: NodeRef) => 'subscription_id' in n && n.subscription_id === id;
    const isSubMem = (m: SettingsModel['node_monitor']['members'][number]) =>
      'group' in m ? 'Subscription' in m.group && m.group.Subscription === id : isSubNode(m);

    if (replacement) {
      setExits((prev) =>
        prev.map((e) => {
          if (typeof e.kind !== 'object') return e;
          if ('Node' in e.kind && isSubNode(e.kind.Node.node)) {
            return { ...e, kind: { Node: { node: replacement } } };
          }
          if ('Group' in e.kind) {
            const filtered = e.kind.Group.members.filter((m) => !isSubMem(m));
            const sel = e.kind.Group.selected && isSubNode(e.kind.Group.selected) ? replacement : e.kind.Group.selected;
            return {
              ...e,
              kind: {
                Group: { ...e.kind.Group, members: filtered.length ? filtered : [replacement], selected: sel },
              },
            };
          }
          return e;
        }),
      );
      setProcessRules((prev) =>
        prev.map((r) => (r.node && isSubNode(r.node) ? { ...r, node: replacement } : r)),
      );
      setRawAiApps((prev) =>
        prev.map((a) => (a.node && isSubNode(a.node) ? { ...a, node: replacement, delay: undefined } : a)),
      );
    }

    setNodeGroups((prev) =>
      prev.map((g) => ({ ...g, members: g.members.filter((m) => !isSubNode(m)) })),
    );
    setSettings((prev) => ({
      ...prev,
      node_monitor: {
        ...prev.node_monitor,
        members: prev.node_monitor.members
          .map((m) => (isSubMem(m) ? replacement : m))
          .filter((m): m is NonNullable<typeof m> => m !== null)
          .filter((m, idx, arr) => arr.findIndex((x) => memberKey(x) === memberKey(m)) === idx),
      },
    }));
    setSubscriptions((prev) => prev.filter((s) => s.id !== id));
  }, []);

  const restoreLastDeletedSub = useCallback(() => {
    const b = deletedSubBackup.current;
    if (!b) return;
    setSubscriptions((prev) => (prev.some((s) => s.id === b.sub.id) ? prev : [...prev, b.sub]));
    setExits(b.exits);
    setListeners(b.listeners);
    setProcessRules(b.rules);
    setRawAiApps(b.aiApps);
    setNodeGroups(b.groups);
    setSettings((prev) => ({
      ...prev,
      node_monitor: { ...prev.node_monitor, members: b.monitorMembers },
    }));
    deletedSubBackup.current = null;
    setCanRestoreSub(false);
    Toast.success('订阅及所有原有引用已完整恢复');
  }, []);

  const saveManualNode = useCallback((n: ManualNode, options?: { silent?: boolean }) => {
    setManualNodes((prev) => (prev.some((x) => x.id === n.id) ? prev.map((x) => (x.id === n.id ? n : x)) : [...prev, n]));
    setNodeGroups((prev) =>
      prev.map((g) => {
        const shouldContain = n.groups.includes(g.id);
        const hasRef = g.members.some((m) => 'manual_id' in m && m.manual_id === n.id);
        if (shouldContain && !hasRef) {
          return { ...g, members: [...g.members, { manual_id: n.id }] };
        }
        if (!shouldContain && hasRef) {
          return { ...g, members: g.members.filter((m) => !('manual_id' in m && m.manual_id === n.id)) };
        }
        return g;
      }),
    );
    if (!options?.silent) {
      Toast.success(`节点「${n.name}」已保存`);
    }
  }, []);

  const saveManualNodesBatch = useCallback((nodes: ManualNode[]) => {
    setManualNodes((prev) => [...prev, ...nodes]);
    Toast.success(`已导入 ${nodes.length} 个节点`);
  }, []);

  const deleteManualNode = useCallback((id: string, replacement?: NodeRef | null) => {
    const isTargetNode = (r: NodeRef) => 'manual_id' in r && r.manual_id === id;
    const isTargetMem = (m: SettingsModel['node_monitor']['members'][number]) =>
      !('group' in m) && isTargetNode(m);

    if (replacement) {
      setExits((prev) =>
        prev.map((e) => {
          if (typeof e.kind !== 'object') return e;
          if ('Node' in e.kind && isTargetNode(e.kind.Node.node)) {
            return { ...e, kind: { Node: { node: replacement } } };
          }
          if ('Group' in e.kind) {
            const nextMembers = e.kind.Group.members
              .map((m) => (isTargetMem(m) ? replacement : m))
              .filter((m, idx, arr) => arr.findIndex((x) => memberKey(x) === memberKey(m)) === idx);
            const nextSel =
              e.kind.Group.selected && isTargetNode(e.kind.Group.selected)
                ? replacement
                : e.kind.Group.selected;
            return {
              ...e,
              kind: {
                Group: {
                  ...e.kind.Group,
                  members: nextMembers.length ? nextMembers : [replacement],
                  selected: nextSel,
                },
              },
            };
          }
          return e;
        }),
      );
      setProcessRules((prev) =>
        prev.map((r) => (r.node && isTargetNode(r.node) ? { ...r, node: replacement } : r)),
      );
      setRawAiApps((prev) =>
        prev.map((a) => (a.node && isTargetNode(a.node) ? { ...a, node: replacement, delay: undefined } : a)),
      );
      setNodeGroups((prev) =>
        prev.map((g) => ({
          ...g,
          members: g.members
            .map((m) => (isTargetNode(m) ? replacement : m))
            .filter((m, idx, arr) => arr.findIndex((x) => nodeKey(x) === nodeKey(m)) === idx),
        })),
      );
      if ('manual_id' in replacement) {
        const repId = replacement.manual_id;
        const oldGroups = stateRef.current.manualNodes.find((x) => x.id === id)?.groups ?? [];
        if (oldGroups.length > 0) {
          setManualNodes((prev) =>
            prev.map((x) =>
              x.id === repId
                ? { ...x, groups: Array.from(new Set([...x.groups, ...oldGroups])) }
                : x,
            ),
          );
        }
      }
      setSettings((prev) => ({
        ...prev,
        node_monitor: {
          ...prev.node_monitor,
          members: prev.node_monitor.members
            .map((m) => (isTargetMem(m) ? replacement : m))
            .filter((m, idx, arr) => arr.findIndex((x) => memberKey(x) === memberKey(m)) === idx),
        },
      }));
    } else {
      setNodeGroups((prev) =>
        prev.map((g) => ({ ...g, members: g.members.filter((m) => !isTargetNode(m)) })),
      );
      setSettings((prev) => ({
        ...prev,
        node_monitor: {
          ...prev.node_monitor,
          members: prev.node_monitor.members.filter((m) => !isTargetMem(m)),
        },
      }));
    }

    setManualNodes((prev) => prev.filter((n) => n.id !== id));
    Toast.success(replacement ? '已替换引用并删除手动节点' : '已删除手动节点');
  }, []);

  const saveNodeGroup = useCallback((g: NodeGroup) => {
    setNodeGroups((prev) => (prev.some((x) => x.id === g.id) ? prev.map((x) => (x.id === g.id ? g : x)) : [...prev, g]));
    const selectedManualIds = new Set(
      g.members.filter((m): m is { manual_id: string } => 'manual_id' in m).map((m) => m.manual_id),
    );
    setManualNodes((prev) =>
      prev.map((mn) => {
        const shouldHave = selectedManualIds.has(mn.id);
        const currentlyHas = mn.groups.includes(g.id);
        if (shouldHave && !currentlyHas) {
          return { ...mn, groups: [...mn.groups, g.id] };
        }
        if (!shouldHave && currentlyHas) {
          return { ...mn, groups: mn.groups.filter((gid) => gid !== g.id) };
        }
        return mn;
      }),
    );
    Toast.success(`节点组「${g.name}」已保存`);
  }, []);

  const deleteNodeGroup = useCallback((id: string) => {
    setNodeGroups((prev) => prev.filter((g) => g.id !== id));
    setManualNodes((prev) => prev.map((n) => ({ ...n, groups: n.groups.filter((gid) => gid !== id) })));
    setSettings((prev) => ({
      ...prev,
      node_monitor: {
        ...prev.node_monitor,
        members: prev.node_monitor.members.filter(
          (m) => !('group' in m && 'Custom' in m.group && m.group.Custom === id),
        ),
      },
    }));
    Toast.success('已删除节点组');
  }, []);

  const closeConnection = useCallback((id: string) => {
    setConnections((prev) => prev.filter((c) => c.id !== id));
    Toast.info('连接已断开');
  }, []);

  const closeAllConnections = useCallback(() => {
    setConnections([]);
    Toast.success('已关闭全部活动连接');
  }, []);

  const refreshLogs = useCallback(() => {
    appendLog('info', '手动刷新内核日志完成，当前连接状态正常');
  }, [appendLog]);

  const resetTraffic = useCallback(() => {
    setTotalTraffic({ up: 0, down: 0 });
    setPerListenerBytes((b) => {
      const next: typeof b = {};
      for (const k of Object.keys(b)) next[k] = { up: 0, down: 0 };
      return next;
    });
    Toast.success('累计流量已清零');
  }, []);

  const probeMonitorNow = useCallback(() => {
    setProbingMonitor(true);
    setTimeout(() => {
      setMonitorTargets((prev) =>
        prev.map((t) => ({
          ...t,
          probed: true,
          last_ms: t.down ? null : Math.round((t.last_ms ?? 60) * (0.85 + Math.random() * 0.3)),
        })),
      );
      setProbingMonitor(false);
      Toast.success('已完成一轮节点监测探测');
    }, 650);
  }, []);

  const checkForUpdate = useCallback(() => {
    setUpdateState({ kind: 'Checking' });
    setTimeout(() => {
      setUpdateState({ kind: 'Downloading', version: '0.9.0', progress: 48 });
      setTimeout(() => {
        setUpdateState(INITIAL_UPDATE_READY);
      }, 650);
    }, 550);
  }, []);

  const installUpdate = useCallback(() => {
    const cur = stateRef.current.updateState;
    const nextVer = cur.kind === 'Ready' ? cur.version : '0.9.0';
    setUpdateState({ kind: 'Installing', version: nextVer });
    setTimeout(() => {
      setAppVersion(nextVer);
      setUpdateState({ kind: 'Idle' });
      Toast.success(`已升级至 Routa v${nextVer}`);
    }, 900);
  }, []);

  const setUpdateReadyDemo = useCallback(() => {
    setAppVersion('0.8.6');
    setUpdateState(INITIAL_UPDATE_READY);
    Toast.info('已触发「新版本提醒」，请查看顶部标题栏右侧');
  }, []);

  const resetAllDemo = useCallback(() => {
    setCore('Running');
    setLastApplyWarning(null);
    setRateHistory(buildInitialHistory());
    setComponent('Running');
    setComponentBusy(false);
    setIsAdmin(true);
    setConnectionMode('System');
    setPreferences(INITIAL_PREFERENCES);
    setSettings(INITIAL_SETTINGS);
    setSubscriptions(INITIAL_SUBSCRIPTIONS);
    setManualNodes(INITIAL_MANUAL_NODES);
    setNodeGroups(INITIAL_NODE_GROUPS);
    setListeners(INITIAL_LISTENERS);
    setExits(INITIAL_EXITS);
    setDelays(INITIAL_DELAYS);
    setRawAiApps(INITIAL_AI_APPS);
    setProcessRules(INITIAL_PROCESS_RULES);
    setRuleStatus(INITIAL_RULE_STATUS);
    setPerRuleRate({
      'rule-dev': { up: 18400, down: 245000 },
      'rule-research': { up: 4200, down: 38900 },
      'rule-media': { up: 0, down: 0 },
    });
    setFlows(INITIAL_FLOWS);
    setConnections(INITIAL_CONNECTIONS);
    setLogs(INITIAL_LOGS);
    setMonitorTargets(INITIAL_MONITOR_TARGETS);
    setAppVersion('0.8.6');
    setWindowMaximized(true);
    setUpdateState(INITIAL_UPDATE_READY);
    setPrevRoute('overview');
    setRouteRaw('overview');
    Toast.success('已重置全部演示数据');
  }, []);

  const configValue = useMemo<ConfigState>(
    () => ({
      route,
      prevRoute,
      nodeSourceFilter,
      settingsTab,
      core,
      lastApplyWarning,
      component,
      componentBusy,
      isAdmin,
      connectionMode,
      captureSwitching,
      preferences,
      settings,
      subscriptions,
      canRestoreSub,
      manualNodes,
      nodeGroups,
      listeners,
      exits,
      delays,
      pendingDelays,
      aiApps,
      pendingAiDelays,
      busyAiApps,
      processRules,
      ruleStatus,
      flows,
      monitorTargets,
      probingMonitor,
      appVersion,
      windowMaximized,
      updateState,
      interfaces: INITIAL_INTERFACES,
      runningProcesses: INITIAL_RUNNING_PROCESSES,
      tailnetPeers: INITIAL_TAILNET_PEERS,
    }),
    [
      route,
      prevRoute,
      nodeSourceFilter,
      settingsTab,
      core,
      lastApplyWarning,
      component,
      componentBusy,
      isAdmin,
      connectionMode,
      captureSwitching,
      preferences,
      settings,
      subscriptions,
      canRestoreSub,
      manualNodes,
      nodeGroups,
      listeners,
      exits,
      delays,
      pendingDelays,
      aiApps,
      pendingAiDelays,
      busyAiApps,
      processRules,
      ruleStatus,
      flows,
      monitorTargets,
      probingMonitor,
      appVersion,
      windowMaximized,
      updateState,
    ],
  );

  const telemetryValue = useMemo<TelemetryState>(
    () => ({
      connections,
      logs,
      totalTraffic,
      totalRate,
      rateHistory,
      perListenerRate,
      perListenerBytes,
      perRuleRate,
    }),
    [connections, logs, totalTraffic, totalRate, rateHistory, perListenerRate, perListenerBytes, perRuleRate],
  );

  const actionsValue = useMemo<ActionsState>(
    () => ({
      setRoute,
      setNodeSourceFilter,
      setSettingsTab,
      setCoreAction,
      setComponent,
      installComponent,
      retryComponent,
      cleanupBlockingRules,
      uninstallComponent,
      setIsAdmin,
      setCaptureMode,
      updatePreferences,
      updateSettings,
      saveSubscription,
      refreshSubscription,
      deleteSubscription,
      restoreLastDeletedSub,
      saveManualNode,
      saveManualNodesBatch,
      deleteManualNode,
      saveNodeGroup,
      deleteNodeGroup,
      saveProxy,
      toggleListenerEnabled,
      setSystemListener,
      selectGroupMember,
      changeFixedExitNode,
      deleteListener,
      resolvePortConflict,
      setSystemProxyPort,
      testDelays,
      toggleAiApp,
      changeAiAppNode,
      launchAiApp,
      testAiAppDelay,
      testAllAiAppDelays,
      saveAppConfig,
      deleteOrHideApp,
      restoreHiddenApp,
      resetBuiltinApp,
      saveProcessRule,
      toggleProcessRule,
      changeProcessRuleNode,
      deleteProcessRule,
      removeLearnedPath,
      closeConnection,
      closeAllConnections,
      refreshLogs,
      resetTraffic,
      probeMonitorNow,
      setWindowMaximized,
      checkForUpdate,
      installUpdate,
      setUpdateReadyDemo,
      resetAllDemo,
    }),
    [
      setRoute,
      setCoreAction,
      installComponent,
      retryComponent,
      cleanupBlockingRules,
      uninstallComponent,
      setCaptureMode,
      updatePreferences,
      updateSettings,
      saveSubscription,
      refreshSubscription,
      deleteSubscription,
      restoreLastDeletedSub,
      saveManualNode,
      saveManualNodesBatch,
      deleteManualNode,
      saveNodeGroup,
      deleteNodeGroup,
      saveProxy,
      toggleListenerEnabled,
      setSystemListener,
      selectGroupMember,
      changeFixedExitNode,
      deleteListener,
      resolvePortConflict,
      setSystemProxyPort,
      testDelays,
      toggleAiApp,
      changeAiAppNode,
      launchAiApp,
      testAiAppDelay,
      testAllAiAppDelays,
      saveAppConfig,
      deleteOrHideApp,
      restoreHiddenApp,
      resetBuiltinApp,
      saveProcessRule,
      toggleProcessRule,
      changeProcessRuleNode,
      deleteProcessRule,
      removeLearnedPath,
      closeConnection,
      closeAllConnections,
      refreshLogs,
      resetTraffic,
      probeMonitorNow,
      checkForUpdate,
      installUpdate,
      setUpdateReadyDemo,
      resetAllDemo,
    ],
  );

  return (
    <ActionsContext.Provider value={actionsValue}>
      <ConfigContext.Provider value={configValue}>
        <TelemetryContext.Provider value={telemetryValue}>{children}</TelemetryContext.Provider>
      </ConfigContext.Provider>
    </ActionsContext.Provider>
  );
}

export function useConfig(): ConfigState {
  const ctx = useContext(ConfigContext);
  if (!ctx) throw new Error('useConfig must be used within RoutaProvider');
  return ctx;
}

export function useTelemetry(): TelemetryState {
  const ctx = useContext(TelemetryContext);
  if (!ctx) throw new Error('useTelemetry must be used within RoutaProvider');
  return ctx;
}

export function useActions(): ActionsState {
  const ctx = useContext(ActionsContext);
  if (!ctx) throw new Error('useActions must be used within RoutaProvider');
  return ctx;
}

/** Convenience hook for components that need both config and actions (does NOT subscribe to 2s telemetry!). */
export function useRouta() {
  const config = useConfig();
  const actions = useActions();
  return { ...config, ...actions };
}

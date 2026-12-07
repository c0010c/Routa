import { useEffect, useMemo, useState } from "react";
import {
  Badge,
  Button,
  Card,
  Input,
  Popover,
  Progress,
  Spin,
  Switch,
  Tag,
  Toast,
  Tooltip,
  Typography,
} from "@douyinfe/semi-ui-19";
import { IconChevronRight, IconRefresh } from "@douyinfe/semi-icons";
import { useNavigate } from "react-router-dom";
import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  commands,
  type AppConflict,
  type AppView,
  type CaptureMode,
  type DelayResult,
  type NodeRef,
  type ProxyMode,
} from "../bindings";
import {
  errorMessage,
  useCoreControl,
  useModel,
  useRefreshSubscription,
  useResetTraffic,
  useSaveExit,
  useSaveListener,
  useSelectGroupMember,
  useStatus,
  useTestDelays,
  useTraffic,
  useTrafficHistory,
} from "../api/client";
import { desktopApi, useDesktopMutation, useDesktopState } from "../api/desktop";
import { useApps, useDisableApp, useEnableApp } from "../api/apps";
import {
  useProcRouteInstall,
  useProcRouteRetry,
  useProcRouteStatus,
} from "../api/procroute";
import { delayText, delayTone, formatBytes, formatRate } from "../lib/format";
import { summarizeMonitorTargets } from "../lib/monitor";
import { NODE_MISSING_BADGE, NODE_MISSING_HINT, nodeLabel, nodeMissing, proxyNameOf } from "../lib/refs";
import {
  collectOverviewProblems,
  getHeroStateMeta,
  proposePort,
  resolveDefaultListenerId,
  resolveOverviewSummary,
  TYPE_LABEL,
} from "../lib/overviewModel";
import { AppIcon } from "../components/AppIcons";
import { DualSparklineChart } from "../components/OverviewCharts";
import {
  AppRoutingIndicator,
  CaptureModeSegment,
  ProxyModeSegment,
  ProblemsCapsule,
} from "../components/OverviewShared";
import { DelayBadge } from "../components/DelayBadge";
import { NodePickerModal } from "../components/NodePickerModal";
import { getWindowBodyContainer, InfoButton, InlineAlert, PageFrame } from "../components/Primitives";
import { useApplyResult } from "../components/ApplyResultSnackbar";
import { deriveStatus, UnifiedActionModal } from "./apps/shared";

interface PendingAppModalState {
  app: AppView;
  mode: "transfer" | "enable" | "disconnect-only";
  conflicts: AppConflict[];
  showDisconnect: boolean;
  run: () => Promise<void>;
}

export function OverviewPage() {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { showError } = useApplyResult();

  const { data: model } = useModel();
  const { data: status } = useStatus();
  const { data: desktop } = useDesktopState();
  const { data: apps = [] } = useApps();
  const { data: procroute } = useProcRouteStatus();
  const traffic = useTraffic();
  const history = useTrafficHistory();
  const coreCtrl = useCoreControl();
  const saveListener = useSaveListener();
  const saveExit = useSaveExit();
  const selectGroupMember = useSelectGroupMember();
  const testDelays = useTestDelays();
  const refreshSub = useRefreshSubscription();
  const resetTraffic = useResetTraffic();
  // This page shows failures itself (catch → showError); "local" stops the global toast from doubling it.
  const enableApp = useEnableApp({ errorFeedback: "local" });
  const disableApp = useDisableApp({ errorFeedback: "local" });
  const procRouteInstall = useProcRouteInstall();
  const procRouteRetry = useProcRouteRetry();
  const desktopMut = useDesktopMutation((fn: () => Promise<unknown>) => fn());

  const [pickingNode, setPickingNode] = useState(false);
  const [quickSubUrl, setQuickSubUrl] = useState("");
  const [switchingMode, setSwitchingMode] = useState<CaptureMode | null>(null);
  const [switchingProxyMode, setSwitchingProxyMode] = useState<ProxyMode | null>(null);
  const [probingMonitor, setProbingMonitor] = useState(false);
  const [confirmClearOpen, setConfirmClearOpen] = useState(false);
  const [busyAppIds, setBusyAppIds] = useState<Set<string>>(() => new Set());
  const [pendingAppModal, setPendingAppModal] = useState<PendingAppModalState | null>(null);
  const [compactHeight, setCompactHeight] = useState(
    () => typeof window !== "undefined" && window.innerHeight < 700,
  );
  const [narrowLayout, setNarrowLayout] = useState(
    () => typeof window !== "undefined" && window.innerWidth < 860,
  );

  useEffect(() => {
    const onResize = () => {
      setCompactHeight(window.innerHeight < 700);
      setNarrowLayout(window.innerWidth < 860);
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  const coreRunning = status?.core === "Running";
  const coreStarting = status?.core === "Starting";
  const coreCrashed = typeof status?.core === "object" && status.core !== null;

  const connectionsQuery = useQuery({
    queryKey: ["connections", "count"],
    queryFn: desktopApi.connections,
    enabled: coreRunning,
    retry: false,
    refetchInterval: coreRunning ? 5000 : false,
  });

  const listeners = useMemo(() => (model?.listeners ?? []).filter((l) => !l.managed), [model]);
  const failedIds = useMemo(
    () => new Set((status?.failed_listeners ?? []).map((f) => f.id)),
    [status],
  );
  const effectiveIds = useMemo(
    () => new Set(status?.effective_listeners ?? []),
    [status],
  );

  const defaultListenerId = resolveDefaultListenerId(desktop);

  const defaultExitId = desktop?.preferences.exit_id;
  const summary = useMemo(
    () =>
      resolveOverviewSummary({
        model,
        status,
        defaultListenerId,
        defaultExitId,
      }),
    [model, status, defaultListenerId, defaultExitId],
  );

  const connectionMode = desktop?.connection ?? null;
  const requestedMode = desktop?.requested ?? null;
  const hero = getHeroStateMeta(status?.core, connectionMode);
  const delayPending = testDelays.waiting(summary.proxyKey, summary.delayResult);

  const problems = useMemo(
    () =>
      collectOverviewProblems({
        model,
        status,
        component: procroute?.component,
      }),
    [model, status, procroute?.component],
  );

  const installedApps = useMemo(
    () => apps.filter((a) => a.installed && !a.hidden),
    [apps],
  );
  const appDelayQueries = useQueries({
    queries: installedApps.map((app) => {
      const proxyKey = model && app.node ? proxyNameOf(model, app.node) : null;
      return {
        queryKey: ["appDelay", app.id, proxyKey],
        queryFn: async (): Promise<DelayResult> => {
          const r = await commands.testAppDelay(app.id, proxyKey!);
          if (r.status === "error") throw new Error(r.error);
          return r.data;
        },
        enabled: false,
        staleTime: Infinity,
      };
    }),
  });
  const probeAppDelay = (appId: string, node: NodeRef) => {
    const proxy = model ? proxyNameOf(model, node) : null;
    if (!proxy) return;
    void commands.testAppDelay(appId, proxy).then((r) => {
      if (r.status === "ok") {
        qc.setQueryData(["appDelay", appId, proxy], r.data);
      }
    });
  };
  const appEntries = useMemo(
    () =>
      installedApps.map((app) => ({
        app,
        status: deriveStatus(
          app,
          procroute?.actions,
          status?.core,
          procroute?.component,
        ),
      })),
    [
      installedApps,
      procroute?.actions,
      status?.core,
      procroute?.component,
    ],
  );
  const effectiveAppCount = appEntries.filter(({ status: s }) => s.tone === "ok").length;
  const issueAppCount = appEntries.filter(
    ({ app, status: s }) => app.enabled && (s.tone === "warn" || s.tone === "error"),
  ).length;

  const setAppBusy = (id: string, on: boolean) => {
    setBusyAppIds((prev) => {
      const next = new Set(prev);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  };

  const firstFallbackNode = (): NodeRef | null => {
    if (summary.selectedRef) return summary.selectedRef;
    for (const s of model?.subscriptions ?? []) {
      if (s.nodes.length > 0) return { subscription_id: s.id, name: s.nodes[0].name };
    }
    if (model && model.manual_nodes.length > 0) {
      return { manual_id: model.manual_nodes[0].id };
    }
    return null;
  };

  const handleToggleApp = async (app: AppView, checked: boolean) => {
    const skipPrompt = Boolean(desktop?.preferences.skip_app_reset_prompt);
    const showDisconnect = app.running && app.reset_on_change && !skipPrompt;

    if (checked) {
      const node = app.node ?? (app.target === "Direct" ? null : firstFallbackNode());
      const target = app.target ?? (node ? { Node: node } : null);
      if (!target) {
        navigate("/apps");
        return;
      }
      setAppBusy(app.id, true);
      try {
        const res = await commands.appConflicts(app.id);
        if (res.status === "error") throw new Error(res.error);
        const conflicts = res.data;
        const doEnable = async () => {
          setAppBusy(app.id, true);
          try {
            await enableApp.mutateAsync(app.id, target);
            await qc.invalidateQueries({ queryKey: ["apps"] });
            if (target !== "Direct") probeAppDelay(app.id, target.Node);
            Toast.success({ content: `已启用 ${app.name} 分流`, duration: 1.6, showClose: false });
          } finally {
            setAppBusy(app.id, false);
          }
        };
        if (conflicts.length > 0 || showDisconnect) {
          setPendingAppModal({
            app,
            mode: conflicts.length > 0 ? "enable" : "disconnect-only",
            conflicts,
            showDisconnect,
            run: doEnable,
          });
          return;
        }
        await doEnable();
      } catch (e) {
        showError(errorMessage(e));
      } finally {
        setAppBusy(app.id, false);
      }
    } else {
      const doDisable = async () => {
        setAppBusy(app.id, true);
        try {
          await disableApp.mutateAsync(app.id);
          await qc.invalidateQueries({ queryKey: ["apps"] });
          Toast.info({ content: `已关闭 ${app.name} 代理`, duration: 1.6, showClose: false });
        } finally {
          setAppBusy(app.id, false);
        }
      };
      if (showDisconnect) {
        setPendingAppModal({
          app,
          mode: "disconnect-only",
          conflicts: [],
          showDisconnect: true,
          run: doDisable,
        });
        return;
      }
      await doDisable().catch((e) => showError(errorMessage(e)));
    }
  };

  const quotaSubs = useMemo(
    () =>
      (model?.subscriptions ?? [])
        .filter((s) => s.info?.usage && s.info.usage.total && s.info.usage.total > 0)
        .slice(0, 2),
    [model],
  );

  const monTargets = status?.monitor.targets ?? [];
  const { ok: monOk, pending: monPending, down: monDown } = summarizeMonitorTargets(monTargets);

  const totalRate = traffic?.total_rate ?? { up: 0, down: 0 };
  const totalTraffic = traffic?.totals.total ?? { up: 0, down: 0 };
  const perListenerRate = traffic?.per_listener_rate ?? {};

  const corePendingAction: "start" | "stop" | "restart" | null = coreCtrl.start.isPending
    ? "start"
    : coreCtrl.stop.isPending
      ? "stop"
      : coreCtrl.restart.isPending
        ? "restart"
        : null;
  const coreBusy = corePendingAction !== null;

  const hasAnyNode =
    (model?.manual_nodes.length ?? 0) > 0 ||
    (model?.subscriptions ?? []).some((s) => s.nodes.length > 0);
  const showEmptyNodeOnboarding =
    Boolean(model) && !hasAnyNode && summary.proxyMode !== "Direct";

  const handleQuickImportSub = () => {
    const trimmed = quickSubUrl.trim();
    const qs = trimmed ? `?add=1&url=${encodeURIComponent(trimmed)}` : "?add=1";
    navigate(`/subscriptions${qs}`);
  };

  const handleSelectCapture = async (target: CaptureMode | null) => {
    setSwitchingMode(target);
    try {
      await desktopMut.mutateAsync(() => desktopApi.connect(target));
    } catch (e) {
      showError(errorMessage(e));
    } finally {
      setSwitchingMode(null);
    }
  };

  const handleSelectProxyMode = async (mode: ProxyMode) => {
    setSwitchingProxyMode(mode);
    try {
      await desktopMut.mutateAsync(() => desktopApi.setProxyMode(mode));
    } catch (e) {
      showError(errorMessage(e));
    } finally {
      setSwitchingProxyMode(null);
    }
  };

  const handlePickNode = async (node: NodeRef) => {
    if (!summary.exit) {
      // No exit yet (fresh install): the backend creates it for the system proxy entry.
      setPickingNode(false);
      try {
        await desktopMut.mutateAsync(() => desktopApi.selectNode(node));
        await qc.invalidateQueries({ queryKey: ["model"] });
        if (model) {
          Toast.success({
            content: `已切换节点为「${nodeLabel(model, node)}」`,
            duration: 1.6,
            showClose: false,
          });
        }
      } catch (e) {
        showError(errorMessage(e));
      }
      return;
    }
    setPickingNode(false);
    try {
      if (typeof summary.exit.kind === "object" && "Group" in summary.exit.kind) {
        await selectGroupMember.mutateAsync(summary.exit.id, node);
      } else {
        await saveExit.mutateAsync({
          ...summary.exit,
          kind: { Node: { node } },
        });
      }
      if (model) {
        Toast.success({
          content: `已切换节点为「${nodeLabel(model, node)}」`,
          duration: 1.6,
          showClose: false,
        });
      }
      if (coreRunning) {
        const nextKey = (model ? proxyNameOf(model, node) : null) ?? summary.exit.name;
        testDelays.mutate([nextKey]);
      }
    } catch (e) {
      showError(errorMessage(e));
    }
  };

  const handleProbeMonitor = async () => {
    setProbingMonitor(true);
    try {
      await commands.monitorProbeNow();
      void qc.invalidateQueries({ queryKey: ["status"] });
      Toast.success({ content: "已完成一轮节点监测探测", duration: 1.6, showClose: false });
    } finally {
      setProbingMonitor(false);
    }
  };

  const handleResolvePortConflict = async (listenerId: string) => {
    const allListeners = model?.listeners ?? [];
    const target = allListeners.find((l) => l.id === listenerId);
    if (!target) return;
    const nextPort = proposePort(allListeners);
    try {
      await saveListener.mutateAsync({ ...target, port: nextPort });
      Toast.success({
        content: `已为「${target.name}」自动切换至端口 :${nextPort}`,
        duration: 1.8,
        showClose: false,
      });
    } catch (e) {
      showError(errorMessage(e));
    }
  };

  const headerExtra = (
    <>
      <ProblemsCapsule
        problems={problems}
        compact
        onCoreAction={(action) =>
          action === "restart" ? coreCtrl.restart.mutate() : coreCtrl.start.mutate()
        }
        onRetrySubscription={async (id) => {
          try {
            const res = await refreshSub.mutateAsync(id);
            if (!res) {
              showError("订阅不存在");
            } else if ("Failed" in res) {
              showError(res.Failed.reason);
            } else {
              Toast.success({ content: "订阅已更新", duration: 1.6, showClose: false });
            }
          } catch (e) {
            showError(errorMessage(e));
          }
        }}
        onResolvePortConflict={handleResolvePortConflict}
      />
      <Button
        size="small"
        theme="borderless"
        type="tertiary"
        onClick={() => navigate("/diagnostics")}
      >
        故障诊断
      </Button>
    </>
  );

  const colPadding = compactHeight ? "12px 14px" : "14px 16px";
  const colDividerStyle = narrowLayout
    ? { borderBottom: "1px solid var(--semi-color-border)" }
    : { borderRight: "1px solid var(--semi-color-border)" };

  return (
    <PageFrame title="首页" maxWidth={1060} extra={headerExtra}>
      {status && status.tun_mode !== "Off" && status.tun_route_warning && (
        <div style={{ marginBottom: 12 }}>
          <InlineAlert type="warning" description={status.tun_route_warning} />
        </div>
      )}
      <div style={{ display: "flex", flexDirection: "column", gap: compactHeight ? 12 : 16 }}>
        {/* TOP HORIZON CARD */}
        <Card
          bordered
          bodyStyle={{ padding: 0 }}
          style={{ borderRadius: "var(--semi-border-radius-large)", overflow: "hidden" }}
        >
          <div
            style={{
              display: "grid",
              gridTemplateColumns: narrowLayout
                ? "minmax(0, 1fr)"
                : "minmax(0, 1.15fr) minmax(0, 1fr)",
            }}
          >
            {/* Left Half: System Capture & Active Node (or Empty-Node Onboarding) */}
            {showEmptyNodeOnboarding ? (
              <div
                style={{
                  background:
                    "linear-gradient(135deg, var(--semi-color-primary-light-default) 0%, var(--semi-color-bg-0) 75%)",
                  borderLeft: "3px solid var(--semi-color-primary)",
                  padding: compactHeight ? "14px 18px" : "18px 20px",
                  display: "flex",
                  flexDirection: "column",
                  justifyContent: "space-between",
                  gap: compactHeight ? 10 : 12,
                  minWidth: 0,
                  ...colDividerStyle,
                }}
              >
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 8,
                    flexWrap: "wrap",
                  }}
                >
                  <Tag size="small" color={coreRunning ? "amber" : "grey"} className="tabular-nums">
                    {coreRunning
                      ? `待配置节点 · 端口 :${summary.listener?.port ?? 7881} 未监听`
                      : hero.title}
                  </Tag>
                  {coreRunning ? (
                    <span
                      style={{
                        display: "inline-flex",
                        alignItems: "center",
                        gap: 5,
                        fontSize: 12,
                        color: "var(--semi-color-success)",
                        whiteSpace: "nowrap",
                      }}
                    >
                      <Badge
                        dot
                        style={{
                          width: 7,
                          height: 7,
                          backgroundColor: "var(--semi-color-success)",
                        }}
                      />
                      内核已就绪
                    </span>
                  ) : (
                    <Button
                      size="small"
                      theme="solid"
                      type={coreCrashed ? "danger" : "primary"}
                      disabled={coreStarting || coreBusy}
                      onClick={() =>
                        coreCrashed ? coreCtrl.restart.mutate() : coreCtrl.start.mutate()
                      }
                    >
                      {coreStarting ? <Spin size="small" /> : "启动内核"}
                    </Button>
                  )}
                </div>

                <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                  <Typography.Title
                    heading={5}
                    style={{
                      margin: 0,
                      fontSize: compactHeight ? 17 : 19,
                      letterSpacing: "-0.02em",
                    }}
                  >
                    粘贴订阅链接，立即开始
                  </Typography.Title>
                  <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                    <Input
                      placeholder="https://example.com/subscribe?token=..."
                      value={quickSubUrl}
                      onChange={setQuickSubUrl}
                      onEnterPress={handleQuickImportSub}
                      showClear
                      style={{
                        flex: 1,
                        minWidth: 0,
                        backgroundColor: "var(--semi-color-bg-0)",
                      }}
                    />
                    <Button
                      theme="solid"
                      type="primary"
                      style={{ flexShrink: 0 }}
                      onClick={handleQuickImportSub}
                    >
                      导入订阅
                    </Button>
                  </div>
                </div>

                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 8,
                    flexWrap: "wrap",
                  }}
                >
                  <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                    <Typography.Text type="tertiary" size="small">
                      没有订阅链接？
                    </Typography.Text>
                    <Button
                      size="small"
                      theme="borderless"
                      style={{ padding: "0 4px" }}
                      onClick={() => navigate("/nodes")}
                    >
                      手动添加节点 →
                    </Button>
                  </div>
                  <InfoButton
                    label="查看系统接管与端口说明"
                    content="导入节点后，系统代理与 TUN 将共用本地端口 :7881；端口可在「设置」中修改。"
                  />
                </div>
              </div>
            ) : (
              <div
                style={{
                  background: "var(--semi-color-bg-0)",
                  padding: compactHeight ? "14px 18px" : "18px 20px",
                  display: "flex",
                  flexDirection: "column",
                  justifyContent: "space-between",
                  gap: compactHeight ? 10 : 14,
                  minWidth: 0,
                  ...colDividerStyle,
                }}
              >
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 10,
                  flexWrap: "wrap",
                }}
              >
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 8,
                    minWidth: 0,
                    flexWrap: "wrap",
                  }}
                >
                  <Badge
                    dot
                    style={{
                      width: 8,
                      height: 8,
                      backgroundColor: hero.tone,
                      flexShrink: 0,
                    }}
                  />
                  <span
                    style={{
                      fontSize: 13.5,
                      fontWeight: 600,
                      color: coreRunning ? "var(--semi-color-text-1)" : hero.titleColor,
                      whiteSpace: "nowrap",
                    }}
                  >
                    {coreRunning ? "系统接管" : hero.title}
                  </span>
                  <AppRoutingIndicator
                    autoTun={desktop?.auto_tun ?? null}
                    mode={status?.tun_mode}
                    count={status?.tun_app_count ?? 0}
                  />
                </div>

                <CaptureModeSegment
                  connectionMode={requestedMode}
                  switchingMode={switchingMode}
                  systemReason={summary.systemReason}
                  tunReason={
                    desktop?.tun_block_reason || (connectionMode === "Tun" ? "" : summary.tunReason)
                  }
                  showTun={procroute?.guard_state !== "Unsupported"}
                  onSelect={(m) => void handleSelectCapture(m)}
                />
              </div>

              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 12,
                  padding: compactHeight ? "2px 0" : "6px 0",
                }}
              >
                <div
                  onClick={summary.switchable ? () => setPickingNode(true) : undefined}
                  style={{
                    flex: 1,
                    minWidth: 0,
                    cursor: summary.switchable ? "pointer" : "default",
                  }}
                >
                  <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
                    <Typography.Text
                      ellipsis={{ showTooltip: false }}
                      title={summary.nodeLabel}
                      style={{
                        display: "block",
                        fontSize: compactHeight ? 19.5 : 22,
                        fontWeight: 600,
                        color: summary.nodeMissing
                          ? "var(--semi-color-text-2)"
                          : coreRunning
                            ? "var(--semi-color-text-0)"
                            : "var(--semi-color-text-2)",
                        textDecoration: summary.nodeMissing ? "line-through" : undefined,
                        letterSpacing: "-0.02em",
                        lineHeight: 1.3,
                      }}
                    >
                      {summary.nodeLabel}
                    </Typography.Text>
                    {summary.nodeMissing && (
                      <Tooltip content={NODE_MISSING_HINT}>
                        <span style={{ display: "inline-flex", flexShrink: 0 }}>
                          <Tag size="small" color="amber">
                            ⚠ {NODE_MISSING_BADGE}
                          </Tag>
                        </span>
                      </Tooltip>
                    )}
                  </div>
                  <Typography.Text
                    ellipsis={{ showTooltip: false }}
                    title={summary.sourceLabel || (!summary.portListening && coreRunning ? "尚未配置出口节点" : "当前出口")}
                    style={{
                      display: "block",
                      fontSize: 12.5,
                      color: summary.nodeMissing
                        ? "var(--semi-color-warning)"
                        : "var(--semi-color-text-2)",
                      marginTop: 3,
                    }}
                  >
                    {summary.nodeMissing
                      ? "订阅中已找不到此节点 · 请重新选择"
                      : summary.sourceLabel || (!summary.portListening && coreRunning ? "尚未配置出口节点" : "当前出口")}
                    {!summary.nodeMissing &&
                    summary.strategyLabel &&
                    summary.strategyLabel !== "固定节点" &&
                    summary.strategyLabel !== "直连出口"
                      ? ` · ${summary.strategyLabel}`
                      : ""}
                    {!summary.nodeMissing &&
                    summary.proxyMode !== "Direct" &&
                    coreRunning &&
                    !connectionMode &&
                    summary.portListening
                      ? status?.tun_mode === "Auto"
                        ? " · 未开启系统接管"
                        : " · 仅本地端口生效"
                      : ""}
                  </Typography.Text>
                </div>

                <div style={{ display: "flex", alignItems: "center", gap: 8, flexShrink: 0 }}>
                  <DelayBadge
                    capsule
                    result={summary.delayResult}
                    pending={delayPending}
                    running={coreRunning}
                    target={summary.nodeLabel}
                    onClick={
                      summary.proxyKey ? () => testDelays.mutate([summary.proxyKey!]) : undefined
                    }
                  />
                  {!coreRunning ? (
                    <Button
                      size="small"
                      theme="solid"
                      type={coreCrashed ? "danger" : "primary"}
                      disabled={coreStarting || coreBusy}
                      style={{ flexShrink: 0 }}
                      onClick={() =>
                        coreCrashed ? coreCtrl.restart.mutate() : coreCtrl.start.mutate()
                      }
                    >
                      {coreStarting ? <Spin size="small" /> : "启动内核"}
                    </Button>
                  ) : (
                    <Tooltip
                      content={
                        summary.listener
                          ? `切换「${summary.listener.name}」的出口节点`
                          : "切换出口节点"
                      }
                    >
                      <span style={{ display: "inline-flex", flexShrink: 0 }}>
                        <Button
                          size="small"
                          theme={summary.nodeMissing ? "solid" : "light"}
                          type="primary"
                          disabled={!summary.switchable}
                          onClick={() => setPickingNode(true)}
                        >
                          切换节点
                        </Button>
                      </span>
                    </Tooltip>
                  )}
                </div>
              </div>

              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 10,
                  paddingTop: compactHeight ? 8 : 12,
                  borderTop: "1px solid var(--semi-color-border)",
                  flexWrap: "wrap",
                }}
              >
                <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
                  {coreRunning ? (
                    <>
                      <Typography.Text type="tertiary" size="small" style={{ whiteSpace: "nowrap" }}>
                        分流
                      </Typography.Text>
                      <ProxyModeSegment
                        mode={summary.proxyMode}
                        switching={switchingProxyMode}
                        dimmed={!connectionMode}
                        onSelect={(m) => void handleSelectProxyMode(m)}
                      />
                    </>
                  ) : (
                    <Typography.Text type="tertiary" size="small">
                      启动内核后可切换分流模式
                    </Typography.Text>
                  )}
                </div>

                <div style={{ display: "flex", alignItems: "center", gap: 5, flexShrink: 0 }}>
                  <Typography.Text
                    type="tertiary"
                    size="small"
                    style={{
                      fontVariantNumeric: "tabular-nums",
                      whiteSpace: "nowrap",
                      color:
                        summary.listener && failedIds.has(summary.listener.id)
                          ? "var(--semi-color-danger)"
                          : summary.listener && coreRunning && !summary.portListening
                            ? "var(--semi-color-warning)"
                            : undefined,
                    }}
                  >
                    端口 :{summary.listener?.port ?? "—"}
                    {summary.listener && failedIds.has(summary.listener.id)
                      ? "（端口冲突）"
                      : summary.listener && coreRunning && !summary.portListening
                        ? "（待配置）"
                        : ""}
                  </Typography.Text>
                  <InfoButton
                    label="查看系统接管与端口说明"
                    content="系统代理与 TUN 共用此本地端口；分流模式仅对系统接管生效，不影响「代理」页的独立端口；端口可在「设置」中修改。"
                  />
                </div>
              </div>
              </div>
            )}

            {/* Right Half: Live Traffic Sparkline */}
            <div
              style={{
                background: "var(--semi-color-fill-0)",
                padding: compactHeight ? "14px 18px" : "18px 20px",
                display: "flex",
                flexDirection: "column",
                justifyContent: "space-between",
                gap: compactHeight ? 8 : 12,
                minWidth: 0,
              }}
            >
              <div
                style={{
                  display: "flex",
                  alignItems: "baseline",
                  justifyContent: "space-between",
                  columnGap: 16,
                  rowGap: 4,
                  flexWrap: "wrap",
                }}
              >
                <div
                  style={{
                    display: "flex",
                    alignItems: "baseline",
                    gap: 12,
                    flexWrap: "nowrap",
                    minWidth: 0,
                  }}
                >
                  <div style={{ whiteSpace: "nowrap" }}>
                    <span
                      style={{
                        fontSize: 13.5,
                        fontWeight: 700,
                        color: coreRunning
                          ? "var(--semi-color-primary)"
                          : "var(--semi-color-text-3)",
                        marginRight: 4,
                      }}
                    >
                      ↓
                    </span>
                    <span
                      className="tabular-nums"
                      style={{
                        fontSize: compactHeight ? 20 : 22.5,
                        fontWeight: 700,
                        color: "var(--semi-color-text-0)",
                        letterSpacing: "-0.02em",
                      }}
                    >
                      {coreRunning ? formatRate(totalRate.down) : "—"}
                    </span>
                  </div>
                  <div style={{ whiteSpace: "nowrap" }}>
                    <span
                      style={{
                        fontSize: 12.5,
                        fontWeight: 700,
                        color: coreRunning
                          ? "var(--semi-color-success)"
                          : "var(--semi-color-text-3)",
                        marginRight: 3,
                      }}
                    >
                      ↑
                    </span>
                    <span
                      className="tabular-nums"
                      style={{
                        fontSize: 14,
                        fontWeight: 600,
                        color: "var(--semi-color-text-1)",
                      }}
                    >
                      {coreRunning ? formatRate(totalRate.up) : "—"}
                    </span>
                  </div>
                </div>

                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 6,
                    whiteSpace: "nowrap",
                    flexShrink: 0,
                  }}
                >
                  <Typography.Text type="tertiary" size="small" className="tabular-nums">
                    累计{" "}
                    <Typography.Text strong size="small">
                      {formatBytes(totalTraffic.up + totalTraffic.down)}
                    </Typography.Text>
                  </Typography.Text>
                  <Popover
                    visible={confirmClearOpen}
                    onVisibleChange={setConfirmClearOpen}
                    trigger="click"
                    position="bottomRight"
                    getPopupContainer={getWindowBodyContainer}
                    content={
                      <div
                        style={{
                          width: 224,
                          padding: 12,
                          display: "flex",
                          flexDirection: "column",
                          gap: 10,
                        }}
                      >
                        <Typography.Text strong style={{ fontSize: 12.5 }}>
                          清零累计流量统计？
                        </Typography.Text>
                        <div style={{ display: "flex", justifyContent: "flex-end", gap: 6 }}>
                          <Button size="small" onClick={() => setConfirmClearOpen(false)}>
                            取消
                          </Button>
                          <Button
                            size="small"
                            theme="solid"
                            type="primary"
                            onClick={() => {
                              setConfirmClearOpen(false);
                              void resetTraffic
                                .mutateAsync()
                                .then(() => {
                                  Toast.success({
                                    content: "累计流量已清零",
                                    duration: 1.6,
                                    showClose: false,
                                  });
                                })
                                .catch(() => {});
                            }}
                          >
                            确认清零
                          </Button>
                        </div>
                      </div>
                    }
                  >
                    <span style={{ display: "inline-flex" }}>
                      <Button
                        size="small"
                        theme="outline"
                        type="tertiary"
                        style={{ height: 22, padding: "0 7px", fontSize: 11.5 }}
                      >
                        清零
                      </Button>
                    </span>
                  </Popover>
                </div>
              </div>

              <DualSparklineChart
                history={history}
                running={coreRunning}
                height={compactHeight ? 102 : 138}
              />
            </div>
          </div>
        </Card>

        {/* BOTTOM INSIGHT SHEET */}
        <Card
          bordered
          bodyStyle={{ padding: 0 }}
          style={{ borderRadius: "var(--semi-border-radius-large)", overflow: "hidden" }}
        >
          <div
            style={{
              display: "grid",
              gridTemplateColumns: narrowLayout
                ? "minmax(0, 1fr)"
                : "minmax(0, 1.2fr) minmax(0, 1fr) minmax(0, 1fr)",
              height: narrowLayout ? undefined : compactHeight ? 228 : 264,
            }}
          >
            {/* Column 1: Apps */}
            <div
              style={{
                padding: colPadding,
                display: "flex",
                flexDirection: "column",
                gap: 8,
                minWidth: 0,
                minHeight: 0,
                ...colDividerStyle,
              }}
            >
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 8,
                  flexShrink: 0,
                }}
              >
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 6,
                    minWidth: 0,
                    whiteSpace: "nowrap",
                  }}
                >
                  <Typography.Text strong style={{ fontSize: 13.5 }}>
                    应用{" "}
                    <Typography.Text
                      type="tertiary"
                      size="small"
                      className="tabular-nums"
                      style={{ fontWeight: 500 }}
                    >
                      {effectiveAppCount}/{installedApps.length} 已生效
                    </Typography.Text>
                  </Typography.Text>
                  {issueAppCount > 0 && (
                    <Tag
                      size="small"
                      color="amber"
                      shape="circle"
                      onClick={() => navigate("/apps")}
                      style={{ cursor: "pointer" }}
                    >
                      {issueAppCount} 待处理
                    </Tag>
                  )}
                </div>
                <Button
                  size="small"
                  theme="borderless"
                  icon={<IconChevronRight size="extra-small" />}
                  iconPosition="right"
                  style={{ height: 22, padding: 0, fontSize: 12, flexShrink: 0 }}
                  onClick={() => navigate("/apps")}
                >
                  管理
                </Button>
              </div>

              <div
                style={{
                  flex: 1,
                  minHeight: 0,
                  maxHeight: narrowLayout ? 220 : undefined,
                  overflowY: "auto",
                  display: "flex",
                  flexDirection: "column",
                  gap: 4,
                  paddingRight: 2,
                }}
              >
                {appEntries.length === 0 ? (
                  <Typography.Text type="tertiary" size="small" style={{ padding: "12px 0" }}>
                    暂未检测到已安装的应用
                  </Typography.Text>
                ) : (
                  appEntries.map(({ app, status: appStatus }, appIdx) => {
                    const busy = busyAppIds.has(app.id);
                    const nName =
                      app.target === "Direct"
                        ? "直连"
                        : model && app.node
                          ? nodeLabel(model, app.node)
                          : "未选节点";
                    const nMissing =
                      app.target !== "Direct" &&
                      Boolean(model && app.node && nodeMissing(model, app.node));
                    const hasIssue =
                      app.enabled && (appStatus.tone === "warn" || appStatus.tone === "error");
                    const dotColor =
                      appStatus.tone === "ok"
                        ? "var(--semi-color-success)"
                        : appStatus.tone === "error"
                          ? "var(--semi-color-danger)"
                          : appStatus.tone === "warn"
                            ? "var(--semi-color-warning)"
                            : app.running
                              ? "var(--semi-color-text-3)"
                              : null;
                    const proxyKey = model && app.node ? proxyNameOf(model, app.node) : null;
                    const appDelay =
                      appDelayQueries[appIdx]?.data ??
                      (proxyKey ? status?.delays[proxyKey] : undefined);
                    const hasFreshDelay =
                      appStatus.tone === "ok" && Boolean(appDelay && !appDelay.stale);
                    const hasNumericDelay = hasFreshDelay && appDelay?.ms != null;
                    const delayColor =
                      hasNumericDelay && appDelay?.ms != null
                        ? delayTone(appDelay.ms) === "green"
                          ? "var(--semi-color-success)"
                          : delayTone(appDelay.ms) === "amber"
                            ? "var(--semi-color-warning)"
                            : "var(--semi-color-danger)"
                        : hasFreshDelay
                          ? "var(--semi-color-danger)"
                          : "var(--semi-color-success)";

                    const handleIssueClick = () => {
                      if (appStatus.action === "start-core") {
                        coreCtrl.start.mutate();
                      } else if (appStatus.action === "fix-component") {
                        if (typeof procroute?.component === "object") {
                          procRouteRetry.mutate();
                        } else {
                          procRouteInstall.mutate();
                        }
                      } else if (appStatus.action === "diagnostics") {
                        navigate("/diagnostics");
                      } else if (appStatus.action === "transfer" && app.target) {
                        const skipPrompt = Boolean(desktop?.preferences.skip_app_reset_prompt);
                        const showDisconnect = app.running && app.reset_on_change && !skipPrompt;
                        const keep = app.target;
                        setPendingAppModal({
                          app,
                          mode: "transfer",
                          conflicts: app.held,
                          showDisconnect,
                          run: async () => {
                            setAppBusy(app.id, true);
                            try {
                              await enableApp.mutateAsync(app.id, keep);
                              await qc.invalidateQueries({ queryKey: ["apps"] });
                              if (keep !== "Direct") probeAppDelay(app.id, keep.Node);
                            } finally {
                              setAppBusy(app.id, false);
                            }
                          },
                        });
                      } else {
                        navigate("/apps");
                      }
                    };

                    return (
                      <div
                        key={app.id}
                        style={{
                          display: "flex",
                          alignItems: "center",
                          gap: 8,
                          padding: "3px 0",
                        }}
                      >
                        <AppIcon id={app.id} name={app.name} icon={app.icon} size={24} />
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <div
                            style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0 }}
                          >
                            <Typography.Text
                              strong
                              ellipsis={{ showTooltip: false }}
                              style={{ fontSize: 13 }}
                            >
                              {app.name}
                            </Typography.Text>
                            {dotColor && !hasIssue && (
                              <Tooltip
                                content={`${appStatus.detail}${app.running ? "（进程运行中）" : ""}`}
                              >
                                <span
                                  style={{
                                    width: 6,
                                    height: 6,
                                    borderRadius: "50%",
                                    background: dotColor,
                                    flexShrink: 0,
                                  }}
                                />
                              </Tooltip>
                            )}
                            {hasIssue && (
                              <Tooltip content={appStatus.detail}>
                                <span style={{ display: "inline-flex", flexShrink: 0 }}>
                                  <Button
                                    size="small"
                                    theme="light"
                                    type={appStatus.tone === "error" ? "danger" : "warning"}
                                    onClick={handleIssueClick}
                                    style={{
                                      height: 18,
                                      padding: "0 6px",
                                      borderRadius: 999,
                                      fontSize: 10.5,
                                      fontWeight: 600,
                                    }}
                                  >
                                    {appStatus.short || appStatus.label}
                                  </Button>
                                </span>
                              </Tooltip>
                            )}
                          </div>
                          <Tooltip
                            content={nMissing ? `${nName} · ${NODE_MISSING_HINT}` : nName}
                            position="bottomLeft"
                          >
                            <Typography.Text
                              ellipsis={{ showTooltip: false }}
                              style={{
                                display: "block",
                                fontSize: 11.5,
                                color: nMissing
                                  ? "var(--semi-color-warning)"
                                  : "var(--semi-color-text-2)",
                              }}
                            >
                              {nMissing && "⚠ "}
                              <span style={{ textDecoration: nMissing ? "line-through" : undefined }}>
                                {nName}
                              </span>
                            </Typography.Text>
                          </Tooltip>
                        </div>

                        <span
                          className="tabular-nums"
                          style={{
                            minWidth: 42,
                            textAlign: "right",
                            fontSize: 11.5,
                            fontWeight: appStatus.tone === "ok" || hasIssue ? 600 : 400,
                            color: hasIssue
                              ? appStatus.tone === "error"
                                ? "var(--semi-color-danger)"
                                : "var(--semi-color-warning)"
                              : appStatus.tone === "ok"
                                ? delayColor
                                : "var(--semi-color-text-3)",
                            flexShrink: 0,
                            whiteSpace: "nowrap",
                          }}
                        >
                          {hasIssue
                            ? "未生效"
                            : hasFreshDelay && appDelay
                              ? delayText(appDelay)
                              : appStatus.label}
                        </span>

                        <span style={{ display: "inline-flex", flexShrink: 0 }}>
                          <Switch
                            size="small"
                            style={
                              hasIssue && app.enabled
                                ? { backgroundColor: "var(--semi-color-warning)" }
                                : undefined
                            }
                            aria-label={`${app.name} 分流开关`}
                            checked={app.enabled}
                            disabled={busy || !coreRunning}
                            onChange={(checked) => void handleToggleApp(app, checked)}
                          />
                        </span>
                      </div>
                    );
                  })
                )}
              </div>
            </div>

            {/* Column 2: Local Listeners */}
            <div
              style={{
                padding: colPadding,
                display: "flex",
                flexDirection: "column",
                gap: 8,
                minWidth: 0,
                minHeight: 0,
                ...colDividerStyle,
              }}
            >
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 8,
                  flexShrink: 0,
                }}
              >
                <Typography.Text strong style={{ fontSize: 13.5 }}>
                  代理{" "}
                  <Typography.Text
                    type="tertiary"
                    size="small"
                    className="tabular-nums"
                    style={{ fontWeight: 500 }}
                  >
                    {summary.effectiveCount}/{listeners.length}
                  </Typography.Text>
                </Typography.Text>
                <Button
                  size="small"
                  theme="borderless"
                  icon={<IconChevronRight size="extra-small" />}
                  iconPosition="right"
                  style={{ height: 22, padding: 0, fontSize: 12, flexShrink: 0 }}
                  onClick={() => navigate("/listeners")}
                >
                  管理
                </Button>
              </div>

              <div
                style={{
                  flex: 1,
                  minHeight: 0,
                  maxHeight: narrowLayout ? 220 : undefined,
                  overflowY: "auto",
                  display: "flex",
                  flexDirection: "column",
                  gap: 4,
                  paddingRight: 2,
                }}
              >
                {listeners.length === 0 ? (
                  <Typography.Text type="tertiary" size="small" style={{ padding: "12px 0" }}>
                    暂无本地代理端口
                  </Typography.Text>
                ) : (
                  listeners.map((l) => {
                    const rate = perListenerRate[l.id] ?? { up: 0, down: 0 };
                    const isFailed = failedIds.has(l.id);
                    const active = coreRunning && effectiveIds.has(l.id) && !isFailed;
                    return (
                      <div
                        key={l.id}
                        style={{
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "space-between",
                          gap: 8,
                          padding: "4px 0",
                        }}
                      >
                        <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
                          <span
                            style={{
                              width: 7,
                              height: 7,
                              borderRadius: "50%",
                              background: isFailed
                                ? "var(--semi-color-danger)"
                                : active
                                  ? "var(--semi-color-success)"
                                  : "var(--semi-color-text-3)",
                              flexShrink: 0,
                            }}
                          />
                          <div style={{ minWidth: 0 }}>
                            <Typography.Text
                              ellipsis={{ showTooltip: false }}
                              title={l.name}
                              style={{ display: "block", fontSize: 13, fontWeight: 500 }}
                            >
                              {l.name}
                            </Typography.Text>
                            <Typography.Text
                              type="tertiary"
                              size="small"
                              className="tabular-nums"
                              style={{ fontSize: 11.5, whiteSpace: "nowrap", display: "block" }}
                            >
                              :{l.port} · {TYPE_LABEL[l.listener_type]}
                            </Typography.Text>
                          </div>
                        </div>
                        <div
                          style={{ display: "flex", alignItems: "center", gap: 10, flexShrink: 0 }}
                        >
                          <span
                            className="tabular-nums"
                            style={{
                              fontSize: 12,
                              color: isFailed
                                ? "var(--semi-color-danger)"
                                : active
                                  ? "var(--semi-color-text-1)"
                                  : "var(--semi-color-text-3)",
                              fontWeight: isFailed ? 600 : 400,
                              whiteSpace: "nowrap",
                            }}
                          >
                            {isFailed ? "端口冲突" : active ? formatRate(rate.down) : "停用"}
                          </span>
                          <Switch
                            size="small"
                            aria-label={`启用 ${l.name}`}
                            checked={l.user_enabled}
                            onChange={(checked) =>
                              saveListener.mutate({ ...l, user_enabled: checked })
                            }
                          />
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            </div>

            {/* Column 3: Subscriptions Quota + Micro Stats */}
            <div
              style={{
                padding: colPadding,
                display: "flex",
                flexDirection: "column",
                justifyContent: "space-between",
                gap: 10,
                minWidth: 0,
                minHeight: 0,
              }}
            >
              <div style={{ display: "flex", flexDirection: "column", gap: 10, minWidth: 0 }}>
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 8,
                  }}
                >
                  <Typography.Text strong style={{ fontSize: 13.5, whiteSpace: "nowrap" }}>
                    订阅配额
                  </Typography.Text>
                  <Button
                    size="small"
                    theme="borderless"
                    icon={<IconChevronRight size="extra-small" />}
                    iconPosition="right"
                    style={{ height: 22, padding: 0, fontSize: 12, flexShrink: 0 }}
                    onClick={() => navigate("/subscriptions")}
                  >
                    全部
                  </Button>
                </div>

                {quotaSubs.length === 0 ? (
                  <Typography.Text type="tertiary" size="small" style={{ padding: "8px 0" }}>
                    暂无带流量配额信息的订阅
                  </Typography.Text>
                ) : (
                  quotaSubs.map((sub) => {
                    const usage = sub.info?.usage;
                    const used = (usage?.upload ?? 0) + (usage?.download ?? 0);
                    const total = usage?.total ?? 1;
                    const pct = Math.min(100, Math.round((used / total) * 100));
                    const days =
                      usage?.expire != null
                        ? Math.max(
                            0,
                            Math.ceil((usage.expire - Math.floor(Date.now() / 1000)) / 86400),
                          )
                        : null;
                    const warn = pct >= 85 || (days !== null && days <= 5);
                    return (
                      <div key={sub.id} style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                        <div
                          style={{
                            display: "flex",
                            justifyContent: "space-between",
                            gap: 8,
                            fontSize: 12,
                          }}
                        >
                          <Typography.Text
                            ellipsis={{ showTooltip: false }}
                            title={sub.name}
                            style={{
                              fontSize: 12,
                              fontWeight: 500,
                              color: "var(--semi-color-text-1)",
                            }}
                          >
                            {sub.name}
                          </Typography.Text>
                          <span
                            className="tabular-nums"
                            style={{
                              color: warn
                                ? "var(--semi-color-warning)"
                                : "var(--semi-color-text-2)",
                              fontWeight: warn ? 600 : 400,
                              flexShrink: 0,
                              whiteSpace: "nowrap",
                            }}
                          >
                            {pct}%{days !== null ? ` · ${days} 天` : ""}
                          </span>
                        </div>
                        <Progress
                          percent={pct}
                          size="small"
                          stroke={warn ? "var(--semi-color-warning)" : "var(--semi-color-primary)"}
                          orbitStroke="var(--semi-color-fill-1)"
                        />
                      </div>
                    );
                  })
                )}
              </div>

              <div
                style={{
                  display: "flex",
                  flexDirection: "column",
                  gap: 6,
                  paddingTop: 10,
                  borderTop: "1px solid var(--semi-color-border)",
                  flexShrink: 0,
                }}
              >
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 8,
                    fontSize: 12.5,
                  }}
                >
                  <Typography.Text type="tertiary" size="small" style={{ whiteSpace: "nowrap" }}>
                    节点监测
                  </Typography.Text>
                  <div
                    style={{ display: "flex", alignItems: "center", gap: 5, whiteSpace: "nowrap" }}
                  >
                    <Typography.Text strong size="small" className="tabular-nums">
                      {monOk} 正常
                      {monPending > 0 && (
                        <span style={{ color: "var(--semi-color-warning)" }}>
                          {" "}
                          · {monPending} 待确认
                        </span>
                      )}
                      {monDown > 0 && (
                        <span style={{ color: "var(--semi-color-danger)" }}> · {monDown} 不可用</span>
                      )}
                    </Typography.Text>
                    <Tooltip content="立即探测">
                      <span style={{ display: "inline-flex" }}>
                        <Button
                          size="small"
                          theme="borderless"
                          aria-label="立即探测节点监测"
                          icon={<IconRefresh size="extra-small" />}
                          loading={probingMonitor}
                          disabled={!coreRunning}
                          style={{ width: 20, height: 20, padding: 0 }}
                          onClick={() => void handleProbeMonitor()}
                        />
                      </span>
                    </Tooltip>
                  </div>
                </div>
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 8,
                    fontSize: 12.5,
                  }}
                >
                  <Typography.Text type="tertiary" size="small" style={{ whiteSpace: "nowrap" }}>
                    活动连接
                  </Typography.Text>
                  <Button
                    size="small"
                    theme="borderless"
                    style={{ height: 20, padding: 0, fontSize: 12.5 }}
                    onClick={() => navigate("/connections")}
                  >
                    <span className="tabular-nums" style={{ whiteSpace: "nowrap" }}>
                      {coreRunning ? (connectionsQuery.data?.length ?? 0) : 0} 个 →
                    </span>
                  </Button>
                </div>
              </div>
            </div>
          </div>
        </Card>
      </div>

      {pickingNode && (summary.exit || summary.listener) && (
        <NodePickerModal
          visible
          title={`切换节点 · ${summary.listener?.name ?? "系统代理"}`}
          value={summary.selectedRef}
          currentValue={summary.selectedRef}
          members={summary.groupMembers}
          hintText="单击卡片立即切换并生效"
          onCancel={() => setPickingNode(false)}
          onPick={(node) => void handlePickNode(node)}
        />
      )}

      {pendingAppModal && (
        <UnifiedActionModal
          visible
          app={pendingAppModal.app}
          conflicts={pendingAppModal.conflicts}
          showDisconnect={pendingAppModal.showDisconnect}
          mode={pendingAppModal.mode}
          onCancel={() => setPendingAppModal(null)}
          onConfirm={(dontAskAgain) => {
            const action = pendingAppModal;
            setPendingAppModal(null);
            if (dontAskAgain && desktop) {
              void desktopMut.mutateAsync(() =>
                desktopApi.preferences({
                  ...desktop.preferences,
                  skip_app_reset_prompt: true,
                }),
              );
            }
            void action.run().catch((e) => showError(errorMessage(e)));
          }}
        />
      )}
    </PageFrame>
  );
}

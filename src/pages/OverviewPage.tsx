import { useEffect, useMemo, useState } from "react";
import { Button, Popover, Progress, Spin, Switch, Toast, Tooltip } from "@douyinfe/semi-ui-19";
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
  CoreActionGroup,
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
  const [switchingMode, setSwitchingMode] = useState<CaptureMode | null>(null);
  const [switchingProxyMode, setSwitchingProxyMode] = useState<ProxyMode | null>(null);
  const [probingMonitor, setProbingMonitor] = useState(false);
  const [confirmClearOpen, setConfirmClearOpen] = useState(false);
  const [busyAppIds, setBusyAppIds] = useState<Set<string>>(() => new Set());
  const [pendingAppModal, setPendingAppModal] = useState<PendingAppModalState | null>(null);
  const [compactHeight, setCompactHeight] = useState(
    () => typeof window !== "undefined" && window.innerHeight < 700,
  );

  useEffect(() => {
    const onResize = () => setCompactHeight(window.innerHeight < 700);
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

  const blockingCount = useMemo(
    () =>
      (model?.process_routing.rules ?? []).filter(
        (r) => r.user_enabled && r.on_fault === "Block",
      ).length,
    [model],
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
        status: deriveStatus(app, procroute?.actions, status?.core, procroute?.component, model?.process_routing.pause),
      })),
    [installedApps, procroute?.actions, status?.core, procroute?.component, model?.process_routing.pause],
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
  const monOk = monTargets.filter((t) => t.probed && !t.down).length;
  const monDown = monTargets.filter((t) => t.down).length;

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

  const coreVersionLabel = status?.core_version
    ? /^\d/.test(status.core_version)
      ? `v${status.core_version}`
      : status.core_version
    : "v1.19.33";

  const footer = (
    <div
      style={{
        minHeight: 36,
        padding: "4px 6px 0",
        borderTop: "1px solid #e5ebf3",
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        gap: 12,
        flexWrap: "wrap",
      }}
    >
      <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
        <span
          className="tabular-nums"
          style={{ fontSize: 12.5, color: "#647082", whiteSpace: "nowrap" }}
        >
          mihomo {coreVersionLabel} · :{model?.settings.controller_port ?? 9090}
        </span>
        <CoreActionGroup
          core={status?.core}
          pendingAction={corePendingAction}
          blockingCount={blockingCount}
          onStart={() => coreCtrl.start.mutate()}
          onRestart={() => coreCtrl.restart.mutate()}
          onStop={() => coreCtrl.stop.mutate()}
        />
      </div>

      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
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
          style={{ color: "#647082" }}
          onClick={() => navigate("/diagnostics")}
        >
          故障诊断
        </Button>
      </div>
    </div>
  );

  return (
    <PageFrame title="首页" maxWidth={1060} footer={footer}>
      {status && status.tun_mode !== "Off" && status.tun_route_warning && (
        <InlineAlert type="warning" description={status.tun_route_warning} />
      )}
      <div style={{ display: "flex", flexDirection: "column", gap: compactHeight ? 12 : 16 }}>
        {/* TOP HORIZON CARD */}
        <div className="routa-horizon-hero">
          <div className="routa-horizon-hero-left" style={{ background: "#ffffff" }}>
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
                  gap: 7,
                  minWidth: 0,
                  flexShrink: 0,
                }}
              >
                <span
                  className={`routa-pulse-dot ${hero.active ? "active" : ""}`}
                  style={{
                    width: 8,
                    height: 8,
                    borderRadius: "50%",
                    background: hero.tone,
                    color: hero.tone,
                    flexShrink: 0,
                  }}
                />
                <span
                  style={{
                    fontSize: 13.5,
                    fontWeight: 600,
                    color: coreRunning ? "#3b4656" : hero.titleColor,
                    whiteSpace: "nowrap",
                  }}
                >
                  {coreRunning ? "系统接管" : hero.title}
                </span>
                <InfoButton
                  label="查看系统接管与内核独立运行说明"
                  content="自动 TUN 只处理启用规则中的应用，其余流量直连。手动开启 TUN 后，其余流量走默认出口。"
                />
              </div>

              <AppRoutingIndicator autoTun={desktop?.auto_tun ?? null} mode={status?.tun_mode} count={status?.tun_app_count ?? 0} />
              <CaptureModeSegment
                connectionMode={requestedMode}
                switchingMode={switchingMode}
                systemReason={summary.systemReason}
                tunReason={desktop?.tun_block_reason || (connectionMode === "Tun" ? "" : summary.tunReason)}
                showTun={procroute?.guard_state !== "Unsupported"}
                onSelect={(m) => void handleSelectCapture(m)}
              />
            </div>

            <div
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 14,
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
                  <div
                    title={summary.nodeLabel}
                    className="routa-ellipsis"
                    style={{
                      fontSize: compactHeight ? 19.5 : 22,
                      fontWeight: 600,
                      color: summary.nodeMissing ? "#8c96a6" : coreRunning ? "#0B1B33" : "#647082",
                      textDecoration: summary.nodeMissing ? "line-through" : undefined,
                      letterSpacing: "-0.02em",
                      lineHeight: 1.3,
                    }}
                  >
                    {summary.nodeLabel}
                  </div>
                  {summary.nodeMissing && (
                    <Tooltip content={NODE_MISSING_HINT}>
                      <span
                        style={{
                          flexShrink: 0,
                          fontSize: 12,
                          fontWeight: 500,
                          lineHeight: "20px",
                          padding: "0 8px",
                          borderRadius: 10,
                          color: "#B45309",
                          background: "#FEF3C7",
                          whiteSpace: "nowrap",
                        }}
                      >
                        ⚠ {NODE_MISSING_BADGE}
                      </span>
                    </Tooltip>
                  )}
                </div>
                <div
                  title={`${summary.sourceLabel || "当前出口"}${summary.strategyLabel ? ` · ${summary.strategyLabel}` : ""}`}
                  className="routa-ellipsis"
                  style={{ fontSize: 12.5, color: summary.nodeMissing ? "#B45309" : "#647082", marginTop: 3 }}
                >
                  {summary.nodeMissing ? "订阅中已找不到此节点 · 请重新选择" : (summary.sourceLabel || "当前出口")}
                  {!summary.nodeMissing && summary.strategyLabel ? ` · ${summary.strategyLabel}` : ""}
                  {!summary.nodeMissing && summary.modeLabel ? ` · ${summary.modeLabel}` : ""}
                  {!summary.nodeMissing && coreRunning && !connectionMode && status?.tun_mode === "Off" ? " · 仅本地端口生效" : ""}
                </div>
              </div>

              <div style={{ flexShrink: 0 }}>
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
              </div>
            </div>

            <div
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 10,
                paddingTop: compactHeight ? 8 : 12,
                borderTop: "1px solid #eef2f7",
              }}
            >
              <div style={{ display: "flex", alignItems: "center", gap: 4, minWidth: 0 }}>
                <span
                  style={{
                    fontSize: 12,
                    color: "#647082",
                    flexShrink: 0,
                    whiteSpace: "nowrap",
                  }}
                >
                  接管入口
                </span>
                <InfoButton
                  label="查看接管入口说明"
                  content="系统代理和 TUN 共用此端口；切换节点会切换它的出口；端口可在「设置」中修改。"
                />
                <span style={{ fontSize: 12.5, fontWeight: 600, color: "#0B1B33", whiteSpace: "nowrap" }}>
                  系统代理 :{summary.listener?.port ?? "—"}
                </span>
                {coreRunning && (
                  <>
                    <ProxyModeSegment
                      mode={summary.proxyMode}
                      switching={switchingProxyMode}
                      onSelect={(m) => void handleSelectProxyMode(m)}
                    />
                    <InfoButton
                      label="查看分流模式说明"
                      content="分流模式仅作用于系统代理和 TUN；「代理」页里的代理使用各自绑定的出口，不受影响。"
                    />
                  </>
                )}              </div>

              {!coreRunning ? (
                <Button
                  size="small"
                  theme="solid"
                  type={coreCrashed ? "danger" : "primary"}
                  disabled={coreStarting || coreBusy}
                  style={{ flexShrink: 0 }}
                  onClick={() => (coreCrashed ? coreCtrl.restart.mutate() : coreCtrl.start.mutate())}
                >
                  {coreStarting ? <Spin size="small" /> : "启动内核"}
                </Button>
              ) : (
                <Tooltip
                  content={
                    summary.listener ? `切换「${summary.listener.name}」的出口节点` : "切换出口节点"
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

          {/* Right Half: Live Traffic Sparkline */}
          <div className="routa-horizon-hero-right">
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
                      color: coreRunning ? "#0071E6" : "#94A3B8",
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
                      color: "#0B1B33",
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
                      color: coreRunning ? "#10B981" : "#94A3B8",
                      marginRight: 3,
                    }}
                  >
                    ↑
                  </span>
                  <span
                    className="tabular-nums"
                    style={{ fontSize: 14, fontWeight: 600, color: "#4b5668" }}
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
                <span className="tabular-nums" style={{ fontSize: 12, color: "#647082" }}>
                  累计{" "}
                  <strong style={{ color: "#0B1B33" }}>
                    {formatBytes(totalTraffic.up + totalTraffic.down)}
                  </strong>
                </span>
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
                      <div style={{ fontSize: 12.5, fontWeight: 600, color: "#0B1B33" }}>
                        清零累计流量统计？
                      </div>
                      <div style={{ display: "flex", justifyContent: "flex-end", gap: 6 }}>
                        <Button
                          size="small"
                          onClick={() => setConfirmClearOpen(false)}
                        >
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
                  <button
                    type="button"
                    style={{
                      height: 22,
                      padding: "0 6px",
                      borderRadius: 5,
                      border: "1px solid #e2e8f0",
                      background: "#f8fafc",
                      color: "#647082",
                      fontSize: 11.5,
                      cursor: "pointer",
                    }}
                  >
                    清零
                  </button>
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

        {/* BOTTOM INSIGHT SHEET */}
        <div className="routa-horizon-sheet">
          {/* Column 1: Apps */}
          <div className="routa-horizon-col routa-horizon-col-apps">
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexShrink: 0 }}>
              <div style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0, whiteSpace: "nowrap" }}>
                <span style={{ fontSize: 13.5, fontWeight: 600, color: "#0B1B33" }}>
                  应用{" "}
                  <span className="tabular-nums" style={{ fontWeight: 500, color: "#647082", fontSize: 12 }}>
                    {effectiveAppCount}/{installedApps.length} 已生效
                  </span>
                </span>
                {issueAppCount > 0 && (
                  <button
                    type="button"
                    onClick={() => navigate("/apps")}
                    style={{
                      border: "1px solid #fde68a",
                      background: "#fffbeb",
                      color: "#b45309",
                      borderRadius: 999,
                      padding: "0 7px",
                      height: 19,
                      fontSize: 11,
                      fontWeight: 600,
                      cursor: "pointer",
                    }}
                  >
                    {issueAppCount} 待处理
                  </button>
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

            <div className="routa-horizon-list">
              {appEntries.length === 0 ? (
                <div style={{ fontSize: 12.5, color: "#8c96a6", padding: "12px 0" }}>
                  暂未检测到已安装的应用
                </div>
              ) : (
                appEntries.map(({ app, status: appStatus }, appIdx) => {
                  const busy = busyAppIds.has(app.id);
                  const nName = app.target === "Direct" ? "直连" : model && app.node ? nodeLabel(model, app.node) : "未选节点";
                  const nMissing = app.target !== "Direct" && Boolean(model && app.node && nodeMissing(model, app.node));
                  const hasIssue =
                    app.enabled && (appStatus.tone === "warn" || appStatus.tone === "error");
                  const dotColor =
                    appStatus.tone === "ok"
                      ? "#12A150"
                      : appStatus.tone === "error"
                        ? "#C42B1C"
                        : appStatus.tone === "warn"
                          ? "#D97706"
                          : app.running
                            ? "#94A3B8"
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
                        ? "#0F7B0F"
                        : delayTone(appDelay.ms) === "amber"
                          ? "#B45309"
                          : "#C42B1C"
                      : hasFreshDelay
                        ? "#C42B1C"
                        : "#0F7B0F";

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
                        <div style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0 }}>
                          <span className="routa-ellipsis" style={{ fontSize: 13, fontWeight: 600, color: "#0B1B33" }}>
                            {app.name}
                          </span>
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
                              <button
                                type="button"
                                onClick={handleIssueClick}
                                style={{
                                  border: `1px solid ${appStatus.tone === "error" ? "#fecaca" : "#fde68a"}`,
                                  background: appStatus.tone === "error" ? "#fef2f2" : "#fffbeb",
                                  color: appStatus.tone === "error" ? "#b91c1c" : "#b45309",
                                  borderRadius: 999,
                                  height: 18,
                                  padding: "0 6px",
                                  fontSize: 10.5,
                                  fontWeight: 600,
                                  whiteSpace: "nowrap",
                                  cursor: "pointer",
                                  flexShrink: 0,
                                }}
                              >
                                {appStatus.short || appStatus.label}
                              </button>
                            </Tooltip>
                          )}
                        </div>
                        <Tooltip content={nMissing ? `${nName} · ${NODE_MISSING_HINT}` : nName} position="bottomLeft">
                          <span
                            className="routa-ellipsis"
                            style={{
                              fontSize: 11.5,
                              color: nMissing ? "#B45309" : "#8c96a6",
                            }}
                          >
                            {nMissing && "⚠ "}
                            <span style={{ textDecoration: nMissing ? "line-through" : undefined }}>{nName}</span>
                          </span>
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
                              ? "#b91c1c"
                              : "#b45309"
                            : appStatus.tone === "ok"
                              ? delayColor
                              : "#9aa5b5",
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
                          className={hasIssue ? "routa-switch-pending" : undefined}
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
          <div className="routa-horizon-col routa-horizon-col-proxies">
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexShrink: 0 }}>
              <span style={{ fontSize: 13.5, fontWeight: 600, color: "#0B1B33" }}>
                代理{" "}
                <span className="tabular-nums" style={{ fontWeight: 500, color: "#8c96a6", fontSize: 12 }}>
                  {summary.effectiveCount}/{listeners.length}
                </span>
              </span>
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

            <div className="routa-horizon-list">
              {listeners.length === 0 ? (
                <div style={{ fontSize: 12.5, color: "#8c96a6", padding: "12px 0" }}>
                  暂无本地代理端口
                </div>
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
                          background: isFailed ? "#C42B1C" : active ? "#0F7B0F" : "#CBD5E1",
                          flexShrink: 0,
                        }}
                      />
                      <div style={{ minWidth: 0 }}>
                        <span title={l.name} className="routa-ellipsis" style={{ fontSize: 13, fontWeight: 500, color: "#0B1B33" }}>
                          {l.name}
                        </span>
                        <span
                          className="tabular-nums"
                          style={{ fontSize: 11.5, color: "#8c96a6", whiteSpace: "nowrap", display: "block" }}
                        >
                          :{l.port} · {TYPE_LABEL[l.listener_type]}
                        </span>
                      </div>
                    </div>
                    <div style={{ display: "flex", alignItems: "center", gap: 10, flexShrink: 0 }}>
                      <span
                        className="tabular-nums"
                        style={{
                          fontSize: 12,
                          color: isFailed ? "#C42B1C" : active ? "#4b5668" : "#9aa5b5",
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
                        onChange={(checked) => saveListener.mutate({ ...l, user_enabled: checked })}
                      />
                    </div>
                  </div>
                );
                })
              )}
            </div>
          </div>

          {/* Column 3: Subscriptions Quota + Micro Stats */}
          <div className="routa-horizon-col routa-horizon-col-subs">
            <div className="routa-horizon-subs-top">
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                <span style={{ fontSize: 13.5, fontWeight: 600, color: "#0B1B33", whiteSpace: "nowrap" }}>
                  订阅配额
                </span>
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
                <div style={{ fontSize: 12.5, color: "#8c96a6", padding: "8px 0" }}>
                  暂无带流量配额信息的订阅
                </div>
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
                      <div style={{ display: "flex", justifyContent: "space-between", gap: 8, fontSize: 12 }}>
                        <span title={sub.name} className="routa-ellipsis" style={{ fontWeight: 500, color: "#3b4656" }}>
                          {sub.name}
                        </span>
                        <span
                          className="tabular-nums"
                          style={{
                            color: warn ? "#B45309" : "#647082",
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
                        stroke={warn ? "#D97706" : "#0071E6"}
                        orbitStroke="#eef2f7"
                      />
                    </div>
                  );
                })
              )}
            </div>

            <div className="routa-horizon-subs-bottom">
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, fontSize: 12.5 }}>
                <span style={{ color: "#647082", whiteSpace: "nowrap" }}>节点监测</span>
                <div style={{ display: "flex", alignItems: "center", gap: 5, whiteSpace: "nowrap" }}>
                  <span className="tabular-nums" style={{ fontWeight: 600, color: "#0B1B33" }}>
                    {monOk} 正常
                    {monDown > 0 && <span style={{ color: "#C42B1C" }}> · {monDown} 异常</span>}
                  </span>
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
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, fontSize: 12.5 }}>
                <span style={{ color: "#647082", whiteSpace: "nowrap" }}>活动连接</span>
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

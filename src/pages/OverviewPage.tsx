import { useEffect, useMemo, useState } from "react";
import { Button, Popover, Progress, Spin, Switch, Tooltip } from "@douyinfe/semi-ui-19";
import { IconChevronRight, IconRefresh } from "@douyinfe/semi-icons";
import { useNavigate } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { commands, type CaptureMode, type NodeRef } from "../bindings";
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
import { useAiApps, useDisableAiApp, useEnableAiApp } from "../api/aiApps";
import { useProcRouteStatus } from "../api/procroute";
import { visibleListeners } from "../lib/hidden";
import { formatBytes, formatRate } from "../lib/format";
import { nodeLabel } from "../lib/refs";
import {
  collectOverviewProblems,
  getHeroStateMeta,
  resolveOverviewSummary,
  TYPE_LABEL,
} from "../lib/overviewModel";
import { DualSparklineChart } from "../components/OverviewCharts";
import {
  CaptureModeSegment,
  CoreActionGroup,
  DefaultListenerPicker,
  ProblemsCapsule,
} from "../components/OverviewShared";
import { DelayBadge } from "../components/DelayBadge";
import { AdminRelaunchModal } from "../components/AdminRelaunchModal";
import { NodePickerModal } from "../components/NodePickerModal";
import { getWindowBodyContainer, InfoButton, PageFrame } from "../components/Primitives";
import { useApplyResult } from "../components/ApplyResultSnackbar";

export function OverviewPage() {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { showError, showMessage } = useApplyResult();

  const { data: model } = useModel();
  const { data: status } = useStatus();
  const { data: desktop } = useDesktopState();
  const { data: aiApps = [] } = useAiApps();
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
  const enableAiApp = useEnableAiApp();
  const disableAiApp = useDisableAiApp();
  const desktopMut = useDesktopMutation((fn: () => Promise<unknown>) => fn());

  const [pickingNode, setPickingNode] = useState(false);
  const [adminModal, setAdminModal] = useState(false);
  const [switchingMode, setSwitchingMode] = useState<CaptureMode | null>(null);
  const [probingMonitor, setProbingMonitor] = useState(false);
  const [confirmClearOpen, setConfirmClearOpen] = useState(false);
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

  const listeners = useMemo(() => (model ? visibleListeners(model) : []), [model]);
  const failedIds = useMemo(
    () => new Set((status?.failed_listeners ?? []).map((f) => f.id)),
    [status],
  );
  const effectiveIds = useMemo(
    () => new Set(status?.effective_listeners ?? []),
    [status],
  );

  const defaultListenerId =
    desktop?.system_listener_id ??
    desktop?.preferences.system_listener_id ??
    desktop?.preferences.listener_id ??
    null;

  const summary = useMemo(
    () =>
      resolveOverviewSummary({
        model,
        status,
        defaultListenerId,
      }),
    [model, status, defaultListenerId],
  );

  const connectionMode = desktop?.connection ?? null;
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
    () => aiApps.filter((a) => a.installed).slice(0, 4),
    [aiApps],
  );
  const effectiveAppCount = installedApps.filter(
    (a) => a.enabled && a.held.length === 0 && coreRunning,
  ).length;
  const issueAppCount = installedApps.filter((a) => a.enabled && a.held.length > 0).length;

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

  const coreBusy =
    coreCtrl.start.isPending || coreCtrl.stop.isPending || coreCtrl.restart.isPending;

  const handleSelectCapture = async (target: CaptureMode | null) => {
    if (target === "Tun" && desktop && !desktop.is_admin) {
      setAdminModal(true);
      return;
    }
    setSwitchingMode(target);
    try {
      if (target === "System" && summary.listener) {
        await desktopMut.mutateAsync(() => desktopApi.systemListener(summary.listener!.id));
      } else {
        await desktopMut.mutateAsync(() => desktopApi.connect(target));
      }
    } catch (e) {
      showError(errorMessage(e));
    } finally {
      setSwitchingMode(null);
    }
  };

  const handlePickDefaultListener = async (id: string) => {
    try {
      if (connectionMode === "System") {
        await desktopMut.mutateAsync(() => desktopApi.systemListener(id));
      } else if (desktop) {
        await desktopMut.mutateAsync(() =>
          desktopApi.preferences({
            ...desktop.preferences,
            listener_id: id,
            system_listener_id: id,
          }),
        );
      }
      showMessage("已切换默认接管入口", "success");
    } catch (e) {
      showError(errorMessage(e));
    }
  };

  const handlePickNode = async (node: NodeRef) => {
    if (!summary.exit) return;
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
      if (coreRunning) {
        testDelays.mutate([summary.exit.name]);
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
    } finally {
      setProbingMonitor(false);
    }
  };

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
          mihomo · :{model?.settings.controller_port ?? 9090}
        </span>
        <CoreActionGroup
          core={status?.core}
          busy={coreBusy}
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
            await refreshSub.mutateAsync(id);
          }}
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
    <PageFrame title="概览" maxWidth={1060} footer={footer}>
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
                  content="内核运行与系统接管互相独立；关闭系统代理和 TUN 后，本地代理端口与应用/进程分流规则仍可正常工作。"
                />
              </div>

              <CaptureModeSegment
                connectionMode={connectionMode}
                switchingMode={switchingMode}
                systemReason={summary.systemReason}
                tunReason={summary.tunReason}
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
                <div
                  title={summary.nodeLabel}
                  className="routa-ellipsis"
                  style={{
                    fontSize: compactHeight ? 19.5 : 22,
                    fontWeight: 600,
                    color: coreRunning ? "#0B1B33" : "#647082",
                    letterSpacing: "-0.02em",
                    lineHeight: 1.3,
                  }}
                >
                  {summary.nodeLabel}
                </div>
                <div
                  title={`${summary.sourceLabel || "当前出口"}${summary.strategyLabel ? ` · ${summary.strategyLabel}` : ""}`}
                  className="routa-ellipsis"
                  style={{ fontSize: 12.5, color: "#647082", marginTop: 3 }}
                >
                  {summary.sourceLabel || "当前出口"}
                  {summary.strategyLabel ? ` · ${summary.strategyLabel}` : ""}
                  {coreRunning && !connectionMode ? " · 仅本地端口生效" : ""}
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
                  content="系统代理与 TUN 统一经由此入口转发；右侧「切换节点」直接切换该入口绑定的出口节点"
                />
                <DefaultListenerPicker
                  current={summary.listener}
                  listeners={listeners}
                  onPick={(id) => void handlePickDefaultListener(id)}
                  compact
                />
              </div>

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
                      theme="light"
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
                          className="routa-btn-neutral"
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
                            resetTraffic.mutate();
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
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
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
                    onClick={() => navigate("/ai-apps")}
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
                onClick={() => navigate("/ai-apps")}
              >
                管理
              </Button>
            </div>

            <div style={{ flex: 1, display: "flex", flexDirection: "column", justifyContent: "space-between", gap: 6 }}>
              {installedApps.length === 0 ? (
                <div style={{ fontSize: 12.5, color: "#8c96a6", padding: "12px 0" }}>
                  暂未检测到已安装的 AI 应用
                </div>
              ) : (
                installedApps.map((app) => {
                  const nName = model && app.node ? nodeLabel(model, app.node) : "未选节点";
                  const hasIssue = app.enabled && app.held.length > 0;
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
                      {app.icon ? (
                        <img
                          src={app.icon}
                          alt=""
                          width={24}
                          height={24}
                          style={{ borderRadius: 6, flexShrink: 0 }}
                        />
                      ) : (
                        <span
                          style={{
                            width: 24,
                            height: 24,
                            borderRadius: 6,
                            background: "#eef5ff",
                            color: "#0071e6",
                            fontSize: 11,
                            fontWeight: 700,
                            display: "inline-flex",
                            alignItems: "center",
                            justifyContent: "center",
                            flexShrink: 0,
                          }}
                        >
                          {app.name.slice(0, 1).toUpperCase()}
                        </span>
                      )}
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0 }}>
                          <span className="routa-ellipsis" style={{ fontSize: 13, fontWeight: 600, color: "#0B1B33" }}>
                            {app.name}
                          </span>
                          {hasIssue && (
                            <button
                              type="button"
                              onClick={() => navigate("/ai-apps")}
                              style={{
                                border: "1px solid #fde68a",
                                background: "#fffbeb",
                                color: "#b45309",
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
                              规则冲突
                            </button>
                          )}
                        </div>
                        <span className="routa-ellipsis" style={{ fontSize: 11.5, color: "#8c96a6" }}>
                          {nName}
                        </span>
                      </div>

                      <span
                        className="tabular-nums"
                        style={{
                          minWidth: 42,
                          textAlign: "right",
                          fontSize: 11.5,
                          fontWeight: app.enabled ? 600 : 400,
                          color: hasIssue ? "#b45309" : app.enabled ? "#0F7B0F" : "#9aa5b5",
                          flexShrink: 0,
                          whiteSpace: "nowrap",
                        }}
                      >
                        {hasIssue ? "未生效" : app.enabled ? "生效中" : "直连"}
                      </span>

                      <Switch
                        size="small"
                        className={hasIssue ? "routa-switch-pending" : undefined}
                        aria-label={`${app.name} 代理开关`}
                        checked={app.enabled}
                        disabled={!coreRunning || enableAiApp.isPending || disableAiApp.isPending}
                        onChange={(checked) => {
                          if (checked) {
                            const fallbackNode = app.node ?? summary.selectedRef;
                            if (!fallbackNode) {
                              navigate("/ai-apps");
                              return;
                            }
                            enableAiApp.mutate(app.id, fallbackNode);
                          } else {
                            disableAiApp.mutate(app.id);
                          }
                        }}
                      />
                    </div>
                  );
                })
              )}
            </div>
          </div>

          {/* Column 2: Local Listeners */}
          <div className="routa-horizon-col routa-horizon-col-proxies">
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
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

            <div style={{ flex: 1, display: "flex", flexDirection: "column", justifyContent: "space-between", gap: 6 }}>
              {listeners.slice(0, 4).map((l) => {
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
              })}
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

      {pickingNode && summary.exit && (
        <NodePickerModal
          visible
          title={`切换节点 · ${summary.listener?.name ?? "默认代理"}`}
          value={summary.selectedRef}
          currentValue={summary.selectedRef}
          members={summary.groupMembers}
          hintText="单击卡片立即切换并生效"
          onCancel={() => setPickingNode(false)}
          onPick={(node) => void handlePickNode(node)}
        />
      )}

      <AdminRelaunchModal visible={adminModal} onCancel={() => setAdminModal(false)} />
    </PageFrame>
  );
}

import { useEffect, useMemo, useState } from "react";
import { Button, Empty, Modal, Toast, Typography } from "@douyinfe/semi-ui-19";
import { IconPlus, IconRefresh } from "@douyinfe/semi-icons";
import { useNavigate, useSearchParams } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import {
  commands,
  type AiAppConflict,
  type AiAppView,
  type DelayResult,
  type NodeRef,
  type ProcessRule,
} from "../bindings";
import { errorMessage, useCoreControl, useModel, useStatus } from "../api/client";
import {
  useAiApps,
  useDisableAiApp,
  useEnableAiApp,
  useLaunchAiApp,
} from "../api/aiApps";
import { desktopApi, useDesktopMutation, useDesktopState } from "../api/desktop";
import {
  useProcRouteInstall,
  useProcRouteRetry,
  useProcRouteStatus,
} from "../api/procroute";
import { fileName } from "../lib/processRule";
import { expandMembers, nodeLabel, proxyNameOf } from "../lib/refs";
import { ConfirmDeleteModal } from "../components/ConfirmModal";
import { NodePickerModal } from "../components/NodePickerModal";
import { ProcessRoutingAlerts } from "../components/ProcessRoutingAlerts";
import { getWindowBodyContainer, PageFrame } from "../components/Primitives";
import { useApplyResult } from "../components/ApplyResultSnackbar";
import { AppConfigModal } from "./ai/AppConfigModal";
import {
  deriveStatus,
  HiddenSection,
  type IssueActionKind,
  UninstalledSection,
  UnifiedActionModal,
  type CardProps,
} from "./ai/shared";
import { CardGlow } from "./ai/variants";
import "./ai/ai-cards.css";

export { UnifiedActionModal };

export function AiAppsPage() {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const qc = useQueryClient();
  const { showError } = useApplyResult();

  const { data: model } = useModel();
  const { data: status } = useStatus();
  const { data: desktop } = useDesktopState();
  const { data: aiApps = [] } = useAiApps();
  const { data: procroute } = useProcRouteStatus();
  const coreCtrl = useCoreControl();
  const enableAiApp = useEnableAiApp();
  const disableAiApp = useDisableAiApp();
  const launchAiApp = useLaunchAiApp();
  const procRouteInstall = useProcRouteInstall();
  const procRouteRetry = useProcRouteRetry();
  const desktopMut = useDesktopMutation((fn: () => Promise<unknown>) => fn());

  const [picking, setPicking] = useState<{
    app: AiAppView;
    intent: "pick-only" | "enable";
  } | null>(null);
  const [confirm, setConfirm] = useState<{
    app: AiAppView;
    conflicts: AiAppConflict[];
    showDisconnect: boolean;
    mode: "transfer" | "enable" | "disconnect-only";
    onCommit: () => Promise<void>;
  } | null>(null);
  const [configModal, setConfigModal] = useState<{
    open: boolean;
    editingApp: AiAppView | null;
    fromRule?: ProcessRule | null;
  }>({ open: false, editingApp: null, fromRule: null });
  const [deletingApp, setDeletingApp] = useState<AiAppView | null>(null);
  const [deletingBusy, setDeletingBusy] = useState(false);
  const [resettingApp, setResettingApp] = useState<AiAppView | null>(null);
  const [resettingBusy, setResettingBusy] = useState(false);

  const [busyAppIds, setBusyAppIds] = useState<Set<string>>(() => new Set());
  const [pendingDelayIds, setPendingDelayIds] = useState<Set<string>>(() => new Set());
  const [appDelays, setAppDelays] = useState<Record<string, DelayResult>>({});
  const [pendingNodes, setPendingNodes] = useState<Record<string, NodeRef>>({});

  useEffect(() => {
    const fromRuleId = searchParams.get("fromRule");
    if (fromRuleId && model) {
      const rule =
        model.process_routing.rules.find((r) => r.id === fromRuleId && !r.ai_app) ?? null;
      setConfigModal({ open: true, editingApp: null, fromRule: rule });
      setSearchParams({});
    }
  }, [searchParams, setSearchParams, model]);

  const setAppBusy = (id: string, on: boolean) => {
    setBusyAppIds((prev) => {
      const next = new Set(prev);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  };

  const setDelayBusy = (id: string, on: boolean) => {
    setPendingDelayIds((prev) => {
      const next = new Set(prev);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  };

  const coreRunning = status?.core === "Running";

  const visibleInstalled = useMemo(
    () =>
      aiApps
        .filter((a) => a.installed && !a.hidden)
        .map((a) => (a.node || !pendingNodes[a.id] ? a : { ...a, node: pendingNodes[a.id] })),
    [aiApps, pendingNodes],
  );
  const uninstalled = useMemo(
    () => aiApps.filter((a) => !a.installed && !a.hidden),
    [aiApps],
  );
  const hiddenBuiltins = useMemo(
    () => aiApps.filter((a) => a.hidden && a.source !== "custom"),
    [aiApps],
  );

  const statuses = useMemo(
    () =>
      new Map(
        visibleInstalled.map((a) => [
          a.id,
          deriveStatus(a, procroute?.actions, status?.core, procroute?.component),
        ]),
      ),
    [visibleInstalled, procroute?.actions, status?.core, procroute?.component],
  );

  const proxied = visibleInstalled.filter((a) => statuses.get(a.id)?.tone === "ok").length;
  const issues = visibleInstalled.filter((a) => {
    const t = statuses.get(a.id)?.tone;
    return t === "warn" || t === "error";
  }).length;

  const isNodeRefValid = (node: NodeRef | null | undefined): boolean => {
    if (!node) return true;
    if (!model) return true;
    return expandMembers(model, [node]).length > 0;
  };

  const guardAction = async (
    app: AiAppView,
    mode: "transfer" | "enable" | "disconnect-only",
    commit: () => Promise<void>,
  ) => {
    let conflicts: AiAppConflict[] = [];
    if (mode !== "disconnect-only") {
      setAppBusy(app.id, true);
      try {
        const res = await commands.aiAppConflicts(app.id);
        conflicts = res.status === "ok" ? res.data : [];
      } finally {
        setAppBusy(app.id, false);
      }
    }
    const skipPrompt = Boolean(desktop?.preferences.skip_ai_reset_prompt);
    const showDisconnect = app.running && app.reset_on_change && !skipPrompt;
    if (conflicts.length > 0 || showDisconnect) {
      setConfirm({
        app,
        conflicts,
        showDisconnect,
        mode: conflicts.length > 0 ? mode : "disconnect-only",
        onCommit: commit,
      });
      return;
    }
    await commit();
  };

  const probeAppDelay = async (appId: string, node: NodeRef, silentErrors = false) => {
    if (!model) return;
    const proxy = proxyNameOf(model, node);
    if (!proxy) return;
    setDelayBusy(appId, true);
    try {
      const res = await commands.testAiAppDelay(appId, proxy);
      if (res.status === "error") {
        if (!silentErrors) showError(res.error);
      } else {
        setAppDelays((prev) => ({ ...prev, [`${appId}:${proxy}`]: res.data }));
        qc.setQueryData(["aiDelay", appId, proxy], res.data);
      }
    } finally {
      setDelayBusy(appId, false);
    }
  };

  const doEnableApp = async (app: AiAppView, node: NodeRef) => {
    setAppBusy(app.id, true);
    try {
      await enableAiApp.mutateAsync(app.id, node);
      setPendingNodes((prev) => {
        if (!(app.id in prev)) return prev;
        const next = { ...prev };
        delete next[app.id];
        return next;
      });
      await qc.invalidateQueries({ queryKey: ["aiApps"] });
      Toast.success({ content: `已启用 ${app.name} 代理`, duration: 1.6, showClose: false });
      void probeAppDelay(app.id, node, true);
    } catch (e) {
      showError(errorMessage(e));
    } finally {
      setAppBusy(app.id, false);
    }
  };

  const doDisableApp = async (app: AiAppView) => {
    setAppBusy(app.id, true);
    try {
      await disableAiApp.mutateAsync(app.id);
      await qc.invalidateQueries({ queryKey: ["aiApps"] });
      Toast.info({ content: `已关闭 ${app.name} 代理`, duration: 1.6, showClose: false });
    } catch (e) {
      showError(errorMessage(e));
    } finally {
      setAppBusy(app.id, false);
    }
  };

  const doChangeAppNode = async (app: AiAppView, node: NodeRef) => {
    setAppBusy(app.id, true);
    try {
      if (app.enabled) {
        await enableAiApp.mutateAsync(app.id, node);
      } else if (app.rule_id) {
        await desktopMut.mutateAsync(() => desktopApi.changeNode(app.rule_id!, node));
      } else {
        setPendingNodes((prev) => ({ ...prev, [app.id]: node }));
        const manualNames = new Set(
          (model?.process_routing.rules ?? [])
            .filter((r) => !r.ai_app)
            .flatMap((r) => r.processes.map((p) => fileName(p.value).toLowerCase())),
        );
        const freeProcs = app.processes.filter((p) => !manualNames.has(p.toLowerCase()));
        if (freeProcs.length > 0) {
          await commands.saveProcessRule({
            id: `ai-${app.id}`,
            name: app.name,
            processes: freeProcs.map((p) => ({ kind: "Name", value: p })),
            learned: [],
            node,
            interface: app.interface ?? null,
            on_fault: app.on_fault,
            reset_on_change: app.reset_on_change,
            user_enabled: false,
            ai_app: app.id,
          });
        }
      }
      await Promise.all([
        qc.invalidateQueries({ queryKey: ["aiApps"] }),
        qc.invalidateQueries({ queryKey: ["model"] }),
      ]);
      Toast.success({ content: "已切换节点并应用", duration: 1.6, showClose: false });
      if (coreRunning || app.enabled) {
        void probeAppDelay(app.id, node, true);
      }
    } catch (e) {
      showError(errorMessage(e));
    } finally {
      setAppBusy(app.id, false);
    }
  };

  const handleToggle = (app: AiAppView, on: boolean) => {
    if (!on) {
      void guardAction(app, "disconnect-only", () => doDisableApp(app));
      return;
    }
    if (!app.node || !isNodeRefValid(app.node)) {
      setPicking({ app, intent: "enable" });
      return;
    }
    const targetNode = app.node;
    void guardAction(app, "enable", () => doEnableApp(app, targetNode));
  };

  const handleLaunch = async (app: AiAppView) => {
    setAppBusy(app.id, true);
    try {
      const outcome = await launchAiApp.mutateAsync(app.id);
      await qc.invalidateQueries({ queryKey: ["aiApps"] });
      if (outcome === "Focused") {
        Toast.info({ content: `已将 ${app.name} 窗口置于前台`, duration: 1.6, showClose: false });
      } else if (app.enabled) {
        Toast.success({ content: `已通过代理启动 ${app.name}`, duration: 1.8, showClose: false });
      } else {
        Toast.info({
          content: `已直接启动 ${app.name}（代理开关未开启）`,
          duration: 2,
          showClose: false,
        });
      }
    } catch (e) {
      showError(errorMessage(e));
    } finally {
      setAppBusy(app.id, false);
    }
  };

  const handlePicked = (app: AiAppView, intent: "pick-only" | "enable", node: NodeRef) => {
    setPicking(null);
    if (intent === "pick-only") {
      const skipPrompt = Boolean(desktop?.preferences.skip_ai_reset_prompt);
      if (app.enabled && app.running && app.reset_on_change && !skipPrompt) {
        setConfirm({
          app,
          conflicts: [],
          showDisconnect: true,
          mode: "disconnect-only",
          onCommit: () => doChangeAppNode(app, node),
        });
      } else {
        void doChangeAppNode(app, node);
      }
      return;
    }
    void guardAction(app, "enable", () => doEnableApp(app, node));
  };

  const handleIssueAction = (app: AiAppView, kind: IssueActionKind) => {
    if (kind === "transfer") {
      if (app.node) {
        const targetNode = app.node;
        void guardAction(app, "transfer", () => doEnableApp(app, targetNode));
      }
      return;
    }
    if (kind === "start-core") {
      coreCtrl.start.mutate();
      return;
    }
    if (kind === "fix-component") {
      if (procroute?.component === "Stopped" || typeof procroute?.component === "object") {
        procRouteRetry.mutate();
      } else {
        procRouteInstall.mutate();
      }
      return;
    }
    if (kind === "diagnostics") {
      navigate("/diagnostics");
    }
  };

  const doDeleteOrHide = async (app: AiAppView) => {
    const res = await commands.deleteOrHideAiApp(app.id);
    if (res.status === "error") {
      showError(res.error);
      return;
    }
    await Promise.all([
      qc.invalidateQueries({ queryKey: ["aiApps"] }),
      qc.invalidateQueries({ queryKey: ["model"] }),
      qc.invalidateQueries({ queryKey: ["procroute"] }),
    ]);
    if (app.source === "custom") {
      Toast.success({
        content: `已删除应用「${app.name}」`,
        duration: 1.6,
        showClose: false,
      });
    } else {
      Toast.info({
        content: `已隐藏内置应用「${app.name}」，可从底部恢复`,
        duration: 2,
        showClose: false,
      });
    }
  };

  const handleRemoveOrHide = (app: AiAppView) => {
    if (app.source === "custom") {
      setDeletingApp(app);
      return;
    }
    if (app.enabled && app.running) {
      void guardAction(app, "disconnect-only", () => doDeleteOrHide(app));
    } else {
      void doDeleteOrHide(app);
    }
  };

  const handleRestore = async (app: AiAppView) => {
    const res = await commands.restoreHiddenAiApp(app.id);
    if (res.status === "error") {
      showError(res.error);
      return;
    }
    await qc.invalidateQueries({ queryKey: ["aiApps"] });
    Toast.success({ content: `已恢复应用「${app.name}」`, duration: 1.6, showClose: false });
  };

  const handleTestDelay = async (app: AiAppView) => {
    if (!app.node || !coreRunning) return;
    await probeAppDelay(app.id, app.node, false);
  };

  const handleTestAllDelays = async () => {
    if (!coreRunning || !model) return;
    const targets = visibleInstalled.filter((a) => a.node && isNodeRefValid(a.node));
    if (targets.length === 0) {
      Toast.info({ content: "暂无已配置节点的应用", duration: 1.8, showClose: false });
      return;
    }
    Toast.success({
      content: `已发起 ${targets.length} 个应用的延迟测试`,
      duration: 1.6,
      showClose: false,
    });
    await Promise.all(targets.map((a) => handleTestDelay(a)));
  };

  const handleConfirmResetBuiltin = async () => {
    if (!resettingApp) return;
    setResettingBusy(true);
    try {
      const res = await commands.resetBuiltinAiApp(resettingApp.id);
      if (res.status === "error") {
        showError(res.error);
        return;
      }
      await Promise.all([
        qc.invalidateQueries({ queryKey: ["aiApps"] }),
        qc.invalidateQueries({ queryKey: ["model"] }),
        qc.invalidateQueries({ queryKey: ["procroute"] }),
      ]);
      Toast.success({
        content: `已恢复「${resettingApp.name}」默认配置`,
        duration: 1.6,
        showClose: false,
      });
      setResettingApp(null);
    } finally {
      setResettingBusy(false);
    }
  };

  const subtitle =
    visibleInstalled.length === 0
      ? "点击右上角添加应用，或从进程分流转换"
      : issues > 0
        ? `${visibleInstalled.length} 个应用 · ${proxied} 个已加速 · ${issues} 个需处理`
        : `${visibleInstalled.length} 个应用 · ${proxied} 个已加速`;

  return (
    <PageFrame
      title="应用"
      subtitle={subtitle}
      extra={
        <>
          <Button
            className="routa-btn-neutral"
            icon={<IconRefresh />}
            loading={pendingDelayIds.size > 0}
            disabled={!coreRunning}
            onClick={() => void handleTestAllDelays()}
          >
            全部测速
          </Button>
          <Button
            theme="solid"
            type="primary"
            icon={<IconPlus />}
            onClick={() => setConfigModal({ open: true, editingApp: null, fromRule: null })}
          >
            添加应用
          </Button>
        </>
      }
    >
      <div style={{ display: "flex", flexDirection: "column", gap: 22, paddingBottom: 24 }}>
        <ProcessRoutingAlerts />

        {visibleInstalled.length === 0 ? (
          <div
            style={{
              padding: "48px 20px",
              background: "#ffffff",
              borderRadius: 14,
              border: "1px solid #e4e9f2",
            }}
          >
            <Empty description="暂未检测到已安装的应用，可点击右上角「添加应用」手动配置" />
          </div>
        ) : (
          <div
            className="v2-grid"
            style={{ gridTemplateColumns: "repeat(auto-fill, minmax(268px, 1fr))" }}
          >
            {visibleInstalled.map((app) => {
              const nodeText = model && app.node ? nodeLabel(model, app.node) : "";
              const proxyKey = model && app.node ? proxyNameOf(model, app.node) : null;
              const delay = proxyKey
                ? (appDelays[`${app.id}:${proxyKey}`] ??
                  qc.getQueryData<DelayResult>(["aiDelay", app.id, proxyKey]) ??
                  status?.delays[proxyKey])
                : undefined;

              const props: CardProps = {
                app,
                status: statuses.get(app.id)!,
                delay,
                busy: busyAppIds.has(app.id),
                delayPending: pendingDelayIds.has(app.id),
                coreRunning,
                nodeText,
                nodeValid: isNodeRefValid(app.node),
                onToggle: (on) => handleToggle(app, on),
                onLaunch: () => void handleLaunch(app),
                onPickNode: () => setPicking({ app, intent: "pick-only" }),
                onTestDelay: () => void handleTestDelay(app),
                onIssueAction: (kind) => handleIssueAction(app, kind),
                onEdit: () => setConfigModal({ open: true, editingApp: app, fromRule: null }),
                onReset:
                  app.source !== "custom" && app.customized
                    ? () => setResettingApp(app)
                    : undefined,
                onRemoveOrHide: () => handleRemoveOrHide(app),
              };
              return <CardGlow key={app.id} {...props} />;
            })}
          </div>
        )}

        <UninstalledSection
          apps={uninstalled}
          onDownload={(app) => {
            Toast.info({ content: `正在前往 ${app.name} 官方下载页`, duration: 2.2 });
            void commands.openAiAppDownload(app.id).then((r) => {
              if (r.status === "error") showError(errorMessage(r.error));
            });
          }}
        />

        <HiddenSection
          apps={hiddenBuiltins}
          onRestore={(app) => void handleRestore(app)}
        />
      </div>

      {configModal.open && (
        <AppConfigModal
          visible
          editingApp={configModal.editingApp}
          fromRule={configModal.fromRule}
          onSaved={(savedId, _converted, preselectedNode, enabledNow) => {
            if (preselectedNode) {
              setPendingNodes((prev) => ({ ...prev, [savedId]: preselectedNode }));
              if (enabledNow) {
                void probeAppDelay(savedId, preselectedNode, true);
              }
            }
          }}
          onCancel={() => setConfigModal({ open: false, editingApp: null, fromRule: null })}
        />
      )}

      {picking && (
        <NodePickerModal
          visible
          title={`选择节点 · ${picking.app.name}`}
          value={picking.app.node}
          onCancel={() => setPicking(null)}
          onPick={(node) => handlePicked(picking.app, picking.intent, node)}
        />
      )}

      {confirm && (
        <UnifiedActionModal
          visible
          app={confirm.app}
          conflicts={confirm.conflicts}
          showDisconnect={confirm.showDisconnect}
          mode={confirm.mode}
          onCancel={() => setConfirm(null)}
          onConfirm={(dontAsk) => {
            const act = confirm.onCommit;
            setConfirm(null);
            if (dontAsk && desktop) {
              void desktopMut.mutateAsync(() =>
                desktopApi.preferences({
                  ...desktop.preferences,
                  skip_ai_reset_prompt: true,
                }),
              );
            }
            void act();
          }}
        />
      )}

      {deletingApp && (
        <ConfirmDeleteModal
          visible
          loading={deletingBusy}
          text={`确定删除自定义应用「${deletingApp.name}」吗？它的代理规则也会一并移除。`}
          onConfirm={async () => {
            setDeletingBusy(true);
            try {
              await doDeleteOrHide(deletingApp);
              setDeletingApp(null);
            } finally {
              setDeletingBusy(false);
            }
          }}
          onCancel={() => setDeletingApp(null)}
        />
      )}

      {resettingApp && (
        <Modal
          visible
          title={`恢复默认 · ${resettingApp.name}`}
          width={420}
          className="routa-fixed-modal"
          getPopupContainer={getWindowBodyContainer}
          onCancel={resettingBusy ? undefined : () => setResettingApp(null)}
          footer={
            <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
              <Button
                className="routa-btn-neutral"
                disabled={resettingBusy}
                onClick={() => setResettingApp(null)}
              >
                取消
              </Button>
              <Button
                theme="solid"
                type="primary"
                loading={resettingBusy}
                onClick={() => void handleConfirmResetBuiltin()}
              >
                确认恢复
              </Button>
            </div>
          }
        >
          <Typography.Text style={{ lineHeight: 1.6 }}>
            将还原「{resettingApp.name}」的名称、启动程序、关联进程、测速地址及高级选项为内置默认值，已选出口节点与代理开关状态会保留。
          </Typography.Text>
        </Modal>
      )}
    </PageFrame>
  );
}

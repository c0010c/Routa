import { useEffect, useMemo, useRef, useState } from "react";
import { Button, Empty, Modal, Toast, Typography } from "@douyinfe/semi-ui-19";
import { IconPlus, IconRefresh } from "@douyinfe/semi-icons";
import { useNavigate, useSearchParams } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import {
  commands,
  type AppConflict,
  type AppView,
  type ComponentState,
  type CoreState,
  type DelayResult,
  type NodeRef,
  type ProcessRule,
} from "../bindings";
import { errorMessage, useCoreControl, useModel, useStatus } from "../api/client";
import {
  useApps,
  useDisableApp,
  useEnableApp,
  useLaunchApp,
} from "../api/apps";
import { desktopApi, useDesktopMutation, useDesktopState } from "../api/desktop";
import {
  useProcRouteInstall,
  useProcRouteRetry,
  useProcRouteStatus,
} from "../api/procroute";
import { fileName } from "../lib/processRule";
import { expandMembers, nodeKey, nodeLabel, proxyNameOf } from "../lib/refs";
import { ConfirmDeleteModal } from "../components/ConfirmModal";
import { NodePickerModal } from "../components/NodePickerModal";
import { ProcessRoutingAlerts } from "../components/ProcessRoutingAlerts";
import { getWindowBodyContainer, InlineAlert, PageFrame } from "../components/Primitives";
import { useApplyResult } from "../components/ApplyResultSnackbar";
import { AppConfigModal } from "./apps/AppConfigModal";
import {
  deriveStatus,
  HiddenSection,
  type IssueActionKind,
  UninstalledSection,
  UnifiedActionModal,
  type CardProps,
} from "./apps/shared";
import { CardGlow } from "./apps/variants";
import "./apps/app-cards.css";

export { UnifiedActionModal };

/** Pre-launch readiness guard for Block-protected apps when core or routing component is unavailable. */
function LaunchBlockedModal({
  visible,
  app,
  coreState,
  componentState,
  onCancel,
  onFixAndLaunch,
  onOpenDiagnostics,
}: {
  visible: boolean;
  app: AppView;
  coreState: CoreState | undefined;
  componentState: ComponentState | undefined;
  onCancel: () => void;
  onFixAndLaunch: () => void;
  onOpenDiagnostics: () => void;
}) {
  const coreStopped = coreState !== "Running";
  const coreStarting = coreState === "Starting";
  const compNotReady = componentState !== "Running";
  const canFixComp =
    componentState === "NotInstalled" ||
    componentState === "Stopped" ||
    componentState === "NeedsUpdate";
  const canAutoFix = !compNotReady || canFixComp;

  const compReason =
    componentState === "OwnedByOtherUser"
      ? "进程分流组件被其他系统用户占用"
      : typeof componentState === "object" && componentState !== null && "Error" in componentState
        ? "进程分流组件异常"
        : "进程分流组件未就绪";

  const reason =
    coreStopped && compNotReady
      ? `${coreStarting ? "mihomo 内核正在启动" : "mihomo 内核未运行"}且${compReason}`
      : coreStopped
        ? coreStarting
          ? "mihomo 内核正在启动"
          : "mihomo 内核未运行"
        : compReason;

  const primaryLabel = !canAutoFix
    ? "查看故障诊断"
    : coreStopped && compNotReady
      ? "恢复代理服务并启动"
      : coreStopped
        ? "启动内核并启动应用"
        : "修复组件并启动应用";

  return (
    <Modal
      visible={visible}
      title={`代理未就绪 · ${app.name}`}
      onCancel={onCancel}
      width={460}
      className="routa-fixed-modal routa-modal-h-delete"
      getPopupContainer={getWindowBodyContainer}
      footer={
        <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
          <Button className="routa-btn-neutral" onClick={onCancel}>
            取消
          </Button>
          <Button
            theme="solid"
            type="primary"
            onClick={canAutoFix ? onFixAndLaunch : onOpenDiagnostics}
          >
            {primaryLabel}
          </Button>
        </div>
      }
    >
      <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        <InlineAlert
          type="warning"
          description={`「${app.name}」已开启代理不可用时阻断联网，当前${reason}，直接启动将无法联网。`}
        />
        <Typography.Text type="secondary" size="small" style={{ lineHeight: 1.65 }}>
          {canAutoFix
            ? `点击「${primaryLabel}」将先恢复代理服务，就绪后自动经由所选节点启动 ${app.name}，全程防止裸连。`
            : componentState === "OwnedByOtherUser"
              ? "当前分流组件正被其他系统用户占用，请前往故障诊断排查后再启动应用。"
              : "当前组件状态无法自动修复，请前往故障诊断排查后再启动应用。"}
        </Typography.Text>
      </div>
    </Modal>
  );
}

export function AppsPage() {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const qc = useQueryClient();
  const { showError } = useApplyResult();

  const { data: model } = useModel();
  const { data: status } = useStatus();
  const { data: desktop } = useDesktopState();
  const { data: apps = [] } = useApps();
  const { data: procroute } = useProcRouteStatus();
  const coreCtrl = useCoreControl();
  const enableApp = useEnableApp({ errorFeedback: "local" });
  const disableApp = useDisableApp({ errorFeedback: "local" });
  const launchApp = useLaunchApp({ errorFeedback: "local" });
  const procRouteInstall = useProcRouteInstall();
  const procRouteRetry = useProcRouteRetry();
  const procRouteInstallLocal = useProcRouteInstall({ errorFeedback: "local" });
  const procRouteRetryLocal = useProcRouteRetry({ errorFeedback: "local" });
  const desktopMut = useDesktopMutation((fn: () => Promise<unknown>) => fn());

  const [picking, setPicking] = useState<{
    app: AppView;
    intent: "pick-only" | "enable" | "enable-and-launch";
  } | null>(null);
  const [confirm, setConfirm] = useState<{
    app: AppView;
    conflicts: AppConflict[];
    showDisconnect: boolean;
    mode: "transfer" | "enable" | "enable-and-launch" | "disconnect-only";
    onCommit: () => Promise<void>;
  } | null>(null);
  const [launchGuard, setLaunchGuard] = useState<{ app: AppView; node: NodeRef } | null>(null);
  const [pendingAutoLaunch, setPendingAutoLaunch] = useState<{
    appId: string;
    node: NodeRef;
  } | null>(null);
  const [fixingAutoLaunch, setFixingAutoLaunch] = useState(false);
  const [configModal, setConfigModal] = useState<{
    open: boolean;
    editingApp: AppView | null;
    fromRule?: ProcessRule | null;
  }>({ open: false, editingApp: null, fromRule: null });
  const [deletingApp, setDeletingApp] = useState<AppView | null>(null);
  const [deletingBusy, setDeletingBusy] = useState(false);
  const [resettingApp, setResettingApp] = useState<AppView | null>(null);
  const [resettingBusy, setResettingBusy] = useState(false);

  const [busyAppIds, setBusyAppIds] = useState<Set<string>>(() => new Set());
  const [pendingDelayIds, setPendingDelayIds] = useState<Set<string>>(() => new Set());
  const [appDelays, setAppDelays] = useState<Record<string, DelayResult>>({});
  const [pendingNodes, setPendingNodes] = useState<Record<string, NodeRef>>({});

  useEffect(() => {
    const fromRuleId = searchParams.get("fromRule");
    if (fromRuleId && model) {
      const rule =
        model.process_routing.rules.find((r) => r.id === fromRuleId && !r.app_id) ?? null;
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
      apps
        .filter((a) => a.installed && !a.hidden)
        .map((a) => (a.node || !pendingNodes[a.id] ? a : { ...a, node: pendingNodes[a.id] })),
    [apps, pendingNodes],
  );
  const uninstalled = useMemo(
    () => apps.filter((a) => !a.installed && !a.hidden),
    [apps],
  );
  const hiddenBuiltins = useMemo(
    () => apps.filter((a) => a.hidden && a.source !== "custom"),
    [apps],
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
    app: AppView,
    mode: "transfer" | "enable" | "enable-and-launch" | "disconnect-only",
    commit: () => Promise<void>,
  ) => {
    let conflicts: AppConflict[] = [];
    if (mode !== "disconnect-only") {
      setAppBusy(app.id, true);
      try {
        const res = await commands.appConflicts(app.id);
        conflicts = res.status === "ok" ? res.data : [];
      } finally {
        setAppBusy(app.id, false);
      }
    }
    const skipPrompt = Boolean(desktop?.preferences.skip_app_reset_prompt);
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
      const res = await commands.testAppDelay(appId, proxy);
      if (res.status === "error") {
        if (!silentErrors) showError(res.error);
      } else {
        setAppDelays((prev) => ({ ...prev, [`${appId}:${proxy}`]: res.data }));
        qc.setQueryData(["appDelay", appId, proxy], res.data);
      }
    } finally {
      setDelayBusy(appId, false);
    }
  };

  const doEnableApp = async (app: AppView, node: NodeRef) => {
    setAppBusy(app.id, true);
    try {
      await enableApp.mutateAsync(app.id, node);
      setPendingNodes((prev) => {
        if (!(app.id in prev)) return prev;
        const next = { ...prev };
        delete next[app.id];
        return next;
      });
      await qc.invalidateQueries({ queryKey: ["apps"] });
      Toast.success({ content: `已启用 ${app.name} 代理`, duration: 1.6, showClose: false });
      void probeAppDelay(app.id, node, true);
    } catch (e) {
      showError(errorMessage(e));
    } finally {
      setAppBusy(app.id, false);
    }
  };

  const doDisableApp = async (app: AppView) => {
    setAppBusy(app.id, true);
    try {
      await disableApp.mutateAsync(app.id);
      await qc.invalidateQueries({ queryKey: ["apps"] });
      Toast.info({ content: `已关闭 ${app.name} 代理`, duration: 1.6, showClose: false });
    } catch (e) {
      showError(errorMessage(e));
    } finally {
      setAppBusy(app.id, false);
    }
  };

  const doLaunchOnly = async (app: AppView) => {
    setAppBusy(app.id, true);
    try {
      const outcome = await launchApp.mutateAsync(app.id);
      await qc.invalidateQueries({ queryKey: ["apps"] });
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

  const doEnableAndLaunch = async (app: AppView, node: NodeRef) => {
    setAppBusy(app.id, true);
    try {
      await enableApp.mutateAsync(app.id, node);
      setPendingNodes((prev) => {
        if (!(app.id in prev)) return prev;
        const next = { ...prev };
        delete next[app.id];
        return next;
      });
      const outcome = await launchApp.mutateAsync(app.id);
      await qc.invalidateQueries({ queryKey: ["apps"] });
      if (outcome === "Focused") {
        Toast.info({ content: `已将 ${app.name} 窗口置于前台`, duration: 1.6, showClose: false });
      } else {
        Toast.success({
          content: `已开启代理并启动 ${app.name}`,
          duration: 1.8,
          showClose: false,
        });
      }
      void probeAppDelay(app.id, node, true);
    } catch (e) {
      await qc.invalidateQueries({ queryKey: ["apps"] });
      showError(errorMessage(e));
    } finally {
      setAppBusy(app.id, false);
    }
  };

  const continueProtectedLaunch = async (app: AppView, node: NodeRef) => {
    setAppBusy(app.id, true);
    let conflicts: AppConflict[] = [];
    try {
      const res = await commands.appConflicts(app.id);
      conflicts = res.status === "ok" ? res.data : [];
    } finally {
      setAppBusy(app.id, false);
    }

    if (conflicts.length > 0) {
      setConfirm({
        app,
        conflicts,
        showDisconnect: false,
        mode: "enable-and-launch",
        onCommit: () => doEnableAndLaunch(app, node),
      });
      return;
    }

    const needsEnableOrNode =
      !app.enabled || !app.node || nodeKey(app.node) !== nodeKey(node) || app.held.length > 0;
    if (needsEnableOrNode) {
      await doEnableAndLaunch(app, node);
      return;
    }
    await doLaunchOnly(app);
  };

  const continueLaunchRef = useRef(continueProtectedLaunch);
  continueLaunchRef.current = continueProtectedLaunch;

  /** Continue protected launch once a valid node is known (checks runtime readiness & conflicts). */
  const proceedProtectedLaunch = (app: AppView, node: NodeRef) => {
    if (status?.core !== "Running" || procroute?.component !== "Running") {
      setLaunchGuard({ app, node });
      return;
    }
    void continueProtectedLaunch(app, node);
  };

  // Auto-resume protected launch as soon as core & component recover from LaunchBlockedModal
  useEffect(() => {
    if (!pendingAutoLaunch) return;
    if (status?.core === "Running" && procroute?.component === "Running") {
      const { appId, node } = pendingAutoLaunch;
      setPendingAutoLaunch(null);
      const target = visibleInstalled.find((a) => a.id === appId);
      if (!target) return;
      void continueLaunchRef.current(target, node);
      return;
    }
    if (fixingAutoLaunch) return;

    const coreCrashed =
      typeof status?.core === "object" && status.core !== null && "Crashed" in status.core;
    const compUnfixable =
      procroute?.component === "OwnedByOtherUser" ||
      (typeof procroute?.component === "object" &&
        procroute.component !== null &&
        "Error" in procroute.component);
    if (coreCrashed || compUnfixable) {
      setPendingAutoLaunch(null);
      showError(
        coreCrashed
          ? "mihomo 内核启动失败，请前往故障诊断排查"
          : "进程分流组件状态异常，请前往故障诊断排查",
      );
    }
  }, [
    pendingAutoLaunch,
    fixingAutoLaunch,
    status?.core,
    procroute?.component,
    visibleInstalled,
    showError,
  ]);

  // Safety timeout so an unresponsive recovery never leaves a card stuck in busy state
  useEffect(() => {
    if (!pendingAutoLaunch || fixingAutoLaunch) return;
    const timer = window.setTimeout(() => {
      setPendingAutoLaunch(null);
      showError("代理服务未能在预期时间内就绪，请检查状态后重试");
    }, 15_000);
    return () => window.clearTimeout(timer);
  }, [pendingAutoLaunch, fixingAutoLaunch, showError]);

  const handleFixAndLaunch = async (app: AppView, node: NodeRef) => {
    setLaunchGuard(null);
    setPendingAutoLaunch({ appId: app.id, node });
    setFixingAutoLaunch(true);
    try {
      const tasks: Promise<unknown>[] = [];
      if (status?.core !== "Running" && status?.core !== "Starting") {
        tasks.push(coreCtrl.start.mutateAsync());
      }
      if (procroute?.component === "Stopped") {
        tasks.push(procRouteRetryLocal.mutateAsync());
      } else if (
        procroute?.component === "NotInstalled" ||
        procroute?.component === "NeedsUpdate"
      ) {
        tasks.push(procRouteInstallLocal.mutateAsync());
      }
      if (tasks.length > 0) {
        await Promise.all(tasks);
      }
      await Promise.all([
        qc.invalidateQueries({ queryKey: ["status"] }),
        qc.invalidateQueries({ queryKey: ["procroute"] }),
      ]);
    } catch (e) {
      setPendingAutoLaunch(null);
      showError(errorMessage(e));
    } finally {
      setFixingAutoLaunch(false);
    }
  };

  const doChangeAppNode = async (app: AppView, node: NodeRef) => {
    setAppBusy(app.id, true);
    try {
      if (app.enabled) {
        await enableApp.mutateAsync(app.id, node);
      } else if (app.rule_id) {
        await desktopMut.mutateAsync(() => desktopApi.changeNode(app.rule_id!, node));
      } else {
        setPendingNodes((prev) => ({ ...prev, [app.id]: node }));
        const manualNames = new Set(
          (model?.process_routing.rules ?? [])
            .filter((r) => !r.app_id)
            .flatMap((r) => r.processes.map((p) => fileName(p.value).toLowerCase())),
        );
        const freeProcs = app.processes.filter((p) => !manualNames.has(p.toLowerCase()));
        if (freeProcs.length > 0) {
          await commands.saveProcessRule({
            id: `app-${app.id}`,
            name: app.name,
            processes: freeProcs.map((p) => ({ kind: "Name", value: p })),
            learned: [],
            node,
            interface: app.interface ?? null,
            on_fault: app.on_fault,
            reset_on_change: app.reset_on_change,
            user_enabled: false,
            app_id: app.id,
          });
        }
      }
      await Promise.all([
        qc.invalidateQueries({ queryKey: ["apps"] }),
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

  const handleToggle = (app: AppView, on: boolean) => {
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

  /**
   * 方案 B：安全引导式一键闭环
   * - 运行中：直接切到前台；
   * - on_fault === 'Direct'：按当前开关状态启动（未开代理则直连启动）；
   * - on_fault === 'Block'：主按钮绝不裸连，依次校验有效节点 → 代理服务就绪 → 开启代理/移交冲突 → 启动应用。
   */
  const handleLaunch = (app: AppView) => {
    if (app.running || app.on_fault !== "Block") {
      void doLaunchOnly(app);
      return;
    }
    if (!app.node || !isNodeRefValid(app.node)) {
      setPicking({ app, intent: "enable-and-launch" });
      return;
    }
    proceedProtectedLaunch(app, app.node);
  };

  const handlePicked = (
    app: AppView,
    intent: "pick-only" | "enable" | "enable-and-launch",
    node: NodeRef,
  ) => {
    setPicking(null);
    if (intent === "pick-only") {
      const skipPrompt = Boolean(desktop?.preferences.skip_app_reset_prompt);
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
    if (intent === "enable-and-launch") {
      proceedProtectedLaunch(app, node);
      return;
    }
    void guardAction(app, "enable", () => doEnableApp(app, node));
  };

  const handleIssueAction = (app: AppView, kind: IssueActionKind) => {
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

  const doDeleteOrHide = async (app: AppView) => {
    const res = await commands.deleteOrHideApp(app.id);
    if (res.status === "error") {
      showError(res.error);
      return;
    }
    await Promise.all([
      qc.invalidateQueries({ queryKey: ["apps"] }),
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

  const handleRemoveOrHide = (app: AppView) => {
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

  const handleRestore = async (app: AppView) => {
    const res = await commands.restoreHiddenApp(app.id);
    if (res.status === "error") {
      showError(res.error);
      return;
    }
    await qc.invalidateQueries({ queryKey: ["apps"] });
    Toast.success({ content: `已恢复应用「${app.name}」`, duration: 1.6, showClose: false });
  };

  const handleTestDelay = async (app: AppView) => {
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
      const res = await commands.resetBuiltinApp(resettingApp.id);
      if (res.status === "error") {
        showError(res.error);
        return;
      }
      await Promise.all([
        qc.invalidateQueries({ queryKey: ["apps"] }),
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
                  qc.getQueryData<DelayResult>(["appDelay", app.id, proxyKey]) ??
                  status?.delays[proxyKey])
                : undefined;

              const props: CardProps = {
                app,
                status: statuses.get(app.id)!,
                delay,
                busy: busyAppIds.has(app.id) || pendingAutoLaunch?.appId === app.id,
                delayPending: pendingDelayIds.has(app.id),
                coreRunning,
                nodeText,
                nodeValid: isNodeRefValid(app.node),
                onToggle: (on) => handleToggle(app, on),
                onLaunch: () => handleLaunch(app),
                onDirectLaunch: () => void doLaunchOnly(app),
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
            void commands.openAppDownload(app.id).then((r) => {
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
          title={
            picking.intent === "enable-and-launch"
              ? `选择节点并启动 · ${picking.app.name}`
              : `选择节点 · ${picking.app.name}`
          }
          value={picking.app.node}
          hintText={
            picking.intent === "enable-and-launch"
              ? "单击卡片将自动开启代理并启动应用"
              : "单击卡片立即选用"
          }
          onCancel={() => setPicking(null)}
          onPick={(node) => handlePicked(picking.app, picking.intent, node)}
        />
      )}

      {launchGuard && (
        <LaunchBlockedModal
          visible
          app={launchGuard.app}
          coreState={status?.core}
          componentState={procroute?.component}
          onCancel={() => setLaunchGuard(null)}
          onFixAndLaunch={() => void handleFixAndLaunch(launchGuard.app, launchGuard.node)}
          onOpenDiagnostics={() => {
            setLaunchGuard(null);
            navigate("/diagnostics");
          }}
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
                  skip_app_reset_prompt: true,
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

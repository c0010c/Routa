import { useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button, Card, Empty, Modal, Toast, Typography } from "@douyinfe/semi-ui-19";
import { IconPlus, IconRefresh } from "@douyinfe/semi-icons";
import { useNavigate, useSearchParams } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import {
  commands,
  type AppConflict,
  type AppView,
  type ComponentState,
  type CoreState,
  type NodeRef,
  type RuleTarget,
  type ProcessRule,
} from "../bindings";
import { errorMessage, useCoreControl, useModel, useStatus, useTestDelays } from "../api/client";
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
import { nodeKey, nodeLabel, proxyNameOf } from "../lib/refs";
import { ConfirmDeleteModal } from "../components/ConfirmModal";
import { FilterBar, FilterEmptyState, normalizeSearchPath } from "../components/FilterBar";
import { NodePickerModal } from "../components/NodePickerModal";
import { ProcessRoutingStatusPill } from "../components/ProcessRoutingAlerts";
import { InlineAlert, modalFixedProps, PageFrame } from "../components/Primitives";
import { useApplyResult } from "../components/ApplyResultSnackbar";
import { AppConfigModal } from "./apps/AppConfigModal";
import {
  deriveStatus,
  HiddenSection,
  isAppNodeValid,
  type IssueActionKind,
  UninstalledSection,
  UnifiedActionModal,
  type CardProps,
} from "./apps/shared";
import { AppCardGrid } from "./apps/AppCardGrid";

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
  const { t } = useTranslation("apps");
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
      ? t("launchBlocked.compOwned")
      : typeof componentState === "object" && componentState !== null && "Error" in componentState
        ? t("launchBlocked.compError")
        : t("launchBlocked.compNotReady");

  const reason =
    coreStopped && compNotReady
      ? coreStarting
        ? t("launchBlocked.coreStartingAndComp", { compReason })
        : t("launchBlocked.coreStoppedAndComp", { compReason })
      : coreStopped
        ? coreStarting
          ? t("launchBlocked.coreStarting")
          : t("launchBlocked.coreStopped")
        : compReason;

  const primaryLabel = !canAutoFix
    ? t("launchBlocked.actionDiagnostics")
    : coreStopped && compNotReady
      ? t("launchBlocked.actionRestoreBoth")
      : coreStopped
        ? t("launchBlocked.actionStartCore")
        : t("launchBlocked.actionFixComp");

  return (
    <Modal
      visible={visible}
      title={t("launchBlocked.title", { name: app.name })}
      onCancel={onCancel}
      width={460}
      {...modalFixedProps("delete")}
      footer={
        <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
          <Button onClick={onCancel}>
            {t("actions.cancel")}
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
          description={t("launchBlocked.alert", { name: app.name, reason })}
        />
        <Typography.Text type="secondary" size="small" style={{ lineHeight: 1.65 }}>
          {canAutoFix
            ? t("launchBlocked.hintAutoFix", { action: primaryLabel, name: app.name })
            : componentState === "OwnedByOtherUser"
              ? t("launchBlocked.hintOwned")
              : t("launchBlocked.hintUnfixable")}
        </Typography.Text>
      </div>
    </Modal>
  );
}

export function AppsPage() {
  const { t } = useTranslation("apps");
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
  const testDelays = useTestDelays();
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
  const [search, setSearch] = useState("");
  const [pinHost, setPinHost] = useState<HTMLDivElement | null>(null);
  const deferredSearch = useDeferredValue(search);
  const [filterTab, setFilterTab] = useState<"all" | "enabled" | "issues" | "disabled">("all");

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

  const coreRunning = status?.core === "Running";

  const visibleInstalled = useMemo(
    () => apps.filter(a => a.installed && !a.hidden),
    [apps],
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
    [visibleInstalled, procroute?.actions, status?.core, procroute?.component, t],
  );

  const isAppIssue = (a: AppView): boolean => {
    const tone = statuses.get(a.id)?.tone;
    return (
      tone === "warn" ||
      tone === "error" ||
      (a.enabled && a.target !== "Direct" && !isAppNodeValid(model, a))
    );
  };

  const routed = visibleInstalled.filter(
    (a) => statuses.get(a.id)?.tone === "ok" && !isAppIssue(a),
  ).length;
  const issues = visibleInstalled.filter(isAppIssue).length;

  const normQuery = normalizeSearchPath(deferredSearch.trim());
  const hasSearch = Boolean(normQuery);

  const matchesAppQuery = (a: AppView): boolean => {
    if (!normQuery) return true;
    const nodeText =
      a.target === "Direct"
        ? t("direct")
        : model && a.node
          ? nodeLabel(model, a.node)
          : "";
    return (
      normalizeSearchPath(a.name).includes(normQuery) ||
      (Boolean(a.launch_path) && normalizeSearchPath(a.launch_path!).includes(normQuery)) ||
      a.processes.some((p) => normalizeSearchPath(p).includes(normQuery)) ||
      (Boolean(nodeText) && normalizeSearchPath(nodeText).includes(normQuery))
    );
  };

  const searchMatchedInstalled = useMemo(
    () => (hasSearch ? visibleInstalled.filter(matchesAppQuery) : visibleInstalled),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [visibleInstalled, hasSearch, normQuery, model, t],
  );

  const filterCounts = useMemo(
    () => ({
      all: searchMatchedInstalled.length,
      enabled: searchMatchedInstalled.filter((a) => a.enabled).length,
      issues: searchMatchedInstalled.filter(isAppIssue).length,
      disabled: searchMatchedInstalled.filter((a) => !a.enabled).length,
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [searchMatchedInstalled, statuses, model],
  );

  const shownInstalled = useMemo(() => {
    if (filterTab === "enabled") return searchMatchedInstalled.filter((a) => a.enabled);
    if (filterTab === "issues") return searchMatchedInstalled.filter(isAppIssue);
    if (filterTab === "disabled") return searchMatchedInstalled.filter((a) => !a.enabled);
    return searchMatchedInstalled;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchMatchedInstalled, filterTab, statuses, model]);

  const shownUninstalled = useMemo(
    () =>
      filterTab !== "all"
        ? []
        : hasSearch
          ? uninstalled.filter(matchesAppQuery)
          : uninstalled,
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [uninstalled, filterTab, hasSearch, normQuery, model, t],
  );

  const shownHidden = useMemo(
    () =>
      filterTab !== "all"
        ? []
        : hasSearch
          ? hiddenBuiltins.filter(matchesAppQuery)
          : hiddenBuiltins,
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [hiddenBuiltins, filterTab, hasSearch, normQuery, model, t],
  );

  const testableProxies = useMemo(() => {
    if (!model) return [];
    const seen = new Set<string>();
    for (const a of visibleInstalled) {
      if (!a.enabled || a.target === "Direct" || !a.node || !isAppNodeValid(model, a)) {
        continue;
      }
      const proxy = proxyNameOf(model, a.node);
      if (proxy) seen.add(proxy);
    }
    return Array.from(seen);
  }, [visibleInstalled, model]);

  const anyDelayPending = testableProxies.some((p) =>
    testDelays.waiting(p, status?.delays[p]),
  );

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
        if (res.status === "error") { showError(errorMessage(res.error)); return; }
        conflicts = res.data;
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

  const probeNodeDelay = (node: NodeRef) => {
    if (!coreRunning || !model) return;
    const proxy = proxyNameOf(model, node);
    if (!proxy || testDelays.waiting(proxy, status?.delays[proxy])) return;
    testDelays.mutate([proxy]);
  };

  const doEnableApp = async (app: AppView, target: RuleTarget) => {
    setAppBusy(app.id, true);
    try {
      await enableApp.mutateAsync(app.id, target);
      await qc.invalidateQueries({ queryKey: ["apps"] });
      Toast.success({ content: t("toast.enabled", { name: app.name }), duration: 1.6, showClose: false });
      if (target !== "Direct") probeNodeDelay(target.Node);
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
      Toast.info({ content: t("toast.disabled", { name: app.name }), duration: 1.6, showClose: false });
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
        Toast.info({ content: t("toast.focused", { name: app.name }), duration: 1.6, showClose: false });
      } else if (app.enabled && app.target !== "Direct") {
        Toast.success({ content: t("toast.launchedProxy", { name: app.name }), duration: 1.8, showClose: false });
      } else {
        Toast.info({
          content: app.enabled
            ? t("toast.launchedDirectRule", { name: app.name })
            : t("toast.launchedDirectOff", { name: app.name }),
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
      await enableApp.mutateAsync(app.id, { Node: node });
      const outcome = await launchApp.mutateAsync(app.id);
      await qc.invalidateQueries({ queryKey: ["apps"] });
      if (outcome === "Focused") {
        Toast.info({ content: t("toast.focused", { name: app.name }), duration: 1.6, showClose: false });
      } else {
        Toast.success({
          content: t("toast.enabledAndLaunched", { name: app.name }),
          duration: 1.8,
          showClose: false,
        });
      }
      probeNodeDelay(node);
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
      if (res.status === "error") { showError(errorMessage(res.error)); return; }
      conflicts = res.data;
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
          ? t("errors.coreStartFailed")
          : t("errors.compError"),
      );
    }
  }, [
    pendingAutoLaunch,
    fixingAutoLaunch,
    status?.core,
    procroute?.component,
    visibleInstalled,
    showError,
    t,
  ]);

  // Safety timeout so an unresponsive recovery never leaves a card stuck in busy state
  useEffect(() => {
    if (!pendingAutoLaunch || fixingAutoLaunch) return;
    const timer = window.setTimeout(() => {
      setPendingAutoLaunch(null);
      showError(t("errors.recoveryTimeout"));
    }, 15_000);
    return () => window.clearTimeout(timer);
  }, [pendingAutoLaunch, fixingAutoLaunch, showError, t]);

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
      if (app.rule_id) {
        await desktopMut.mutateAsync(() => desktopApi.changeNode(app.rule_id!, node));
      } else {
        const result = await commands.saveAppConfig({
          id: app.id, name: app.name, launch_path: app.launch_path,
          processes: app.processes, target: { Node: node },
          interface: app.interface, on_fault: app.on_fault, reset_on_change: app.reset_on_change,
          from_rule_id: null, keep_enabled: false,
        });
        if (result.status === "error") throw new Error(errorMessage(result.error));
      }
      await Promise.all([
        qc.invalidateQueries({ queryKey: ["apps"] }),
        qc.invalidateQueries({ queryKey: ["model"] }),
      ]);
      Toast.success({ content: t("toast.nodeSwitched"), duration: 1.6, showClose: false });
      probeNodeDelay(node);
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
    if (app.target === "Direct") {
      void guardAction(app, "enable", () => doEnableApp(app, "Direct"));
      return;
    }
    if (!app.node || !isAppNodeValid(model, app)) {
      setPicking({ app, intent: "enable" });
      return;
    }
    const targetNode = app.node;
    void guardAction(app, "enable", () => doEnableApp(app, { Node: targetNode }));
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
    if (!app.node || !isAppNodeValid(model, app)) {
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
    void guardAction(app, "enable", () => doEnableApp(app, { Node: node }));
  };

  const handleIssueAction = (app: AppView, kind: IssueActionKind) => {
    if (kind === "transfer") {
      if (app.target) {
        const target = app.target;
        void guardAction(app, "transfer", () => doEnableApp(app, target));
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
      showError(errorMessage(res.error));
      return;
    }
    await Promise.all([
      qc.invalidateQueries({ queryKey: ["apps"] }),
      qc.invalidateQueries({ queryKey: ["model"] }),
      qc.invalidateQueries({ queryKey: ["procroute"] }),
    ]);
    if (app.source === "custom") {
      Toast.success({
        content: t("toast.deleted", { name: app.name }),
        duration: 1.6,
        showClose: false,
      });
    } else {
      Toast.info({
        content: t("toast.hidden", { name: app.name }),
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
      showError(errorMessage(res.error));
      return;
    }
    await qc.invalidateQueries({ queryKey: ["apps"] });
    Toast.success({ content: t("toast.restored", { name: app.name }), duration: 1.6, showClose: false });
  };

  const handleTestDelay = (app: AppView) => {
    if (app.target === "Direct" || !app.node) return;
    probeNodeDelay(app.node);
  };

  const handleTestAllDelays = () => {
    if (!coreRunning || testableProxies.length === 0) return;
    testDelays.mutate(testableProxies);
  };

  const handleConfirmResetBuiltin = async () => {
    if (!resettingApp) return;
    setResettingBusy(true);
    try {
      const res = await commands.resetBuiltinApp(resettingApp.id);
      if (res.status === "error") {
        showError(errorMessage(res.error));
        return;
      }
      await Promise.all([
        qc.invalidateQueries({ queryKey: ["apps"] }),
        qc.invalidateQueries({ queryKey: ["model"] }),
        qc.invalidateQueries({ queryKey: ["procroute"] }),
      ]);
      Toast.success({
        content: t("toast.resetDefault", { name: resettingApp.name }),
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
      ? t("subtitle.empty")
      : issues > 0
        ? t("subtitle.withIssues", { total: visibleInstalled.length, routed, issues })
        : t("subtitle.normal", { total: visibleInstalled.length, routed });

  return (
    <PageFrame
      title={
        <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          <Typography.Title heading={3} style={{ margin: 0, lineHeight: 1.25 }}>
            {t("title")}
          </Typography.Title>
          <ProcessRoutingStatusPill />
        </div>
      }
      subtitle={subtitle}
      extra={
        <>
          <Button
            icon={<IconRefresh />}
            loading={anyDelayPending}
            disabled={!coreRunning || testableProxies.length === 0}
            onClick={handleTestAllDelays}
          >
            {t("actions.testAll")}
          </Button>
          <Button
            theme="solid"
            type="primary"
            icon={<IconPlus />}
            onClick={() => setConfigModal({ open: true, editingApp: null, fromRule: null })}
          >
            {t("actions.addApp")}
          </Button>
        </>
      }
      toolbar={
        <div ref={setPinHost} style={{ position: "relative" }}>
          <FilterBar
            search={search}
            onSearchChange={setSearch}
            placeholder={t("toolbar.searchPlaceholder")}
            activeSegment={filterTab}
            segmentAriaLabel={t("toolbar.filterAria")}
            onSegmentChange={(val) =>
              setFilterTab(val as "all" | "enabled" | "issues" | "disabled")
            }
            segments={[
              { value: "all", label: t("toolbar.tabAll", { count: filterCounts.all }) },
              { value: "enabled", label: t("toolbar.tabEnabled", { count: filterCounts.enabled }) },
              { value: "issues", label: t("toolbar.tabIssues", { count: filterCounts.issues }) },
              { value: "disabled", label: t("toolbar.tabDisabled", { count: filterCounts.disabled }) },
            ]}
            onReset={() => {
              setSearch("");
              setFilterTab("all");
            }}
          />
        </div>
      }
    >
      <div style={{ display: "flex", flexDirection: "column", gap: 22, paddingBottom: 24 }}>

        {visibleInstalled.length === 0 && !hasSearch && filterTab === "all" ? (
          <Card bordered bodyStyle={{ padding: "48px 20px" }}>
            <Empty description={t("empty")} />
          </Card>
        ) : shownInstalled.length === 0 ? (
          shownUninstalled.length === 0 && shownHidden.length === 0 ? (
            <FilterEmptyState
              bordered
              description={t("toolbar.emptyFiltered")}
              isFiltered
              clearText={t("toolbar.clearFilters")}
              onClearFilters={() => {
                setSearch("");
                setFilterTab("all");
              }}
            />
          ) : null
        ) : (
          <AppCardGrid
            pinHost={pinHost}
            ids={apps.map(app => app.id)}
            filtered={hasSearch || Boolean(search.trim()) || filterTab !== "all"}
            cards={shownInstalled.map((app) => {
              const nodeValid = isAppNodeValid(model, app);
              const nodeText =
                app.target === "Direct"
                  ? t("direct")
                  : model && app.node
                    ? nodeLabel(model, app.node)
                    : "";
              const proxyKey =
                app.target !== "Direct" && model && app.node && nodeValid
                  ? proxyNameOf(model, app.node)
                  : null;
              const delay = proxyKey ? status?.delays[proxyKey] : undefined;

              const props: CardProps = {
                app,
                status: statuses.get(app.id)!,
                delay,
                busy: busyAppIds.has(app.id) || pendingAutoLaunch?.appId === app.id,
                delayPending: testDelays.waiting(proxyKey, delay),
                coreRunning,
                nodeText,
                nodeValid,
                onToggle: (on) => handleToggle(app, on),
                onLaunch: () => handleLaunch(app),
                onDirectLaunch: () => void doLaunchOnly(app),
                onPickNode: () => setPicking({ app, intent: "pick-only" }),
                onTestDelay: () => handleTestDelay(app),
                onIssueAction: (kind) => handleIssueAction(app, kind),
                onEdit: () => setConfigModal({ open: true, editingApp: app, fromRule: null }),
                onReset:
                  app.source !== "custom" && app.customized
                    ? () => setResettingApp(app)
                    : undefined,
                onRemoveOrHide: () => handleRemoveOrHide(app),
              };
              return props;
            })}
          />
        )}

        <UninstalledSection
          apps={shownUninstalled}
          onDownload={(app) => {
            Toast.info({ content: t("toast.openingDownload", { name: app.name }), duration: 2.2 });
            void commands.openAppDownload(app.id).then((r) => {
              if (r.status === "error") showError(errorMessage(r.error));
            });
          }}
        />

        <HiddenSection
          apps={shownHidden}
          onRestore={(app) => void handleRestore(app)}
        />
      </div>

      {configModal.open && (
        <AppConfigModal
          visible
          editingApp={configModal.editingApp}
          fromRule={configModal.fromRule}
          onSaved={(_savedId, _converted, preselectedNode, enabledNow) => {
            if (enabledNow && preselectedNode) probeNodeDelay(preselectedNode);
          }}
          onCancel={() => setConfigModal({ open: false, editingApp: null, fromRule: null })}
        />
      )}

      {picking && (
        <NodePickerModal
          visible
          title={
            picking.intent === "enable-and-launch"
              ? t("nodePicker.titleEnableAndLaunch", { name: picking.app.name })
              : t("nodePicker.titleDefault", { name: picking.app.name })
          }
          value={picking.app.node}
          hintText={
            picking.intent === "enable-and-launch"
              ? t("nodePicker.hintEnableAndLaunch")
              : t("nodePicker.hintDefault")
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
          text={t("deleteConfirm.text", { name: deletingApp.name })}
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
          title={t("resetModal.title", { name: resettingApp.name })}
          width={420}
          {...modalFixedProps("delete")}
          onCancel={resettingBusy ? undefined : () => setResettingApp(null)}
          footer={
            <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
              <Button
                disabled={resettingBusy}
                onClick={() => setResettingApp(null)}
              >
                {t("actions.cancel")}
              </Button>
              <Button
                theme="solid"
                type="primary"
                loading={resettingBusy}
                onClick={() => void handleConfirmResetBuiltin()}
              >
                {t("actions.restore")}
              </Button>
            </div>
          }
        >
          <Typography.Text style={{ lineHeight: 1.6 }}>
            {t("resetModal.bodyPage", { name: resettingApp.name })}
          </Typography.Text>
        </Modal>
      )}
    </PageFrame>
  );
}

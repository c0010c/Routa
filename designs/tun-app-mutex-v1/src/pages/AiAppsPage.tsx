import { useEffect, useMemo, useState } from 'react';
import { Button, Checkbox, Modal, Toast, Typography } from '@douyinfe/semi-ui';
import { IconPlus, IconRefresh } from '@douyinfe/semi-icons';
import { useRouta } from '../store/RoutaStore';
import type { AiAppConflict, AiAppItem, NodeRef } from '../types/routa';
import { deriveAiAppConflicts, isNodeValid, nodeLabel } from '../lib/refs';
import { ConfirmDeleteModal } from '../components/ConfirmModal';
import { NodePickerModal } from '../components/NodePickerModal';
import { ProcessRoutingAlerts } from '../components/ProcessRoutingAlerts';
import { getWindowBodyContainer, InlineAlert, PageFrame } from '../components/Primitives';
import { AppConfigModal } from './ai/AppConfigModal';
import {
  deriveStatus,
  HiddenSection,
  type IssueActionKind,
  UninstalledSection,
  type CardProps,
} from './ai/shared';
import { CardGlow } from './ai/variants';
import './ai/ai-cards.css';

/** Merged single confirmation modal for conflict transfer + running disconnect warning (P1-3). */
export function UnifiedActionModal({
  visible,
  app,
  conflicts,
  showDisconnect,
  mode,
  onCancel,
  onConfirm,
}: {
  visible: boolean;
  app: AiAppItem;
  conflicts: AiAppConflict[];
  showDisconnect: boolean;
  mode: 'transfer' | 'enable' | 'enable-and-launch' | 'disconnect-only';
  onCancel: () => void;
  onConfirm: (dontAskAgain: boolean) => void;
}) {
  const [dontAsk, setDontAsk] = useState(false);

  const title =
    mode === 'transfer'
      ? `移交进程冲突 · ${app.name}`
      : mode === 'enable' || mode === 'enable-and-launch'
        ? `与进程分流规则冲突 · ${app.name}`
        : `断开 ${app.name} 的现有连接`;

  const confirmText =
    mode === 'transfer'
      ? '确认移交'
      : mode === 'enable-and-launch'
        ? '移交并启动'
        : mode === 'enable'
          ? '移交并开启'
          : '继续';

  return (
    <Modal
      visible={visible}
      title={title}
      onCancel={onCancel}
      width={460}
      className="routa-fixed-modal"
      getPopupContainer={getWindowBodyContainer}
      footer={
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
          <Button className="routa-btn-neutral" onClick={onCancel}>
            取消
          </Button>
          <Button theme="solid" type="primary" onClick={() => onConfirm(dontAsk)}>
            {confirmText}
          </Button>
        </div>
      }
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        {conflicts.map((c) => (
          <div
            key={`${c.rule_id}:${c.process}`}
            style={{ padding: 12, borderRadius: 8, background: '#fffbeb', border: '1px solid #fde68a' }}
          >
            <div style={{ fontWeight: 600, fontSize: 13.5, color: '#0B1B33' }}>
              规则「{c.rule_name}」里的 {c.process} 也在分流。
            </div>
            <Typography.Text type="secondary" size="small" style={{ marginTop: 4, display: 'block' }}>
              {c.removes_rule
                ? '确认后会删除该手动规则，由应用统一管理。'
                : '确认后会把它从该规则中移除，规则里的其他进程不受影响。'}
            </Typography.Text>
          </div>
        ))}

        {showDisconnect && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <Typography.Text style={{ lineHeight: 1.6 }}>
              {conflicts.length > 0 ? '同时会' : '会'}断开 {app.name} 已有的连接，让它重新通过新路由连接，应用可能会短暂显示重连。
            </Typography.Text>
            <Checkbox checked={dontAsk} onChange={(e) => setDontAsk(Boolean(e.target.checked))}>
              下次不再提示
            </Checkbox>
          </div>
        )}
      </div>
    </Modal>
  );
}

/** Pre-launch readiness guard for Block-protected apps when core or routing component is unavailable. */
function LaunchBlockedModal({
  visible,
  app,
  coreStopped,
  compNotReady,
  canFixComp,
  onCancel,
  onFixAndLaunch,
  onOpenDiagnostics,
}: {
  visible: boolean;
  app: AiAppItem;
  coreStopped: boolean;
  compNotReady: boolean;
  canFixComp: boolean;
  onCancel: () => void;
  onFixAndLaunch: () => void;
  onOpenDiagnostics: () => void;
}) {
  const canAutoFix = (!coreStopped || true) && (!compNotReady || canFixComp);
  const reason =
    coreStopped && compNotReady
      ? 'mihomo 内核未运行且进程分流组件未就绪'
      : coreStopped
        ? 'mihomo 内核未运行'
        : '进程分流组件未就绪';

  const primaryLabel = !canAutoFix
    ? '查看故障诊断'
    : coreStopped && compNotReady
      ? '恢复代理服务并启动'
      : coreStopped
        ? '启动内核并启动应用'
        : '修复组件并启动应用';

  return (
    <Modal
      visible={visible}
      title={`代理未就绪 · ${app.name}`}
      onCancel={onCancel}
      width={460}
      className="routa-fixed-modal routa-modal-h-delete"
      getPopupContainer={getWindowBodyContainer}
      footer={
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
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
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <InlineAlert
          type="warning"
          description={`「${app.name}」已开启代理不可用时阻断联网，当前${reason}，直接启动将无法联网。`}
        />
        <Typography.Text type="secondary" size="small" style={{ lineHeight: 1.65 }}>
          {canAutoFix
            ? `点击「${primaryLabel}」将先恢复代理服务，就绪后自动经由所选节点启动 ${app.name}，全程防止裸连。`
            : '当前组件状态无法自动修复，请前往故障诊断排查后再启动应用。'}
        </Typography.Text>
      </div>
    </Modal>
  );
}

export function AiAppsPage() {
  const {
    aiApps,
    subscriptions,
    manualNodes,
    processRules,
    preferences,
    updatePreferences,
    pendingAiDelays,
    busyAiApps,
    toggleAiApp,
    changeAiAppNode,
    launchAiApp,
    testAiAppDelay,
    testAllAiAppDelays,
    deleteOrHideApp,
    restoreHiddenApp,
    resetBuiltinApp,
    setCoreAction,
    installComponent,
    retryComponent,
    setRoute,
    ruleStatus,
    core,
    component,
  } = useRouta();

  const [picking, setPicking] = useState<{
    app: AiAppItem;
    intent: 'pick-only' | 'enable' | 'enable-and-launch';
  } | null>(null);
  const [confirm, setConfirm] = useState<{
    app: AiAppItem;
    conflicts: AiAppConflict[];
    showDisconnect: boolean;
    mode: 'transfer' | 'enable' | 'enable-and-launch' | 'disconnect-only';
    onCommit: () => void;
  } | null>(null);
  const [launchGuard, setLaunchGuard] = useState<{ app: AiAppItem; node: NodeRef } | null>(null);
  const [pendingAutoLaunch, setPendingAutoLaunch] = useState<{ appId: string; node: NodeRef } | null>(null);
  const [configModal, setConfigModal] = useState<{ open: boolean; editingApp: AiAppItem | null }>({
    open: false,
    editingApp: null,
  });
  const [deletingApp, setDeletingApp] = useState<AiAppItem | null>(null);
  const [resettingApp, setResettingApp] = useState<AiAppItem | null>(null);

  const visibleInstalled = useMemo(
    () => aiApps.filter((a) => a.installed && !a.hidden),
    [aiApps],
  );
  const uninstalled = useMemo(
    () => aiApps.filter((a) => !a.installed && !a.hidden),
    [aiApps],
  );
  const hiddenBuiltins = useMemo(
    () => aiApps.filter((a) => a.hidden && a.source !== 'custom'),
    [aiApps],
  );

  const statuses = useMemo(
    () => new Map(visibleInstalled.map((a) => [a.id, deriveStatus(a, ruleStatus, core, component)])),
    [visibleInstalled, ruleStatus, core, component],
  );

  const proxied = visibleInstalled.filter((a) => statuses.get(a.id)?.tone === 'ok').length;
  const issues = visibleInstalled.filter((a) => {
    const t = statuses.get(a.id)?.tone;
    return t === 'warn' || t === 'error';
  }).length;

  const guard = (
    app: AiAppItem,
    mode: 'transfer' | 'enable' | 'enable-and-launch' | 'disconnect-only',
    commit: () => void,
  ) => {
    const conflicts = mode === 'disconnect-only' ? [] : deriveAiAppConflicts(app, processRules);
    const showDisconnect = app.running && !preferences.skip_ai_reset_prompt;
    if (conflicts.length || showDisconnect) {
      setConfirm({
        app,
        conflicts,
        showDisconnect,
        mode: conflicts.length ? mode : 'disconnect-only',
        onCommit: commit,
      });
      return;
    }
    commit();
  };

  /** Continue protected launch once a valid node is known (checks runtime readiness & conflicts). */
  const proceedProtectedLaunch = (app: AiAppItem, node: NodeRef) => {
    if (core !== 'Running' || component !== 'Running') {
      setLaunchGuard({ app, node });
      return;
    }
    const needsEnableOrTransfer = !app.enabled || app.held.length > 0 || !app.node;
    if (needsEnableOrTransfer) {
      guard(app, 'enable-and-launch', () => launchAiApp(app.id, { node, enableProxy: true }));
      return;
    }
    launchAiApp(app.id);
  };

  // Auto-resume protected launch as soon as core & component recover from LaunchBlockedModal
  useEffect(() => {
    if (!pendingAutoLaunch) return;
    if (core !== 'Running' || component !== 'Running') return;
    const target = aiApps.find((a) => a.id === pendingAutoLaunch.appId);
    const chosenNode = pendingAutoLaunch.node;
    setPendingAutoLaunch(null);
    if (!target) return;
    const conflicts = deriveAiAppConflicts(target, processRules);
    if (conflicts.length > 0) {
      setConfirm({
        app: target,
        conflicts,
        showDisconnect: false,
        mode: 'enable-and-launch',
        onCommit: () => launchAiApp(target.id, { node: chosenNode, enableProxy: true }),
      });
    } else {
      launchAiApp(target.id, { node: chosenNode, enableProxy: true });
    }
  }, [pendingAutoLaunch, core, component, aiApps, processRules, launchAiApp]);

  const handleToggle = (app: AiAppItem, on: boolean) => {
    if (!on) return guard(app, 'disconnect-only', () => toggleAiApp(app.id, false));
    if (!app.node || !isNodeValid(subscriptions, manualNodes, app.node)) return setPicking({ app, intent: 'enable' });
    guard(app, 'enable', () => toggleAiApp(app.id, true, app.node!));
  };

  /**
   * 方案 B：安全引导式一键闭环
   * - 运行中：直接切到前台；
   * - on_fault === 'Direct'：按当前开关状态启动（未开代理则直连启动）；
   * - on_fault === 'Block'：主按钮绝不裸连，依次校验有效节点 → 代理服务就绪 → 开启代理/移交冲突 → 启动应用。
   */
  const handleLaunch = (app: AiAppItem) => {
    if (app.running || app.on_fault !== 'Block') {
      launchAiApp(app.id);
      return;
    }
    if (!app.node || !isNodeValid(subscriptions, manualNodes, app.node)) {
      setPicking({ app, intent: 'enable-and-launch' });
      return;
    }
    proceedProtectedLaunch(app, app.node);
  };

  const handlePicked = (
    app: AiAppItem,
    intent: 'pick-only' | 'enable' | 'enable-and-launch',
    node: NodeRef,
  ) => {
    setPicking(null);
    if (intent === 'pick-only') {
      if (app.enabled && app.running && !preferences.skip_ai_reset_prompt) {
        setConfirm({
          app,
          conflicts: [],
          showDisconnect: true,
          mode: 'disconnect-only',
          onCommit: () => changeAiAppNode(app.id, node),
        });
      } else changeAiAppNode(app.id, node);
      return;
    }
    if (intent === 'enable-and-launch') {
      proceedProtectedLaunch(app, node);
      return;
    }
    guard(app, 'enable', () => toggleAiApp(app.id, true, node));
  };

  const handleIssueAction = (app: AiAppItem, kind: IssueActionKind) => {
    if (kind === 'transfer') {
      if (app.node) guard(app, 'transfer', () => toggleAiApp(app.id, true, app.node!));
      return;
    }
    if (kind === 'start-core') {
      setCoreAction('start');
      return;
    }
    if (kind === 'fix-component') {
      if (component === 'Stopped') retryComponent();
      else installComponent();
      return;
    }
    if (kind === 'diagnostics') {
      setRoute('diagnostics');
    }
  };

  const handleRemoveOrHide = (app: AiAppItem) => {
    if (app.source === 'custom') {
      setDeletingApp(app);
      return;
    }
    if (app.enabled && app.running) {
      guard(app, 'disconnect-only', () => deleteOrHideApp(app.id));
    } else {
      deleteOrHideApp(app.id);
    }
  };

  const subtitle =
    visibleInstalled.length === 0
      ? '点击右上角添加应用，或从进程分流转换'
      : issues > 0
        ? `${visibleInstalled.length} 个应用 · ${proxied} 个已加速 · ${issues} 个需处理`
        : `${visibleInstalled.length} 个应用 · ${proxied} 个已加速`;

  const canFixComp =
    component === 'NotInstalled' || component === 'Stopped' || component === 'NeedsUpdate';

  return (
    <PageFrame
      title="应用"
      subtitle={subtitle}
      extra={
        <>
          <Button
            className="routa-btn-neutral"
            icon={<IconRefresh />}
            loading={pendingAiDelays.size > 0}
            disabled={core !== 'Running'}
            onClick={testAllAiAppDelays}
          >
            全部测速
          </Button>
          <Button
            theme="solid"
            type="primary"
            icon={<IconPlus />}
            onClick={() => setConfigModal({ open: true, editingApp: null })}
          >
            添加应用
          </Button>
        </>
      }
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 22, paddingBottom: 24 }}>
        <ProcessRoutingAlerts />

        <div
          className="v2-grid"
          style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(268px, 1fr))' }}
        >
          {visibleInstalled.map((app) => {
            const nodeText = app.node ? nodeLabel(subscriptions, manualNodes, app.node) : '';
            const props: CardProps = {
              app,
              status: statuses.get(app.id)!,
              busy: busyAiApps.has(app.id) || pendingAutoLaunch?.appId === app.id,
              delayPending: pendingAiDelays.has(app.id),
              coreRunning: core === 'Running',
              nodeText,
              nodeValid: isNodeValid(subscriptions, manualNodes, app.node),
              onToggle: (on) => handleToggle(app, on),
              onLaunch: () => handleLaunch(app),
              onDirectLaunch: () => launchAiApp(app.id),
              onPickNode: () => setPicking({ app, intent: 'pick-only' }),
              onTestDelay: () => testAiAppDelay(app.id),
              onIssueAction: (kind) => handleIssueAction(app, kind),
              onEdit: () => setConfigModal({ open: true, editingApp: app }),
              onReset: app.source !== 'custom' && app.customized ? () => setResettingApp(app) : undefined,
              onRemoveOrHide: () => handleRemoveOrHide(app),
            };
            return <CardGlow key={app.id} {...props} />;
          })}
        </div>

        <UninstalledSection
          apps={uninstalled}
          onDownload={(app) =>
            Toast.info({ content: `正在前往 ${app.name} 官方下载页`, duration: 2.5 })
          }
        />

        <HiddenSection apps={hiddenBuiltins} onRestore={restoreHiddenApp} />
      </div>

      {configModal.open && (
        <AppConfigModal
          visible
          editingApp={configModal.editingApp}
          onCancel={() => setConfigModal({ open: false, editingApp: null })}
        />
      )}

      {picking && (
        <NodePickerModal
          visible
          title={
            picking.intent === 'enable-and-launch'
              ? `选择节点并启动 · ${picking.app.name}`
              : `选择节点 · ${picking.app.name}`
          }
          value={picking.app.node}
          hintText={
            picking.intent === 'enable-and-launch'
              ? '单击卡片将自动开启代理并启动应用'
              : '单击卡片立即选用'
          }
          onCancel={() => setPicking(null)}
          onPick={(node) => handlePicked(picking.app, picking.intent, node)}
        />
      )}

      {launchGuard && (
        <LaunchBlockedModal
          visible
          app={launchGuard.app}
          coreStopped={core !== 'Running'}
          compNotReady={component !== 'Running'}
          canFixComp={canFixComp}
          onCancel={() => setLaunchGuard(null)}
          onFixAndLaunch={() => {
            const { app, node } = launchGuard;
            setLaunchGuard(null);
            setPendingAutoLaunch({ appId: app.id, node });
            if (core !== 'Running') setCoreAction('start');
            if (component !== 'Running') {
              if (component === 'Stopped') retryComponent();
              else installComponent();
            }
          }}
          onOpenDiagnostics={() => {
            setLaunchGuard(null);
            setRoute('diagnostics');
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
            if (dontAsk) updatePreferences({ skip_ai_reset_prompt: true });
            act();
          }}
        />
      )}

      {deletingApp && (
        <ConfirmDeleteModal
          visible
          text={`确定删除自定义应用「${deletingApp.name}」吗？它的代理规则也会一并移除。`}
          onConfirm={() => {
            deleteOrHideApp(deletingApp.id);
            setDeletingApp(null);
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
          onCancel={() => setResettingApp(null)}
          footer={
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              <Button className="routa-btn-neutral" onClick={() => setResettingApp(null)}>
                取消
              </Button>
              <Button
                theme="solid"
                type="primary"
                onClick={() => {
                  resetBuiltinApp(resettingApp.id);
                  setResettingApp(null);
                }}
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

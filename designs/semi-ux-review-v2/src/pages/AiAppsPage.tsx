import { useEffect, useMemo, useRef, useState } from 'react';
import { Button, Checkbox, Modal, Toast, Typography } from '@douyinfe/semi-ui';
import { IconPlus, IconRefresh } from '@douyinfe/semi-icons';
import { useRouta } from '../store/RoutaStore';
import type { AiAppConflict, AiAppItem, NodeRef } from '../types/routa';
import { deriveAiAppConflicts, isNodeValid, nodeLabel } from '../lib/refs';
import { ConfirmDeleteModal } from '../components/ConfirmModal';
import { DiffBadge, useDiffAnnotations } from '../components/DiffAnnotations';
import { NodePickerModal } from '../components/NodePickerModal';
import { ProcessRoutingAlerts } from '../components/ProcessRoutingAlerts';
import { getWindowBodyContainer, PageFrame } from '../components/Primitives';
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
  mode: 'transfer' | 'enable' | 'disconnect-only';
  onCancel: () => void;
  onConfirm: (dontAskAgain: boolean) => void;
}) {
  const [dontAsk, setDontAsk] = useState(false);

  const title =
    mode === 'transfer'
      ? `移交进程冲突 · ${app.name}`
      : mode === 'enable'
        ? `与进程分流规则冲突 · ${app.name}`
        : `断开 ${app.name} 的现有连接`;

  const confirmText =
    mode === 'transfer' ? '确认移交' : mode === 'enable' ? '移交并开启' : '继续';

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

  const [picking, setPicking] = useState<{ app: AiAppItem; intent: 'pick-only' | 'enable' } | null>(null);
  const [confirm, setConfirm] = useState<{
    app: AiAppItem;
    conflicts: AiAppConflict[];
    showDisconnect: boolean;
    mode: 'transfer' | 'enable' | 'disconnect-only';
    onCommit: () => void;
  } | null>(null);
  const [configModal, setConfigModal] = useState<{ open: boolean; editingApp: AiAppItem | null }>({
    open: false,
    editingApp: null,
  });
  const [deletingApp, setDeletingApp] = useState<AiAppItem | null>(null);
  const [resettingApp, setResettingApp] = useState<AiAppItem | null>(null);
  const { demoSignal, clearDemoSignal } = useDiffAnnotations();

  useEffect(() => {
    if (demoSignal.kind === 'add-app') {
      clearDemoSignal();
      setConfigModal({ open: true, editingApp: null });
    }
  }, [demoSignal, clearDemoSignal]);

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

  const guard = (app: AiAppItem, mode: 'transfer' | 'enable' | 'disconnect-only', commit: () => void) => {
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

  const handleToggle = (app: AiAppItem, on: boolean) => {
    if (!on) return guard(app, 'disconnect-only', () => toggleAiApp(app.id, false));
    if (!app.node || !isNodeValid(subscriptions, manualNodes, app.node)) return setPicking({ app, intent: 'enable' });
    guard(app, 'enable', () => toggleAiApp(app.id, true, app.node!));
  };

  /** 开关管分流、按钮管启动：严格遵循当前开关状态直接启动或切到前台。 */
  const handleLaunch = (app: AiAppItem) => {
    launchAiApp(app.id);
  };

  const handlePicked = (app: AiAppItem, intent: 'pick-only' | 'enable', node: NodeRef) => {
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

  return (
    <PageFrame
      title="应用"
      subtitle={subtitle}
      extra={
        <>
          <DiffBadge id={5} position="bottomRight" />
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
          style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(240px, 1fr))' }}
        >
          {visibleInstalled.map((app) => {
            const nodeText = app.node ? nodeLabel(subscriptions, manualNodes, app.node) : '';
            const props: CardProps = {
              app,
              status: statuses.get(app.id)!,
              busy: busyAiApps.has(app.id),
              delayPending: pendingAiDelays.has(app.id),
              coreRunning: core === 'Running',
              nodeText,
              nodeValid: isNodeValid(subscriptions, manualNodes, app.node),
              onToggle: (on) => handleToggle(app, on),
              onLaunch: () => handleLaunch(app),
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

import { useMemo, useState } from 'react';
import { Button, Toast } from '@douyinfe/semi-ui';
import { IconPlus, IconRefresh } from '@douyinfe/semi-icons';
import { useRouta } from '../../store/RoutaStore';
import type { AiAppConflict, AiAppItem, NodeRef } from '../../types/routa';
import { deriveAiAppConflicts, isNodeValid, nodeLabel } from '../../lib/refs';
import { ConfirmDeleteModal } from '../../components/ConfirmModal';
import { NodePickerModal } from '../../components/NodePickerModal';
import { ProcessRoutingAlerts } from '../../components/ProcessRoutingAlerts';
import { PageFrame } from '../../components/Primitives';
import { UnifiedActionModal } from '../AiAppsPage';
import { AppConfigModal } from './AppConfigModal';
import { deriveStatus, HiddenSection, UninstalledSection, type CardProps } from './shared';
import { CardGlow } from './variants';

export function AiAppsCompare() {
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
    ruleStatus,
    core,
    component,
  } = useRouta();

  const [picking, setPicking] = useState<{ app: AiAppItem; intent: 'pick-only' | 'enable' | 'launch' } | null>(null);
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

  const enableThen = (app: AiAppItem, node: NodeRef, after?: () => void) =>
    guard(app, 'enable', () => {
      toggleAiApp(app.id, true, node);
      if (after) setTimeout(after, 360);
    });

  const handleToggle = (app: AiAppItem, on: boolean) => {
    if (!on) return guard(app, 'disconnect-only', () => toggleAiApp(app.id, false));
    if (!app.node || !isNodeValid(subscriptions, manualNodes, app.node)) return setPicking({ app, intent: 'enable' });
    enableThen(app, app.node);
  };

  const handleLaunch = (app: AiAppItem) => {
    if (app.running || app.enabled) return launchAiApp(app.id);
    if (!app.node || !isNodeValid(subscriptions, manualNodes, app.node)) return setPicking({ app, intent: 'launch' });
    enableThen(app, app.node, () => launchAiApp(app.id));
  };

  const handlePicked = (app: AiAppItem, intent: 'pick-only' | 'enable' | 'launch', node: NodeRef) => {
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
    enableThen(app, node, intent === 'launch' ? () => launchAiApp(app.id) : undefined);
  };

  const handleRemoveOrHide = (app: AiAppItem) => {
    if (app.source === 'custom') {
      setDeletingApp(app);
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
          style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(250px, 1fr))' }}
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
              onTransfer: () => app.node && guard(app, 'transfer', () => toggleAiApp(app.id, true, app.node!)),
              onEdit: () => setConfigModal({ open: true, editingApp: app }),
              onReset: app.source !== 'custom' && app.customized ? () => resetBuiltinApp(app.id) : undefined,
              onRemoveOrHide: () => handleRemoveOrHide(app),
            };
            return <CardGlow key={app.id} {...props} />;
          })}
        </div>

        <UninstalledSection
          apps={uninstalled}
          onDownload={(app) => Toast.info(`正在打开 ${app.name} 官方下载页（${app.download_url}）`)}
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
    </PageFrame>
  );
}

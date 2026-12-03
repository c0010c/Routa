import { useMemo, useState } from 'react';
import { Button, Modal, Popover, Toast, Typography } from '@douyinfe/semi-ui';
import { IconInfoCircle, IconPlus, IconRefresh } from '@douyinfe/semi-icons';
import { useRouta } from '../../store/RoutaStore';
import type { AiAppConflict, AiAppItem, NodeRef } from '../../types/routa';
import { deriveAiAppConflicts, isNodeValid, nodeLabel } from '../../lib/refs';
import { ConfirmDeleteModal } from '../../components/ConfirmModal';
import { NodePickerModal } from '../../components/NodePickerModal';
import { ProcessRoutingAlerts } from '../../components/ProcessRoutingAlerts';
import { getWindowBodyContainer, PageFrame } from '../../components/Primitives';
import { UnifiedActionModal } from '../AiAppsPage';
import { AiAppsCompare as AiAppsBaselineV1 } from '../ai-v1/AiAppsCompare';
import { AppConfigModal } from './AppConfigModal';
import {
  deriveStatus,
  HiddenSection,
  UninstalledSection,
  type CardProps,
  type StatusActionKind,
} from './shared';
import { CardGlow } from './variants';

function CompareSwitchDock({
  mode,
  onChange,
}: {
  mode: 'v2' | 'v1';
  onChange: (m: 'v2' | 'v1') => void;
}) {
  return (
    <div className="v3-compare-dock" role="region" aria-label="设计对比切换">
      <span className="v3-compare-label">对比</span>
      <button
        type="button"
        aria-pressed={mode === 'v2'}
        className={`v3-compare-seg ${mode === 'v2' ? 'active' : ''}`}
        onClick={() => onChange('v2')}
      >
        审查优化版 (v2)
      </button>
      <button
        type="button"
        aria-pressed={mode === 'v1'}
        className={`v3-compare-seg ${mode === 'v1' ? 'active' : ''}`}
        onClick={() => onChange('v1')}
      >
        原版对照 (v1)
      </button>
      <Popover
        trigger="click"
        position="topRight"
        content={
          <div style={{ width: 316, padding: '12px 14px', fontSize: 12.5, lineHeight: 1.6, color: '#334155' }}>
            <Typography.Text strong size="small" style={{ display: 'block', marginBottom: 6 }}>
              v2 相对 v1 的关键优化点
            </Typography.Text>
            <ul style={{ margin: 0, paddingLeft: 16, display: 'flex', flexDirection: 'column', gap: 4 }}>
              <li><b>弹窗零废滚动条</b>：默认折叠无滚动，点「高级选项」自动滑入视野，字段就近标红报错。</li>
              <li><b>动作解耦</b>：未开代理时保留「直连启动」，消除纯黑大按钮抢占冲突警告焦点。</li>
              <li><b>一步新建与转换防呆</b>：新建支持直接选节点；清除导入不留冲突进程；含路径规则提示全局匹配。</li>
              <li><b>4 列桌面栅格 + 防误触</b>：1160×780 窗口下 4 卡整齐同行；右上角「···」常驻微显并拉大间距。</li>
              <li><b>异常胶囊全闭环</b>：内核停止/组件未就绪可直接点击一键恢复，无假按钮。</li>
            </ul>
          </div>
        }
      >
        <button type="button" className="v3-compare-info" aria-label="查看本次优化清单">
          <IconInfoCircle size="small" />
        </button>
      </Popover>
    </div>
  );
}

function AiAppsOptimizedV2() {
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
    setCoreAction,
    installComponent,
    retryComponent,
    setRoute,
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
    if (!app.node || !isNodeValid(subscriptions, manualNodes, app.node)) {
      return setPicking({ app, intent: 'enable' });
    }
    guard(app, 'enable', () => toggleAiApp(app.id, true, app.node!));
  };

  // Decoupled launch: respects current proxy switch state so users can also launch directly when off (P0-2)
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
      } else {
        changeAiAppNode(app.id, node);
      }
      return;
    }
    guard(app, 'enable', () => toggleAiApp(app.id, true, node));
  };

  const handleStatusAction = (app: AiAppItem, kind: StatusActionKind) => {
    if (kind === 'transfer' && app.node) {
      guard(app, 'transfer', () => toggleAiApp(app.id, true, app.node!));
      return;
    }
    if (kind === 'start-core') {
      setCoreAction('start');
      return;
    }
    if (kind === 'fix-component') {
      if (component === 'NotInstalled' || component === 'NeedsUpdate') installComponent();
      else retryComponent();
      return;
    }
    if (kind === 'diagnose') {
      setRoute('diagnostics');
    }
  };

  const handleRemoveOrHide = (app: AiAppItem) => {
    if (app.source === 'custom') {
      setDeletingApp(app);
      return;
    }
    // Consistent running-connection guard when hiding an active proxied built-in app (P1-4)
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
      <div style={{ display: 'flex', flexDirection: 'column', gap: 22, paddingBottom: 56 }}>
        <ProcessRoutingAlerts />

        <div className="v3-grid">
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
              onStatusAction: (kind) => handleStatusAction(app, kind),
              onEdit: () => setConfigModal({ open: true, editingApp: app }),
              onReset: app.source !== 'custom' && app.customized ? () => setResettingApp(app) : undefined,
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

      {resettingApp && (
        <Modal
          visible
          title={`恢复默认配置 · ${resettingApp.name}`}
          onCancel={() => setResettingApp(null)}
          width={420}
          className="routa-fixed-modal"
          getPopupContainer={getWindowBodyContainer}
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
                恢复默认
              </Button>
            </div>
          }
        >
          <Typography.Text style={{ lineHeight: 1.6 }}>
            确定将「{resettingApp.name}」恢复为官方预置配置吗？自定义的启动程序路径、关联进程与测速地址将被还原（已选节点保留）。
          </Typography.Text>
        </Modal>
      )}
    </PageFrame>
  );
}

export function AiAppsCompare() {
  const [mode, setMode] = useState<'v2' | 'v1'>('v2');
  return (
    <>
      {mode === 'v2' ? <AiAppsOptimizedV2 /> : <AiAppsBaselineV1 />}
      <CompareSwitchDock mode={mode} onChange={setMode} />
    </>
  );
}

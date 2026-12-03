import { useMemo, useState } from 'react';
import { Button, Checkbox, Modal, Spin, Switch, Tag, Toast, Tooltip, Typography } from '@douyinfe/semi-ui';
import { IconAlertTriangle, IconExternalOpen, IconRefresh } from '@douyinfe/semi-icons';
import { useRouta } from '../store/RoutaStore';
import type { AiAppConflict, AiAppItem, NodeRef } from '../types/routa';
import { deriveAiAppConflicts, isNodeValid, nodeLabel } from '../lib/refs';
import { AiAppIcon } from '../components/AiAppIcons';
import { DelayBadge } from '../components/DelayBadge';
import { NodePickerModal } from '../components/NodePickerModal';
import { ProcessRoutingAlerts } from '../components/ProcessRoutingAlerts';
import { getWindowBodyContainer, PageFrame, PickerTrigger } from '../components/Primitives';

/** True health indicator: verifies core & component before ever showing green (P0-4). */
function AppHealthDot({ app }: { app: AiAppItem }) {
  const { ruleStatus, core, component } = useRouta();
  const view = app.rule_id ? ruleStatus[app.rule_id] : undefined;
  const live = app.enabled;
  const infraOk = core === 'Running' && component === 'Running';
  const failed = live && view?.action !== 'Pending' && !!view?.reason;

  let color = '#CBD5E1';
  let tip = '代理未开启';

  if (live) {
    if (!infraOk) {
      color = '#D97706';
      tip = core !== 'Running' ? '内核未运行，代理规则暂未生效' : '分流组件未就绪，代理规则暂未生效';
    } else if (failed) {
      color = '#C42B1C';
      tip = view?.reason ?? '规则异常';
    } else if (view?.action === 'Proxy') {
      color = '#0F7B0F';
      tip = '代理规则已生效';
    } else {
      color = '#94A3B8';
      tip = '等待规则确认';
    }
  }

  return (
    <Tooltip content={tip}>
      <span
        aria-label={tip}
        style={{
          position: 'absolute',
          top: 12,
          right: 12,
          width: 9,
          height: 9,
          borderRadius: '50%',
          background: color,
        }}
      />
    </Tooltip>
  );
}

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
                ? '确认后会删除该手动规则，交由当前应用统一管理。'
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
    core,
  } = useRouta();

  const [pickingApp, setPickingApp] = useState<{
    app: AiAppItem;
    intent: 'pick-only' | 'enable';
  } | null>(null);

  const [confirmState, setConfirmState] = useState<{
    app: AiAppItem;
    conflicts: AiAppConflict[];
    showDisconnect: boolean;
    mode: 'transfer' | 'enable' | 'disconnect-only';
    onCommit: () => void;
  } | null>(null);

  const installedApps = useMemo(() => aiApps.filter((a) => a.installed), [aiApps]);
  const uninstalledApps = useMemo(() => aiApps.filter((a) => !a.installed), [aiApps]);

  const executeWithGuards = (
    app: AiAppItem,
    node: NodeRef | undefined,
    mode: 'transfer' | 'enable' | 'disconnect-only',
    onCommit: () => void,
  ) => {
    const conflicts = mode === 'disconnect-only' ? [] : deriveAiAppConflicts(app, processRules);
    const showDisconnect = app.running && !preferences.skip_ai_reset_prompt;
    if (conflicts.length > 0 || showDisconnect) {
      setConfirmState({ app, conflicts, showDisconnect, mode: conflicts.length > 0 ? mode : 'disconnect-only', onCommit });
      return;
    }
    onCommit();
  };

  const handleToggle = (app: AiAppItem, on: boolean) => {
    if (!on) {
      executeWithGuards(app, undefined, 'disconnect-only', () => toggleAiApp(app.id, false));
      return;
    }
    if (!app.node || !isNodeValid(subscriptions, manualNodes, app.node)) {
      setPickingApp({ app, intent: 'enable' });
      return;
    }
    executeWithGuards(app, app.node, 'enable', () => toggleAiApp(app.id, true, app.node!));
  };

  /** Launches app respecting current proxy switch state (P1-3). */
  const handleLaunch = (app: AiAppItem) => {
    launchAiApp(app.id);
  };

  const handleTransferConflict = (app: AiAppItem) => {
    if (!app.node) return;
    executeWithGuards(app, app.node, 'transfer', () => toggleAiApp(app.id, true, app.node!));
  };

  const handleNodePicked = (app: AiAppItem, intent: 'pick-only' | 'enable', node: NodeRef) => {
    setPickingApp(null);
    if (intent === 'pick-only') {
      if (app.enabled && app.running && !preferences.skip_ai_reset_prompt) {
        setConfirmState({
          app,
          conflicts: [],
          showDisconnect: true,
          mode: 'disconnect-only',
          onCommit: () => changeAiAppNode(app.id, node),
        });
      } else {
        changeAiAppNode(app.id, node);
      }
    } else {
      executeWithGuards(app, node, 'enable', () => toggleAiApp(app.id, true, node));
    }
  };

  return (
    <PageFrame
      title="AI 应用"
      extra={
        <Button
          className="routa-btn-neutral"
          icon={<IconRefresh />}
          loading={pendingAiDelays.size > 0}
          disabled={core !== 'Running'}
          onClick={testAllAiAppDelays}
        >
          全部测速
        </Button>
      }
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
        <ProcessRoutingAlerts />

        {/* Installed section */}
        <section style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <Typography.Text strong style={{ fontSize: 13.5, color: '#3b4656' }}>
              已安装
            </Typography.Text>
            <Tag size="small" color="white" style={{ background: '#eaf3ff', color: '#0066D6' }}>
              {installedApps.length}
            </Tag>
          </div>

          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fill, minmax(216px, 1fr))',
              gap: 14,
            }}
          >
            {installedApps.map((app) => {
              const busy = busyAiApps.has(app.id);
              const nodeValid = isNodeValid(subscriptions, manualNodes, app.node);
              const nodeText = app.node ? nodeLabel(subscriptions, manualNodes, app.node) : '选择节点';
              const hasConflict = app.enabled && app.held.length > 0;

              return (
                <div key={app.id} className="routa-ai-tile">
                  <AppHealthDot app={app} />

                  <AiAppIcon id={app.id} size={48} />

                  <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 4, minHeight: 42 }}>
                    <Typography.Text strong style={{ fontSize: 15, color: '#0B1B33' }}>
                      {app.name}
                    </Typography.Text>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, minHeight: 22 }}>
                      {app.running && (
                        <Tag size="small" color="green" style={{ fontSize: 11, height: 18, lineHeight: '18px' }}>
                          运行中
                        </Tag>
                      )}
                      {hasConflict && (
                        <Tooltip
                          content={app.held
                            .map((h) => `${h.process} 由规则「${h.rule_name}」管理，点击移交`)
                            .join('\n')}
                        >
                          <button
                            type="button"
                            className="routa-conflict-pill"
                            onClick={() => handleTransferConflict(app)}
                          >
                            <IconAlertTriangle size="extra-small" />
                            <span>冲突 · 移交</span>
                          </button>
                        </Tooltip>
                      )}
                    </div>
                  </div>

                  {/* Node Selector (<PickerTrigger>) + Latency Capsule */}
                  <div
                    style={{
                      width: '100%',
                      display: 'flex',
                      flexDirection: 'column',
                      alignItems: 'center',
                      gap: 6,
                    }}
                  >
                    <PickerTrigger
                      label={nodeText}
                      placeholder="选择节点"
                      hasValue={!!app.node}
                      error={!!app.node && !nodeValid}
                      disabled={busy}
                      ariaLabel={`选择 ${app.name} 出口节点，当前 ${nodeText}`}
                      onClick={() => setPickingApp({ app, intent: 'pick-only' })}
                    />

                    <div style={{ height: 24, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                      {app.node && nodeValid ? (
                        <DelayBadge
                          capsule
                          kind="proxy"
                          result={app.delay}
                          pending={pendingAiDelays.has(app.id)}
                          running={core === 'Running'}
                          target={nodeText}
                          testUrl={app.test_url}
                          emptyText="点击测速"
                          onClick={() => testAiAppDelay(app.id)}
                        />
                      ) : null}
                    </div>
                  </div>

                  {/* Switch + Primary Launch/Show Window Button */}
                  <div
                    style={{
                      width: '100%',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      paddingTop: 8,
                      borderTop: '1px solid #f1f4f9',
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                      <Switch
                        size="small"
                        checked={app.enabled}
                        disabled={busy}
                        aria-label={`${app.name} 代理开关`}
                        onChange={(checked) => handleToggle(app, checked)}
                      />
                      <Typography.Text type="secondary" size="small">
                        代理
                      </Typography.Text>
                    </div>

                    <Button
                      size="small"
                      theme={app.running ? 'light' : 'solid'}
                      type={app.running ? 'tertiary' : 'primary'}
                      className={app.running ? 'routa-btn-neutral' : undefined}
                      disabled={busy}
                      onClick={() => handleLaunch(app)}
                      style={{ minWidth: 82 }}
                    >
                      {busy ? <Spin size="small" /> : app.running ? '显示窗口' : '启动'}
                    </Button>
                  </div>
                </div>
              );
            })}
          </div>
        </section>

        {/* Uninstalled section — uniform min-height 184px + neutral secondary button (P2-3) */}
        {uninstalledApps.length > 0 && (
          <section style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <Typography.Text strong style={{ fontSize: 13.5, color: '#647082' }}>
                未安装
              </Typography.Text>
              <Tag size="small" color="white" style={{ background: '#f1f4f9', color: '#647082' }}>
                {uninstalledApps.length}
              </Tag>
            </div>

            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fill, minmax(216px, 1fr))',
                gap: 14,
              }}
            >
              {uninstalledApps.map((app) => (
                <div key={app.id} className="routa-ai-tile uninstalled">
                  <AiAppIcon id={app.id} size={44} />
                  <Typography.Text strong style={{ fontSize: 14.5, color: '#3b4656' }}>
                    {app.name}
                  </Typography.Text>
                  <Typography.Text type="tertiary" size="small">
                    未安装
                  </Typography.Text>
                  <Button
                    size="small"
                    className="routa-btn-neutral"
                    icon={<IconExternalOpen size="small" />}
                    iconPosition="right"
                    onClick={() => Toast.info(`正在打开 ${app.name} 官方下载页（${app.download_url}）`)}
                  >
                    下载
                  </Button>
                </div>
              ))}
            </div>
          </section>
        )}
      </div>

      {pickingApp && (
        <NodePickerModal
          visible
          title={`选择节点 · ${pickingApp.app.name}`}
          value={pickingApp.app.node}
          onCancel={() => setPickingApp(null)}
          onPick={(node) => handleNodePicked(pickingApp.app, pickingApp.intent, node)}
        />
      )}

      {confirmState && (
        <UnifiedActionModal
          visible
          app={confirmState.app}
          conflicts={confirmState.conflicts}
          showDisconnect={confirmState.showDisconnect}
          mode={confirmState.mode}
          onCancel={() => setConfirmState(null)}
          onConfirm={(dontAsk) => {
            const act = confirmState.onCommit;
            setConfirmState(null);
            if (dontAsk) updatePreferences({ skip_ai_reset_prompt: true });
            act();
          }}
        />
      )}
    </PageFrame>
  );
}

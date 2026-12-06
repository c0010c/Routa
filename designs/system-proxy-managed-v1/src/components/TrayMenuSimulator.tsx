import { useMemo, useState } from 'react';
import { Button, Modal, Popover, Toast, Tooltip, Typography } from '@douyinfe/semi-ui';
import { useRouta } from '../store/RoutaStore';
import { delayText, delayTone } from '../lib/format';
import { collectOverviewProblems, resolveOverviewSummary } from '../lib/overviewModel';
import { expandMembers, nodeKey, nodeLabel, proxyNameOf } from '../lib/refs';
import { getWindowBodyContainer, InlineAlert } from './Primitives';
import type { CaptureMode, NodeRef } from '../types/routa';

/**
 * 托盘右键菜单 · 方案 A（精简版）交互模拟
 * 严格遵循确认后的 4 组原生级联菜单结构，与原型实时状态完全联动：
 * 1. 只读运行状态行 + 打开主窗口
 * 2. 流量接管单选（系统代理 / TUN / 仅端口代理）
 * 3. 切换默认出口 ▸ 二级级联子菜单（节点列表 + 立即测速）
 * 4. 退出
 */
export function TrayMenuSimulator({ collapsed }: { collapsed: boolean }) {
  const {
    core,
    component,
    connectionMode,
    setCaptureMode,
    isAdmin,
    preferences,
    listeners,
    exits,
    subscriptions,
    manualNodes,
    nodeGroups,
    delays,
    pendingDelays,
    testDelays,
    selectGroupMember,
    changeFixedExitNode,
    monitorTargets,
    lastApplyWarning,
    processRules,
    aiApps,
    settings,
    setRoute,
  } = useRouta();

  const [open, setOpen] = useState(false);
  const [subOpen, setSubOpen] = useState(false);
  const [exitPromptOpen, setExitPromptOpen] = useState(false);

  const summary = useMemo(
    () =>
      resolveOverviewSummary({
        core,
        listeners,
        exits,
        subscriptions,
        manualNodes,
        delays,
        defaultListenerId: preferences.listener_id,
      }),
    [core, listeners, exits, subscriptions, manualNodes, delays, preferences.listener_id],
  );

  const problems = useMemo(
    () =>
      collectOverviewProblems({
        core,
        component,
        listeners,
        subscriptions,
        monitorTargets,
        lastApplyWarning,
      }),
    [core, component, listeners, subscriptions, monitorTargets, lastApplyWarning],
  );

  const coreRunning = core === 'Running';
  const trayState: 'connected' | 'warning' | 'disconnected' = !coreRunning
    ? 'disconnected'
    : problems.length > 0
      ? 'warning'
      : 'connected';

  const statusDotColor =
    trayState === 'connected' ? '#16a34a' : trayState === 'warning' ? '#d97706' : '#dc2626';

  const statusDelayMs = summary.delayResult?.ms;
  const statusHeadline =
    trayState === 'disconnected'
      ? '核心已停'
      : trayState === 'warning'
        ? `存在告警 · ${summary.nodeLabel}`
        : statusDelayMs != null
          ? `运行中 · ${summary.nodeLabel} ${statusDelayMs}ms`
          : `运行中 · ${summary.nodeLabel}`;

  const defaultPort = summary.listener?.port ?? 7890;

  // Candidate nodes for "切换默认出口 ▸" submenu
  const candidateNodes = useMemo(() => {
    const refs: NodeRef[] = summary.groupMembers
      ? expandMembers(subscriptions, manualNodes, nodeGroups, summary.groupMembers)
      : [
          ...subscriptions.flatMap((s) =>
            s.nodes.map((n): NodeRef => ({ subscription_id: s.id, name: n.name })),
          ),
          ...manualNodes.map((m): NodeRef => ({ manual_id: m.id })),
        ];

    const seen = new Set<string>();
    const list: { ref: NodeRef; key: string; label: string; proxyName: string | null }[] = [];
    for (const ref of refs) {
      const key = nodeKey(ref);
      if (seen.has(key)) continue;
      seen.add(key);
      list.push({
        ref,
        key,
        label: nodeLabel(subscriptions, manualNodes, ref),
        proxyName: proxyNameOf(subscriptions, manualNodes, ref),
      });
    }
    return list.slice(0, 10);
  }, [summary.groupMembers, subscriptions, manualNodes, nodeGroups]);

  const selectedKey = summary.selectedRef ? nodeKey(summary.selectedRef) : null;
  const testableNames = useMemo(
    () => candidateNodes.map((c) => c.proxyName).filter((p): p is string => Boolean(p)),
    [candidateNodes],
  );
  const anyTesting = testableNames.some((p) => pendingDelays.has(p));

  const blockingCount = useMemo(() => {
    const ruleBlocks = processRules.filter((r) => r.user_enabled && r.on_fault === 'Block').length;
    const appBlocks = aiApps.filter((a) => a.installed && !a.hidden && a.enabled && a.on_fault === 'Block').length;
    return ruleBlocks + appBlocks;
  }, [processRules, aiApps]);

  const handleCapture = (mode: CaptureMode | null) => {
    if (mode === 'Tun' && !isAdmin) {
      Toast.warning({ content: 'TUN 需要管理员权限（可在概览页模拟提权开启）', duration: 2, showClose: false });
      return;
    }
    setCaptureMode(mode);
    setOpen(false);
    setSubOpen(false);
  };

  const handlePickExit = (ref: NodeRef) => {
    if (!summary.exit) return;
    if (typeof summary.exit.kind === 'object' && 'Group' in summary.exit.kind) {
      selectGroupMember(summary.exit.id, ref);
    } else {
      changeFixedExitNode(summary.exit.id, ref);
    }
    if (coreRunning) testDelays([summary.exit.name]);
    setOpen(false);
    setSubOpen(false);
  };

  const handleQuit = () => {
    setOpen(false);
    setSubOpen(false);
    if (settings.exit_prompt && blockingCount > 0) {
      setExitPromptOpen(true);
    } else {
      Toast.info({ content: '原型演示：已从托盘菜单退出 Routa', duration: 1.8, showClose: false });
    }
  };

  const menuContent = (
    <div
      className="routa-tray-menu"
      role="menu"
      aria-label="托盘右键菜单"
      onMouseLeave={() => setSubOpen(false)}
    >
      {/* Group 1: 只读运行状态行 + 打开主窗口 */}
      <div className="routa-tray-status" role="presentation" title={statusHeadline}>
        <span className="routa-tray-dot" style={{ background: statusDotColor }} />
        <span className="routa-tray-status-text tabular-nums">{statusHeadline}</span>
      </div>
      <button
        type="button"
        role="menuitem"
        className="routa-tray-item"
        onMouseEnter={() => setSubOpen(false)}
        onClick={() => {
          setRoute('overview');
          setOpen(false);
          Toast.info({ content: '主窗口已置于前台', duration: 1.5, showClose: false });
        }}
      >
        <span className="routa-tray-item-left">
          <span className="routa-tray-check" aria-hidden="true" />
          <span>打开主窗口</span>
        </span>
      </button>

      <div className="routa-tray-sep" role="separator" />

      {/* Group 2: 流量接管单选 */}
      <button
        type="button"
        role="menuitemradio"
        aria-checked={connectionMode === 'System'}
        disabled={!coreRunning || (connectionMode !== 'System' && Boolean(summary.systemReason))}
        className="routa-tray-item"
        onMouseEnter={() => setSubOpen(false)}
        onClick={() => handleCapture('System')}
      >
        <span className="routa-tray-item-left">
          <span className="routa-tray-check" aria-hidden="true">
            {connectionMode === 'System' ? '✓' : ''}
          </span>
          <span className="tabular-nums">系统代理 (:{defaultPort})</span>
        </span>
      </button>
      <button
        type="button"
        role="menuitemradio"
        aria-checked={connectionMode === 'Tun'}
        disabled={!coreRunning}
        className="routa-tray-item"
        onMouseEnter={() => setSubOpen(false)}
        onClick={() => handleCapture('Tun')}
      >
        <span className="routa-tray-item-left">
          <span className="routa-tray-check" aria-hidden="true">
            {connectionMode === 'Tun' ? '✓' : ''}
          </span>
          <span>虚拟网卡 (TUN)</span>
        </span>
      </button>
      <button
        type="button"
        role="menuitemradio"
        aria-checked={connectionMode === null || connectionMode === 'Apps'}
        className="routa-tray-item"
        onMouseEnter={() => setSubOpen(false)}
        onClick={() => handleCapture(null)}
      >
        <span className="routa-tray-item-left">
          <span className="routa-tray-check" aria-hidden="true">
            {connectionMode === null || connectionMode === 'Apps' ? '✓' : ''}
          </span>
          <span>仅端口代理（不接管）</span>
        </span>
      </button>

      <div className="routa-tray-sep" role="separator" />

      {/* Group 3: 切换默认出口 ▸ 二级级联子菜单 */}
      <div
        className={`routa-tray-item routa-tray-has-sub ${subOpen ? 'open' : ''} ${!summary.switchable ? 'disabled' : ''}`}
        role="menuitem"
        aria-haspopup="menu"
        aria-expanded={subOpen}
        aria-disabled={!summary.switchable}
        tabIndex={summary.switchable ? 0 : -1}
        onMouseEnter={() => {
          if (summary.switchable) setSubOpen(true);
        }}
        onClick={() => {
          if (summary.switchable) setSubOpen((v) => !v);
        }}
        onKeyDown={(e) => {
          if (summary.switchable && (e.key === 'Enter' || e.key === 'ArrowRight' || e.key === ' ')) {
            e.preventDefault();
            setSubOpen(true);
          }
        }}
      >
        <span className="routa-tray-item-left">
          <span className="routa-tray-check" aria-hidden="true" />
          <span>切换默认出口</span>
        </span>
        <span className="routa-tray-arrow" aria-hidden="true">
          ▸
        </span>

        {subOpen && summary.switchable && (
          <div
            className="routa-tray-submenu"
            role="menu"
            aria-label="切换默认出口子菜单"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="routa-tray-submenu-list">
              {candidateNodes.map((c) => {
                const isCur = c.key === selectedKey;
                const d = c.proxyName ? delays[c.proxyName] : undefined;
                const pending = c.proxyName ? pendingDelays.has(c.proxyName) : false;
                const tone = d && d.ms != null ? delayTone(d.ms) : null;
                const delayColor =
                  tone === 'green'
                    ? '#0f7b0f'
                    : tone === 'amber'
                      ? '#b45309'
                      : tone === 'red'
                        ? '#c42b1c'
                        : '#8c96a6';
                return (
                  <button
                    key={c.key}
                    type="button"
                    role="menuitemradio"
                    aria-checked={isCur}
                    className="routa-tray-item"
                    onClick={() => handlePickExit(c.ref)}
                  >
                    <span className="routa-tray-item-left">
                      <span className="routa-tray-check" aria-hidden="true">
                        {isCur ? '✓' : ''}
                      </span>
                      <span className="routa-tray-node-name">{c.label}</span>
                    </span>
                    <span className="routa-tray-delay tabular-nums" style={{ color: delayColor }}>
                      {pending ? '…' : d ? delayText(d) : '—'}
                    </span>
                  </button>
                );
              })}
            </div>

            <div className="routa-tray-sep" role="separator" />

            <button
              type="button"
              role="menuitem"
              className="routa-tray-item"
              disabled={!coreRunning || anyTesting || testableNames.length === 0}
              onClick={() => testDelays(testableNames)}
            >
              <span className="routa-tray-item-left">
                <span className="routa-tray-check" aria-hidden="true" />
                <span>{anyTesting ? '测速中…' : '立即测速'}</span>
              </span>
            </button>
          </div>
        )}
      </div>

      <div className="routa-tray-sep" role="separator" />

      {/* Group 4: 退出 */}
      <button
        type="button"
        role="menuitem"
        className="routa-tray-item danger"
        onMouseEnter={() => setSubOpen(false)}
        onClick={handleQuit}
      >
        <span className="routa-tray-item-left">
          <span className="routa-tray-check" aria-hidden="true" />
          <span>退出</span>
        </span>
      </button>
    </div>
  );

  const triggerEl = collapsed ? (
    <Tooltip
      content="托盘右键菜单模拟"
      position="right"
      spacing={10}
      showArrow={false}
      mouseEnterDelay={160}
      mouseLeaveDelay={0}
      className="routa-sider-tooltip"
    >
      <button
        type="button"
        aria-label="打开托盘右键菜单模拟"
        onContextMenu={(e) => {
          e.preventDefault();
          setOpen(true);
        }}
        style={{
          position: 'relative',
          width: 28,
          height: 28,
          borderRadius: 6,
          border: '1px dashed #cbd5e1',
          background: '#f8fafc',
          color: '#647082',
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          cursor: 'pointer',
        }}
      >
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <rect x="2" y="3" width="12" height="10" rx="2" stroke="currentColor" strokeWidth="1.35" />
          <path d="M2 10h12" stroke="currentColor" strokeWidth="1.35" />
          <circle cx="11" cy="11.5" r="0.9" fill="currentColor" />
        </svg>
        <span
          style={{
            position: 'absolute',
            top: 3,
            right: 3,
            width: 5,
            height: 5,
            borderRadius: '50%',
            background: statusDotColor,
          }}
        />
      </button>
    </Tooltip>
  ) : (
    <button
      type="button"
      aria-label="打开托盘右键菜单模拟"
      onContextMenu={(e) => {
        e.preventDefault();
        setOpen(true);
      }}
      style={{
        height: 20,
        padding: '0 6px',
        borderRadius: 5,
        border: '1px dashed #cbd5e1',
        background: '#f8fafc',
        color: '#647082',
        fontSize: 11,
        fontWeight: 500,
        cursor: 'pointer',
        display: 'inline-flex',
        alignItems: 'center',
        gap: 4,
        whiteSpace: 'nowrap',
      }}
    >
      <span
        style={{
          width: 6,
          height: 6,
          borderRadius: '50%',
          background: statusDotColor,
          flexShrink: 0,
        }}
      />
      <span>托盘</span>
    </button>
  );

  return (
    <>
      <Popover
        visible={open}
        onVisibleChange={(v) => {
          setOpen(v);
          if (!v) setSubOpen(false);
        }}
        trigger="click"
        position="rightBottom"
        showArrow={false}
        spacing={8}
        content={menuContent}
        style={{
          padding: 0,
          background: 'transparent',
          boxShadow: 'none',
          border: 'none',
          overflow: 'visible',
        }}
      >
        {triggerEl}
      </Popover>

      <Modal
        visible={exitPromptOpen}
        title="退出 Routa"
        width={440}
        className="routa-fixed-modal routa-modal-h-delete"
        getPopupContainer={getWindowBodyContainer}
        onCancel={() => setExitPromptOpen(false)}
        footer={
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
            <Button className="routa-btn-neutral" onClick={() => setExitPromptOpen(false)}>
              取消
            </Button>
            <Button
              theme="solid"
              type="danger"
              onClick={() => {
                setExitPromptOpen(false);
                Toast.info({ content: '原型演示：已从托盘菜单退出 Routa', duration: 1.8, showClose: false });
              }}
            >
              确认退出
            </Button>
          </div>
        }
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <InlineAlert
            type="warning"
            description={`当前有 ${blockingCount} 项规则开启了「故障阻断」保护，退出后相关程序将被防火墙拦截以防裸连。`}
          />
          <Typography.Text type="secondary" size="small" style={{ lineHeight: 1.6 }}>
            如需退出后允许这些程序恢复直连，请先在「应用」或「进程分流」中关闭对应阻断策略。
          </Typography.Text>
        </div>
      </Modal>
    </>
  );
}

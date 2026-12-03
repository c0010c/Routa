import { useEffect, useMemo, useState } from 'react';
import { Button, Popover, Progress, Spin, Switch, Tooltip } from '@douyinfe/semi-ui';
import { IconChevronRight, IconRefresh } from '@douyinfe/semi-icons';
import { useRouta, useTelemetry } from '../../store/RoutaStore';
import { delayText, delayTone, formatBytes, formatRate } from '../../lib/format';
import { nodeLabel } from '../../lib/refs';
import {
  TYPE_LABEL,
  collectOverviewProblems,
  getHeroStateMeta,
  resolveOverviewSummary,
} from '../../lib/overviewModel';
import { DualSparklineChart } from '../../components/OverviewCharts';
import {
  CaptureModeSegment,
  CoreActionGroup,
  DefaultListenerPicker,
  ProblemsCapsule,
} from '../../components/OverviewShared';
import { DelayBadge } from '../../components/DelayBadge';
import { AiAppIcon } from '../../components/AiAppIcons';
import { DiffBadge } from '../../components/DiffAnnotations';
import { getWindowBodyContainer, InfoButton } from '../../components/Primitives';
import { deriveStatus } from '../ai/shared';
import type { CaptureMode } from '../../types/routa';

/**
 * 概览页常驻底部内核状态栏（按确认仅驻留概览页，挂载于 PageFrame footer，小窗口下绝不掉出首屏 #7）
 */
export function OverviewKernelFooter() {
  const {
    core,
    component,
    listeners,
    subscriptions,
    monitorTargets,
    lastApplyWarning,
    settings,
    setRoute,
  } = useRouta();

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

  return (
    <div
      style={{
        minHeight: 36,
        padding: '4px 6px 0',
        borderTop: '1px solid #e5ebf3',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 12,
        flexWrap: 'wrap',
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
        <span className="tabular-nums" style={{ fontSize: 12.5, color: '#647082', whiteSpace: 'nowrap' }}>
          mihomo v1.19.33 · :{settings.controller_port}
        </span>
        <CoreActionGroup />
        <DiffBadge id={7} position="top" />
      </div>

      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <ProblemsCapsule problems={problems} compact />
        <Button size="small" theme="borderless" style={{ color: '#647082' }} onClick={() => setRoute('diagnostics')}>
          故障诊断
        </Button>
      </div>
    </div>
  );
}

/**
 * 双层通透台（Balanced Horizon）
 */
export function SchemeHorizon({
  onPickNode,
  onSelectCapture,
}: {
  onPickNode: () => void;
  onSelectCapture: (mode: CaptureMode | null) => void;
}) {
  const {
    core,
    setCoreAction,
    component,
    connectionMode,
    captureSwitching,
    preferences,
    updatePreferences,
    listeners,
    exits,
    subscriptions,
    manualNodes,
    delays,
    pendingDelays,
    testDelays,
    aiApps,
    busyAiApps,
    toggleAiApp,
    ruleStatus,
    installComponent,
    retryComponent,
    toggleListenerEnabled,
    settings,
    monitorTargets,
    probingMonitor,
    probeMonitorNow,
    resetTraffic,
    setRoute,
  } = useRouta();
  const { totalRate, totalTraffic, rateHistory, perListenerRate, connections } = useTelemetry();

  const [compactHeight, setCompactHeight] = useState(
    () => typeof window !== 'undefined' && window.innerHeight < 700,
  );
  const [confirmClearOpen, setConfirmClearOpen] = useState(false);

  useEffect(() => {
    const onResize = () => setCompactHeight(window.innerHeight < 700);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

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

  const hero = getHeroStateMeta(core, connectionMode);
  const coreRunning = core === 'Running';
  const coreStarting = core === 'Starting';
  const coreCrashed = typeof core === 'object';
  const delayPending = summary.proxyKey ? pendingDelays.has(summary.proxyKey) : false;
  const installedApps = useMemo(
    () => aiApps.filter((a) => a.installed && !a.hidden).slice(0, 4),
    [aiApps],
  );
  const appEntries = useMemo(
    () =>
      installedApps.map((app) => ({
        app,
        status: deriveStatus(app, ruleStatus, core, component),
      })),
    [installedApps, ruleStatus, core, component],
  );
  const effectiveAppCount = appEntries.filter(({ status }) => status.tone === 'ok').length;
  const issueAppCount = appEntries.filter(
    ({ app, status }) => app.enabled && (status.tone === 'warn' || status.tone === 'error'),
  ).length;
  const quotaSubs = useMemo(() => subscriptions.filter((s) => s.usage && s.usage.total).slice(0, 2), [subscriptions]);
  const monOk = monitorTargets.filter((t) => t.probed && !t.down).length;
  const monDown = monitorTargets.filter((t) => t.down).length;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: compactHeight ? 12 : 16 }}>
      {/* TOP HORIZON CARD: Unified Connection Control + Live Traffic Wave */}
      <div className="routa-horizon-hero">
        {/* Left Half: Balanced Capture Header + Hero Exit Node + Default Listener Footer */}
        <div
          className="routa-horizon-hero-left"
          style={{
            background: hero.active
              ? 'linear-gradient(155deg, #ffffff 0%, #f6faff 100%)'
              : '#ffffff',
          }}
        >
          {/* Row 1: Single Balanced Header */}
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 7, minWidth: 0, flexShrink: 0 }}>
              <span
                className={`routa-pulse-dot ${hero.active ? 'active' : ''}`}
                style={{
                  width: 8,
                  height: 8,
                  borderRadius: '50%',
                  background: hero.tone,
                  color: hero.tone,
                  flexShrink: 0,
                }}
              />
              <span style={{ fontSize: 13.5, fontWeight: 600, color: coreRunning ? '#3b4656' : hero.titleColor, whiteSpace: 'nowrap' }}>
                {coreRunning ? '系统接管' : hero.title}
              </span>
              <InfoButton
                label="查看系统接管与内核独立运行说明"
                content="内核运行与系统接管互相独立；关闭系统代理和 TUN 后，本地代理端口与应用/进程分流规则仍可正常工作。"
              />
            </div>

            <CaptureModeSegment
              connectionMode={connectionMode}
              switchingMode={captureSwitching}
              coreRunning={coreRunning}
              systemReason={summary.systemReason}
              tunReason={summary.tunReason}
              onSelect={onSelectCapture}
            />
          </div>

          {/* Row 2: Current Active Exit Node & Latency */}
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 14,
              padding: compactHeight ? '2px 0' : '6px 0',
            }}
          >
            <div
              onClick={summary.switchable ? onPickNode : undefined}
              style={{
                flex: 1,
                minWidth: 0,
                cursor: summary.switchable ? 'pointer' : 'default',
              }}
            >
              <div
                title={summary.nodeLabel}
                className="routa-ellipsis"
                style={{
                  fontSize: compactHeight ? 19.5 : 22,
                  fontWeight: 600,
                  color: coreRunning ? '#0B1B33' : '#647082',
                  letterSpacing: '-0.02em',
                  lineHeight: 1.3,
                }}
              >
                {summary.nodeLabel}
              </div>
              <div
                title={`${summary.sourceLabel || '当前出口'}${summary.strategyLabel ? ` · ${summary.strategyLabel}` : ''}`}
                className="routa-ellipsis"
                style={{ fontSize: 12.5, color: '#647082', marginTop: 3 }}
              >
                {summary.sourceLabel || '当前出口'}
                {summary.strategyLabel ? ` · ${summary.strategyLabel}` : ''}
                {coreRunning && !connectionMode ? ' · 仅本地端口生效' : ''}
              </div>
            </div>

            <div style={{ flexShrink: 0 }}>
              <DelayBadge
                capsule
                kind="proxy"
                result={summary.delayResult}
                pending={delayPending}
                running={coreRunning}
                target={summary.nodeLabel}
                testUrl={settings.delay_test_url}
                onClick={summary.proxyKey ? () => testDelays([summary.proxyKey!]) : undefined}
              />
            </div>
          </div>

          {/* Row 3: Default Listener Left, Primary Action Right */}
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 10,
              paddingTop: compactHeight ? 8 : 12,
              borderTop: '1px solid #eef2f7',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
              <Tooltip content="系统代理与 TUN 统一经由此入口转发；右侧「切换节点」直接切换该入口绑定的出口节点">
                <span style={{ fontSize: 12, color: '#647082', flexShrink: 0, whiteSpace: 'nowrap', cursor: 'help' }}>
                  接管入口
                </span>
              </Tooltip>
              <DefaultListenerPicker
                current={summary.listener}
                listeners={listeners}
                captureActive={!!connectionMode}
                onPick={(id) =>
                  updatePreferences({
                    listener_id: id,
                    system_listener_id: connectionMode === 'System' ? id : preferences.system_listener_id,
                  })
                }
                compact
              />
            </div>

            {!coreRunning ? (
              <Button
                size="small"
                theme="solid"
                type={coreCrashed ? 'danger' : 'primary'}
                disabled={coreStarting}
                style={{ flexShrink: 0 }}
                onClick={() => setCoreAction(coreCrashed ? 'restart' : 'start')}
              >
                {coreStarting ? <Spin size="small" /> : '启动内核'}
              </Button>
            ) : (
              <Tooltip content={summary.listener ? `切换「${summary.listener.name}」的出口节点` : '切换出口节点'}>
                <span style={{ display: 'inline-flex', flexShrink: 0 }}>
                  <Button
                    size="small"
                    theme="light"
                    type="primary"
                    disabled={!summary.switchable}
                    onClick={onPickNode}
                  >
                    切换节点
                  </Button>
                </span>
              </Tooltip>
            )}
          </div>
        </div>

        {/* Right Half: Calm Live Traffic Wave with Muted Confirmed Clear Action (#4) */}
        <div className="routa-horizon-hero-right">
          <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 8, flexWrap: 'nowrap' }}>
            <div style={{ display: 'flex', alignItems: 'baseline', gap: 12, flexWrap: 'nowrap', minWidth: 0 }}>
              <Tooltip content="实时下行速率（对应蓝色实线波形）">
                <div style={{ whiteSpace: 'nowrap' }}>
                  <span style={{ fontSize: 13.5, fontWeight: 700, color: coreRunning ? '#0071E6' : '#94A3B8', marginRight: 4 }}>
                    ↓
                  </span>
                  <span className="tabular-nums" style={{ fontSize: compactHeight ? 20 : 22.5, fontWeight: 700, color: '#0B1B33', letterSpacing: '-0.02em' }}>
                    {coreRunning ? formatRate(totalRate.down) : '—'}
                  </span>
                </div>
              </Tooltip>
              <Tooltip content="实时上行速率（对应绿色虚线波形）">
                <div style={{ whiteSpace: 'nowrap' }}>
                  <span style={{ fontSize: 12.5, fontWeight: 700, color: coreRunning ? '#10B981' : '#94A3B8', marginRight: 3 }}>
                    ↑
                  </span>
                  <span className="tabular-nums" style={{ fontSize: 14, fontWeight: 600, color: '#4b5668' }}>
                    {coreRunning ? formatRate(totalRate.up) : '—'}
                  </span>
                </div>
              </Tooltip>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: 6, whiteSpace: 'nowrap', flexShrink: 0 }}>
              <span className="tabular-nums" style={{ fontSize: 12, color: '#647082' }}>
                累计 <strong style={{ color: '#0B1B33' }}>{formatBytes(totalTraffic.up + totalTraffic.down)}</strong>
              </span>
              <Popover
                visible={confirmClearOpen}
                onVisibleChange={setConfirmClearOpen}
                trigger="click"
                position="bottomRight"
                getPopupContainer={getWindowBodyContainer}
                content={
                  <div style={{ width: 224, padding: 12, display: 'flex', flexDirection: 'column', gap: 10 }}>
                    <div style={{ fontSize: 12.5, fontWeight: 600, color: '#0B1B33' }}>清零累计流量统计？</div>
                    <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 6 }}>
                      <Button size="small" className="routa-btn-neutral" onClick={() => setConfirmClearOpen(false)}>
                        取消
                      </Button>
                      <Button
                        size="small"
                        theme="solid"
                        type="primary"
                        onClick={() => {
                          setConfirmClearOpen(false);
                          resetTraffic();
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
                    padding: '0 6px',
                    borderRadius: 5,
                    border: '1px solid #e2e8f0',
                    background: '#f8fafc',
                    color: '#647082',
                    fontSize: 11.5,
                    cursor: 'pointer',
                  }}
                >
                  清零
                </button>
              </Popover>
              <DiffBadge id={4} position="bottomRight" />
            </div>
          </div>

          <DualSparklineChart history={rateHistory} running={coreRunning} height={compactHeight ? 102 : 138} />
        </div>
      </div>

      {/* BOTTOM INSIGHT SHEET */}
      <div className="routa-horizon-sheet">
        {/* Column 1: Apps (#8 explicit effective count + inline conflict pill + clean right numeric column) */}
        <div className="routa-horizon-col routa-horizon-col-apps">
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0, whiteSpace: 'nowrap' }}>
              <span style={{ fontSize: 13.5, fontWeight: 600, color: '#0B1B33' }}>
                应用{' '}
                <span className="tabular-nums" style={{ fontWeight: 500, color: '#647082', fontSize: 12 }}>
                  {effectiveAppCount}/{installedApps.length} 已生效
                </span>
              </span>
              {issueAppCount > 0 && (
                <button
                  type="button"
                  onClick={() => setRoute('ai-apps')}
                  style={{
                    border: '1px solid #fde68a',
                    background: '#fffbeb',
                    color: '#b45309',
                    borderRadius: 999,
                    padding: '0 7px',
                    height: 19,
                    fontSize: 11,
                    fontWeight: 600,
                    cursor: 'pointer',
                  }}
                >
                  {issueAppCount} 待处理
                </button>
              )}
              <DiffBadge id={8} position="top" />
            </div>
            <Button
              size="small"
              theme="borderless"
              icon={<IconChevronRight size="extra-small" />}
              iconPosition="right"
              style={{ height: 22, padding: 0, fontSize: 12, flexShrink: 0 }}
              onClick={() => setRoute('ai-apps')}
            >
              管理
            </Button>
          </div>

          <div style={{ flex: 1, display: 'flex', flexDirection: 'column', justifyContent: 'space-between', gap: 6 }}>
            {appEntries.map(({ app, status }) => {
              const busy = busyAiApps.has(app.id);
              const nName = app.node ? nodeLabel(subscriptions, manualNodes, app.node) : '未选节点';
              const hasIssue = app.enabled && (status.tone === 'warn' || status.tone === 'error');
              const dotColor =
                status.tone === 'ok'
                  ? '#12A150'
                  : status.tone === 'error'
                    ? '#C42B1C'
                    : status.tone === 'warn'
                      ? '#D97706'
                      : app.running
                        ? '#94A3B8'
                        : null;
              const delayColor =
                app.delay?.ms != null
                  ? delayTone(app.delay.ms) === 'green'
                    ? '#0F7B0F'
                    : delayTone(app.delay.ms) === 'amber'
                      ? '#B45309'
                      : '#C42B1C'
                  : '#647082';

              const handleIssueClick = () => {
                if (status.action === 'start-core') {
                  setCoreAction('start');
                } else if (status.action === 'fix-component') {
                  if (typeof component === 'object') retryComponent();
                  else installComponent();
                } else {
                  setRoute('ai-apps');
                }
              };

              return (
                <div
                  key={app.id}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 10,
                    padding: '3px 0',
                  }}
                >
                  <AiAppIcon id={app.id} name={app.name} accentColor={app.accent_color} size={24} />
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                      <span className="routa-ellipsis" style={{ fontSize: 13, fontWeight: 600, color: '#0B1B33' }}>
                        {app.name}
                      </span>
                      {dotColor && !hasIssue && (
                        <Tooltip content={`${status.detail}${app.running ? '（进程运行中）' : ''}`}>
                          <span
                            style={{ width: 6, height: 6, borderRadius: '50%', background: dotColor, flexShrink: 0 }}
                          />
                        </Tooltip>
                      )}
                      {hasIssue && (
                        <Tooltip content={status.detail}>
                          <button
                            type="button"
                            onClick={handleIssueClick}
                            style={{
                              border: `1px solid ${status.tone === 'error' ? '#fecaca' : '#fde68a'}`,
                              background: status.tone === 'error' ? '#fef2f2' : '#fffbeb',
                              color: status.tone === 'error' ? '#b91c1c' : '#b45309',
                              borderRadius: 999,
                              height: 18,
                              padding: '0 6px',
                              fontSize: 10.5,
                              fontWeight: 600,
                              whiteSpace: 'nowrap',
                              cursor: 'pointer',
                              flexShrink: 0,
                            }}
                          >
                            {status.short || status.label}
                          </button>
                        </Tooltip>
                      )}
                    </div>
                    <Tooltip content={nName} position="bottomLeft">
                      <span className="routa-ellipsis" style={{ fontSize: 11.5, color: '#8c96a6' }}>
                        {nName}
                      </span>
                    </Tooltip>
                  </div>

                  {/* Unified right-aligned status/latency column matching Local Listeners column (#8) */}
                  <span
                    className="tabular-nums"
                    style={{
                      minWidth: 48,
                      textAlign: 'right',
                      fontSize: 11.5,
                      fontWeight: status.tone === 'ok' || hasIssue ? 600 : 400,
                      color: hasIssue
                        ? status.tone === 'error'
                          ? '#b91c1c'
                          : '#b45309'
                        : status.tone === 'ok' && app.delay?.ms != null
                          ? delayColor
                          : '#9aa5b5',
                      flexShrink: 0,
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {hasIssue
                      ? '未生效'
                      : status.tone === 'ok' && app.delay?.ms != null
                        ? delayText(app.delay)
                        : app.enabled
                          ? '生效中'
                          : '直连'}
                  </span>

                  <Tooltip content={hasIssue ? `${status.detail}（点击移交后正式生效）` : undefined}>
                    <span style={{ display: 'inline-flex', flexShrink: 0 }}>
                      <Switch
                        size="small"
                        className={hasIssue ? 'routa-switch-pending' : undefined}
                        aria-label={`${app.name} 代理开关`}
                        checked={app.enabled}
                        disabled={busy || !coreRunning}
                        onChange={(checked) =>
                          toggleAiApp(
                            app.id,
                            checked,
                            app.node ?? { subscription_id: 'sub-main', name: '美国 02 · Silicon Valley' },
                          )
                        }
                      />
                    </span>
                  </Tooltip>
                </div>
              );
            })}
          </div>
        </div>

        {/* Column 2: Local Listeners */}
        <div className="routa-horizon-col routa-horizon-col-proxies">
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, whiteSpace: 'nowrap' }}>
              <span style={{ fontSize: 13.5, fontWeight: 600, color: '#0B1B33' }}>
                代理{' '}
                <span className="tabular-nums" style={{ fontWeight: 500, color: '#8c96a6', fontSize: 12 }}>
                  {summary.effectiveCount}/{listeners.length}
                </span>
              </span>
            </div>
            <Button
              size="small"
              theme="borderless"
              icon={<IconChevronRight size="extra-small" />}
              iconPosition="right"
              style={{ height: 22, padding: 0, fontSize: 12, flexShrink: 0 }}
              onClick={() => setRoute('listeners')}
            >
              管理
            </Button>
          </div>

          <div style={{ flex: 1, display: 'flex', flexDirection: 'column', justifyContent: 'space-between', gap: 6 }}>
            {listeners.map((l) => {
              const rate = perListenerRate[l.id] ?? { up: 0, down: 0 };
              const active = coreRunning && l.user_enabled && !!l.exit && !l.failed_port;
              return (
                <div
                  key={l.id}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 8,
                    padding: '4px 0',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                    <span
                      style={{
                        width: 7,
                        height: 7,
                        borderRadius: '50%',
                        background: l.failed_port ? '#C42B1C' : active ? '#0F7B0F' : '#CBD5E1',
                        flexShrink: 0,
                      }}
                    />
                    <div style={{ minWidth: 0 }}>
                      <span title={l.name} className="routa-ellipsis" style={{ fontSize: 13, fontWeight: 500, color: '#0B1B33' }}>
                        {l.name}
                      </span>
                      <span className="tabular-nums" style={{ fontSize: 11.5, color: '#8c96a6', whiteSpace: 'nowrap', display: 'block' }}>
                        :{l.port} · {TYPE_LABEL[l.listener_type]}
                      </span>
                    </div>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexShrink: 0 }}>
                    <span
                      className="tabular-nums"
                      style={{ fontSize: 12, color: l.failed_port ? '#C42B1C' : active ? '#4b5668' : '#9aa5b5', fontWeight: l.failed_port ? 600 : 400, whiteSpace: 'nowrap' }}
                    >
                      {l.failed_port ? '端口冲突' : active ? formatRate(rate.down) : '停用'}
                    </span>
                    <Switch
                      size="small"
                      aria-label={`启用 ${l.name}`}
                      checked={l.user_enabled}
                      onChange={(c) => toggleListenerEnabled(l.id, c)}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* Column 3: Subscriptions Quota + Live Activity Summary */}
        <div className="routa-horizon-col routa-horizon-col-subs">
          <div className="routa-horizon-subs-top">
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
              <span style={{ fontSize: 13.5, fontWeight: 600, color: '#0B1B33', whiteSpace: 'nowrap' }}>订阅配额</span>
              <Button
                size="small"
                theme="borderless"
                icon={<IconChevronRight size="extra-small" />}
                iconPosition="right"
                style={{ height: 22, padding: 0, fontSize: 12, flexShrink: 0 }}
                onClick={() => setRoute('subscriptions')}
              >
                全部
              </Button>
            </div>

            {quotaSubs.map((sub) => {
              const used = (sub.usage?.upload ?? 0) + (sub.usage?.download ?? 0);
              const total = sub.usage?.total ?? 1;
              const pct = Math.min(100, Math.round((used / total) * 100));
              const days =
                sub.usage?.expire != null
                  ? Math.max(0, Math.ceil((sub.usage.expire - Math.floor(Date.now() / 1000)) / 86400))
                  : null;
              const warn = pct >= 85 || (days !== null && days <= 5);
              return (
                <div key={sub.id} style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, fontSize: 12 }}>
                    <span title={sub.name} className="routa-ellipsis" style={{ fontWeight: 500, color: '#3b4656' }}>
                      {sub.name}
                    </span>
                    <span className="tabular-nums" style={{ color: warn ? '#B45309' : '#647082', fontWeight: warn ? 600 : 400, flexShrink: 0, whiteSpace: 'nowrap' }}>
                      {pct}%{days !== null ? ` · ${days} 天` : ''}
                    </span>
                  </div>
                  <Progress percent={pct} size="small" stroke={warn ? '#D97706' : '#0071E6'} orbitStroke="#eef2f7" />
                </div>
              );
            })}
          </div>

          {/* Bottom Micro Stats */}
          <div className="routa-horizon-subs-bottom">
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, fontSize: 12.5 }}>
              <span style={{ color: '#647082', whiteSpace: 'nowrap' }}>节点监测</span>
              <div style={{ display: 'flex', alignItems: 'center', gap: 5, whiteSpace: 'nowrap' }}>
                <span className="tabular-nums" style={{ fontWeight: 600, color: '#0B1B33' }}>
                  {monOk} 正常
                  {monDown > 0 && <span style={{ color: '#C42B1C' }}> · {monDown} 异常</span>}
                </span>
                <Tooltip content="立即探测">
                  <span style={{ display: 'inline-flex' }}>
                    <Button
                      size="small"
                      theme="borderless"
                      aria-label="立即探测节点监测"
                      icon={<IconRefresh size="extra-small" />}
                      loading={probingMonitor}
                      disabled={!coreRunning}
                      style={{ width: 20, height: 20, padding: 0 }}
                      onClick={probeMonitorNow}
                    />
                  </span>
                </Tooltip>
              </div>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, fontSize: 12.5 }}>
              <span style={{ color: '#647082', whiteSpace: 'nowrap' }}>活动连接</span>
              <Button size="small" theme="borderless" style={{ height: 20, padding: 0, fontSize: 12.5 }} onClick={() => setRoute('connections')}>
                <span className="tabular-nums" style={{ whiteSpace: 'nowrap' }}>{coreRunning ? connections.length : 0} 个 →</span>
              </Button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

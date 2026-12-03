import { useMemo } from 'react';
import { Button, Progress, Spin, Switch, Tooltip } from '@douyinfe/semi-ui';
import { IconChevronRight, IconInfoCircle, IconRefresh } from '@douyinfe/semi-icons';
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
import { DiffBadge } from '../../components/DiffAnnotations';
import { AiAppIcon } from '../../components/AiAppIcons';
import { deriveStatus } from '../ai/shared';
import type { CaptureMode } from '../../types/routa';

/**
 * 双层通透台（Balanced Horizon）
 * 顶部统一主控 + 实时波形卡（234px）+ 下方通栏三列洞察卡（258px）+ 极简底部状态行（32px）
 */
export function SchemeHorizon({
  onPickNode,
  onRequestResetTraffic,
  onSelectCapture,
}: {
  onPickNode: () => void;
  onRequestResetTraffic: () => void;
  onSelectCapture: (mode: CaptureMode | null) => void;
}) {
  const {
    core,
    setCoreAction,
    component,
    connectionMode,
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
    lastApplyWarning,
    setRoute,
  } = useRouta();
  const { totalRate, totalTraffic, rateHistory, perListenerRate, connections } = useTelemetry();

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
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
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
          {/* Row 1: Single Balanced Header (Status Label on Left, 3-Option Segment on Right) */}
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0, flexShrink: 0 }}>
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
              <Tooltip content="内核运行与系统接管互相独立；关闭系统代理和 TUN 后，本地代理端口与应用/进程分流规则仍可正常工作。">
                <IconInfoCircle size="extra-small" style={{ color: '#a3aebf', cursor: 'help', flexShrink: 0 }} />
              </Tooltip>
            </div>

            <CaptureModeSegment
              connectionMode={connectionMode}
              coreRunning={coreRunning}
              systemReason={summary.systemReason}
              tunReason={summary.tunReason}
              onSelect={onSelectCapture}
            />
          </div>

          {/* Row 2: Dignified Centerpiece — Current Active Exit Node & Latency */}
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 14,
              padding: '6px 0',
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
                  fontSize: 22,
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
                style={{ fontSize: 12.5, color: '#647082', marginTop: 4 }}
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

          {/* Row 3: Clean Bottom Action Strip (Default Listener Left, Primary Action Right) */}
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 10,
              paddingTop: 12,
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
              <DiffBadge id={1} position="top" />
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
                <Button
                  size="small"
                  theme="light"
                  type="primary"
                  disabled={!summary.switchable}
                  style={{ flexShrink: 0 }}
                  onClick={onPickNode}
                >
                  切换节点
                </Button>
              </Tooltip>
            )}
          </div>
        </div>

        {/* Right Half: Calm Live Traffic Wave with Self-Explanatory Color Legend */}
        <div className="routa-horizon-hero-right" style={{ position: 'relative' }}>
          <DiffBadge id={2} floating style={{ top: 6, left: 26 }} position="bottomLeft" />
          <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 8, flexWrap: 'nowrap' }}>
            <div style={{ display: 'flex', alignItems: 'baseline', gap: 12, flexWrap: 'nowrap', minWidth: 0 }}>
              <Tooltip content="实时下行速率（对应蓝色实线波形）">
                <div style={{ whiteSpace: 'nowrap' }}>
                  <span style={{ fontSize: 13.5, fontWeight: 700, color: coreRunning ? '#0071E6' : '#94A3B8', marginRight: 4 }}>
                    ↓
                  </span>
                  <span className="tabular-nums" style={{ fontSize: 22.5, fontWeight: 700, color: '#0B1B33', letterSpacing: '-0.02em' }}>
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

            <div style={{ display: 'flex', alignItems: 'center', gap: 3, whiteSpace: 'nowrap', flexShrink: 0 }}>
              <span className="tabular-nums" style={{ fontSize: 12, color: '#647082' }}>
                累计 <strong style={{ color: '#0B1B33' }}>{formatBytes(totalTraffic.up + totalTraffic.down)}</strong>
              </span>
              <Button size="small" theme="borderless" style={{ height: 22, padding: '0 4px', fontSize: 12 }} onClick={onRequestResetTraffic}>
                清零
              </Button>
            </div>
          </div>

          <DualSparklineChart history={rateHistory} running={coreRunning} height={138} />
        </div>
      </div>

      {/* BOTTOM INSIGHT SHEET: 3-Column Hairline Sheet on Desktop, 2+1 Grid on Compact Windows */}
      <div className="routa-horizon-sheet">
        {/* Column 1: Apps */}
        <div className="routa-horizon-col routa-horizon-col-apps">
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0, whiteSpace: 'nowrap' }}>
              <span style={{ fontSize: 13.5, fontWeight: 600, color: '#0B1B33' }}>
                应用{' '}
                <span className="tabular-nums" style={{ fontWeight: 500, color: '#8c96a6', fontSize: 12 }}>
                  {effectiveAppCount}/{installedApps.length}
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
                  {issueAppCount} 需处理
                </button>
              )}
              <DiffBadge id={3} position="top" />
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
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                      <span className="routa-ellipsis" style={{ fontSize: 13, fontWeight: 600, color: '#0B1B33' }}>
                        {app.name}
                      </span>
                      {dotColor && (
                        <Tooltip content={`${status.detail}${app.running ? '（进程运行中）' : ''}`}>
                          <span
                            style={{ width: 6, height: 6, borderRadius: '50%', background: dotColor, flexShrink: 0 }}
                          />
                        </Tooltip>
                      )}
                    </div>
                    <Tooltip content={nName} position="bottomLeft">
                      <span className="routa-ellipsis" style={{ fontSize: 11.5, color: '#8c96a6' }}>
                        {nName}
                      </span>
                    </Tooltip>
                  </div>
                  {hasIssue ? (
                    <Tooltip content={status.detail}>
                      <button
                        type="button"
                        onClick={handleIssueClick}
                        style={{
                          border: `1px solid ${status.tone === 'error' ? '#fecaca' : '#fde68a'}`,
                          background: status.tone === 'error' ? '#fef2f2' : '#fffbeb',
                          color: status.tone === 'error' ? '#b91c1c' : '#b45309',
                          borderRadius: 999,
                          height: 20,
                          padding: '0 7px',
                          fontSize: 11,
                          fontWeight: 600,
                          whiteSpace: 'nowrap',
                          cursor: 'pointer',
                          flexShrink: 0,
                        }}
                      >
                        {status.short || status.label}
                      </button>
                    </Tooltip>
                  ) : (
                    status.tone === 'ok' &&
                    app.delay?.ms != null && (
                      <span className="tabular-nums" style={{ fontSize: 11.5, fontWeight: 600, color: delayColor, flexShrink: 0, whiteSpace: 'nowrap' }}>
                        {delayText(app.delay)}
                      </span>
                    )
                  )}
                  <Switch
                    size="small"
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
              <DiffBadge id={4} position="top" />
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

      {/* QUIET FOOTER BAR (Fixed 32px) */}
      <div
        style={{
          minHeight: 32,
          padding: '0 4px',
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
          <DiffBadge id={5} position="top" />
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <ProblemsCapsule problems={problems} compact />
          <Button size="small" theme="borderless" style={{ color: '#647082' }} onClick={() => setRoute('diagnostics')}>
            故障诊断
          </Button>
        </div>
      </div>
    </div>
  );
}

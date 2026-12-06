import { useState } from 'react';
import { Button, Popover, Spin, Tag, Toast, Tooltip, Typography } from '@douyinfe/semi-ui';
import {
  IconAlertTriangle,
  IconCheckCircleStroked,
  IconChevronDown,
  IconPlay,
  IconRefresh,
  IconStop,
} from '@douyinfe/semi-icons';
import { useRouta } from '../store/RoutaStore';
import type { CaptureMode, Listener, ProxyMode } from '../types/routa';
import type { OverviewProblem } from '../lib/overviewModel';
import { TYPE_LABEL } from '../lib/overviewModel';
import { getWindowBodyContainer, InfoButton } from './Primitives';

/**
 * High-SNR collapsible problems capsule: fixed 30px height, never pushes page layout.
 */
export function ProblemsCapsule({
  problems,
  compact = false,
}: {
  problems: OverviewProblem[];
  compact?: boolean;
}) {
  const { setRoute, setCoreAction, refreshSubscription, resolvePortConflict } = useRouta();
  const [open, setOpen] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);

  const hasError = problems.some((p) => p.severity === 'error');

  if (problems.length === 0) {
    return (
      <div
        style={{
          height: 30,
          padding: '0 11px',
          borderRadius: 999,
          background: '#f0fdf4',
          border: '1px solid #bbf7d0',
          color: '#0F7B0F',
          fontSize: 12,
          fontWeight: 500,
          display: 'inline-flex',
          alignItems: 'center',
          gap: 6,
          whiteSpace: 'nowrap',
          flexShrink: 0,
        }}
      >
        <IconCheckCircleStroked size="small" />
        <span>{compact ? '运行健康' : '运行健康 · 无异常'}</span>
      </div>
    );
  }

  const primary = problems[0];

  const handleAction = async (p: OverviewProblem) => {
    if (p.category === 'core') {
      setCoreAction(p.id === 'core-crashed' ? 'restart' : 'start');
      setOpen(false);
      return;
    }
    if (p.subscriptionId) {
      setBusyId(p.id);
      await refreshSubscription(p.subscriptionId);
      setBusyId(null);
      return;
    }
    if (p.listenerId) {
      resolvePortConflict(p.listenerId);
      return;
    }
    if (p.targetRoute) {
      setOpen(false);
      setRoute(p.targetRoute);
    }
  };

  return (
    <Popover
      visible={open}
      onVisibleChange={setOpen}
      trigger="click"
      position="topRight"
      getPopupContainer={getWindowBodyContainer}
      content={
        <div style={{ width: 350, padding: 14, display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <Typography.Text strong style={{ fontSize: 13.5 }}>
              运行提醒（{problems.length}）
            </Typography.Text>
            <Button
              size="small"
              theme="borderless"
              onClick={() => {
                setOpen(false);
                setRoute('diagnostics');
              }}
            >
              故障诊断
            </Button>
          </div>

          <div
            style={{
              display: 'flex',
              flexDirection: 'column',
              gap: 8,
              maxHeight: 260,
              overflowY: 'auto',
            }}
          >
            {problems.map((p) => (
              <div
                key={p.id}
                style={{
                  padding: '10px 12px',
                  borderRadius: 8,
                  background: p.severity === 'error' ? '#fef2f2' : '#fffbeb',
                  border: `1px solid ${p.severity === 'error' ? '#fecaca' : '#fde68a'}`,
                  display: 'flex',
                  alignItems: 'flex-start',
                  justifyContent: 'space-between',
                  gap: 10,
                }}
              >
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div
                    style={{
                      fontSize: 13,
                      fontWeight: 600,
                      color: p.severity === 'error' ? '#991b1b' : '#92400e',
                    }}
                  >
                    {p.title}
                  </div>
                  <div
                    style={{
                      fontSize: 12,
                      color: '#4b5668',
                      marginTop: 2,
                      lineHeight: 1.45,
                      wordBreak: 'break-word',
                    }}
                  >
                    {p.detail}
                  </div>
                </div>
                <Button
                  size="small"
                  loading={busyId === p.id}
                  theme={p.severity === 'error' ? 'solid' : 'light'}
                  type={p.severity === 'error' ? 'danger' : 'warning'}
                  style={{ flexShrink: 0 }}
                  onClick={() => void handleAction(p)}
                >
                  {p.actionLabel}
                </Button>
              </div>
            ))}
          </div>
        </div>
      }
    >
      <button
        type="button"
        style={{
          height: 30,
          padding: '0 10px 0 9px',
          borderRadius: 999,
          background: hasError ? '#fef2f2' : '#fffbeb',
          border: `1px solid ${hasError ? '#fecaca' : '#fde68a'}`,
          color: hasError ? '#b91c1c' : '#b45309',
          fontSize: 12,
          fontWeight: 600,
          display: 'inline-flex',
          alignItems: 'center',
          gap: 6,
          cursor: 'pointer',
          maxWidth: compact ? 200 : 300,
          flexShrink: 0,
        }}
      >
        <IconAlertTriangle size="small" style={{ flexShrink: 0 }} />
        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
          {problems.length === 1
            ? compact
              ? '1 项注意'
              : `1 项注意 · ${primary.title}`
            : `${problems.length} 项提醒`}
        </span>
        <IconChevronDown size="extra-small" style={{ flexShrink: 0, opacity: 0.7 }} />
      </button>
    </Popover>
  );
}

/**
 * Compact core lifecycle controls (Start / Restart / Stop) with dynamic fault-block impact notice (#4).
 */
export function CoreActionGroup() {
  const { core, setCoreAction, aiApps, processRules } = useRouta();
  const [confirmStop, setConfirmStop] = useState(false);

  const blockingCount =
    aiApps.filter((a) => a.installed && !a.hidden && a.enabled && a.on_fault === 'Block').length +
    processRules.filter((r) => r.user_enabled && r.on_fault === 'Block').length;

  if (core === 'Starting') {
    return (
      <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, height: 28 }}>
        <Spin size="small" />
        <Typography.Text type="secondary" size="small">
          启动中…
        </Typography.Text>
      </div>
    );
  }

  return (
    <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
      {(core === 'Stopped' || typeof core === 'object') && (
        <Button
          size="small"
          theme="solid"
          type="primary"
          icon={<IconPlay size="small" />}
          onClick={() => setCoreAction('start')}
        >
          启动内核
        </Button>
      )}
      {(core === 'Running' || typeof core === 'object') && (
        <Tooltip content="重启 mihomo 内核">
          <span style={{ display: 'inline-flex' }}>
            <Button
              size="small"
              theme="borderless"
              icon={<IconRefresh size="small" />}
              onClick={() => setCoreAction('restart')}
            >
              重启
            </Button>
          </span>
        </Tooltip>
      )}
      {core === 'Running' && (
        <Popover
          visible={confirmStop}
          onVisibleChange={setConfirmStop}
          trigger="click"
          position="topLeft"
          getPopupContainer={getWindowBodyContainer}
          content={
            <div style={{ width: 284, padding: 12, display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div style={{ fontSize: 13, fontWeight: 600, color: '#0B1B33' }}>确认停止 mihomo 内核？</div>
              <div style={{ fontSize: 12, color: '#647082', lineHeight: 1.5 }}>
                停止后，系统接管、本地代理端口及应用分流规则将暂停转发。
              </div>
              {blockingCount > 0 && (
                <div
                  style={{
                    padding: '7px 9px',
                    borderRadius: 7,
                    background: '#fffbeb',
                    border: '1px solid #fde68a',
                    color: '#92400e',
                    fontSize: 11.5,
                    lineHeight: 1.45,
                  }}
                >
                  当前有 <strong>{blockingCount} 项</strong>应用/分流规则启用了「故障阻断」，内核停止期间对应程序将被拦截断网以防裸连。
                </div>
              )}
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                <Button size="small" className="routa-btn-neutral" onClick={() => setConfirmStop(false)}>
                  取消
                </Button>
                <Button
                  size="small"
                  theme="solid"
                  type="danger"
                  onClick={() => {
                    setConfirmStop(false);
                    setCoreAction('stop');
                  }}
                >
                  确认停止
                </Button>
              </div>
            </div>
          }
        >
          <span style={{ display: 'inline-flex' }}>
            <Button
              size="small"
              theme="borderless"
              type="tertiary"
              className="routa-icon-danger"
              icon={<IconStop size="small" />}
            >
              停止
            </Button>
          </span>
        </Popover>
      )}
    </div>
  );
}

/**
 * Unified Capture Mode Segmented Switcher (关闭 / 系统代理 / TUN) with TUN initializing transition (#4).
 */
export function CaptureModeSegment({
  connectionMode,
  switchingMode,
  systemReason,
  tunReason,
  onSelect,
}: {
  connectionMode: CaptureMode | null;
  switchingMode?: CaptureMode | null;
  coreRunning?: boolean;
  systemReason: string;
  tunReason: string;
  onSelect: (mode: CaptureMode | null) => void;
}) {
  const items: { key: 'Off' | 'System' | 'Tun'; label: string; reason: string }[] = [
    { key: 'Off', label: '关闭', reason: '' },
    { key: 'System', label: '系统代理', reason: connectionMode === 'System' ? '' : systemReason },
    { key: 'Tun', label: 'TUN', reason: connectionMode === 'Tun' ? '' : tunReason },
  ];

  return (
    <div className="routa-capture-seg" role="group" aria-label="系统接管方式">
      {items.map((item) => {
        const isSwitchingHere = switchingMode === item.key;
        const active =
          isSwitchingHere ||
          (switchingMode == null &&
            (item.key === 'Off'
              ? connectionMode === null || connectionMode === 'Apps'
              : connectionMode === item.key));
        const disabled = Boolean(switchingMode) || (item.key !== 'Off' && !active && !!item.reason);
        const btn = (
          <button
            key={item.key}
            type="button"
            disabled={disabled}
            aria-pressed={active}
            className={`routa-capture-seg-btn ${active ? 'active' : ''} ${item.key === 'Off' ? 'off' : ''}`}
            style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}
            onClick={() => onSelect(item.key === 'Off' ? null : item.key)}
          >
            {isSwitchingHere && <Spin size="small" />}
            <span>{isSwitchingHere ? '开启中…' : item.label}</span>
          </button>
        );
        return item.reason ? (
          <Tooltip key={item.key} content={item.reason}>
            <span style={{ display: 'inline-flex' }}>{btn}</span>
          </Tooltip>
        ) : (
          btn
        );
      })}
    </div>
  );
}

/** 分流模式（规则 / 全局 / 直连）：仅作用于系统代理与 TUN */
export function ProxyModeSegment({
  mode,
  onSelect,
}: {
  mode: ProxyMode;
  onSelect: (mode: ProxyMode) => void;
}) {
  const items: { key: ProxyMode; label: string }[] = [
    { key: 'Rule', label: '规则' },
    { key: 'Global', label: '全局' },
    { key: 'Direct', label: '直连' },
  ];
  return (
    <div className="routa-capture-seg" role="group" aria-label="分流模式">
      {items.map((item) => (
        <button
          key={item.key}
          type="button"
          aria-pressed={mode === item.key}
          className={`routa-capture-seg-btn ${mode === item.key ? 'active' : ''}`}
          onClick={() => onSelect(item.key)}
        >
          {item.label}
        </button>
      ))}
    </div>
  );
}

/**
 * Interactive Default Listener Popover Picker
 */
export function DefaultListenerPicker({
  current,
  listeners,
  captureActive,
  onPick,
  compact = false,
}: {
  current: Listener | undefined;
  listeners: Listener[];
  captureActive: boolean;
  onPick: (id: string) => void;
  compact?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const available = listeners.filter((l) => l.listener_type !== 'Http' && !l.auth);

  return (
    <Popover
      visible={open}
      onVisibleChange={setOpen}
      trigger="click"
      position="bottomLeft"
      content={
        <div style={{ width: 276, padding: 10, display: 'flex', flexDirection: 'column', gap: 6 }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '2px 4px' }}>
            <Typography.Text strong size="small">
              默认接管代理
            </Typography.Text>
            <InfoButton
              label="查看默认接管代理限制说明"
              content="仅支持无认证的 Mixed / SOCKS5 本地代理作为默认接管入口"
            />
          </div>
          {available.map((l) => {
            const selected = current?.id === l.id;
            return (
              <button
                key={l.id}
                type="button"
                onClick={() => {
                  onPick(l.id);
                  setOpen(false);
                  if (captureActive && !selected) {
                    Toast.success({
                      content: `已切换默认代理为「${l.name}」并同步接管`,
                      duration: 1.6,
                      showClose: false,
                    });
                  }
                }}
                style={{
                  border: `1px solid ${selected ? '#93c5fd' : '#eef1f6'}`,
                  background: selected ? '#eff6ff' : '#ffffff',
                  borderRadius: 8,
                  padding: '8px 10px',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  cursor: 'pointer',
                  textAlign: 'left',
                }}
              >
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontSize: 13, fontWeight: 600, color: selected ? '#0066d6' : '#0B1B33' }}>
                    {l.name}
                  </div>
                  <div className="tabular-nums" style={{ fontSize: 11.5, color: '#647082' }}>
                    {TYPE_LABEL[l.listener_type]} · :{l.port}
                  </div>
                </div>
                {selected && (
                  <Tag size="small" color="blue">
                    当前
                  </Tag>
                )}
              </button>
            );
          })}
        </div>
      }
    >
      <button
        type="button"
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          gap: 6,
          height: compact ? 28 : 34,
          padding: compact ? '0 8px' : '0 10px',
          borderRadius: 8,
          border: '1px solid #dce4f0',
          background: '#ffffff',
          color: '#0B1B33',
          fontSize: compact ? 12.5 : 13,
          fontWeight: 600,
          cursor: 'pointer',
          maxWidth: '100%',
        }}
      >
        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
          {current ? current.name : '选择代理'}
        </span>
        {current && (
          <span className="tabular-nums" style={{ fontSize: 11.5, fontWeight: 500, color: '#647082' }}>
            :{current.port}
          </span>
        )}
        <IconChevronDown size="extra-small" style={{ color: '#8c96a6', flexShrink: 0 }} />
      </button>
    </Popover>
  );
}

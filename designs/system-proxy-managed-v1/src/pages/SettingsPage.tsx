import { Fragment, useState, type ReactNode } from 'react';
import {
  Button,
  Card,
  Divider,
  Input,
  InputNumber,
  Select,
  Switch,
  TabPane,
  Tabs,
  Toast,
  Tooltip,
  Typography,
} from '@douyinfe/semi-ui';
import {
  IconArrowLeft,
  IconChevronRight,
  IconExternalOpen,
} from '@douyinfe/semi-icons';
import { useRouta } from '../store/RoutaStore';
import type { NodeRef } from '../types/routa';
import { nodeKey } from '../lib/refs';
import { ConfirmDeleteModal } from '../components/ConfirmModal';
import { InfoButton, InlineAlert, PageFrame } from '../components/Primitives';

/** Compact settings row: auxiliary explanations in keyboard-accessible <InfoButton> (#13). */
export function SettingsRow({
  label,
  hint,
  description,
  below,
  children,
}: {
  label: ReactNode;
  hint?: string;
  description?: ReactNode;
  below?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div style={{ padding: '13px 18px' }}>
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 16,
          minHeight: 34,
          flexWrap: 'wrap',
        }}
      >
        <div style={{ flex: '1 1 240px', minWidth: 0 }}>
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 14, fontWeight: 500, color: '#0B1B33' }}>
            <span>{label}</span>
            {hint && <InfoButton content={hint} label={`${typeof label === 'string' ? label : '设置项'}说明`} />}
          </div>
          {description && (
            <Typography.Text type="secondary" size="small" style={{ display: 'block', marginTop: 2 }}>
              {description}
            </Typography.Text>
          )}
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>{children}</div>
      </div>
      {below && <div style={{ marginTop: 12 }}>{below}</div>}
    </div>
  );
}

export function SettingsSection({
  title,
  action,
  footer,
  children,
}: {
  title: string;
  action?: ReactNode;
  footer?: ReactNode;
  children: ReactNode[];
}) {
  const rows = children.filter(Boolean);
  return (
    <section style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
        <Typography.Text strong size="small" style={{ color: '#647082' }}>
          {title}
        </Typography.Text>
        {action}
      </div>
      <Card bodyStyle={{ padding: 0 }} style={{ borderRadius: 10, border: '1px solid #e5e8ef', overflow: 'hidden' }}>
        {rows.map((row, idx) => (
          <Fragment key={idx}>
            {idx > 0 && <Divider margin={0} />}
            {row}
          </Fragment>
        ))}
        {footer}
      </Card>
    </section>
  );
}

function UiPreferencesSections() {
  const {
    preferences,
    updatePreferences,
    settings,
    updateSettings,
    listeners,
    connectionMode,
    setSystemProxyPort,
  } = useRouta();

  const systemListener = listeners.find((l) => l.managed);
  const [sysPort, setSysPort] = useState<number | undefined>(systemListener?.port);
  const activeListeners = listeners.filter((l) => l.user_enabled);
  const taskbar = preferences.taskbar_status;
  const pinnedId = typeof taskbar.mode === 'object' ? taskbar.mode.Fixed : null;
  const modeVal = pinnedId && activeListeners.some((l) => l.id === pinnedId) ? 'fixed' : 'rotate';

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
      <SettingsSection title="系统代理">
        {[
          <SettingsRow
            key="sysport"
            label="系统代理端口"
            hint="系统代理和 TUN 使用的本地混合端口（HTTP + SOCKS5），不会出现在「代理」页；终端等工具也可以用它"
          >
            <InputNumber
              aria-label="系统代理端口"
              style={{ width: 120 }}
              hideButtons
              min={1}
              max={65535}
              value={sysPort}
              onChange={(v) => setSysPort(typeof v === 'number' ? v : undefined)}
              onBlur={() => {
                if (sysPort === undefined || !setSystemProxyPort(sysPort)) setSysPort(systemListener?.port);
              }}
            />
          </SettingsRow>,
        ]}
      </SettingsSection>
      <SettingsSection title="启动与窗口">
        {[
          <SettingsRow key="autostart" label="开机自启" hint="登录 Windows 后自动启动 Routa">
            <Switch
              aria-label="开机自启"
              checked={settings.autostart}
              onChange={(v) => {
                updateSettings({ autostart: v });
                Toast.success('已保存开机自启设置');
              }}
            />
          </SettingsRow>,
          <SettingsRow key="autoconnect" label="启动后自动连接" hint="启动时自动恢复上次选择的节点和接管方式">
            <Switch
              aria-label="启动后自动连接"
              checked={preferences.auto_connect}
              onChange={(v) => {
                updatePreferences({ auto_connect: v });
                Toast.success('已保存启动连接设置');
              }}
            />
          </SettingsRow>,
          <SettingsRow key="tray" label="关闭窗口时">
            <Select
              style={{ width: 150 }}
              value={preferences.close_to_tray ? 'tray' : 'exit'}
              onChange={(v) => updatePreferences({ close_to_tray: v === 'tray' })}
              optionList={[
                { value: 'tray', label: '最小化到托盘' },
                { value: 'exit', label: '退出程序' },
              ]}
            />
          </SettingsRow>,
        ]}
      </SettingsSection>

      <SettingsSection title="任务栏">
        {[
          <SettingsRow
            key="taskbar"
            label="任务栏状态栏"
            hint="在 Windows 11 托盘旁显示实时速率、节点与延迟，空间不足时自动隐藏"
            below={
              taskbar.enabled ? (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
                    <Select
                      style={{ width: 120 }}
                      value={taskbar.traffic}
                      onChange={(v) =>
                        updatePreferences({
                          taskbar_status: { ...taskbar, traffic: v as 'Values' | 'Chart' },
                        })
                      }
                      optionList={[
                        { value: 'Values', label: '数值' },
                        { value: 'Chart', label: '折线图' },
                      ]}
                    />
                    <Select
                      style={{ width: 120 }}
                      value={modeVal}
                      onChange={(v) => {
                        const first = activeListeners[0]?.id;
                        updatePreferences({
                          taskbar_status: {
                            ...taskbar,
                            mode: v === 'fixed' && first ? { Fixed: first } : 'Rotate',
                          },
                        });
                      }}
                      optionList={[
                        { value: 'rotate', label: '轮播' },
                        { value: 'fixed', label: '固定' },
                      ]}
                    />
                    {modeVal === 'fixed' && (
                      <Select
                        style={{ width: 170 }}
                        value={pinnedId ?? activeListeners[0]?.id}
                        onChange={(v) =>
                          updatePreferences({
                            taskbar_status: { ...taskbar, mode: { Fixed: String(v) } },
                          })
                        }
                        optionList={activeListeners.map((l) => ({
                          value: l.id,
                          label: `${l.name}（${l.port}）`,
                        }))}
                      />
                    )}
                  </div>
                  {connectionMode && (
                    <Typography.Text type="tertiary" size="small">
                      已开启{connectionMode === 'System' ? '系统代理' : 'TUN'}，状态栏优先显示接管流量
                    </Typography.Text>
                  )}
                </div>
              ) : null
            }
          >
            <Switch
              aria-label="任务栏状态栏"
              checked={taskbar.enabled}
              onChange={(v) => updatePreferences({ taskbar_status: { ...taskbar, enabled: v } })}
            />
          </SettingsRow>,
        ]}
      </SettingsSection>
    </div>
  );
}

function NodeMonitorSection() {
  const {
    settings,
    updateSettings,
    subscriptions,
    manualNodes,
    monitorTargets,
    probingMonitor,
    probeMonitorNow,
  } = useRouta();
  const nm = settings.node_monitor;
  const [showAll, setShowAll] = useState(false);

  const nodeOptions = [
    ...subscriptions.flatMap((s) =>
      s.nodes.map((n) => ({
        ref: { subscription_id: s.id, name: n.name } as NodeRef,
        label: `${n.name} · ${s.name}`,
      })),
    ),
    ...manualNodes.map((n) => ({
      ref: { manual_id: n.id } as NodeRef,
      label: `${n.name} · 手动`,
    })),
  ];

  const selectedKeys = nm.members.filter((m): m is NodeRef => !('group' in m)).map(nodeKey);
  const okCount = monitorTargets.filter((t) => t.probed && !t.down).length;
  const downCount = monitorTargets.filter((t) => t.down).length;
  const shownTargets = showAll ? monitorTargets : monitorTargets.slice(0, 5);

  return (
    <SettingsSection
      title="节点监测"
      footer={
        nm.enabled ? (
          <div
            style={{
              padding: '12px 18px',
              borderTop: '1px solid #e5e8ef',
              background: '#f8fafc',
              display: 'flex',
              flexDirection: 'column',
              gap: 10,
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12 }}>
              <Typography.Text type="secondary" size="small" className="tabular-nums">
                {monitorTargets.length === 0
                  ? '尚未选择监测节点'
                  : `${okCount} 正常${downCount > 0 ? ` · ${downCount} 不可用` : ''}`}
              </Typography.Text>
              <Button
                size="small"
                className="routa-btn-neutral"
                loading={probingMonitor}
                disabled={!monitorTargets.length}
                onClick={probeMonitorNow}
              >
                {probingMonitor ? '探测中…' : '立即探测'}
              </Button>
            </div>

            {shownTargets.length > 0 && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                {shownTargets.map((t) => (
                  <div key={t.proxy} style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13 }}>
                    <span
                      style={{
                        width: 7,
                        height: 7,
                        borderRadius: '50%',
                        background: !t.probed ? '#94A3B8' : t.down ? '#C42B1C' : '#0F7B0F',
                        flexShrink: 0,
                      }}
                    />
                    <span style={{ fontWeight: 500 }}>{t.label}</span>
                    <Typography.Text type="tertiary" size="small" style={{ flex: 1 }}>
                      {t.used_by.join(' · ')}
                    </Typography.Text>
                    <Typography.Text
                      size="small"
                      className="tabular-nums"
                      style={{ color: t.down ? '#C42B1C' : '#647082' }}
                    >
                      {!t.probed ? '等待探测' : t.down ? '不可用 · 超时' : `${t.last_ms} ms`}
                    </Typography.Text>
                  </div>
                ))}
                {monitorTargets.length > 5 && (
                  <Button
                    size="small"
                    theme="borderless"
                    style={{ alignSelf: 'flex-start', padding: 0 }}
                    onClick={() => setShowAll(!showAll)}
                  >
                    {showAll ? '收起' : `查看全部 ${monitorTargets.length} 个`}
                  </Button>
                )}
              </div>
            )}
          </div>
        ) : undefined
      }
    >
      {[
        <SettingsRow key="mon-enable" label="节点监测" hint="定时探测节点，不可用时发送系统通知">
          <Switch
            aria-label="节点监测"
            checked={nm.enabled}
            onChange={(v) => updateSettings({ node_monitor: { ...nm, enabled: v } })}
          />
        </SettingsRow>,
        nm.enabled ? (
          <SettingsRow
            key="mon-members"
            label={`监测节点（${monitorTargets.length}）`}
            below={
              <Select
                multiple
                filter
                style={{ width: '100%' }}
                placeholder="选择需要定时监测的节点"
                value={selectedKeys}
                onChange={(vals) => {
                  const keys = Array.isArray(vals) ? vals.map(String) : [];
                  const next = keys
                    .map((k) => nodeOptions.find((o) => nodeKey(o.ref) === k)?.ref)
                    .filter((r): r is NodeRef => !!r);
                  updateSettings({ node_monitor: { ...nm, members: next } });
                }}
                optionList={nodeOptions.map((o) => ({ value: nodeKey(o.ref), label: o.label }))}
              />
            }
          />
        ) : null,
        nm.enabled ? (
          <SettingsRow key="mon-interval" label="探测间隔">
            <Select
              style={{ width: 160 }}
              value={nm.interval_secs}
              onChange={(v) => updateSettings({ node_monitor: { ...nm, interval_secs: Number(v) } })}
              optionList={[
                { value: 60, label: '1 分钟' },
                { value: 300, label: '5 分钟' },
                { value: 600, label: '10 分钟' },
                { value: 1800, label: '30 分钟' },
              ]}
            />
          </SettingsRow>
        ) : null,
        nm.enabled ? (
          <SettingsRow key="mon-threshold" label="判定为不可用" hint="连续失败达到次数才通知，避免偶发抖动误报">
            <Select
              style={{ width: 160 }}
              value={nm.fail_threshold}
              onChange={(v) => updateSettings({ node_monitor: { ...nm, fail_threshold: Number(v) } })}
              optionList={[
                { value: 1, label: '失败 1 次即通知' },
                { value: 2, label: '连续失败 2 次' },
                { value: 3, label: '连续失败 3 次' },
                { value: 5, label: '连续失败 5 次' },
              ]}
            />
          </SettingsRow>
        ) : null,
        nm.enabled ? (
          <SettingsRow key="mon-limit" label="延迟上限" hint="超过上限也算异常；留空只检查能否连通">
            <Input
              type="number"
              placeholder="不限"
              suffix="ms"
              style={{ width: 160 }}
              value={nm.latency_limit_ms === null ? '' : String(nm.latency_limit_ms)}
              onChange={(v) =>
                updateSettings({
                  node_monitor: { ...nm, latency_limit_ms: v.trim() === '' ? null : Number(v) },
                })
              }
            />
          </SettingsRow>
        ) : null,
        nm.enabled ? (
          <SettingsRow key="mon-recovery" label="恢复时通知" hint="不可用的节点重新连通后再通知一次">
            <Switch
              aria-label="恢复时通知"
              checked={nm.notify_recovery}
              onChange={(v) => updateSettings({ node_monitor: { ...nm, notify_recovery: v } })}
            />
          </SettingsRow>
        ) : null,
      ]}
    </SettingsSection>
  );
}

export function UpdateSection() {
  const { appVersion, updateState, checkForUpdate, installUpdate } = useRouta();
  const busy =
    updateState.kind === 'Checking' ||
    updateState.kind === 'Downloading' ||
    updateState.kind === 'Installing';
  const desc =
    updateState.kind === 'Idle'
      ? '已是最新版本'
      : updateState.kind === 'Checking'
        ? '正在检查新版本…'
        : updateState.kind === 'Downloading'
          ? `正在下载 v${updateState.version} (${updateState.progress}%)`
          : updateState.kind === 'Installing'
            ? `正在安装 v${updateState.version}…`
            : `v${updateState.version} 已就绪（也可在顶部标题栏一键升级）`;

  return (
    <SettingsSection
      title="更新"
      action={<InfoButton label="查看自动更新说明" content="仅安装版（NSIS）支持自动更新；安装前会校验签名" />}
    >
      {[
        <SettingsRow key="ver" label={`当前版本 v${appVersion}`} description={desc}>
          <Button className="routa-btn-neutral" loading={busy} onClick={checkForUpdate}>
            检查更新
          </Button>
          {updateState.kind === 'Ready' && (
            <Button theme="solid" type="primary" onClick={installUpdate}>
              立即升级
            </Button>
          )}
        </SettingsRow>,
      ]}
    </SettingsSection>
  );
}

const ROUTE_LABEL_MAP: Record<string, string> = {
  overview: '概览',
  settings: '设置',
  listeners: '代理',
  'ai-apps': 'AI 应用',
  'process-routing': '进程分流',
  subscriptions: '订阅',
  nodes: '节点',
  connections: '连接',
  logs: '日志',
};

/** Diagnostics page with 680px reading width, semantic traffic-light status dots & inline quick fix (#9). */
export function DiagnosticsPage() {
  const {
    core,
    setCoreAction,
    component,
    componentBusy,
    installComponent,
    retryComponent,
    connectionMode,
    preferences,
    listeners,
    prevRoute,
    setRoute,
  } = useRouta();
  const [checking, setChecking] = useState(false);

  const listener = listeners.find((l) => l.id === preferences.listener_id);
  const conflictListener = listeners.find((l) => l.failed_port);
  const backTarget = prevRoute === 'diagnostics' ? 'settings' : prevRoute;
  const backName = ROUTE_LABEL_MAP[backTarget] ?? '设置';

  const captureLabel =
    connectionMode === 'System'
      ? '系统代理已开启'
      : connectionMode === 'Tun'
        ? 'TUN 虚拟网卡已开启'
        : '未开启（仅本地端口）';

  const componentLabel =
    component === 'Running'
      ? '运行正常'
      : component === 'NotInstalled'
        ? '未安装'
        : component === 'Stopped'
          ? '已停止'
          : component === 'NeedsUpdate'
            ? '版本不匹配，需更新'
            : component === 'OwnedByOtherUser'
              ? '被其他 Windows 用户占用'
              : `异常（${component.Error.message}）`;

  type DiagRow = {
    label: string;
    value: string;
    tone: 'ok' | 'warn' | 'err' | 'neutral';
    action?: ReactNode;
  };

  const rows: DiagRow[] = [
    {
      label: 'mihomo 内核',
      value: core === 'Running' ? '运行正常' : core === 'Starting' ? '启动中…' : core === 'Stopped' ? '已停止' : '异常退出',
      tone: core === 'Running' ? 'ok' : core === 'Starting' ? 'warn' : 'err',
      action:
        core !== 'Running' && core !== 'Starting' ? (
          <Button size="small" theme="light" type="primary" onClick={() => setCoreAction(typeof core === 'object' ? 'restart' : 'start')}>
            {typeof core === 'object' ? '重启内核' : '启动内核'}
          </Button>
        ) : undefined,
    },
    {
      label: '默认接管入口',
      value: listener ? `${listener.name}（${listener.listen}:${listener.port}）` : '尚未绑定',
      tone: listener ? 'ok' : 'warn',
    },
    {
      label: '入口监听生效状态',
      value: listener && core === 'Running' && listener.user_enabled ? '已生效' : '未生效',
      tone: listener && core === 'Running' && listener.user_enabled ? 'ok' : 'warn',
    },
    {
      label: '本地端口冲突检查',
      value: conflictListener ? `端口 ${conflictListener.port} 冲突` : '无冲突',
      tone: conflictListener ? 'err' : 'ok',
    },
    {
      label: '系统代理 / TUN',
      value: captureLabel,
      tone: connectionMode ? 'ok' : 'neutral',
    },
    {
      label: '应用与进程分流组件',
      value: componentLabel,
      tone: component === 'Running' ? 'ok' : typeof component === 'object' ? 'err' : 'warn',
      action:
        component !== 'Running' && component !== 'OwnedByOtherUser' ? (
          <Button
            size="small"
            theme="light"
            type="warning"
            loading={componentBusy}
            onClick={component === 'Stopped' ? retryComponent : installComponent}
          >
            {component === 'Stopped' ? '启动组件' : '立即修复'}
          </Button>
        ) : undefined,
    },
  ];

  const toneStyles = {
    ok: { dot: '#12A150', text: '#0F7B0F', bg: 'transparent', border: 'transparent' },
    warn: { dot: '#D97706', text: '#B45309', bg: '#fffbeb', border: '#fde68a' },
    err: { dot: '#C42B1C', text: '#B91C1C', bg: '#fef2f2', border: '#fecaca' },
    neutral: { dot: '#94A3B8', text: '#647082', bg: 'transparent', border: 'transparent' },
  };

  const handleRecheck = () => {
    setChecking(true);
    setTimeout(() => {
      setChecking(false);
      Toast.success({ content: '诊断检查已完成，当前状态已更新', duration: 1.6, showClose: false });
    }, 450);
  };

  return (
    <PageFrame
      maxWidth={680}
      title={
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <Button
            size="small"
            className="routa-btn-neutral"
            icon={<IconArrowLeft size="small" />}
            onClick={() => setRoute(backTarget)}
          >
            返回{backName}
          </Button>
          <Typography.Title heading={3} style={{ margin: 0, lineHeight: 1.25 }}>
            故障诊断
          </Typography.Title>
        </div>
      }
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
        <Card bodyStyle={{ padding: 0 }} style={{ borderRadius: 12, border: '1px solid #e5e8ef', overflow: 'hidden' }}>
          {rows.map((r, i) => {
            const st = toneStyles[r.tone];
            const isPill = r.tone === 'warn' || r.tone === 'err';
            return (
              <div
                key={r.label}
                style={{
                  padding: '13px 18px',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 12,
                  borderTop: i > 0 ? '1px solid #eef1f6' : 'none',
                }}
              >
                <Typography.Text strong style={{ color: '#0B1B33', fontSize: 13.5 }}>
                  {r.label}
                </Typography.Text>

                <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                  <span
                    className="tabular-nums"
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 6,
                      fontSize: 13,
                      fontWeight: r.tone === 'neutral' ? 400 : 600,
                      color: st.text,
                      background: st.bg,
                      border: isPill ? `1px solid ${st.border}` : 'none',
                      borderRadius: 999,
                      padding: isPill ? '2px 10px' : 0,
                    }}
                  >
                    <span
                      style={{
                        width: 7,
                        height: 7,
                        borderRadius: '50%',
                        background: st.dot,
                        flexShrink: 0,
                      }}
                    />
                    <span>{r.value}</span>
                  </span>
                  {r.action}
                </div>
              </div>
            );
          })}
        </Card>

        <div style={{ display: 'flex', gap: 10 }}>
          <Button theme="solid" type="primary" loading={checking} onClick={handleRecheck}>
            重新检查
          </Button>
          <Button
            className="routa-btn-neutral"
            onClick={() => Toast.info({ content: '已打开内核日志目录（演示模式）', duration: 1.6, showClose: false })}
          >
            打开内核日志目录
          </Button>
        </div>
      </div>
    </PageFrame>
  );
}

/** Fixed-header + fixed-tab-bar Settings page with internal scrolling (P1-8, AGENTS.md). */
export function SettingsPage() {
  const {
    settings,
    updateSettings,
    listeners,
    preferences,
    updatePreferences,
    component,
    core,
    cleanupBlockingRules,
    uninstallComponent,
    settingsTab,
    setSettingsTab,
    setRoute,
  } = useRouta();

  const [portDraft, setPortDraft] = useState(String(settings.controller_port));
  const [urlDraft, setUrlDraft] = useState(settings.delay_test_url);
  const [urlErr, setUrlErr] = useState('');
  const [portErr, setPortErr] = useState('');
  const [confirmAction, setConfirmAction] = useState<'cleanup' | 'uninstall' | null>(null);

  const portDirty = portDraft !== String(settings.controller_port);

  const commitDelayUrl = () => {
    const trimmed = urlDraft.trim();
    if (!trimmed) {
      setUrlDraft(settings.delay_test_url);
      setUrlErr('');
      return;
    }
    let valid = false;
    try {
      valid = ['http:', 'https:'].includes(new URL(trimmed).protocol);
    } catch {
      valid = false;
    }
    if (!valid) {
      setUrlErr('请输入有效的 http:// 或 https:// 测速地址');
      return;
    }
    setUrlErr('');
    if (trimmed !== settings.delay_test_url) {
      updateSettings({ delay_test_url: trimmed });
      Toast.success('测速 URL 已更新');
    }
  };

  const savePort = () => {
    const p = Number(portDraft);
    if (!Number.isInteger(p) || p < 1 || p > 65535) {
      setPortErr('端口必须在 1–65535 之间');
      return;
    }
    const conflict = listeners.find((l) => l.port === p);
    if (conflict) {
      setPortErr(`控制端口 ${p} 与代理「${conflict.name}」冲突`);
      return;
    }
    setPortErr('');
    updateSettings({ controller_port: p }, true);
  };

  return (
    <PageFrame
      title={
        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
          <Typography.Title heading={3} style={{ margin: 0, lineHeight: 1.25 }}>
            设置
          </Typography.Title>
        </div>
      }
      maxWidth={820}
      scrollable={false}
      toolbar={
        <Tabs
          activeKey={settingsTab}
          onChange={(k) => setSettingsTab(k as typeof settingsTab)}
          className="routa-tabs"
        >
          <TabPane tab="常规" itemKey="general" />
          <TabPane tab="网络与内核" itemKey="network" />
          <TabPane tab="进程分流" itemKey="procroute" />
          <TabPane tab="关于" itemKey="about" />
        </Tabs>
      }
    >
      <div className="routa-scroll-panel" style={{ flex: 1, minHeight: 0, paddingRight: 4, paddingBottom: 12 }}>
        {settingsTab === 'general' && <UiPreferencesSections />}

        {settingsTab === 'network' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
            <SettingsSection title="测速">
              {[
                <SettingsRow key="interval" label="自动测速" hint="按间隔自动对所有出口测量延迟">
                  <Select
                    style={{ width: 160 }}
                    value={settings.delay_test_interval_mins ?? 'off'}
                    onChange={(v) =>
                      updateSettings({ delay_test_interval_mins: v === 'off' ? null : Number(v) })
                    }
                    optionList={[
                      { value: 'off', label: '关闭' },
                      { value: 5, label: '每 5 分钟' },
                      { value: 10, label: '每 10 分钟' },
                      { value: 30, label: '每 30 分钟' },
                    ]}
                  />
                </SettingsRow>,
                <SettingsRow
                  key="url"
                  label={
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                      <span>测速 URL</span>
                    </span>
                  }
                  below={urlErr ? <InlineAlert type="danger" description={urlErr} /> : undefined}
                >
                  <Input
                    style={{ width: 320 }}
                    value={urlDraft}
                    validateStatus={urlErr ? 'error' : 'default'}
                    placeholder={settings.delay_test_url}
                    onChange={(v) => {
                      setUrlDraft(v);
                      if (urlErr) setUrlErr('');
                    }}
                    onEnterPress={(e) => {
                      commitDelayUrl();
                      (e.target as HTMLInputElement)?.blur?.();
                    }}
                    onBlur={commitDelayUrl}
                  />
                </SettingsRow>,
              ]}
            </SettingsSection>

            <NodeMonitorSection />

            <SettingsSection title="内核">
              {[
                <SettingsRow key="bin" label="内置 mihomo">
                  <Typography.Text type="secondary">v1.19.33 · 随 Routa 提供</Typography.Text>
                </SettingsRow>,
                <SettingsRow
                  key="port"
                  label={
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                      <span>控制端口</span>
                    </span>
                  }
                  hint="mihomo RESTful 控制接口监听端口（127.0.0.1），默认 9090"
                  below={
                    portErr ? (
                      <InlineAlert type="danger" description={portErr} />
                    ) : portDirty ? (
                      <InlineAlert
                        type="warning"
                        description="保存修改后 mihomo 内核将自动重启（现有代理连接会短暂重连）；若有外部面板连接旧端口需同步调整。"
                      />
                    ) : undefined
                  }
                >
                  <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                    <Input
                      type="number"
                      style={{ width: 130 }}
                      value={portDraft}
                      validateStatus={portErr ? 'error' : 'default'}
                      onChange={(v) => {
                        setPortDraft(v);
                        setPortErr('');
                      }}
                      onEnterPress={() => {
                        if (portDirty && core !== 'Starting') savePort();
                      }}
                    />
                    {portDirty && (
                      <>
                        <Button
                          size="small"
                          className="routa-btn-neutral"
                          disabled={core === 'Starting'}
                          onClick={() => {
                            setPortDraft(String(settings.controller_port));
                            setPortErr('');
                          }}
                        >
                          取消
                        </Button>
                        <Button
                          size="small"
                          theme="solid"
                          type="primary"
                          loading={core === 'Starting'}
                          onClick={savePort}
                        >
                          保存并重启
                        </Button>
                      </>
                    )}
                  </div>
                </SettingsRow>,
                <SettingsRow key="log" label="日志">
                  <Button className="routa-btn-neutral" onClick={() => Toast.info('已打开日志目录（演示模式）')}>
                    打开日志目录
                  </Button>
                </SettingsRow>,
              ]}
            </SettingsSection>
          </div>
        )}

        {settingsTab === 'procroute' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
            <SettingsSection title="确认提示">
              {[
                <SettingsRow
                  key="exit-prompt"
                  label="退出时阻断提示"
                  hint="退出 Routa 会让选了故障阻断的程序断网时，先询问是否临时解除阻断"
                >
                  <Switch
                    aria-label="退出时阻断提示"
                    checked={settings.exit_prompt}
                    onChange={(v) => updateSettings({ exit_prompt: v })}
                  />
                </SettingsRow>,
                <SettingsRow
                  key="ai-reset"
                  label="AI 应用断开连接前提示"
                  hint="开启、关闭代理或换节点会断开运行中 AI 应用的现有连接，操作前先询问"
                >
                  <Switch
                    aria-label="AI 应用断开连接前提示"
                    checked={!preferences.skip_ai_reset_prompt}
                    onChange={(v) => updatePreferences({ skip_ai_reset_prompt: !v })}
                  />
                </SettingsRow>,
              ]}
            </SettingsSection>

            <SettingsSection title="分流组件">
              {[
                <SettingsRow
                  key="cleanup"
                  label={
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                      <span>清理残留阻断规则</span>
                    </span>
                  }
                  description="解除系统防火墙中所有 Routa 阻断规则，被保护程序将立即恢复直接联网。"
                >
                  <Button className="routa-btn-warn" onClick={() => setConfirmAction('cleanup')}>
                    清理规则
                  </Button>
                </SettingsRow>,
                <SettingsRow
                  key="uninstall"
                  label="卸载组件"
                  description="停止并删除分流服务，需要管理员授权。"
                >
                  <Button
                    className="routa-btn-disconnect"
                    disabled={component === 'NotInstalled'}
                    onClick={() => setConfirmAction('uninstall')}
                  >
                    卸载
                  </Button>
                </SettingsRow>,
              ]}
            </SettingsSection>
          </div>
        )}

        {settingsTab === 'about' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
            <UpdateSection />

            <SettingsSection title="支持">
              {[
                <SettingsRow key="diag" label="故障诊断" hint="查看内核、监听端口、系统代理和分流组件状态">
                  <Button
                    className="routa-btn-neutral"
                    icon={<IconChevronRight />}
                    iconPosition="right"
                    onClick={() => setRoute('diagnostics')}
                  >
                    打开
                  </Button>
                </SettingsRow>,
                <SettingsRow key="web" label="官网" description="www.routa.cn">
                  <a
                    href="https://www.routa.cn"
                    target="_blank"
                    rel="noopener noreferrer"
                    style={{ textDecoration: 'none' }}
                  >
                    <Button className="routa-btn-neutral" icon={<IconExternalOpen />} iconPosition="right">
                      打开
                    </Button>
                  </a>
                </SettingsRow>,
                <SettingsRow key="gh" label="GitHub" description="github.com/c0010c/Routa">
                  <a
                    href="https://github.com/c0010c/Routa"
                    target="_blank"
                    rel="noopener noreferrer"
                    style={{ textDecoration: 'none' }}
                  >
                    <Button className="routa-btn-neutral" icon={<IconExternalOpen />} iconPosition="right">
                      打开
                    </Button>
                  </a>
                </SettingsRow>,
              ]}
            </SettingsSection>
          </div>
        )}
      </div>

      {confirmAction === 'cleanup' && (
        <ConfirmDeleteModal
          visible
          title="清理残留阻断规则？"
          confirmLabel="确认清理并放行"
          danger
          text="将移除系统防火墙中所有由 Routa 写入的断网阻断规则（可能需要管理员授权）。"
          warningNote="清理后，原本处于「故障阻断」保护下的程序将立即允许直接裸连联网，可能暴露真实网络 IP。"
          onConfirm={cleanupBlockingRules}
          onCancel={() => setConfirmAction(null)}
        />
      )}

      {confirmAction === 'uninstall' && (
        <ConfirmDeleteModal
          visible
          title="卸载组件"
          confirmLabel="卸载"
          text="将停止并删除分流服务，并清除它的所有阻断规则。需要管理员授权。"
          onConfirm={uninstallComponent}
          onCancel={() => setConfirmAction(null)}
        />
      )}
    </PageFrame>
  );
}

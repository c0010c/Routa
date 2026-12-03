import { useDeferredValue, useMemo, useState } from 'react';
import {
  Button,
  Card,
  Checkbox,
  Empty,
  Input,
  Select,
  Tag,
  Tooltip,
  Typography,
} from '@douyinfe/semi-ui';
import {
  IconChevronDown,
  IconChevronRight,
  IconClose,
  IconDesktop,
  IconInfoCircle,
  IconPause,
  IconPlay,
  IconRefresh,
  IconSearch,
  IconServer,
} from '@douyinfe/semi-icons';
import { useRouta, useTelemetry } from '../store/RoutaStore';
import { formatBytes, formatRate } from '../lib/format';
import { isNodeValid, nodeLabel } from '../lib/refs';
import { AdminRelaunchModal, ConfirmDeleteModal } from '../components/ConfirmModal';
import { NodePickerModal } from '../components/NodePickerModal';
import { InlineAlert, PageFrame, PickerTrigger } from '../components/Primitives';
import type { ConnectionItem, CoreLogItem, ExitMember } from '../types/routa';

const STRATEGY_LABEL = {
  Select: '手动选择',
  UrlTest: '自动测速',
  Fallback: '故障转移',
  LoadBalance: '负载均衡',
} as const;

const TYPE_LABEL = {
  Mixed: '混合',
  Http: 'HTTP',
  Socks: 'SOCKS5',
} as const;

function StatusDot({ color }: { color: string }) {
  return (
    <span
      style={{
        display: 'inline-block',
        width: 9,
        height: 9,
        borderRadius: '50%',
        background: color,
        flexShrink: 0,
      }}
    />
  );
}

export function OverviewPage() {
  const {
    core,
    setCoreAction,
    component,
    installComponent,
    retryComponent,
    componentBusy,
    connectionMode,
    setCaptureMode,
    isAdmin,
    setIsAdmin,
    preferences,
    updatePreferences,
    listeners,
    exits,
    subscriptions,
    manualNodes,
    settings,
    setRoute,
    selectGroupMember,
    changeFixedExitNode,
    testDelays,
    resetTraffic,
  } = useRouta();
  const { totalRate, totalTraffic } = useTelemetry();

  const [confirmReset, setConfirmReset] = useState(false);
  const [adminModal, setAdminModal] = useState(false);
  const [pickingNode, setPickingNode] = useState(false);

  const defaultId = preferences.listener_id;
  const listener = listeners.find((l) => l.id === defaultId);
  const exit = exits.find((e) => e.id === listener?.exit);

  const nodeSummary = useMemo(() => {
    if (!listener) return { label: '尚未选择默认代理', strategy: '', valid: false, switchable: false, selected: null };
    if (!exit) return { label: '未配置出口', strategy: '', valid: false, switchable: false, selected: null };
    if (exit.kind === 'Direct') return { label: '直连', strategy: '直连出口', valid: true, switchable: false, selected: null };
    if ('Node' in exit.kind) {
      const ref = exit.kind.Node.node;
      return {
        label: nodeLabel(subscriptions, manualNodes, ref),
        strategy: '固定节点',
        valid: isNodeValid(subscriptions, manualNodes, ref),
        switchable: true,
        selected: ref,
      };
    }
    const g = exit.kind.Group;
    const isManual = g.strategy === 'Select';
    return {
      label: g.selected ? nodeLabel(subscriptions, manualNodes, g.selected) : '由内核自动选择',
      strategy: STRATEGY_LABEL[g.strategy],
      valid: g.members.length > 0 && (!g.selected || isNodeValid(subscriptions, manualNodes, g.selected)),
      switchable: isManual,
      selected: g.selected,
    };
  }, [listener, exit, subscriptions, manualNodes]);

  const activeCapture = core === 'Running' ? connectionMode : null;
  const availableListeners = listeners.filter((l) => l.listener_type !== 'Http' && !l.auth);
  const effectiveCount = core === 'Running' ? listeners.filter((l) => l.user_enabled && l.exit).length : 0;

  const problemItems: { key: string; type: 'warning' | 'danger'; text: string; action?: React.ReactNode }[] = [];
  if (core === 'Stopped') {
    problemItems.push({
      key: 'core-stopped',
      type: 'warning',
      text: 'mihomo 内核已停止，代理与接管暂不生效',
      action: (
        <Button size="small" theme="solid" type="primary" onClick={() => setCoreAction('start')}>
          立即启动
        </Button>
      ),
    });
  }
  if (typeof core === 'object') {
    problemItems.push({
      key: 'core-crashed',
      type: 'danger',
      text: `mihomo 异常退出（退出码 ${core.Crashed.exit_code ?? '未知'}）`,
      action: (
        <Button size="small" theme="solid" type="danger" onClick={() => setCoreAction('restart')}>
          重启内核
        </Button>
      ),
    });
  }
  if (component !== 'Running') {
    const compText =
      component === 'NotInstalled'
        ? '进程分流组件未安装，AI 应用与进程分流规则暂无法生效'
        : component === 'Stopped'
          ? '进程分流组件已停止，已启用的分流规则暂不生效'
          : component === 'NeedsUpdate'
            ? '进程分流组件版本不匹配，需要更新'
            : typeof component === 'object'
              ? `进程分流组件异常：${component.Error.message}`
              : '进程分流组件被其他用户占用';
    problemItems.push({
      key: 'comp-issue',
      type: typeof component === 'object' ? 'danger' : 'warning',
      text: compText,
      action:
        component !== 'OwnedByOtherUser' ? (
          <Button
            size="small"
            className="routa-btn-neutral"
            loading={componentBusy}
            onClick={component === 'Stopped' ? retryComponent : installComponent}
          >
            {component === 'Stopped' ? '启动组件' : component === 'NotInstalled' ? '安装组件' : '立即修复'}
          </Button>
        ) : undefined,
    });
  }
  subscriptions.forEach((s) => {
    if (s.last_result && 'Failed' in s.last_result) {
      problemItems.push({
        key: `sub-${s.id}`,
        type: 'warning',
        text: `订阅「${s.name}」更新失败：${s.last_result.Failed.reason}`,
        action: (
          <Button size="small" className="routa-btn-neutral" onClick={() => setRoute('subscriptions')}>
            去处理
          </Button>
        ),
      });
    }
  });

  const handleCaptureToggle = (target: 'System' | 'Tun') => {
    if (connectionMode === target) {
      setCaptureMode(null);
      return;
    }
    if (target === 'Tun' && !isAdmin) {
      setAdminModal(true);
      return;
    }
    setCaptureMode(target);
  };

  const exitMembers: ExitMember[] | undefined =
    exit && typeof exit.kind === 'object' && 'Group' in exit.kind ? exit.kind.Group.members : undefined;

  return (
    <PageFrame title="概览">
      <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
        {/* Top 2 status cards */}
        <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 0.9fr) minmax(0, 1.3fr)', gap: 14 }}>
          <Card bodyStyle={{ padding: 20 }} style={{ borderRadius: 10, border: '1px solid #e5e8ef' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, color: '#647082', fontSize: 13 }}>
              <IconServer size="small" />
              <span>内核</span>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, margin: '10px 0 8px' }}>
              <StatusDot
                color={
                  core === 'Running'
                    ? '#0F7B0F'
                    : core === 'Starting'
                      ? '#D97706'
                      : core === 'Stopped'
                        ? '#94A3B8'
                        : '#C42B1C'
                }
              />
              <span style={{ fontSize: 21, fontWeight: 600, color: '#0B1B33' }}>
                {core === 'Running'
                  ? '运行中'
                  : core === 'Starting'
                    ? '启动中…'
                    : core === 'Stopped'
                      ? '已停止'
                      : '已崩溃'}
              </span>
            </div>
            <Typography.Text type="secondary" size="small" className="tabular-nums">
              mihomo v1.19.33 · 控制端口 {settings.controller_port}
            </Typography.Text>
          </Card>

          <Card bodyStyle={{ padding: 20 }} style={{ borderRadius: 10, border: '1px solid #e5e8ef' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, color: '#647082', fontSize: 13 }}>
              <IconDesktop size="small" />
              <span>系统接管</span>
              <Tooltip content="内核运行与系统接管分别显示。关闭系统代理和 TUN 后，手动配置代理或进程分流的应用仍可能使用代理。">
                <IconInfoCircle size="small" style={{ color: '#8c96a6', cursor: 'help' }} />
              </Tooltip>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, margin: '10px 0 8px' }}>
              <StatusDot color={activeCapture ? '#0071E6' : '#94A3B8'} />
              <span style={{ fontSize: 21, fontWeight: 600, color: '#0B1B33' }}>
                {activeCapture === 'System'
                  ? '系统代理已开启'
                  : activeCapture === 'Tun'
                    ? 'TUN 已开启'
                    : '未开启'}
              </span>
            </div>
            <Typography.Text type="secondary" size="small" ellipsis={{ showTooltip: true }}>
              {activeCapture && listener
                ? `${listener.name} · ${TYPE_LABEL[listener.listener_type]} :${listener.port} · 已选节点：${nodeSummary.label}`
                : '系统代理 关闭 · TUN 关闭'}
            </Typography.Text>
          </Card>
        </div>

        {/* 4 Traffic Metrics */}
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', gap: 12 }}>
          <Card bodyStyle={{ padding: '14px 16px' }} style={{ borderRadius: 10, border: '1px solid #e5e8ef' }}>
            <Typography.Text type="secondary" size="small">
              上传速率
            </Typography.Text>
            <div className="tabular-nums" style={{ fontSize: 20, fontWeight: 600, marginTop: 6, color: '#0B1B33' }}>
              {core === 'Running' ? formatRate(totalRate.up) : '—'}
            </div>
          </Card>
          <Card bodyStyle={{ padding: '14px 16px' }} style={{ borderRadius: 10, border: '1px solid #e5e8ef' }}>
            <Typography.Text type="secondary" size="small">
              下载速率
            </Typography.Text>
            <div className="tabular-nums" style={{ fontSize: 20, fontWeight: 600, marginTop: 6, color: '#0B1B33' }}>
              {core === 'Running' ? formatRate(totalRate.down) : '—'}
            </div>
          </Card>
          <Card bodyStyle={{ padding: '14px 16px' }} style={{ borderRadius: 10, border: '1px solid #e5e8ef' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <Typography.Text type="secondary" size="small">
                累计流量
              </Typography.Text>
              <Button
                size="small"
                theme="borderless"
                type="tertiary"
                style={{ padding: '0 4px', height: 20, fontSize: 12 }}
                onClick={() => setConfirmReset(true)}
              >
                清零
              </Button>
            </div>
            <div className="tabular-nums" style={{ fontSize: 20, fontWeight: 600, marginTop: 6, color: '#0B1B33' }}>
              {formatBytes(totalTraffic.up + totalTraffic.down)}
            </div>
          </Card>
          <Card bodyStyle={{ padding: '14px 16px' }} style={{ borderRadius: 10, border: '1px solid #e5e8ef' }}>
            <Typography.Text type="secondary" size="small">
              生效代理
            </Typography.Text>
            <div className="tabular-nums" style={{ fontSize: 20, fontWeight: 600, marginTop: 6, color: '#0B1B33' }}>
              {effectiveCount} / {listeners.length}
            </div>
          </Card>
        </div>

        {/* Capture Settings Panel */}
        <Card bodyStyle={{ padding: 20 }} style={{ borderRadius: 10, border: '1px solid #e5e8ef' }}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            <Typography.Title heading={6} style={{ margin: 0 }}>
              接管设置
            </Typography.Title>

            <div style={{ display: 'grid', gridTemplateColumns: 'minmax(240px, 1fr) minmax(220px, 1fr)', gap: 16, alignItems: 'start' }}>
              <div>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6 }}>
                  <Typography.Text type="secondary" size="small">
                    默认代理
                  </Typography.Text>
                  {connectionMode && (
                    <Typography.Text type="tertiary" size="small">
                      关闭接管后可更换
                    </Typography.Text>
                  )}
                </div>
                <Select
                  style={{ width: '100%' }}
                  value={defaultId ?? undefined}
                  disabled={!!connectionMode}
                  placeholder="选择默认代理"
                  onChange={(v) => updatePreferences({ listener_id: String(v) })}
                  optionList={availableListeners.map((l) => ({
                    value: l.id,
                    label: `${l.name} · ${TYPE_LABEL[l.listener_type]} :${l.port}`,
                  }))}
                />
              </div>

              <div>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6 }}>
                  <Typography.Text type="secondary" size="small">
                    已选节点
                  </Typography.Text>
                  {nodeSummary.strategy && (
                    <Typography.Text type="tertiary" size="small">
                      {nodeSummary.strategy}
                    </Typography.Text>
                  )}
                </div>
                {nodeSummary.switchable ? (
                  <PickerTrigger
                    label={nodeSummary.label}
                    hasValue={!!nodeSummary.selected}
                    error={!nodeSummary.valid}
                    ariaLabel={`切换默认代理节点，当前 ${nodeSummary.label}`}
                    onClick={() => setPickingNode(true)}
                  />
                ) : (
                  <div
                    style={{
                      height: 32,
                      display: 'flex',
                      alignItems: 'center',
                      padding: '0 12px',
                      borderRadius: 6,
                      background: '#f8fafc',
                      border: '1px solid #e5e8ef',
                    }}
                  >
                    <Typography.Text strong ellipsis>
                      {nodeSummary.label}
                    </Typography.Text>
                  </div>
                )}
              </div>
            </div>

            {/* Capture actions — Decision #3: active disconnect button downgraded to weak-red outline */}
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', paddingTop: 4 }}>
              <Button
                theme={connectionMode === 'System' ? 'light' : !connectionMode ? 'solid' : 'light'}
                type={connectionMode === 'System' ? 'danger' : !connectionMode ? 'primary' : 'tertiary'}
                className={connectionMode === 'System' ? 'routa-btn-disconnect' : !connectionMode ? undefined : 'routa-btn-neutral'}
                disabled={!listener?.user_enabled || !nodeSummary.valid || core !== 'Running'}
                onClick={() => handleCaptureToggle('System')}
              >
                {connectionMode === 'System' ? '关闭系统代理' : '开启系统代理'}
              </Button>
              <Button
                theme="light"
                type={connectionMode === 'Tun' ? 'danger' : 'tertiary'}
                className={connectionMode === 'Tun' ? 'routa-btn-disconnect' : 'routa-btn-neutral'}
                disabled={!listener?.user_enabled || !nodeSummary.valid || core !== 'Running'}
                onClick={() => handleCaptureToggle('Tun')}
              >
                {connectionMode === 'Tun' ? '关闭 TUN' : '开启 TUN'}
              </Button>
              <Button className="routa-btn-neutral" onClick={() => setRoute('process-routing')}>
                指定应用
              </Button>
            </div>
          </div>
        </Card>

        {problemItems.length > 0 && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {problemItems.map((p) => (
              <InlineAlert key={p.key} type={p.type} description={p.text} action={p.action} />
            ))}
          </div>
        )}

        {/* Unified 32px bottom bar with stable starting width (P1-7, P2-2) */}
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12 }}>
          <div style={{ display: 'flex', gap: 8 }}>
            <Button className="routa-btn-neutral" onClick={() => setRoute('listeners')}>
              管理代理
            </Button>
            <Button className="routa-btn-neutral" onClick={() => setRoute('diagnostics')}>
              故障诊断
            </Button>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <Typography.Text type="tertiary" size="small">
              内核操作
            </Typography.Text>
            {core === 'Starting' ? (
              <Button className="routa-btn-neutral" loading disabled style={{ minWidth: 96 }}>
                启动中…
              </Button>
            ) : (
              <>
                {(core === 'Stopped' || typeof core === 'object') && (
                  <Button theme="solid" type="primary" onClick={() => setCoreAction('start')}>
                    启动
                  </Button>
                )}
                {(core === 'Running' || typeof core === 'object') && (
                  <Button className="routa-btn-neutral" onClick={() => setCoreAction('restart')}>
                    重启
                  </Button>
                )}
                {core === 'Running' && (
                  <Button className="routa-btn-disconnect" onClick={() => setCoreAction('stop')}>
                    停止
                  </Button>
                )}
              </>
            )}
          </div>
        </div>
      </div>

      {pickingNode && exit && (
        <NodePickerModal
          visible
          title={`切换节点 · ${listener?.name ?? '默认代理'}`}
          value={nodeSummary.selected}
          currentValue={nodeSummary.selected}
          members={exitMembers}
          hintText="单击卡片立即切换并生效"
          onCancel={() => setPickingNode(false)}
          onPick={(node) => {
            if (typeof exit.kind === 'object' && 'Group' in exit.kind) selectGroupMember(exit.id, node);
            else changeFixedExitNode(exit.id, node);
            setPickingNode(false);
            testDelays([exit.name]);
          }}
        />
      )}

      <ConfirmDeleteModal
        visible={confirmReset}
        title="清零流量"
        confirmLabel="清零"
        text="确定清零累计流量吗？"
        onConfirm={resetTraffic}
        onCancel={() => setConfirmReset(false)}
      />

      <AdminRelaunchModal
        visible={adminModal}
        onCancel={() => setAdminModal(false)}
        onConfirm={() => {
          setIsAdmin(true);
          setAdminModal(false);
          setCaptureMode('Tun');
        }}
      />
    </PageFrame>
  );
}

function appNameOf(processPath: string): { key: string; name: string } {
  const clean = processPath.trim();
  return {
    key: clean.replace(/\\/g, '/').toLowerCase(),
    name: clean.split(/[\\/]/).pop() || '未识别应用',
  };
}

function FragmentGroup({
  group,
  open,
  sumUpRate,
  sumDownRate,
  sumUp,
  sumDown,
  onToggle,
  onCloseRow,
}: {
  group: { key: string; name: string; rows: ConnectionItem[] };
  open: boolean;
  sumUpRate: number;
  sumDownRate: number;
  sumUp: number;
  sumDown: number;
  onToggle: () => void;
  onCloseRow: (id: string) => void;
}) {
  return (
    <>
      <tr
        role="button"
        tabIndex={0}
        aria-expanded={open}
        aria-label={`${group.name}，${group.rows.length} 个连接，点击${open ? '收起' : '展开'}`}
        onClick={onToggle}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            onToggle();
          }
        }}
        style={{ background: '#f8fafc', borderBottom: '1px solid #eef1f6', cursor: 'pointer' }}
      >
        <td colSpan={3} style={{ padding: '10px 14px' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            {open ? <IconChevronDown size="small" /> : <IconChevronRight size="small" />}
            <Typography.Text strong>{group.name}</Typography.Text>
            <Typography.Text type="tertiary" size="small">
              {group.rows.length} 个连接
            </Typography.Text>
          </div>
        </td>
        <td className="tabular-nums" style={{ padding: '8px 12px', textAlign: 'right' }}>
          <div style={{ fontSize: 13, fontWeight: 500 }}>{formatRate(sumUpRate)}</div>
          <div style={{ fontSize: 11, color: '#647082' }}>累计 {formatBytes(sumUp)}</div>
        </td>
        <td className="tabular-nums" style={{ padding: '8px 12px', textAlign: 'right' }}>
          <div style={{ fontSize: 13, fontWeight: 500 }}>{formatRate(sumDownRate)}</div>
          <div style={{ fontSize: 11, color: '#647082' }}>累计 {formatBytes(sumDown)}</div>
        </td>
        <td />
      </tr>
      {open &&
        group.rows.map((row) => (
          <ConnectionRow key={row.id} row={row} grouped onClose={() => onCloseRow(row.id)} />
        ))}
    </>
  );
}

function ConnectionRow({
  row,
  grouped,
  onClose,
}: {
  row: ConnectionItem;
  grouped: boolean;
  onClose: () => void;
}) {
  return (
    <tr style={{ borderBottom: '1px solid #f1f4f9', fontSize: 13 }}>
      <td style={{ padding: grouped ? '9px 14px 9px 36px' : '9px 14px', wordBreak: 'break-all' }}>
        {!grouped && (
          <div style={{ fontWeight: 600, fontSize: 12, color: '#3b4656', marginBottom: 2 }}>
            {appNameOf(row.process).name}
          </div>
        )}
        <div style={{ color: '#0B1B33' }}>{row.target}</div>
      </td>
      <td style={{ padding: '9px 10px' }}>
        <Tag size="small" color="white" style={{ background: '#f1f4f9', color: '#475569' }}>
          {row.protocol}
        </Tag>
      </td>
      <td style={{ padding: '9px 12px' }}>
        <div style={{ fontSize: 12.5, color: '#0B1B33' }}>{row.node}</div>
        <div style={{ fontSize: 11, color: '#647082' }}>{row.listener}</div>
      </td>
      <td className="tabular-nums" style={{ padding: '9px 12px', textAlign: 'right' }}>
        <div style={{ fontWeight: 500 }}>{formatRate(row.uploadRate)}</div>
        <div style={{ fontSize: 11, color: '#647082' }}>累计 {formatBytes(row.uploaded)}</div>
      </td>
      <td className="tabular-nums" style={{ padding: '9px 12px', textAlign: 'right' }}>
        <div style={{ fontWeight: 500 }}>{formatRate(row.downloadRate)}</div>
        <div style={{ fontSize: 11, color: '#647082' }}>累计 {formatBytes(row.downloaded)}</div>
      </td>
      <td style={{ padding: '9px 12px', textAlign: 'right' }}>
        <Tooltip content="断开此连接">
          <Button
            size="small"
            theme="borderless"
            type="tertiary"
            className="routa-icon-danger"
            aria-label={`断开 ${row.target}`}
            icon={<IconClose size="small" />}
            onClick={onClose}
          />
        </Tooltip>
      </td>
    </tr>
  );
}

export function ConnectionsPage() {
  const { closeConnection, closeAllConnections } = useRouta();
  const { connections } = useTelemetry();
  const [search, setSearch] = useState('');
  const deferredSearch = useDeferredValue(search);
  const [grouped, setGrouped] = useState(true);
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());

  const filtered = useMemo(() => {
    const q = deferredSearch.trim().toLowerCase();
    if (!q) return connections;
    return connections.filter((c) =>
      `${c.target} ${c.process} ${c.node} ${c.listener} ${c.protocol}`.toLowerCase().includes(q),
    );
  }, [connections, deferredSearch]);

  const groups = useMemo(() => {
    const map = new Map<string, { key: string; name: string; rows: ConnectionItem[] }>();
    for (const row of filtered) {
      const app = appNameOf(row.process);
      const g = map.get(app.key) ?? { key: app.key, name: app.name, rows: [] };
      g.rows.push(row);
      map.set(app.key, g);
    }
    return Array.from(map.values());
  }, [filtered]);

  const toggleGroup = (key: string) => {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  return (
    <PageFrame title="连接" scrollable={false}>
      <Card
        bodyStyle={{ padding: 0, display: 'flex', flexDirection: 'column', height: '100%' }}
        style={{ flex: 1, minHeight: 0, borderRadius: 10, border: '1px solid #e5e8ef', overflow: 'hidden', display: 'flex', flexDirection: 'column' }}
      >
        <div
          style={{
            padding: '12px 16px',
            borderBottom: '1px solid #e5e8ef',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 12,
            flexWrap: 'wrap',
            flexShrink: 0,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <Typography.Text strong>当前连接</Typography.Text>
            <Tag size="small" color="white" style={{ background: '#f1f4f9', color: '#475569' }} className="tabular-nums">
              {filtered.length} 个连接
            </Tag>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
            <Input
              prefix={<IconSearch />}
              placeholder="搜索目标、应用或节点"
              value={search}
              onChange={setSearch}
              showClear
              style={{ width: 220 }}
            />
            <Checkbox checked={grouped} onChange={(e) => setGrouped(Boolean(e.target.checked))}>
              按应用分组
            </Checkbox>
            <Button
              size="small"
              className="routa-btn-disconnect"
              disabled={!connections.length}
              onClick={closeAllConnections}
            >
              全部关闭
            </Button>
          </div>
        </div>

        <div className="routa-scroll-panel" style={{ flex: 1, minHeight: 0 }}>
          {filtered.length === 0 ? (
            <div style={{ height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
              <Empty description={search ? '没有匹配的连接' : '当前没有活动连接'} />
            </div>
          ) : (
            <table style={{ width: '100%', borderCollapse: 'collapse', tableLayout: 'fixed' }}>
              <thead style={{ position: 'sticky', top: 0, background: '#f8fafc', zIndex: 2 }}>
                <tr style={{ borderBottom: '1px solid #e5e8ef', color: '#647082', fontSize: 12, textAlign: 'left' }}>
                  <th style={{ padding: '10px 14px', width: grouped ? '36%' : '32%' }}>
                    {grouped ? '应用 / 目标' : '应用 · 目标'}
                  </th>
                  <th style={{ padding: '10px 10px', width: '9%' }}>协议</th>
                  <th style={{ padding: '10px 12px', width: '21%' }}>节点 / 代理</th>
                  <th style={{ padding: '10px 12px', width: '13%', textAlign: 'right' }}>上传</th>
                  <th style={{ padding: '10px 12px', width: '13%', textAlign: 'right' }}>下载</th>
                  <th style={{ padding: '10px 12px', width: '8%', textAlign: 'right' }}>操作</th>
                </tr>
              </thead>
              <tbody>
                {grouped
                  ? groups.map((g) => {
                      const open = !collapsed.has(g.key);
                      const sumUpRate = g.rows.reduce((s, r) => s + r.uploadRate, 0);
                      const sumDownRate = g.rows.reduce((s, r) => s + r.downloadRate, 0);
                      const sumUp = g.rows.reduce((s, r) => s + r.uploaded, 0);
                      const sumDown = g.rows.reduce((s, r) => s + r.downloaded, 0);
                      return (
                        <FragmentGroup
                          key={g.key}
                          group={g}
                          open={open}
                          sumUpRate={sumUpRate}
                          sumDownRate={sumDownRate}
                          sumUp={sumUp}
                          sumDown={sumDown}
                          onToggle={() => toggleGroup(g.key)}
                          onCloseRow={closeConnection}
                        />
                      );
                    })
                  : filtered.map((row) => (
                      <ConnectionRow key={row.id} row={row} grouped={false} onClose={() => closeConnection(row.id)} />
                    ))}
              </tbody>
            </table>
          )}
        </div>
      </Card>
    </PageFrame>
  );
}

const LEVEL_TAG = {
  error: { label: '错误', color: 'red' as const },
  warning: { label: '警告', color: 'amber' as const },
  info: { label: '信息', color: 'blue' as const },
  debug: { label: '调试', color: 'grey' as const },
};

/** Logs page with true frozen-snapshot pause and single-layer raw detail block (P1-11). */
export function LogsPage() {
  const { refreshLogs } = useRouta();
  const { logs } = useTelemetry();
  const [query, setQuery] = useState('');
  const deferredQuery = useDeferredValue(query);
  const [levelFilter, setLevelFilter] = useState<string>('all');
  const [frozenLogs, setFrozenLogs] = useState<CoreLogItem[] | null>(null);
  const [expandedIds, setExpandedIds] = useState<Set<string>>(() => new Set());

  const paused = frozenLogs !== null;
  const activeSource = frozenLogs ?? logs;
  const pendingNewCount = useMemo(() => {
    if (!frozenLogs) return 0;
    if (frozenLogs.length === 0) return logs.length;
    const lastId = frozenLogs[frozenLogs.length - 1].id;
    const idx = logs.findIndex((entry) => entry.id === lastId);
    return idx >= 0 ? logs.length - 1 - idx : logs.length;
  }, [frozenLogs, logs]);

  const pauseNow = () => {
    if (!frozenLogs) setFrozenLogs(logs);
  };

  const resumeNow = () => {
    setFrozenLogs(null);
  };

  const visible = useMemo(() => {
    const q = deferredQuery.trim().toLowerCase();
    return [...activeSource].reverse().filter((entry) => {
      const matchLevel =
        levelFilter === 'all' ||
        (levelFilter === 'problems'
          ? entry.level === 'error' || entry.level === 'warning'
          : entry.level === levelFilter);
      const matchQuery = !q || `${entry.message} ${entry.timestamp} ${entry.raw}`.toLowerCase().includes(q);
      return matchLevel && matchQuery;
    });
  }, [activeSource, levelFilter, deferredQuery]);

  const toggleExpand = (id: string) => {
    const isOpening = !expandedIds.has(id);
    if (isOpening && !paused) pauseNow();
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  return (
    <PageFrame title="日志" scrollable={false}>
      <Card
        bodyStyle={{ padding: 0, display: 'flex', flexDirection: 'column', height: '100%' }}
        style={{ flex: 1, minHeight: 0, borderRadius: 10, border: '1px solid #e5e8ef', overflow: 'hidden', display: 'flex', flexDirection: 'column' }}
      >
        <div
          style={{
            padding: '12px 16px',
            borderBottom: '1px solid #e5e8ef',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 12,
            flexShrink: 0,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <Typography.Text strong>内核日志</Typography.Text>
            <Typography.Text type="tertiary" size="small" className="tabular-nums">
              {visible.length} 条 · {paused ? '已暂停更新' : '最新在前'}
            </Typography.Text>
            {pendingNewCount > 0 && (
              <Tag size="small" color="blue" style={{ cursor: 'pointer' }} onClick={resumeNow}>
                +{pendingNewCount} 条新日志，点击恢复
              </Tag>
            )}
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <Button
              size="small"
              className="routa-btn-neutral"
              icon={paused ? <IconPlay /> : <IconPause />}
              onClick={() => (paused ? resumeNow() : pauseNow())}
            >
              {paused ? '继续更新' : '暂停更新'}
            </Button>
            <Button
              size="small"
              className="routa-btn-neutral"
              icon={<IconRefresh />}
              onClick={() => {
                refreshLogs();
                if (paused) setFrozenLogs(null);
              }}
            >
              刷新
            </Button>
          </div>
        </div>

        <div
          style={{
            padding: '10px 16px',
            borderBottom: '1px solid #eef1f6',
            display: 'flex',
            gap: 10,
            alignItems: 'center',
            flexShrink: 0,
          }}
        >
          <Input
            prefix={<IconSearch />}
            placeholder="搜索日志消息"
            value={query}
            onChange={setQuery}
            showClear
            style={{ flex: 1 }}
          />
          <Select
            value={levelFilter}
            onChange={(v) => setLevelFilter(String(v))}
            style={{ width: 150 }}
            optionList={[
              { value: 'all', label: '全部级别' },
              { value: 'problems', label: '警告与错误' },
              { value: 'error', label: '错误' },
              { value: 'warning', label: '警告' },
              { value: 'info', label: '信息' },
              { value: 'debug', label: '调试' },
            ]}
          />
        </div>

        <div
          className="routa-scroll-panel"
          style={{ flex: 1, minHeight: 0 }}
          onScroll={(e) => {
            if (!paused && e.currentTarget.scrollTop > 24) pauseNow();
          }}
        >
          {visible.length === 0 ? (
            <div style={{ height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
              <Empty description={query || levelFilter !== 'all' ? '没有匹配的日志' : '暂无内核日志'} />
            </div>
          ) : (
            visible.map((entry: CoreLogItem) => {
              const open = expandedIds.has(entry.id);
              const tag = LEVEL_TAG[entry.level];
              const date = new Date(entry.timestamp);
              const timeLabel = `${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')} ${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}:${String(date.getSeconds()).padStart(2, '0')}`;
              return (
                <div key={entry.id} style={{ borderBottom: '1px solid #f1f4f9' }}>
                  <div
                    role="button"
                    tabIndex={0}
                    aria-expanded={open}
                    onClick={() => toggleExpand(entry.id)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        toggleExpand(entry.id);
                      }
                    }}
                    style={{
                      display: 'grid',
                      gridTemplateColumns: '126px 56px minmax(0, 1fr) 20px',
                      gap: 12,
                      padding: '10px 16px',
                      alignItems: 'center',
                      cursor: 'pointer',
                    }}
                  >
                    <Typography.Text type="tertiary" size="small" className="tabular-nums">
                      {timeLabel}
                    </Typography.Text>
                    <Tag size="small" color={tag.color}>
                      {tag.label}
                    </Tag>
                    <Typography.Text ellipsis={{ rows: 1 }} style={{ fontSize: 13 }}>
                      {entry.message}
                    </Typography.Text>
                    {open ? <IconChevronDown size="small" /> : <IconChevronRight size="small" />}
                  </div>
                  {open && (
                    <div
                      style={{
                        margin: '0 16px 12px',
                        padding: '10px 12px',
                        background: '#f8fafc',
                        borderRadius: 8,
                        border: '1px solid #e5e8ef',
                      }}
                    >
                      <Typography.Text type="tertiary" size="small" style={{ display: 'block', marginBottom: 4 }}>
                        原始日志
                      </Typography.Text>
                      <pre
                        style={{
                          margin: 0,
                          fontSize: 12,
                          lineHeight: 1.65,
                          color: '#3b4656',
                          whiteSpace: 'pre-wrap',
                          wordBreak: 'break-all',
                          fontFamily: 'Consolas, monospace',
                          userSelect: 'text',
                        }}
                      >
                        {entry.raw}
                      </pre>
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      </Card>
    </PageFrame>
  );
}

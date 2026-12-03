import { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import {
  Button,
  Card,
  Checkbox,
  Empty,
  Input,
  Popover,
  Select,
  Tag,
  Toast,
  Tooltip,
  Typography,
} from '@douyinfe/semi-ui';
import {
  IconArrowDown,
  IconArrowUp,
  IconChevronDown,
  IconChevronRight,
  IconClose,
  IconCopy,
  IconPause,
  IconPlay,
  IconRefresh,
  IconSearch,
} from '@douyinfe/semi-icons';
import { useRouta, useTelemetry } from '../store/RoutaStore';
import { formatBytes, formatRate } from '../lib/format';
import { resolveOverviewSummary } from '../lib/overviewModel';
import { AdminRelaunchModal } from '../components/ConfirmModal';
import { DiffBadge } from '../components/DiffAnnotations';
import { NodePickerModal } from '../components/NodePickerModal';
import { getWindowBodyContainer, PageFrame } from '../components/Primitives';
import { OverviewKernelFooter, SchemeHorizon } from './overview/SchemeHorizon';
import type { CaptureMode, ConnectionItem, CoreLogItem } from '../types/routa';

export function OverviewPage() {
  const {
    core,
    setCaptureMode,
    isAdmin,
    setIsAdmin,
    preferences,
    listeners,
    exits,
    subscriptions,
    manualNodes,
    delays,
    selectGroupMember,
    changeFixedExitNode,
    testDelays,
  } = useRouta();

  const [pickingNode, setPickingNode] = useState(false);
  const [adminModal, setAdminModal] = useState(false);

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

  const handleSelectCapture = (target: CaptureMode | null) => {
    if (target === null) {
      setCaptureMode(null);
      return;
    }
    if (target === 'Tun' && !isAdmin) {
      setAdminModal(true);
      return;
    }
    setCaptureMode(target);
  };

  return (
    <PageFrame title="概览" maxWidth={1060} footer={<OverviewKernelFooter />}>
      <SchemeHorizon
        onPickNode={() => setPickingNode(true)}
        onSelectCapture={handleSelectCapture}
      />

      {pickingNode && summary.exit && (
        <NodePickerModal
          visible
          title={`切换节点 · ${summary.listener?.name ?? '默认代理'}`}
          value={summary.selectedRef}
          currentValue={summary.selectedRef}
          members={summary.groupMembers}
          hintText="单击卡片立即切换并生效"
          onCancel={() => setPickingNode(false)}
          onPick={(node) => {
            if (typeof summary.exit!.kind === 'object' && 'Group' in summary.exit!.kind) {
              selectGroupMember(summary.exit!.id, node);
            } else {
              changeFixedExitNode(summary.exit!.id, node);
            }
            setPickingNode(false);
            testDelays([summary.exit!.name]);
          }}
        />
      )}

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
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
            {open ? <IconChevronDown size="small" /> : <IconChevronRight size="small" />}
            <Typography.Text strong className="routa-ellipsis">
              {group.name}
            </Typography.Text>
            <Typography.Text type="tertiary" size="small" style={{ flexShrink: 0 }}>
              {group.rows.length} 个连接
            </Typography.Text>
          </div>
        </td>
        <td className="tabular-nums" style={{ padding: '8px 12px', textAlign: 'right', whiteSpace: 'nowrap' }}>
          <div style={{ fontSize: 13, fontWeight: 500 }}>{formatRate(sumUpRate)}</div>
          <div style={{ fontSize: 11, color: '#647082' }}>累计 {formatBytes(sumUp)}</div>
        </td>
        <td className="tabular-nums" style={{ padding: '8px 12px', textAlign: 'right', whiteSpace: 'nowrap' }}>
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
      <td style={{ padding: grouped ? '9px 14px 9px 32px' : '9px 14px', overflow: 'hidden' }}>
        {!grouped && (
          <div className="routa-ellipsis" style={{ fontWeight: 600, fontSize: 12, color: '#3b4656', marginBottom: 2 }}>
            {appNameOf(row.process).name}
          </div>
        )}
        <div title={row.target} className="routa-ellipsis" style={{ color: '#0B1B33' }}>
          {row.target}
        </div>
      </td>
      <td style={{ padding: '9px 8px' }}>
        <Tag size="small" color="white" style={{ background: '#f1f4f9', color: '#475569' }}>
          {row.protocol}
        </Tag>
      </td>
      <td style={{ padding: '9px 10px', overflow: 'hidden' }}>
        <div title={row.node} className="routa-ellipsis" style={{ fontSize: 12.5, color: '#0B1B33' }}>
          {row.node}
        </div>
        <div title={row.listener} className="routa-ellipsis" style={{ fontSize: 11, color: '#647082' }}>
          {row.listener}
        </div>
      </td>
      <td className="tabular-nums" style={{ padding: '9px 12px', textAlign: 'right', whiteSpace: 'nowrap' }}>
        <div style={{ fontWeight: 500 }}>{formatRate(row.uploadRate)}</div>
        <div style={{ fontSize: 11, color: '#647082' }}>累计 {formatBytes(row.uploaded)}</div>
      </td>
      <td className="tabular-nums" style={{ padding: '9px 12px', textAlign: 'right', whiteSpace: 'nowrap' }}>
        <div style={{ fontWeight: 500 }}>{formatRate(row.downloadRate)}</div>
        <div style={{ fontSize: 11, color: '#647082' }}>累计 {formatBytes(row.downloaded)}</div>
      </td>
      <td style={{ padding: '9px 10px', textAlign: 'right' }}>
        <Tooltip content="断开此连接">
          <span style={{ display: 'inline-flex' }}>
            <Button
              size="small"
              theme="borderless"
              type="tertiary"
              className="routa-icon-danger-hit"
              aria-label={`断开 ${row.target}`}
              icon={<IconClose size="small" />}
              onClick={onClose}
            />
          </span>
        </Tooltip>
      </td>
    </tr>
  );
}

type SortKey = 'down' | 'up' | null;

export function ConnectionsPage() {
  const { closeConnection, closeAllConnections } = useRouta();
  const { connections } = useTelemetry();
  const [search, setSearch] = useState('');
  const deferredSearch = useDeferredValue(search);
  const [grouped, setGrouped] = useState(true);
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  const [sortKey, setSortKey] = useState<SortKey>(null);
  const [sortDesc, setSortDesc] = useState(true);
  const [confirmCloseAll, setConfirmCloseAll] = useState(false);

  const toggleSort = (key: 'down' | 'up') => {
    if (sortKey !== key) {
      setSortKey(key);
      setSortDesc(true);
    } else if (sortDesc) {
      setSortDesc(false);
    } else {
      setSortKey(null);
    }
  };

  const sortRows = (rows: ConnectionItem[]) => {
    if (!sortKey) return rows;
    return [...rows].sort((a, b) => {
      const av = sortKey === 'down' ? a.downloadRate : a.uploadRate;
      const bv = sortKey === 'down' ? b.downloadRate : b.uploadRate;
      return sortDesc ? bv - av : av - bv;
    });
  };

  const filtered = useMemo(() => {
    const q = deferredSearch.trim().toLowerCase();
    const base = !q
      ? connections
      : connections.filter((c) =>
          `${c.target} ${c.process} ${c.node} ${c.listener} ${c.protocol}`.toLowerCase().includes(q),
        );
    return sortRows(base);
  }, [connections, deferredSearch, sortKey, sortDesc]);

  const groups = useMemo(() => {
    const map = new Map<string, { key: string; name: string; rows: ConnectionItem[] }>();
    for (const row of filtered) {
      const app = appNameOf(row.process);
      const g = map.get(app.key) ?? { key: app.key, name: app.name, rows: [] };
      g.rows.push(row);
      map.set(app.key, g);
    }
    const list = Array.from(map.values());
    if (!sortKey) return list;
    return list.sort((a, b) => {
      const av = a.rows.reduce((s, r) => s + (sortKey === 'down' ? r.downloadRate : r.uploadRate), 0);
      const bv = b.rows.reduce((s, r) => s + (sortKey === 'down' ? r.downloadRate : r.uploadRate), 0);
      return sortDesc ? bv - av : av - bv;
    });
  }, [filtered, sortKey, sortDesc]);

  const toggleGroup = (key: string) => {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  return (
    <PageFrame
      title={
        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
          <Typography.Title heading={3} style={{ margin: 0, lineHeight: 1.25 }}>
            连接
          </Typography.Title>
          <DiffBadge id={10} position="bottomLeft" />
        </div>
      }
      scrollable={false}
    >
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
              style={{ width: 210 }}
            />
            <Checkbox checked={grouped} onChange={(e) => setGrouped(Boolean(e.target.checked))}>
              按应用分组
            </Checkbox>

            <span style={{ width: 1, height: 18, background: '#e2e8f0', margin: '0 4px' }} aria-hidden="true" />

            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <DiffBadge id={4} position="bottomRight" />
              <Popover
                visible={confirmCloseAll}
                onVisibleChange={setConfirmCloseAll}
                trigger="click"
                position="bottomRight"
                getPopupContainer={getWindowBodyContainer}
                content={
                  <div style={{ width: 248, padding: 12, display: 'flex', flexDirection: 'column', gap: 10 }}>
                    <div style={{ fontSize: 13, fontWeight: 600, color: '#0B1B33' }}>
                      关闭全部 {connections.length} 个活动连接？
                    </div>
                    <div style={{ fontSize: 12, color: '#647082', lineHeight: 1.45 }}>
                      正在传输的请求将被立即中断，相关应用可能会短暂重连。
                    </div>
                    <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 6 }}>
                      <Button size="small" className="routa-btn-neutral" onClick={() => setConfirmCloseAll(false)}>
                        取消
                      </Button>
                      <Button
                        size="small"
                        theme="solid"
                        type="danger"
                        onClick={() => {
                          setConfirmCloseAll(false);
                          closeAllConnections();
                        }}
                      >
                        确认关闭
                      </Button>
                    </div>
                  </div>
                }
              >
                <span style={{ display: 'inline-flex' }}>
                  <Button
                    size="small"
                    className="routa-btn-disconnect"
                    disabled={!connections.length}
                  >
                    全部关闭
                  </Button>
                </span>
              </Popover>
            </div>
          </div>
        </div>

        <div className="routa-scroll-panel" style={{ flex: 1, minHeight: 0, overflowX: 'hidden' }}>
          {filtered.length === 0 ? (
            <div style={{ height: '100%', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 10 }}>
              <Empty description={search ? '没有匹配的连接' : '当前没有活动连接'} />
              {search.trim() && (
                <Button size="small" className="routa-btn-neutral" onClick={() => setSearch('')}>
                  清空筛选条件
                </Button>
              )}
            </div>
          ) : (
            <table style={{ width: '100%', borderCollapse: 'collapse', tableLayout: 'fixed' }}>
              <thead style={{ position: 'sticky', top: 0, background: '#f8fafc', zIndex: 2 }}>
                <tr style={{ borderBottom: '1px solid #e5e8ef', color: '#647082', fontSize: 12, textAlign: 'left' }}>
                  <th style={{ padding: '10px 14px', width: grouped ? '35%' : '32%' }}>
                    {grouped ? '应用 / 目标' : '应用 · 目标'}
                  </th>
                  <th style={{ padding: '10px 8px', width: '9%' }}>协议</th>
                  <th style={{ padding: '10px 10px', width: '21%' }}>节点 / 代理</th>
                  <th style={{ padding: '10px 12px', width: '13.5%', textAlign: 'right' }}>
                    <button
                      type="button"
                      onClick={() => toggleSort('up')}
                      style={{
                        border: 'none',
                        background: 'transparent',
                        padding: 0,
                        font: 'inherit',
                        color: sortKey === 'up' ? '#0066d6' : '#647082',
                        fontWeight: sortKey === 'up' ? 700 : 600,
                        cursor: 'pointer',
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 3,
                      }}
                    >
                      <span>上传</span>
                      {sortKey === 'up' ? (
                        sortDesc ? <IconArrowDown size="extra-small" /> : <IconArrowUp size="extra-small" />
                      ) : (
                        <span style={{ opacity: 0.45 }}>↕</span>
                      )}
                    </button>
                  </th>
                  <th style={{ padding: '10px 12px', width: '13.5%', textAlign: 'right' }}>
                    <button
                      type="button"
                      onClick={() => toggleSort('down')}
                      style={{
                        border: 'none',
                        background: 'transparent',
                        padding: 0,
                        font: 'inherit',
                        color: sortKey === 'down' ? '#0066d6' : '#647082',
                        fontWeight: sortKey === 'down' ? 700 : 600,
                        cursor: 'pointer',
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 3,
                      }}
                    >
                      <span>下载</span>
                      {sortKey === 'down' ? (
                        sortDesc ? <IconArrowDown size="extra-small" /> : <IconArrowUp size="extra-small" />
                      ) : (
                        <span style={{ opacity: 0.45 }}>↕</span>
                      )}
                    </button>
                  </th>
                  <th style={{ padding: '10px 10px', width: '8%', textAlign: 'right' }}>操作</th>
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

function RawLogBlock({ raw }: { raw: string }) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    ref.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }, []);

  return (
    <div
      ref={ref}
      style={{
        margin: '0 16px 12px',
        padding: '9px 12px 10px',
        background: '#f8fafc',
        borderRadius: 8,
        border: '1px solid #e5e8ef',
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 4 }}>
        <Typography.Text type="tertiary" size="small">
          原始日志
        </Typography.Text>
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            navigator.clipboard?.writeText(raw).catch(() => {});
            Toast.success({ content: '已复制原始日志', duration: 1.4, showClose: false });
          }}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 4,
            height: 22,
            padding: '0 7px',
            borderRadius: 5,
            border: '1px solid #dce2ec',
            background: '#ffffff',
            color: '#475569',
            fontSize: 11.5,
            cursor: 'pointer',
          }}
        >
          <IconCopy size="extra-small" />
          <span>复制</span>
        </button>
      </div>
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
        {raw}
      </pre>
    </div>
  );
}

/** Logs page with merged single resume button (+N), auto-scroll & copy on raw log (#10, #12). */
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
    <PageFrame
      title={
        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
          <Typography.Title heading={3} style={{ margin: 0, lineHeight: 1.25 }}>
            日志
          </Typography.Title>
          <DiffBadge id={10} position="bottomLeft" />
        </div>
      }
      scrollable={false}
    >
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
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <DiffBadge id={10} position="bottomRight" />
            <Button
              size="small"
              type={paused && pendingNewCount > 0 ? 'primary' : 'tertiary'}
              theme={paused && pendingNewCount > 0 ? 'light' : undefined}
              className={paused && pendingNewCount > 0 ? undefined : 'routa-btn-neutral'}
              icon={paused ? <IconPlay /> : <IconPause />}
              onClick={() => (paused ? resumeNow() : pauseNow())}
            >
              {paused
                ? pendingNewCount > 0
                  ? `继续更新 (+${pendingNewCount})`
                  : '继续更新'
                : '暂停更新'}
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
            <div style={{ height: '100%', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 10 }}>
              <Empty description={query || levelFilter !== 'all' ? '没有匹配的日志' : '暂无内核日志'} />
              {(query.trim() || levelFilter !== 'all') && (
                <Button
                  size="small"
                  className="routa-btn-neutral"
                  onClick={() => {
                    setQuery('');
                    setLevelFilter('all');
                  }}
                >
                  清空筛选条件
                </Button>
              )}
            </div>
          ) : (
            visible.map((entry: CoreLogItem) => {
              const open = expandedIds.has(entry.id);
              const tag = LEVEL_TAG[entry.level];
              const date = new Date(entry.timestamp);
              const timeLabel = `${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')} ${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}:${String(date.getSeconds()).padStart(2, '0')}`;
              const routeMatch = entry.message.match(/^(.*?)\s+(?:match\s+\S+\s+using|using|via)\s+(.+)$/i);
              const mainMessage = routeMatch ? routeMatch[1] : entry.message;
              const matchedExit = routeMatch ? routeMatch[2] : null;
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
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                      <span className="routa-ellipsis" style={{ fontSize: 13, flex: 1, minWidth: 0, color: '#0B1B33' }}>
                        {mainMessage}
                      </span>
                      {matchedExit && (
                        <Tooltip content={matchedExit}>
                          <span
                            style={{
                              flexShrink: 0,
                              maxWidth: 230,
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                              whiteSpace: 'nowrap',
                              fontSize: 11.5,
                              fontWeight: 500,
                              color: '#3b4656',
                              background: '#f1f5f9',
                              border: '1px solid #e2e8f0',
                              borderRadius: 6,
                              padding: '1px 7px',
                            }}
                          >
                            → {matchedExit}
                          </span>
                        </Tooltip>
                      )}
                    </div>
                    {open ? <IconChevronDown size="small" /> : <IconChevronRight size="small" />}
                  </div>
                  {open && <RawLogBlock raw={entry.raw} />}
                </div>
              );
            })
          )}
        </div>
      </Card>
    </PageFrame>
  );
}

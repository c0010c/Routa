import { useEffect, useMemo, useState } from 'react';
import { Button, Dropdown, Empty, Input, Table, Toast, Tooltip, Typography } from '@douyinfe/semi-ui';
import {
  IconArrowDown,
  IconArrowUp,
  IconChevronDown,
  IconCopy,
  IconGlobe,
  IconMore,
  IconPlus,
  IconSearch,
} from '@douyinfe/semi-icons';
import { useRouta, useTelemetry } from '../../store/RoutaStore';
import type { DelayResult, Exit, ExitMember, Listener, NodeRef } from '../../types/routa';
import { delayText, delayTone, formatBytes, formatRate } from '../../lib/format';
import { isNodeValid, nodeLabel } from '../../lib/refs';
import { ConfirmDeleteModal } from '../../components/ConfirmModal';
import { NodePickerModal } from '../../components/NodePickerModal';
import { PageFrame } from '../../components/Primitives';
import { ListenerFormModal, ListenersPage as LegacyListenersPage, newListener } from '../ListenersPage';

type Variant = 'A' | 'B' | 'C' | 'current';

const VARIANTS: { key: Variant; label: string; hint: string }[] = [
  { key: 'A', label: 'A 路由管道卡', hint: '单列宽卡，入口→出口清晰主线，停用自动折叠' },
  { key: 'B', label: 'B 紧凑表格', hint: '对齐进程分流页，列头只写一次，扫描密度最高' },
  { key: 'C', label: 'C 双列微光卡', hint: '对齐应用页品牌微光风格，一屏看完 4 个代理' },
  { key: 'current', label: '现状', hint: '当前样式对照' },
];

const STRATEGY_LABEL = {
  Select: '手动选择',
  UrlTest: '自动测速',
  Fallback: '故障转移',
  LoadBalance: '负载均衡',
} as const;

interface ListenerVM {
  listener: Listener;
  target: Exit | undefined;
  protoLabel: string;
  endpoint: string;
  strategy: string;
  switchable: boolean;
  nodeName: string;
  nodeValid: boolean;
  sourceName: string;
  customIfaceName: string | null;
  isActive: boolean;
  isSystemActive: boolean;
  canBeSystem: boolean;
  delay?: DelayResult;
  delayPending: boolean;
  upRate: number;
  downRate: number;
  totalBytes: number;
}

function readVariant(): Variant {
  const v = new URLSearchParams(location.search).get('v');
  return v === 'A' || v === 'B' || v === 'C' || v === 'current' ? v : 'A';
}

function copyEndpoint(endpoint: string) {
  navigator.clipboard?.writeText(endpoint).catch(() => {});
  Toast.success(`已复制地址 ${endpoint}`);
}

function EndpointChip({ endpoint, protoLabel }: { endpoint: string; protoLabel: string }) {
  return (
    <Tooltip content="点击复制本地监听地址">
      <button
        type="button"
        className="lr-endpoint-chip tabular-nums"
        onClick={(e) => {
          e.stopPropagation();
          copyEndpoint(endpoint);
        }}
      >
        <span>{endpoint}</span>
        <span className="lr-endpoint-proto">{protoLabel}</span>
        <IconCopy size="extra-small" className="lr-endpoint-copy" />
      </button>
    </Tooltip>
  );
}

function DelayInline({
  vm,
  coreRunning,
  onTest,
}: {
  vm: ListenerVM;
  coreRunning: boolean;
  onTest: () => void;
}) {
  const canClick = Boolean(vm.target && vm.listener.user_enabled && coreRunning && !vm.delayPending);
  const text = vm.delayPending
    ? '测速中'
    : !vm.listener.user_enabled
      ? '—'
      : !coreRunning
        ? '未运行'
        : vm.delay
          ? delayText(vm.delay)
          : '测速';
  const tone =
    vm.delayPending || !vm.listener.user_enabled || !coreRunning || !vm.delay || vm.delay.stale
      ? 'muted'
      : delayTone(vm.delay.ms);
  const color =
    tone === 'green' ? '#0F8A43' : tone === 'amber' ? '#B45309' : tone === 'red' ? '#C42B1C' : '#5B677A';

  return (
    <Tooltip content={canClick ? '点击重新测速' : '启用且内核运行时可测速'}>
      <button
        type="button"
        className="lr-delay-btn tabular-nums"
        disabled={!canClick}
        style={{ color }}
        onClick={(e) => {
          e.stopPropagation();
          if (canClick) onTest();
        }}
      >
        {text}
      </button>
    </Tooltip>
  );
}

function ExitPill({
  vm,
  coreRunning,
  onPick,
  onTest,
}: {
  vm: ListenerVM;
  coreRunning: boolean;
  onPick: () => void;
  onTest: () => void;
}) {
  const dim = !vm.listener.user_enabled;
  return (
    <div className={`lr-exit-pill ${dim ? 'dim' : ''} ${!vm.nodeValid ? 'err' : ''}`}>
      {vm.target && vm.switchable ? (
        <button type="button" className="lr-exit-main" onClick={onPick}>
          <span className="lr-exit-name">{vm.nodeName}</span>
          <IconChevronDown size="small" className="lr-chev" />
        </button>
      ) : (
        <span className="lr-exit-static">
          <span className="lr-exit-name">{vm.nodeName}</span>
        </span>
      )}
      {vm.target && vm.listener.user_enabled && (
        <DelayInline vm={vm} coreRunning={coreRunning} onTest={onTest} />
      )}
    </div>
  );
}

function ListenerActionsMenu({
  vm,
  coreRunning,
  onToggleSystem,
  onEdit,
  onDelete,
}: {
  vm: ListenerVM;
  coreRunning: boolean;
  onToggleSystem: () => void;
  onEdit: () => void;
  onDelete: () => void;
}) {
  const sysDisabled = !vm.listener.user_enabled || !vm.target || !coreRunning;
  return (
    <Dropdown
      trigger="click"
      clickToHide
      position="bottomRight"
      render={
        <Dropdown.Menu>
          {vm.canBeSystem && (
            <Dropdown.Item disabled={sysDisabled} onClick={onToggleSystem}>
              {vm.isSystemActive ? '取消系统代理' : '设为系统代理'}
            </Dropdown.Item>
          )}
          <Dropdown.Item onClick={onEdit}>编辑代理</Dropdown.Item>
          <Dropdown.Divider />
          <Dropdown.Item type="danger" onClick={onDelete}>
            删除代理
          </Dropdown.Item>
        </Dropdown.Menu>
      }
    >
      <button
        type="button"
        className="lr-more-btn"
        aria-label={`${vm.listener.name} 更多操作`}
        onClick={(e) => e.stopPropagation()}
      >
        <IconMore size="small" />
      </button>
    </Dropdown>
  );
}

function SwitchControl({ vm, onToggle }: { vm: ListenerVM; onToggle: (checked: boolean) => void }) {
  return (
    <Tooltip content={vm.listener.user_enabled ? '停用该代理端口' : '启用该代理端口'}>
      <label className="lr-switch-wrap" onClick={(e) => e.stopPropagation()}>
        <input
          type="checkbox"
          className="lr-switch-native"
          checked={vm.listener.user_enabled}
          aria-label={`启用 ${vm.listener.name}`}
          onChange={(e) => onToggle(e.target.checked)}
        />
        <span className={`lr-switch-track ${vm.listener.user_enabled ? 'on' : ''}`}>
          <span className="lr-switch-thumb" />
        </span>
      </label>
    </Tooltip>
  );
}

/* ===== 方案 A · 路由管道卡 ===== */
function ViewPipeline({
  items,
  coreRunning,
  onToggle,
  onToggleSystem,
  onPick,
  onTest,
  onEdit,
  onDelete,
}: {
  items: ListenerVM[];
  coreRunning: boolean;
  onToggle: (id: string, on: boolean) => void;
  onToggleSystem: (vm: ListenerVM) => void;
  onPick: (vm: ListenerVM) => void;
  onTest: (vm: ListenerVM) => void;
  onEdit: (l: Listener) => void;
  onDelete: (l: Listener) => void;
}) {
  return (
    <div className="lr-stack">
      {items.map((vm) => {
        const { listener } = vm;
        const enabled = listener.user_enabled;
        const dotColor = !enabled ? '#94A3B8' : vm.isActive ? '#12A150' : '#D97706';
        const extras = [vm.strategy, vm.sourceName, vm.customIfaceName].filter(Boolean);

        return (
          <div
            key={listener.id}
            className={`lr-pipe-card ${vm.isSystemActive ? 'is-sys' : ''} ${!enabled ? 'is-off' : ''}`}
          >
            {vm.isSystemActive && <div className="lr-sys-glow" aria-hidden />}

            <div className="lr-pipe-head">
              <div className="lr-pipe-id">
                <span className="lr-status-dot" style={{ background: dotColor }} />
                <span className="lr-name">{listener.name}</span>
                {vm.isSystemActive && (
                  <span className="lr-sys-badge">
                    <IconGlobe size="extra-small" />
                    系统代理
                  </span>
                )}
                {listener.routing && <span className="lr-soft-tag">规则分流</span>}
                <EndpointChip endpoint={vm.endpoint} protoLabel={vm.protoLabel} />
              </div>

              <div className="lr-head-controls">
                {!enabled && <span className="lr-off-hint">已停用</span>}
                <ListenerActionsMenu
                  vm={vm}
                  coreRunning={coreRunning}
                  onToggleSystem={() => onToggleSystem(vm)}
                  onEdit={() => onEdit(listener)}
                  onDelete={() => onDelete(listener)}
                />
                <SwitchControl vm={vm} onToggle={(c) => onToggle(listener.id, c)} />
              </div>
            </div>

            {enabled && (
              <div className="lr-pipe-body">
                <div className="lr-pipe-exit">
                  <ExitPill
                    vm={vm}
                    coreRunning={coreRunning}
                    onPick={() => onPick(vm)}
                    onTest={() => onTest(vm)}
                  />
                  {extras.length > 0 && <span className="lr-meta-sub">{extras.join(' · ')}</span>}
                </div>

                <div className="lr-telemetry tabular-nums">
                  <span className="lr-rate-item" title="上传速率">
                    <IconArrowUp size="extra-small" className="lr-arrow-up" />
                    {vm.isActive ? formatRate(vm.upRate) : '—'}
                  </span>
                  <span className="lr-rate-item" title="下载速率">
                    <IconArrowDown size="extra-small" className="lr-arrow-down" />
                    {vm.isActive ? formatRate(vm.downRate) : '—'}
                  </span>
                  <span className="lr-sep" />
                  <span className="lr-total-item" title="累计流量">
                    {formatBytes(vm.totalBytes)}
                  </span>
                </div>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

/* ===== 方案 B · 紧凑表格 ===== */
function ViewTable({
  items,
  coreRunning,
  onToggle,
  onToggleSystem,
  onPick,
  onTest,
  onEdit,
  onDelete,
}: {
  items: ListenerVM[];
  coreRunning: boolean;
  onToggle: (id: string, on: boolean) => void;
  onToggleSystem: (vm: ListenerVM) => void;
  onPick: (vm: ListenerVM) => void;
  onTest: (vm: ListenerVM) => void;
  onEdit: (l: Listener) => void;
  onDelete: (l: Listener) => void;
}) {
  return (
    <div className="lr-table-wrap">
      <Table
        rowKey={(r) => r!.listener.id}
        dataSource={items}
        pagination={false}
        size="small"
        columns={[
          {
            title: '代理与本地端口',
            width: '30%',
            render: (_, vm: ListenerVM) => {
              const enabled = vm.listener.user_enabled;
              const dotColor = !enabled ? '#94A3B8' : vm.isActive ? '#12A150' : '#D97706';
              return (
                <div className={`lr-tbl-cell-name ${!enabled ? 'is-off' : ''}`}>
                  <div className="lr-tbl-name-row">
                    <span className="lr-status-dot" style={{ background: dotColor }} />
                    <span className="lr-name">{vm.listener.name}</span>
                    {vm.isSystemActive && <span className="lr-sys-badge compact">系统代理</span>}
                    {vm.listener.routing && <span className="lr-soft-tag">分流</span>}
                  </div>
                  <div style={{ marginTop: 4 }}>
                    <EndpointChip endpoint={vm.endpoint} protoLabel={vm.protoLabel} />
                  </div>
                </div>
              );
            },
          },
          {
            title: '出口节点与延迟',
            width: '32%',
            render: (_, vm: ListenerVM) => (
              <div className="lr-tbl-exit">
                <ExitPill
                  vm={vm}
                  coreRunning={coreRunning}
                  onPick={() => onPick(vm)}
                  onTest={() => onTest(vm)}
                />
                <span className="lr-meta-sub">
                  {[vm.strategy, vm.sourceName, vm.customIfaceName].filter(Boolean).join(' · ')}
                </span>
              </div>
            ),
          },
          {
            title: '实时速率',
            width: '16%',
            render: (_, vm: ListenerVM) =>
              vm.isActive ? (
                <div className="lr-tbl-rates tabular-nums">
                  <span className="lr-rate-item">
                    <IconArrowUp size="extra-small" className="lr-arrow-up" />
                    {formatRate(vm.upRate)}
                  </span>
                  <span className="lr-rate-item">
                    <IconArrowDown size="extra-small" className="lr-arrow-down" />
                    {formatRate(vm.downRate)}
                  </span>
                </div>
              ) : (
                <span className="lr-meta-sub">—</span>
              ),
          },
          {
            title: '累计流量',
            width: '10%',
            align: 'right',
            render: (_, vm: ListenerVM) => (
              <span className="lr-total-item tabular-nums">
                {vm.listener.user_enabled ? formatBytes(vm.totalBytes) : '—'}
              </span>
            ),
          },
          {
            title: '启用',
            width: '12%',
            align: 'right',
            render: (_, vm: ListenerVM) => (
              <div className="lr-head-controls" style={{ justifyContent: 'flex-end' }}>
                <SwitchControl vm={vm} onToggle={(c) => onToggle(vm.listener.id, c)} />
                <ListenerActionsMenu
                  vm={vm}
                  coreRunning={coreRunning}
                  onToggleSystem={() => onToggleSystem(vm)}
                  onEdit={() => onEdit(vm.listener)}
                  onDelete={() => onDelete(vm.listener)}
                />
              </div>
            ),
          },
        ]}
      />
    </div>
  );
}

/* ===== 方案 C · 双列微光卡（对齐应用页风格） ===== */
function ViewGrid({
  items,
  coreRunning,
  onToggle,
  onToggleSystem,
  onPick,
  onTest,
  onEdit,
  onDelete,
}: {
  items: ListenerVM[];
  coreRunning: boolean;
  onToggle: (id: string, on: boolean) => void;
  onToggleSystem: (vm: ListenerVM) => void;
  onPick: (vm: ListenerVM) => void;
  onTest: (vm: ListenerVM) => void;
  onEdit: (l: Listener) => void;
  onDelete: (l: Listener) => void;
}) {
  return (
    <div className="lr-grid">
      {items.map((vm) => {
        const { listener } = vm;
        const enabled = listener.user_enabled;
        const dotColor = !enabled ? '#94A3B8' : vm.isActive ? '#12A150' : '#D97706';
        const extras = [vm.strategy, vm.sourceName, vm.customIfaceName].filter(Boolean);

        return (
          <div
            key={listener.id}
            className={`lr-grid-card ${vm.isSystemActive ? 'is-sys' : enabled && vm.isActive ? 'is-on' : 'is-off'}`}
          >
            <div className="lr-grid-glow" aria-hidden />

            <div className="lr-grid-top">
              <div className="lr-grid-title-col">
                <div className="lr-grid-name-row">
                  <span className="lr-status-dot" style={{ background: dotColor }} />
                  <span className="lr-name">{listener.name}</span>
                  {vm.isSystemActive && (
                    <span className="lr-sys-badge compact">
                      <IconGlobe size="extra-small" />
                      系统代理
                    </span>
                  )}
                </div>
                <div className="lr-grid-sub-row">
                  <EndpointChip endpoint={vm.endpoint} protoLabel={vm.protoLabel} />
                  {listener.routing && <span className="lr-soft-tag">规则分流</span>}
                </div>
              </div>

              <div className="lr-head-controls">
                <ListenerActionsMenu
                  vm={vm}
                  coreRunning={coreRunning}
                  onToggleSystem={() => onToggleSystem(vm)}
                  onEdit={() => onEdit(listener)}
                  onDelete={() => onDelete(listener)}
                />
                <SwitchControl vm={vm} onToggle={(c) => onToggle(listener.id, c)} />
              </div>
            </div>

            <div className="lr-grid-exit">
              <ExitPill
                vm={vm}
                coreRunning={coreRunning}
                onPick={() => onPick(vm)}
                onTest={() => onTest(vm)}
              />
              {extras.length > 0 && <span className="lr-meta-sub">{extras.join(' · ')}</span>}
            </div>

            <div className="lr-grid-foot tabular-nums">
              {enabled ? (
                <>
                  <div className="lr-grid-rates">
                    <span className="lr-rate-item">
                      <IconArrowUp size="extra-small" className="lr-arrow-up" />
                      {vm.isActive ? formatRate(vm.upRate) : '—'}
                    </span>
                    <span className="lr-rate-item">
                      <IconArrowDown size="extra-small" className="lr-arrow-down" />
                      {vm.isActive ? formatRate(vm.downRate) : '—'}
                    </span>
                  </div>
                  <span className="lr-total-item">{formatBytes(vm.totalBytes)}</span>
                </>
              ) : (
                <span className="lr-meta-sub">代理已停用</span>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}

function VariantSwitcher({ value, onChange }: { value: Variant; onChange: (v: Variant) => void }) {
  return (
    <div className="lr-variant-switcher" role="tablist" aria-label="代理页对比稿">
      <span className="lr-variant-title">代理页对比</span>
      {VARIANTS.map((v) => (
        <button
          key={v.key}
          type="button"
          role="tab"
          aria-selected={value === v.key}
          title={v.hint}
          className={value === v.key ? 'active' : ''}
          onClick={() => onChange(v.key)}
        >
          {v.label}
        </button>
      ))}
    </div>
  );
}

function RedesignedListeners({ variant }: { variant: Exclude<Variant, 'current'> }) {
  const {
    listeners,
    exits,
    subscriptions,
    manualNodes,
    delays,
    pendingDelays,
    testDelays,
    core,
    connectionMode,
    preferences,
    interfaces,
    toggleListenerEnabled,
    setSystemListener,
    selectGroupMember,
    changeFixedExitNode,
    deleteListener,
  } = useRouta();
  const { perListenerRate, perListenerBytes } = useTelemetry();

  const [search, setSearch] = useState('');
  const [editing, setEditing] = useState<Listener | null>(null);
  const [deleting, setDeleting] = useState<Listener | null>(null);
  const [choosingExit, setChoosingExit] = useState<{ listener: Listener; exit: Exit } | null>(null);

  const items = useMemo<ListenerVM[]>(() => {
    const q = search.trim().toLowerCase();
    return listeners
      .filter((l) => !q || `${l.name} ${l.port}`.toLowerCase().includes(q))
      .map((listener) => {
        const target = exits.find((e) => e.id === listener.exit);
        const kind = target?.kind;
        const group = kind && typeof kind === 'object' && 'Group' in kind ? kind.Group : null;
        const manualGroup = group?.strategy === 'Select';
        const fixedNode = kind && typeof kind === 'object' && 'Node' in kind ? kind.Node.node : null;
        const switchable = manualGroup || !!fixedNode;

        const strategy = group
          ? STRATEGY_LABEL[group.strategy]
          : kind === 'Direct'
            ? '直连'
            : kind
              ? '固定节点'
              : '未设置';

        const selected = (manualGroup ? group?.selected : null) ?? fixedNode;
        const nodeValid = !selected || isNodeValid(subscriptions, manualNodes, selected);
        const nodeName = selected
          ? nodeLabel(subscriptions, manualNodes, selected)
          : group
            ? manualGroup
              ? '尚未选择'
              : '由内核自动选择'
            : strategy;

        const sourceName = selected
          ? 'subscription_id' in selected
            ? subscriptions.find((s) => s.id === selected.subscription_id)?.name ?? ''
            : '手动节点'
          : '';
        const customIfaceName = target?.interface
          ? interfaces.find((i) => i.guid === target.interface)?.friendly_name ?? '网卡不可用'
          : null;

        const isActive = core === 'Running' && listener.user_enabled && !!target;
        const isSystemActive = connectionMode === 'System' && preferences.system_listener_id === listener.id;
        const rate = perListenerRate[listener.id] ?? { up: 0, down: 0 };
        const bytes = perListenerBytes[listener.id] ?? { up: 0, down: 0 };

        return {
          listener,
          target,
          protoLabel:
            listener.listener_type === 'Socks'
              ? 'SOCKS5'
              : listener.listener_type === 'Http'
                ? 'HTTP'
                : 'Mixed',
          endpoint: `${listener.listen}:${listener.port}`,
          strategy,
          switchable,
          nodeName,
          nodeValid,
          sourceName,
          customIfaceName,
          isActive,
          isSystemActive,
          canBeSystem: listener.listener_type === 'Mixed',
          delay: target ? delays[target.name] : undefined,
          delayPending: target ? pendingDelays.has(target.name) : false,
          upRate: rate.up,
          downRate: rate.down,
          totalBytes: bytes.up + bytes.down,
        };
      });
  }, [
    listeners,
    search,
    exits,
    subscriptions,
    manualNodes,
    interfaces,
    core,
    connectionMode,
    preferences.system_listener_id,
    delays,
    pendingDelays,
    perListenerRate,
    perListenerBytes,
  ]);

  const runningCount = items.filter((x) => x.isActive).length;
  const sysItem = items.find((x) => x.isSystemActive);
  const subtitle = sysItem
    ? `${runningCount} / ${listeners.length} 运行中 · 系统代理：${sysItem.listener.name}`
    : `${runningCount} / ${listeners.length} 运行中`;

  const commonProps = {
    items,
    coreRunning: core === 'Running',
    onToggle: toggleListenerEnabled,
    onToggleSystem: (vm: ListenerVM) => setSystemListener(vm.isSystemActive ? null : vm.listener.id),
    onPick: (vm: ListenerVM) => vm.target && setChoosingExit({ listener: vm.listener, exit: vm.target }),
    onTest: (vm: ListenerVM) => vm.target && testDelays([vm.target.name]),
    onEdit: (l: Listener) => setEditing(l),
    onDelete: (l: Listener) => setDeleting(l),
  };

  return (
    <PageFrame
      title="代理"
      subtitle={subtitle}
      extra={
        <Button theme="solid" type="primary" icon={<IconPlus />} onClick={() => setEditing(newListener(listeners))}>
          新增代理
        </Button>
      }
      toolbar={
        <Input
          prefix={<IconSearch />}
          placeholder="搜索代理名称或端口"
          value={search}
          onChange={setSearch}
          showClear
          style={{ maxWidth: 320 }}
        />
      }
    >
      <div style={{ paddingBottom: 72 }}>
        {items.length === 0 ? (
          <div style={{ height: '100%', minHeight: 280, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
            <Empty description={search ? '未找到匹配代理' : '暂无代理，点击右上角新增'} />
          </div>
        ) : variant === 'A' ? (
          <ViewPipeline {...commonProps} />
        ) : variant === 'B' ? (
          <ViewTable {...commonProps} />
        ) : (
          <ViewGrid {...commonProps} />
        )}
      </div>

      {editing && <ListenerFormModal listener={editing} onClose={() => setEditing(null)} />}

      {choosingExit && (() => {
        const k = choosingExit.exit.kind;
        const isGroup = typeof k === 'object' && 'Group' in k;
        const current = isGroup ? k.Group.selected : typeof k === 'object' && 'Node' in k ? k.Node.node : null;
        const members: ExitMember[] | undefined = isGroup ? k.Group.members : undefined;
        return (
          <NodePickerModal
            visible
            title={`选择节点 · ${choosingExit.listener.name}`}
            value={current}
            members={members}
            onCancel={() => setChoosingExit(null)}
            onPick={(node: NodeRef) => {
              if (isGroup) selectGroupMember(choosingExit.exit.id, node);
              else changeFixedExitNode(choosingExit.exit.id, node);
              setChoosingExit(null);
            }}
          />
        );
      })()}

      {deleting && (
        <ConfirmDeleteModal
          visible
          text={`确定删除代理「${deleting.name}」吗？引用它的订阅备用连接将取消；进程分流引用需先解除。`}
          onConfirm={() => {
            deleteListener(deleting.id);
            setDeleting(null);
          }}
          onCancel={() => setDeleting(null)}
        />
      )}
    </PageFrame>
  );
}

export function ListenersCompare() {
  const [variant, setVariant] = useState<Variant>(readVariant);
  useEffect(() => {
    const url = new URL(location.href);
    url.searchParams.set('v', variant);
    history.replaceState(null, '', url);
  }, [variant]);

  return (
    <>
      {variant === 'current' ? (
        <div style={{ height: '100%', paddingBottom: 60 }}>
          <LegacyListenersPage />
        </div>
      ) : (
        <RedesignedListeners key={variant} variant={variant} />
      )}
      <VariantSwitcher value={variant} onChange={setVariant} />
    </>
  );
}

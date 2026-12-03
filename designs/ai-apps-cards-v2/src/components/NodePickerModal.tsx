import { useDeferredValue, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { Button, Empty, Input, Modal, Tag, Typography } from '@douyinfe/semi-ui';
import { IconCheckCircleStroked, IconRefresh, IconSearch, IconSort } from '@douyinfe/semi-icons';
import type { ExitMember, NodeRef } from '../types/routa';
import { useRouta } from '../store/RoutaStore';
import { expandMembers, nodeKey, nodeLabel, proxyNameOf } from '../lib/refs';
import { DelayBadge } from './DelayBadge';
import { getWindowBodyContainer } from './Primitives';

export function NodePickerModal({
  visible,
  title,
  value,
  members,
  currentValue,
  hintText = '单击卡片立即选用',
  nested = false,
  onCancel,
  onPick,
}: {
  visible: boolean;
  title: string;
  value: NodeRef | null;
  members?: ExitMember[];
  currentValue?: NodeRef | null;
  hintText?: string;
  nested?: boolean;
  onCancel: () => void;
  onPick: (node: NodeRef) => void;
}) {
  const { subscriptions, manualNodes, nodeGroups, delays, pendingDelays, testDelays, core, settings } = useRouta();
  const [search, setSearch] = useState('');
  const deferredSearch = useDeferredValue(search);
  const [groupFilter, setGroupFilter] = useState<string>('');
  const [sortByDelay, setSortByDelay] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);
  const gridRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (visible) {
      setTimeout(() => searchRef.current?.focus(), 60);
    }
  }, [visible]);

  const allMembers: ExitMember[] = useMemo(
    () =>
      members ?? [
        ...subscriptions.map((s): ExitMember => ({ group: { Subscription: s.id } })),
        ...manualNodes.map((n): ExitMember => ({ manual_id: n.id })),
      ],
    [members, subscriptions, manualNodes],
  );

  const expandedRefs = useMemo(
    () => expandMembers(subscriptions, manualNodes, nodeGroups, allMembers),
    [subscriptions, manualNodes, nodeGroups, allMembers],
  );

  const nodes = useMemo(
    () =>
      expandedRefs.map((ref) => {
        const sub = 'subscription_id' in ref ? subscriptions.find((s) => s.id === ref.subscription_id) : undefined;
        const manual = 'manual_id' in ref ? manualNodes.find((n) => n.id === ref.manual_id) : undefined;
        const subNode = sub && 'name' in ref ? sub.nodes.find((n) => n.name === ref.name) : undefined;
        const source = sub?.name ?? (manual && 'Tailscale' in manual.kind ? 'Tailscale' : '手动节点');
        const protocol =
          subNode?.proxy_type ??
          (manual && 'Tailscale' in manual.kind
            ? 'Tailscale'
            : manual && 'Proxy' in manual.kind
              ? manual.kind.Proxy.protocol.toUpperCase()
              : '代理');
        const proxy = proxyNameOf(subscriptions, manualNodes, ref);
        return { ref, key: nodeKey(ref), name: nodeLabel(subscriptions, manualNodes, ref), source, protocol, proxy };
      }),
    [expandedRefs, subscriptions, manualNodes],
  );

  const filterOptions = useMemo(() => {
    const refKeys = new Set(nodes.map((n) => n.key));
    const list: { id: string; name: string; keys: Set<string> }[] = [];
    for (const g of nodeGroups) {
      const keys = new Set(
        expandMembers(subscriptions, manualNodes, nodeGroups, [{ group: { Custom: g.id } }])
          .map(nodeKey)
          .filter((k) => refKeys.has(k)),
      );
      if (keys.size > 0) list.push({ id: `cg:${g.id}`, name: g.name, keys });
    }
    for (const s of subscriptions) {
      const keys = new Set(
        nodes.filter((n) => 'subscription_id' in n.ref && n.ref.subscription_id === s.id).map((n) => n.key),
      );
      if (keys.size > 0) list.push({ id: `sub:${s.id}`, name: s.name, keys });
    }
    const manualKeys = new Set(nodes.filter((n) => 'manual_id' in n.ref).map((n) => n.key));
    if (manualKeys.size > 0) list.push({ id: 'manual', name: '手动节点', keys: manualKeys });
    return list;
  }, [nodes, nodeGroups, subscriptions, manualNodes]);

  const activeFilter = filterOptions.find((f) => f.id === groupFilter);

  const shown = useMemo(() => {
    const q = deferredSearch.trim().toLowerCase();
    const filtered = nodes.filter(
      (n) =>
        (!activeFilter || activeFilter.keys.has(n.key)) &&
        (!q || `${n.name} ${n.source} ${n.protocol}`.toLowerCase().includes(q)),
    );
    if (!sortByDelay) return filtered;
    return [...filtered].sort((a, b) => {
      const da = a.proxy ? delays[a.proxy]?.ms ?? Infinity : Infinity;
      const db = b.proxy ? delays[b.proxy]?.ms ?? Infinity : Infinity;
      return da - db;
    });
  }, [nodes, activeFilter, deferredSearch, sortByDelay, delays]);

  const chosenKey = value ? nodeKey(value) : null;
  const curKey = currentValue ? nodeKey(currentValue) : chosenKey;
  const anyPending = shown.some((n) => n.proxy && pendingDelays.has(n.proxy));

  const handleCardKeyDown = (e: KeyboardEvent<HTMLDivElement>, idx: number, ref: NodeRef) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      onPick(ref);
      return;
    }
    if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(e.key)) return;
    const grid = gridRef.current;
    if (!grid) return;
    const cards = Array.from(grid.querySelectorAll<HTMLElement>('[role="option"]'));
    const cols = getComputedStyle(grid).gridTemplateColumns.split(/\s+/).filter((v) => v && v !== 'none').length || 1;
    let next = idx;
    if (e.key === 'ArrowRight') next = Math.min(cards.length - 1, idx + 1);
    else if (e.key === 'ArrowLeft') next = Math.max(0, idx - 1);
    else if (e.key === 'ArrowDown') next = Math.min(cards.length - 1, idx + cols);
    else if (e.key === 'ArrowUp') next = Math.max(0, idx - cols);
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = cards.length - 1;
    e.preventDefault();
    cards[next]?.focus();
  };

  return (
    <Modal
      visible={visible}
      title={title}
      onCancel={onCancel}
      width={920}
      className={`routa-fixed-modal routa-modal-h-lg routa-modal-body-flex ${nested ? 'routa-nested-modal' : ''}`}
      getPopupContainer={getWindowBodyContainer}
      footer={
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 16 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 12, minWidth: 0 }}>
            <Typography.Text type="secondary" size="small" className="tabular-nums">
              {shown.length} / {nodes.length} 个候选节点
            </Typography.Text>
            <Typography.Text type="tertiary" size="small">
              {hintText}
            </Typography.Text>
          </div>
          <Button className="routa-btn-neutral" onClick={onCancel}>
            关闭
          </Button>
        </div>
      }
    >
      <div style={{ display: 'flex', flexDirection: 'column', height: '100%', gap: 12 }}>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', flexShrink: 0 }}>
          <Input
            ref={searchRef}
            prefix={<IconSearch />}
            placeholder="搜索节点、来源或协议"
            value={search}
            onChange={setSearch}
            showClear
            style={{ flex: 1, minWidth: 220 }}
          />
          <Button
            icon={<IconSort />}
            type={sortByDelay ? 'primary' : 'tertiary'}
            theme={sortByDelay ? 'light' : 'borderless'}
            className={sortByDelay ? undefined : 'routa-btn-neutral'}
            aria-label={sortByDelay ? '恢复默认排序' : '按延迟排序'}
            onClick={() => setSortByDelay((s) => !s)}
          >
            {sortByDelay ? '恢复默认排序' : '延迟排序'}
          </Button>
          <Button
            icon={<IconRefresh />}
            className="routa-btn-neutral"
            loading={anyPending}
            disabled={!shown.length || core !== 'Running'}
            onClick={() => testDelays(shown.flatMap((n) => (n.proxy ? [n.proxy] : [])))}
          >
            {anyPending ? '测量中…' : '测延迟'}
          </Button>
        </div>

        <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap', flexShrink: 0 }}>
          <Typography.Text type="tertiary" size="small" style={{ marginRight: 4 }}>
            分组
          </Typography.Text>
          {[{ id: '', name: '全部分组' }, ...filterOptions].map((item) => {
            const active = (activeFilter?.id ?? '') === item.id;
            return (
              <Button
                key={item.id}
                size="small"
                theme={active ? 'solid' : 'light'}
                type={active ? 'primary' : 'tertiary'}
                style={{ borderRadius: 999 }}
                onClick={() => setGroupFilter(item.id)}
              >
                {item.name}
              </Button>
            );
          })}
        </div>

        <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', paddingRight: 4 }}>
          {shown.length === 0 ? (
            <div style={{ height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
              <Empty description={search || activeFilter ? '未找到匹配节点' : '暂无可选节点'} />
            </div>
          ) : (
            <div
              ref={gridRef}
              role="listbox"
              aria-label="候选节点列表"
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))',
                gap: 10,
              }}
            >
              {shown.map((n, idx) => {
                const isSelected = n.key === chosenKey;
                const isCurrent = n.key === curKey;
                const d = n.proxy ? delays[n.proxy] : undefined;
                const isPending = n.proxy ? pendingDelays.has(n.proxy) : false;
                return (
                  <div
                    key={n.key}
                    role="option"
                    aria-selected={isSelected}
                    tabIndex={0}
                    className={`routa-node-card selectable ${isSelected ? 'selected' : ''}`}
                    onClick={() => onPick(n.ref)}
                    onKeyDown={(e) => handleCardKeyDown(e, idx, n.ref)}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                      <Typography.Text
                        strong
                        ellipsis
                        style={{ fontSize: 13.5, color: isSelected ? '#0066D6' : '#0B1B33' }}
                      >
                        {n.name}
                      </Typography.Text>
                      <DelayBadge
                        result={d}
                        pending={isPending}
                        running={core === 'Running'}
                        testUrl={settings.delay_test_url}
                        target={n.proxy ?? n.name}
                        onClick={n.proxy ? () => testDelays([n.proxy!]) : undefined}
                      />
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                        <Tag size="small" color="white" style={{ background: '#f1f4f9', color: '#475569', border: 'none' }}>
                          {n.protocol}
                        </Tag>
                        <Typography.Text type="tertiary" size="small" ellipsis>
                          {n.source}
                        </Typography.Text>
                      </div>
                      {(isSelected || isCurrent) && (
                        <span
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 3,
                            fontSize: 11,
                            color: '#0071E6',
                            fontWeight: 600,
                            flexShrink: 0,
                          }}
                        >
                          <IconCheckCircleStroked size="small" />
                          {isCurrent ? '当前' : '已选'}
                        </span>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </Modal>
  );
}

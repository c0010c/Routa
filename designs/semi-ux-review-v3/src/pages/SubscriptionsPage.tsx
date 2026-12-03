import { useMemo, useState } from 'react';
import { Button, Empty, Input, Toast } from '@douyinfe/semi-ui';
import { IconPlus, IconRefresh, IconSearch } from '@douyinfe/semi-icons';
import { useRouta } from '../store/RoutaStore';
import type { Subscription } from '../types/routa';
import { subscriptionHost } from '../lib/format';
import { PageFrame } from '../components/Primitives';
import {
  DeleteSubscriptionModal,
  deriveSubscriptionVM,
  SubscriptionFormModal,
} from './subscriptions/shared';
import { SchemeGlowCards } from './subscriptions/SchemeGlowCards';
import './subscriptions/subscriptions.css';

export function SubscriptionsPage() {
  const { subscriptions, listeners, refreshSubscription, setRoute } = useRouta();
  const [search, setSearch] = useState('');
  const [busyIds, setBusyIds] = useState<Set<string>>(() => new Set());
  const [batchUpdating, setBatchUpdating] = useState(false);
  const [editing, setEditing] = useState<{ sub: Subscription; advanced?: boolean } | null>(null);
  const [deleting, setDeleting] = useState<Subscription | null>(null);

  const shown = useMemo(() => {
    const q = search.trim().toLowerCase();
    return subscriptions.filter((s) =>
      `${s.name} ${subscriptionHost(s.url)}`.toLowerCase().includes(q),
    );
  }, [subscriptions, search]);

  const vms = useMemo(
    () => shown.map((s) => deriveSubscriptionVM(s, busyIds, listeners)),
    [shown, busyIds, listeners],
  );

  const totalNodes = subscriptions.reduce((sum, s) => sum + s.nodes.length, 0);
  const failedCount = subscriptions.filter(
    (s) => s.last_result && 'Failed' in s.last_result,
  ).length;

  const handleUpdate = async (s: Subscription) => {
    setBusyIds((prev) => new Set([...prev, s.id]));
    await refreshSubscription(s.id);
    setBusyIds((prev) => {
      const next = new Set(prev);
      next.delete(s.id);
      return next;
    });
    Toast.success(`${s.name} 更新成功 · ${s.nodes.length} 个节点`);
  };

  const handleUpdateAll = async () => {
    setBatchUpdating(true);
    for (const s of subscriptions) {
      await handleUpdate(s);
    }
    setBatchUpdating(false);
  };

  const subtitle =
    failedCount > 0
      ? `${subscriptions.length} 个订阅 · ${totalNodes} 个节点 · ${failedCount} 个拉取失败`
      : `${subscriptions.length} 个订阅 · ${totalNodes} 个节点`;

  return (
    <PageFrame
      title="订阅"
      subtitle={subtitle}
      extra={
        <>
          <Button
            className="routa-btn-neutral"
            icon={<IconRefresh />}
            loading={batchUpdating}
            disabled={!subscriptions.length}
            onClick={() => void handleUpdateAll()}
          >
            {batchUpdating ? '更新中…' : '全部更新'}
          </Button>
          <Button
            theme="solid"
            type="primary"
            icon={<IconPlus />}
            onClick={() =>
              setEditing({
                sub: {
                  id: `sub-${Date.now()}`,
                  name: '',
                  url: '',
                  update_interval_mins: 1440,
                  fallback_exit: null,
                  last_updated: null,
                  last_result: null,
                  nodes: [],
                },
              })
            }
          >
            添加订阅
          </Button>
        </>
      }
      toolbar={
        <Input
          prefix={<IconSearch />}
          placeholder="搜索名称或来源"
          value={search}
          onChange={setSearch}
          showClear
          style={{ maxWidth: 360 }}
        />
      }
    >
      {vms.length === 0 ? (
        <div
          style={{
            flex: 1,
            height: '100%',
            minHeight: 280,
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 10,
          }}
        >
          <Empty description={subscriptions.length ? '没有匹配的订阅' : '粘贴订阅地址即可开始添加'} />
          {subscriptions.length > 0 && search.trim() && (
            <Button size="small" className="routa-btn-neutral" onClick={() => setSearch('')}>
              清空筛选条件
            </Button>
          )}
        </div>
      ) : (
        <SchemeGlowCards
          items={vms}
          onUpdate={(s) => void handleUpdate(s)}
          onViewNodes={(subId) => setRoute('nodes', subId)}
          onEdit={(sub) => setEditing({ sub })}
          onEditAdvanced={(sub) => setEditing({ sub, advanced: true })}
          onDelete={(sub) => setDeleting(sub)}
        />
      )}

      {editing && (
        <SubscriptionFormModal
          subscription={editing.sub}
          showAdvanced={editing.advanced}
          onClose={() => setEditing(null)}
        />
      )}

      {deleting && <DeleteSubscriptionModal sub={deleting} onClose={() => setDeleting(null)} />}
    </PageFrame>
  );
}

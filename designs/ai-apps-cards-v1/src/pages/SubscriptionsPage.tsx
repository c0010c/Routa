import { useMemo, useState } from 'react';
import {
  Button,
  Card,
  Collapse,
  Empty,
  Input,
  Modal,
  Progress,
  Select,
  Spin,
  Tag,
  Toast,
  Tooltip,
  Typography,
} from '@douyinfe/semi-ui';
import {
  IconGlobe,
  IconInfoCircle,
  IconPlus,
  IconRefresh,
  IconSearch,
} from '@douyinfe/semi-icons';
import { useRouta } from '../store/RoutaStore';
import type { NodeRef, Subscription } from '../types/routa';
import { formatBytes, formatSubTime, subscriptionHost } from '../lib/format';
import { nodeKey, subscriptionUsages } from '../lib/refs';
import { ActionMenu, getWindowBodyContainer, InlineAlert, PageFrame } from '../components/Primitives';

interface PreviewState {
  subscription: Subscription;
  added: string[];
  removed: string[];
  affected: string[];
}

/** Single unified fixed-height Modal across Edit -> Preview steps (no width/height jump, P2-4). */
function SubscriptionFormModal({
  subscription,
  showAdvanced = false,
  onClose,
}: {
  subscription: Subscription;
  showAdvanced?: boolean;
  onClose: () => void;
}) {
  const { subscriptions, listeners, saveSubscription } = useRouta();
  const isEdit = subscriptions.some((s) => s.id === subscription.id);
  const [name, setName] = useState(subscription.name);
  const [url, setUrl] = useState(subscription.url);
  const [intervalMins, setIntervalMins] = useState<number | null>(subscription.update_interval_mins);
  const [fallbackListener, setFallbackListener] = useState<string | null>(subscription.fallback_listener ?? null);
  const [preview, setPreview] = useState<PreviewState | null>(null);
  const [replacement, setReplacement] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  let validUrl = false;
  try {
    validUrl = ['https:', 'http:'].includes(new URL(url.trim()).protocol);
  } catch {
    validUrl = false;
  }

  const handleSubmit = () => {
    setError('');
    if (!validUrl) {
      setError('请输入有效的 HTTP 或 HTTPS 订阅地址');
      return;
    }
    const hostname = subscriptionHost(url.trim());
    const finalName = name.trim() || hostname || '新订阅';
    const nextSub: Subscription = {
      ...subscription,
      name: finalName,
      url: url.trim(),
      update_interval_mins: intervalMins,
      fallback_listener: fallbackListener,
      fallback_exit: listeners.find((l) => l.id === fallbackListener)?.exit ?? null,
      last_updated: Math.floor(Date.now() / 1000),
      last_result: { Ok: { node_count: subscription.nodes.length || 4 } },
      nodes:
        subscription.nodes.length > 0
          ? subscription.nodes
          : [
              { name: '新加坡 01 · 新线路', proxy_type: 'VLESS', server: hostname, port: 443 },
              { name: '日本 01 · Tokyo', proxy_type: 'Trojan', server: hostname, port: 443 },
              { name: '美国 01 · West', proxy_type: 'VLESS', server: hostname, port: 443 },
              { name: '香港 01 · BGP', proxy_type: 'Shadowsocks', server: hostname, port: 8443 },
            ],
      usage:
        subscription.usage ?? {
          upload: 2.1 * 1024 ** 3,
          download: 18.4 * 1024 ** 3,
          total: 150 * 1024 ** 3,
          expire: Math.floor(Date.now() / 1000) + 30 * 86400,
        },
    };

    if (!isEdit || nextSub.url !== subscription.url) {
      setBusy(true);
      setTimeout(() => {
        setBusy(false);
        setPreview({
          subscription: nextSub,
          added: nextSub.nodes.map((n) => n.name),
          removed: [],
          affected: [],
        });
      }, 380);
    } else {
      saveSubscription(nextSub);
      Toast.success('订阅设置已保存');
      onClose();
    }
  };

  const confirmPreview = () => {
    if (!preview) return;
    saveSubscription(preview.subscription);
    Toast.success(`订阅已应用 · ${preview.subscription.nodes.length} 个节点`);
    onClose();
  };

  return (
    <Modal
      visible
      title={preview ? '预览并确认订阅' : isEdit ? '编辑订阅' : '添加订阅'}
      onCancel={onClose}
      width={560}
      className="routa-fixed-modal routa-modal-h-sm"
      getPopupContainer={getWindowBodyContainer}
      footer={
        preview ? (
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <Button className="routa-btn-neutral" onClick={() => setPreview(null)}>
              返回修改
            </Button>
            <div style={{ display: 'flex', gap: 8 }}>
              <Button className="routa-btn-neutral" onClick={onClose}>
                保留原配置
              </Button>
              <Button
                theme="solid"
                type="primary"
                disabled={preview.affected.length > 0 && !replacement}
                onClick={confirmPreview}
              >
                确认并应用
              </Button>
            </div>
          </div>
        ) : (
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
            <Button className="routa-btn-neutral" onClick={onClose}>
              取消
            </Button>
            <Button theme="solid" type="primary" loading={busy} disabled={!validUrl} onClick={handleSubmit}>
              {!isEdit || url.trim() !== subscription.url ? '预览节点' : '保存'}
            </Button>
          </div>
        )
      }
    >
      {preview ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div style={{ padding: 14, borderRadius: 10, background: '#f8fafc', border: '1px solid #e5e8ef' }}>
            <Typography.Text strong style={{ fontSize: 15 }}>
              {preview.subscription.name}
            </Typography.Text>
            <Typography.Text type="tertiary" size="small" style={{ display: 'block', marginTop: 2 }}>
              {subscriptionHost(preview.subscription.url)}
            </Typography.Text>
            <div className="tabular-nums" style={{ marginTop: 8, fontSize: 20, fontWeight: 600 }}>
              {preview.subscription.nodes.length}{' '}
              <Typography.Text type="secondary" size="small" style={{ fontWeight: 400 }}>
                个节点 · 新增 {preview.added.length} 个 · 移除 {preview.removed.length} 个
              </Typography.Text>
            </div>
          </div>

          {preview.affected.length > 0 && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <InlineAlert
                type="warning"
                description={`被移除节点仍由 ${preview.affected.join('、')} 使用，请选择替代节点后应用。`}
              />
              <Select
                placeholder="选择替代节点"
                value={replacement || undefined}
                onChange={(v) => setReplacement(String(v))}
                style={{ width: '100%' }}
                optionList={preview.subscription.nodes.map((n) => ({ value: n.name, label: n.name }))}
              />
            </div>
          )}

          <div style={{ border: '1px solid #e5e8ef', borderRadius: 8, overflow: 'hidden' }}>
            {preview.subscription.nodes.slice(0, 6).map((n, i) => (
              <div
                key={n.name}
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  padding: '8px 12px',
                  borderTop: i > 0 ? '1px solid #f1f4f9' : 'none',
                  fontSize: 13,
                }}
              >
                <span>{n.name}</span>
                <Typography.Text type="tertiary" size="small">
                  {n.proxy_type}
                </Typography.Text>
              </div>
            ))}
          </div>
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          {error && <InlineAlert type="danger" description={error} />}

          <div>
            <Typography.Text strong size="small" style={{ display: 'block', marginBottom: 6 }}>
              名称（可选）
            </Typography.Text>
            <Input placeholder="留空将自动使用订阅域名" value={name} onChange={setName} />
          </div>

          <div>
            <Typography.Text strong size="small" style={{ display: 'block', marginBottom: 6 }}>
              订阅 URL
            </Typography.Text>
            {/* Native Semi password mode removes duplicate custom reveal button (P1-2) */}
            <Input
              placeholder="https://…"
              mode={isEdit ? 'password' : undefined}
              value={url}
              onChange={setUrl}
            />
            {url.length > 0 && !validUrl && (
              <Typography.Text type="danger" size="small" style={{ marginTop: 4, display: 'block' }}>
                请输入有效的 HTTP 或 HTTPS 订阅地址
              </Typography.Text>
            )}
          </div>

          <Collapse defaultActiveKey={showAdvanced ? ['adv'] : []}>
            <Collapse.Panel header="高级选项" itemKey="adv">
              <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                <div>
                  <Typography.Text size="small" style={{ display: 'block', marginBottom: 4 }}>
                    自动更新间隔
                  </Typography.Text>
                  <Select
                    style={{ width: '100%' }}
                    value={intervalMins ?? 'manual'}
                    onChange={(v) => setIntervalMins(v === 'manual' ? null : Number(v))}
                    optionList={[
                      { value: 'manual', label: '仅手动更新' },
                      { value: 360, label: '每 6 小时' },
                      { value: 720, label: '每 12 小时' },
                      { value: 1440, label: '每天（24 小时）' },
                      { value: 4320, label: '每 3 天' },
                    ]}
                  />
                </div>
                <div>
                  <Typography.Text size="small" style={{ display: 'block', marginBottom: 4 }}>
                    备用代理（直连拉取失败时通过此代理重试）
                  </Typography.Text>
                  <Select
                    style={{ width: '100%' }}
                    value={fallbackListener ?? ''}
                    onChange={(v) => setFallbackListener(v ? String(v) : null)}
                    optionList={[
                      { value: '', label: '不使用' },
                      ...listeners
                        .filter((l) => l.exit)
                        .map((l) => ({ value: l.id, label: `${l.name} (:${l.port})` })),
                    ]}
                  />
                </div>
              </div>
            </Collapse.Panel>
          </Collapse>
        </div>
      )}
    </Modal>
  );
}

function DeleteSubscriptionModal({
  sub,
  onClose,
}: {
  sub: Subscription;
  onClose: () => void;
}) {
  const {
    subscriptions,
    manualNodes,
    listeners,
    exits,
    processRules,
    aiApps,
    nodeGroups,
    settings,
    deleteSubscription,
    restoreLastDeletedSub,
  } = useRouta();
  const [replacementKey, setReplacementKey] = useState('');

  const usages = subscriptionUsages(
    sub.id,
    listeners,
    exits,
    processRules,
    aiApps,
    nodeGroups,
    settings.node_monitor.members,
  );

  const options = [
    ...subscriptions
      .filter((s) => s.id !== sub.id)
      .flatMap((s) =>
        s.nodes.map((n) => ({
          ref: { subscription_id: s.id, name: n.name } as NodeRef,
          label: `${s.name} / ${n.name}`,
        })),
      ),
    ...manualNodes.map((n) => ({
      ref: { manual_id: n.id } as NodeRef,
      label: `手动 / ${n.name}`,
    })),
  ];

  const handleConfirm = () => {
    const rep = options.find((o) => nodeKey(o.ref) === replacementKey)?.ref ?? null;
    deleteSubscription(sub.id, rep);
    onClose();
    Toast.success({
      content: (
        <span>
          已删除「{sub.name}」{' '}
          <Button
            size="small"
            theme="borderless"
            style={{ padding: '0 4px' }}
            onClick={restoreLastDeletedSub}
          >
            撤销
          </Button>
        </span>
      ),
      duration: 5,
    });
  };

  return (
    <Modal
      visible
      title={`删除「${sub.name}」？`}
      onCancel={onClose}
      width={480}
      className="routa-fixed-modal"
      getPopupContainer={getWindowBodyContainer}
      footer={
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
          <Button className="routa-btn-neutral" onClick={onClose}>
            取消
          </Button>
          <Button
            theme="solid"
            type="danger"
            disabled={usages.length > 0 && !replacementKey}
            onClick={handleConfirm}
          >
            {usages.length > 0 ? '替换引用并删除' : '删除订阅'}
          </Button>
        </div>
      }
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <Typography.Text>
          将移除订阅及其 {sub.nodes.length} 个节点，不会取消服务商处的套餐。
        </Typography.Text>
        {usages.length > 0 && (
          <>
            <InlineAlert
              type="warning"
              description={`以下位置仍在使用此订阅：${usages.join('、')}。请指定替代节点。`}
            />
            <Select
              placeholder="选择替代节点"
              value={replacementKey || undefined}
              onChange={(v) => setReplacementKey(String(v))}
              style={{ width: '100%' }}
              optionList={options.map((o) => ({ value: nodeKey(o.ref), label: o.label }))}
            />
          </>
        )}
      </div>
    </Modal>
  );
}

export function SubscriptionsPage() {
  const { subscriptions, refreshSubscription, setRoute } = useRouta();
  const [search, setSearch] = useState('');
  const [busyIds, setBusyIds] = useState<Set<string>>(() => new Set());
  const [batchUpdating, setBatchUpdating] = useState(false);
  const [editing, setEditing] = useState<{ sub: Subscription; advanced?: boolean } | null>(null);
  const [deleting, setDeleting] = useState<Subscription | null>(null);

  const shown = useMemo(() => {
    const q = search.trim().toLowerCase();
    return subscriptions.filter((s) => `${s.name} ${subscriptionHost(s.url)}`.toLowerCase().includes(q));
  }, [subscriptions, search]);

  const totalNodes = subscriptions.reduce((sum, s) => sum + s.nodes.length, 0);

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

  return (
    <PageFrame
      title="订阅"
      subtitle={`${subscriptions.length} 个订阅 · ${totalNodes} 个节点`}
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
        /* Left-aligned search bar consistent with Listeners / Nodes / ProcessRouting (P1-6) */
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
      {shown.length === 0 ? (
        <div style={{ height: '100%', minHeight: 280, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
          <Empty description={subscriptions.length ? '没有匹配的订阅' : '粘贴订阅地址即可开始添加'} />
        </div>
      ) : (
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fill, minmax(334px, 1fr))',
            gap: 14,
          }}
        >
          {shown.map((s) => {
            const busy = busyIds.has(s.id);
            const failed = s.last_result && 'Failed' in s.last_result ? s.last_result.Failed.reason : null;
            const usage = s.usage;
            const used = usage?.upload != null && usage.download != null ? usage.upload + usage.download : null;
            const total = usage?.total ?? null;
            const pct = used != null && total ? Math.min(100, Math.round((used / total) * 100)) : 0;
            const remaining = used != null && total ? Math.max(0, total - used) : null;
            const days = usage?.expire ? Math.max(0, Math.ceil((usage.expire * 1000 - Date.now()) / 86400000)) : null;
            const nextAt = s.last_updated && s.update_interval_mins ? s.last_updated + s.update_interval_mins * 60 : null;
            const quotaTagColor = pct >= 100 ? 'red' : pct >= 90 || (days != null && days <= 3) ? 'amber' : 'blue';

            return (
              <Card
                key={s.id}
                bodyStyle={{ padding: 0, height: 322, display: 'flex', flexDirection: 'column' }}
                style={{ borderRadius: 10, border: '1px solid #e5e8ef', overflow: 'hidden' }}
              >
                <div style={{ padding: 18, flex: 1, display: 'flex', flexDirection: 'column', gap: 11, minHeight: 0 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                    <div
                      style={{
                        width: 34,
                        height: 34,
                        borderRadius: 8,
                        background: '#eef5ff',
                        color: '#0071E6',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        flexShrink: 0,
                      }}
                    >
                      <IconGlobe />
                    </div>
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <Typography.Text strong ellipsis={{ showTooltip: true }} style={{ fontSize: 15.5, display: 'block' }}>
                        {s.name}
                      </Typography.Text>
                      <Typography.Text type="tertiary" size="small" ellipsis style={{ display: 'block' }}>
                        {subscriptionHost(s.url)}
                      </Typography.Text>
                    </div>
                  </div>

                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                    <span
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 6,
                        fontSize: 12.5,
                        color: busy ? '#0071E6' : failed ? '#C42B1C' : '#0F7B0F',
                        fontWeight: 500,
                      }}
                    >
                      {busy ? (
                        <Spin size="small" />
                      ) : (
                        <span
                          style={{
                            width: 7,
                            height: 7,
                            borderRadius: '50%',
                            background: failed ? '#C42B1C' : '#0F7B0F',
                          }}
                        />
                      )}
                      {busy ? '正在更新…' : failed ? '更新失败' : '更新成功'}
                    </span>
                    <Typography.Text type="tertiary" size="small" className="tabular-nums">
                      {s.nodes.length} 个节点
                    </Typography.Text>
                  </div>

                  {/* Direct inline failure reason when failed (P1-6) */}
                  {failed && (
                    <Typography.Text
                      type="danger"
                      size="small"
                      ellipsis={{ showTooltip: true }}
                      style={{ background: '#fff5f5', padding: '4px 8px', borderRadius: 6, fontSize: 12 }}
                    >
                      {failed}
                    </Typography.Text>
                  )}

                  {/* Consumption-oriented Quota block (Decision #2): Used progress bar + Left Used text + Right prominent Remaining Tag */}
                  <div style={{ minHeight: 62, display: 'flex', flexDirection: 'column', justifyContent: 'center' }}>
                    {used != null && total && remaining !== null ? (
                      <>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                          <span className="tabular-nums" style={{ fontSize: 13.5, fontWeight: 600, color: '#0B1B33' }}>
                            已用 {formatBytes(used)} / {formatBytes(total)}
                          </span>
                          <Tag size="small" color={quotaTagColor} className="tabular-nums">
                            剩余 {formatBytes(remaining)}
                            {days != null ? ` · ${days === 0 ? '今日到期' : `${days} 天`}` : ''}
                          </Tag>
                        </div>
                        <Progress
                          percent={pct}
                          showInfo={false}
                          stroke={pct >= 100 ? '#C42B1C' : pct >= 90 ? '#D97706' : '#0071E6'}
                          style={{ margin: '7px 0 5px', height: 5 }}
                        />
                        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11.5, color: '#647082' }}>
                          <span className="tabular-nums">已消耗 {pct}%</span>
                          <span>
                            {usage?.expire
                              ? `${new Date(usage.expire * 1000).toLocaleDateString('zh-CN')} 到期`
                              : '到期时间未提供'}
                          </span>
                        </div>
                      </>
                    ) : (
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                        <Typography.Text type="tertiary" size="small">
                          流量与到期信息未提供
                        </Typography.Text>
                        <Tooltip content="套餐信息由订阅服务提供，不使用 Routa 本地流量估算套餐余量。">
                          <IconInfoCircle size="small" style={{ color: '#8c96a6', cursor: 'help' }} />
                        </Tooltip>
                      </div>
                    )}
                  </div>

                  <div
                    style={{
                      marginTop: 'auto',
                      display: 'grid',
                      gridTemplateColumns: '1fr auto',
                      rowGap: 3,
                      fontSize: 12,
                      color: '#647082',
                    }}
                  >
                    <span>最近成功</span>
                    <span className="tabular-nums">{formatSubTime(s.last_updated)}</span>
                    <span>下次更新</span>
                    <span className="tabular-nums">{!s.update_interval_mins ? '手动更新' : formatSubTime(nextAt)}</span>
                  </div>
                </div>

                <div
                  style={{
                    height: 46,
                    borderTop: '1px solid #eef1f6',
                    padding: '0 16px',
                    display: 'flex',
                    alignItems: 'center',
                    gap: 8,
                    flexShrink: 0,
                  }}
                >
                  <Button size="small" className="routa-btn-neutral" loading={busy} onClick={() => void handleUpdate(s)}>
                    {failed ? '重试更新' : '更新'}
                  </Button>
                  <Button size="small" theme="borderless" type="tertiary" onClick={() => setRoute('nodes', s.id)}>
                    查看节点
                  </Button>
                  <div style={{ marginLeft: 'auto' }}>
                    <ActionMenu
                      label={s.name}
                      items={[
                        { label: '编辑订阅', onClick: () => setEditing({ sub: s }) },
                        ...(failed
                          ? [{ label: '设置备用代理', onClick: () => setEditing({ sub: s, advanced: true }) }]
                          : []),
                        { label: '删除订阅', danger: true, dividerBefore: true, onClick: () => setDeleting(s) },
                      ]}
                    />
                  </div>
                </div>
              </Card>
            );
          })}
        </div>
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

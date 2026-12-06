import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Button,
  Collapse,
  Input,
  Modal,
  Popover,
  Select,
  Toast,
  Typography,
} from '@douyinfe/semi-ui';
import { IconInfoCircle } from '@douyinfe/semi-icons';
import { useRouta } from '../../store/RoutaStore';
import type { Listener, NodeRef, Subscription } from '../../types/routa';
import { formatBytes, formatSubTime, subscriptionHost } from '../../lib/format';
import { nodeKey, subscriptionUsages } from '../../lib/refs';
import { getWindowBodyContainer, InlineAlert, scrollExpandedIntoView } from '../../components/Primitives';

export interface SubscriptionVM {
  sub: Subscription;
  busy: boolean;
  host: string;
  failedReason: string | null;
  skippedTailscale: number;
  hasQuota: boolean;
  uploadBytes: number | null;
  downloadBytes: number | null;
  used: number | null;
  total: number | null;
  remaining: number | null;
  pct: number;
  days: number | null;
  daysLabel: string | null;
  expireDateText: string | null;
  quotaTone: 'blue' | 'amber' | 'red';
  cardTone: 'ok' | 'warn' | 'error';
  relativeUpdated: string;
  exactUpdated: string;
  intervalLabel: string;
  nextAtText: string;
  fallbackLabel: string | null;
  protocols: string[];
}

export interface SchemeViewProps {
  items: SubscriptionVM[];
  onUpdate: (sub: Subscription) => void;
  onViewNodes: (subId: string) => void;
  onEdit: (sub: Subscription) => void;
  onEditAdvanced: (sub: Subscription) => void;
  onDelete: (sub: Subscription) => void;
}

export function formatRelativeTime(unix: number | null | undefined): string {
  if (unix == null) return '尚无记录';
  const diffSec = Math.max(0, Math.floor(Date.now() / 1000) - unix);
  if (diffSec < 60) return '刚刚';
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins} 分钟前`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours} 小时前`;
  const days = Math.floor(hours / 24);
  return `${days} 天前`;
}

export function formatIntervalLabel(mins: number | null): string {
  if (!mins) return '手动更新';
  if (mins % 1440 === 0) {
    const days = mins / 1440;
    return days === 1 ? '每天自动更新' : `每 ${days} 天更新`;
  }
  if (mins % 60 === 0) {
    return `每 ${mins / 60} 小时更新`;
  }
  return `每 ${mins} 分钟更新`;
}

export function toneColor(tone: 'blue' | 'amber' | 'red'): string {
  if (tone === 'red') return '#C42B1C';
  if (tone === 'amber') return '#D97706';
  return '#0071E6';
}

export function deriveSubscriptionVM(
  sub: Subscription,
  busyIds: Set<string>,
  listeners: Listener[],
): SubscriptionVM {
  const busy = busyIds.has(sub.id);
  const host = subscriptionHost(sub.url);
  const failedReason =
    sub.last_result && 'Failed' in sub.last_result ? sub.last_result.Failed.reason : null;
  const skippedTailscale =
    sub.last_result && 'Ok' in sub.last_result
      ? (sub.last_result.Ok.skipped_tailscale ?? 0)
      : 0;

  const usage = sub.usage;
  const uploadBytes = usage?.upload ?? null;
  const downloadBytes = usage?.download ?? null;
  const used = uploadBytes != null && downloadBytes != null ? uploadBytes + downloadBytes : null;
  const total = usage?.total ?? null;
  const hasQuota = used != null && total != null && total > 0;
  const pct = used != null && total != null && total > 0 ? Math.min(100, Math.round((used / total) * 100)) : 0;
  const remaining = used != null && total != null && total > 0 ? Math.max(0, total - used) : null;

  const days = usage?.expire
    ? Math.max(0, Math.ceil((usage.expire * 1000 - Date.now()) / 86400000))
    : null;
  const daysLabel = days != null ? (days === 0 ? '今日到期' : `${days} 天`) : null;
  const expireDateText = usage?.expire
    ? new Date(usage.expire * 1000).toLocaleDateString('zh-CN')
    : null;

  const quotaTone: 'blue' | 'amber' | 'red' =
    pct >= 100 ? 'red' : pct >= 85 || (days != null && days <= 5) ? 'amber' : 'blue';

  const cardTone: 'ok' | 'warn' | 'error' = failedReason
    ? 'error'
    : hasQuota && (quotaTone === 'amber' || quotaTone === 'red')
      ? 'warn'
      : 'ok';

  const nextAt =
    sub.last_updated && sub.update_interval_mins
      ? sub.last_updated + sub.update_interval_mins * 60
      : null;

  const fallbackMatch = sub.fallback_listener
    ? listeners.find((l) => l.id === sub.fallback_listener)
    : undefined;
  const fallbackLabel = fallbackMatch
    ? `${fallbackMatch.name} (:${fallbackMatch.port})`
    : null;

  const protocols = Array.from(new Set(sub.nodes.map((n) => n.proxy_type))).slice(0, 3);

  return {
    sub,
    busy,
    host,
    failedReason,
    skippedTailscale,
    hasQuota,
    uploadBytes,
    downloadBytes,
    used,
    total,
    remaining,
    pct,
    days,
    daysLabel,
    expireDateText,
    quotaTone,
    cardTone,
    relativeUpdated: formatRelativeTime(sub.last_updated),
    exactUpdated: formatSubTime(sub.last_updated),
    intervalLabel: formatIntervalLabel(sub.update_interval_mins),
    nextAtText: !sub.update_interval_mins ? '仅手动更新' : formatSubTime(nextAt),
    fallbackLabel,
    protocols,
  };
}

export function QuotaBar({
  pct,
  tone,
  slim = false,
}: {
  pct: number;
  tone: 'blue' | 'amber' | 'red';
  slim?: boolean;
}) {
  return (
    <div
      className={`sub-progress-track ${slim ? 'slim' : ''}`}
      role="progressbar"
      aria-valuenow={pct}
      aria-valuemin={0}
      aria-valuemax={100}
    >
      <div
        className="sub-progress-fill"
        style={{
          width: `${Math.max(2, pct)}%`,
          background: toneColor(tone),
        }}
      />
    </div>
  );
}

/** On-demand metadata popover keeping main cards clean (AGENTS.md 减少常驻说明). */
export function SubscriptionInfoPopover({
  vm,
  position = 'bottomRight',
}: {
  vm: SubscriptionVM;
  position?: 'bottomLeft' | 'bottomRight' | 'bottom';
}) {
  return (
    <Popover
      trigger="click"
      clickToHide
      position={position}
      content={
        <div className="sub-popover-body" onClick={(e) => e.stopPropagation()}>
          <div className="sub-popover-head">
            <span className="sub-popover-title">{vm.sub.name}</span>
            <span className="sub-popover-host">{vm.host}</span>
          </div>

          <div className="sub-popover-kv tabular-nums">
            <span className="sub-popover-k">最近同步</span>
            <span className="sub-popover-v">
              {vm.exactUpdated}
              {vm.sub.last_updated ? `（${vm.relativeUpdated}）` : ''}
            </span>

            <span className="sub-popover-k">更新计划</span>
            <span className="sub-popover-v">{vm.intervalLabel}</span>

            {vm.sub.update_interval_mins && (
              <>
                <span className="sub-popover-k">下次更新</span>
                <span className="sub-popover-v">{vm.nextAtText}</span>
              </>
            )}

            <span className="sub-popover-k">备用代理</span>
            <span className="sub-popover-v">{vm.fallbackLabel ?? '未设置（直连）'}</span>

            {vm.hasQuota && (
              <>
                <span className="sub-popover-k">上行 / 下行</span>
                <span className="sub-popover-v">
                  {formatBytes(vm.uploadBytes ?? 0)} / {formatBytes(vm.downloadBytes ?? 0)}
                </span>

                <span className="sub-popover-k">到期日期</span>
                <span className="sub-popover-v">
                  {vm.expireDateText ?? '未提供'}
                  {vm.daysLabel ? `（${vm.daysLabel}）` : ''}
                </span>
              </>
            )}

            {vm.skippedTailscale > 0 && (
              <>
                <span className="sub-popover-k">节点过滤</span>
                <span className="sub-popover-v">已跳过 {vm.skippedTailscale} 个 Tailscale</span>
              </>
            )}
          </div>

          {!vm.hasQuota && (
            <div className="sub-popover-note">
              套餐余量与到期时间由订阅服务提供，Routa 不使用本地流量进行估算。
            </div>
          )}
        </div>
      }
    >
      <button
        type="button"
        className="sub-info-btn"
        aria-label={`查看 ${vm.sub.name} 详细信息`}
        title="查看详细参数与同步信息"
        onClick={(e) => e.stopPropagation()}
      >
        <IconInfoCircle size="small" />
      </button>
    </Popover>
  );
}

interface PreviewState {
  subscription: Subscription;
  added: string[];
  removed: string[];
  affected: string[];
}

/** Single unified fixed-height Modal across Edit -> Preview steps (no width/height jump). */
export function SubscriptionFormModal({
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
  const [intervalMins, setIntervalMins] = useState<number | null>(
    subscription.update_interval_mins,
  );
  const [fallbackListener, setFallbackListener] = useState<string | null>(
    subscription.fallback_listener ?? null,
  );
  const [preview, setPreview] = useState<PreviewState | null>(null);
  const [replacement, setReplacement] = useState('');
  const [busy, setBusy] = useState(false);
  const [urlErr, setUrlErr] = useState('');
  const urlRef = useRef<HTMLInputElement>(null);
  const advCollapseRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (showAdvanced) {
      scrollExpandedIntoView(advCollapseRef.current, 120);
    }
  }, [showAdvanced]);

  let validUrl = false;
  try {
    validUrl = ['https:', 'http:'].includes(new URL(url.trim()).protocol);
  } catch {
    validUrl = false;
  }

  const handleSubmit = () => {
    if (!validUrl) {
      setUrlErr(url.trim() ? '请输入有效的 HTTP 或 HTTPS 订阅地址' : '请粘贴订阅 URL 地址');
      urlRef.current?.focus();
      return;
    }
    setUrlErr('');
    const cleanUrl = url.trim();
    const urlChanged = !isEdit || cleanUrl !== subscription.url;
    const hostname = subscriptionHost(cleanUrl);
    const finalName = name.trim() || hostname || '新订阅';

    const generatedNodes =
      subscription.nodes.length > 0
        ? subscription.nodes
        : [
            { name: '新加坡 01 · 新线路', proxy_type: 'VLESS', server: hostname, port: 443 },
            { name: '日本 01 · Tokyo', proxy_type: 'Trojan', server: hostname, port: 443 },
            { name: '美国 01 · West', proxy_type: 'VLESS', server: hostname, port: 443 },
            { name: '香港 01 · BGP', proxy_type: 'Shadowsocks', server: hostname, port: 8443 },
          ];

    const nextSub: Subscription = {
      ...subscription,
      name: finalName,
      url: cleanUrl,
      update_interval_mins: intervalMins,
      fallback_listener: fallbackListener,
      fallback_exit: listeners.find((l) => l.id === fallbackListener)?.exit ?? null,
      last_updated: urlChanged ? Math.floor(Date.now() / 1000) : subscription.last_updated,
      last_result: urlChanged
        ? { Ok: { node_count: generatedNodes.length } }
        : subscription.last_result,
      nodes: generatedNodes,
      usage:
        subscription.usage !== undefined
          ? subscription.usage
          : {
              upload: 2.1 * 1024 ** 3,
              download: 18.4 * 1024 ** 3,
              total: 150 * 1024 ** 3,
              expire: Math.floor(Date.now() / 1000) + 30 * 86400,
            },
    };

    if (urlChanged) {
      setBusy(true);
      setTimeout(() => {
        setBusy(false);
        setPreview({
          subscription: nextSub,
          added: nextSub.nodes.map((n) => n.name),
          removed: [],
          affected: [],
        });
      }, 360);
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

  const advFallbackName = fallbackListener
    ? listeners.find((l) => l.id === fallbackListener)?.name ?? '已配置备用代理'
    : '直连拉取';
  const advSummary = `${formatIntervalLabel(intervalMins)} · ${fallbackListener ? `备用：${advFallbackName}` : advFallbackName}`;

  return (
    <Modal
      visible
      title={
        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
          <span>{preview ? '预览并确认订阅' : isEdit ? '编辑订阅' : '添加订阅'}</span>
        </div>
      }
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
            <Button
              theme="solid"
              type="primary"
              loading={busy}
              onClick={handleSubmit}
            >
              {!isEdit || url.trim() !== subscription.url ? '预览节点' : '保存'}
            </Button>
          </div>
        )
      }
    >
      {preview ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div
            style={{
              padding: 14,
              borderRadius: 10,
              background: '#f8fafc',
              border: '1px solid #e5e8ef',
            }}
          >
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
                optionList={preview.subscription.nodes.map((n) => ({
                  value: n.name,
                  label: n.name,
                }))}
              />
            </div>
          )}

          <div
            style={{
              border: '1px solid #e5e8ef',
              borderRadius: 8,
              overflowY: 'auto',
              maxHeight: 168,
            }}
          >
            {preview.subscription.nodes.map((n, i) => (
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
        <div style={{ display: 'flex', flexDirection: 'column', gap: 15 }}>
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
            <Input
              ref={urlRef}
              placeholder="https://…"
              mode={isEdit ? 'password' : undefined}
              value={url}
              validateStatus={urlErr || (url.length > 0 && !validUrl) ? 'error' : 'default'}
              onChange={(v) => {
                setUrl(v);
                if (urlErr) setUrlErr('');
              }}
            />
            {(urlErr || (url.length > 0 && !validUrl)) && (
              <Typography.Text
                type="danger"
                size="small"
                style={{ marginTop: 4, display: 'block' }}
              >
                {urlErr || '请输入有效的 HTTP 或 HTTPS 订阅地址'}
              </Typography.Text>
            )}
          </div>

          <div ref={advCollapseRef}>
            <Collapse
              defaultActiveKey={showAdvanced ? ['adv'] : []}
              onChange={(keys) => {
                if (Array.isArray(keys) ? keys.length > 0 : Boolean(keys)) {
                  scrollExpandedIntoView(advCollapseRef.current);
                }
              }}
            >
            <Collapse.Panel
              header={
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', width: '100%', paddingRight: 8 }}>
                  <span>高级选项</span>
                  <span style={{ fontSize: 12, fontWeight: 400, color: '#647082' }}>{advSummary}</span>
                </div>
              }
              itemKey="adv"
            >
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
        </div>
      )}
    </Modal>
  );
}

export function DeleteSubscriptionModal({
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

  const usages = useMemo(
    () =>
      subscriptionUsages(
        sub.id,
        listeners,
        exits,
        processRules,
        aiApps,
        nodeGroups,
        settings.node_monitor.members,
      ),
    [sub.id, listeners, exits, processRules, aiApps, nodeGroups, settings.node_monitor.members],
  );

  const options = useMemo(
    () => [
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
    ],
    [subscriptions, manualNodes, sub.id],
  );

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
      duration: 6,
    });
  };

  return (
    <Modal
      visible
      title={`删除「${sub.name}」？`}
      onCancel={onClose}
      width={480}
      className="routa-fixed-modal routa-modal-h-delete"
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

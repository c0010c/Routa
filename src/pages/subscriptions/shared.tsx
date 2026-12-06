import { useEffect, useMemo, useRef, useState } from "react";
import {
  Button,
  Collapse,
  Divider,
  Input,
  Modal,
  Popover,
  Progress,
  Select,
  Toast,
  Typography,
} from "@douyinfe/semi-ui-19";
import { IconInfoCircle } from "@douyinfe/semi-icons";
import type {
  Listener,
  NodeRef,
  RuntimeStatus,
  Subscription,
  SubscriptionPreview,
} from "../../bindings";
import { useModel, useSaveSubscription } from "../../api/client";
import { subscriptionError, useSubscriptionCommands } from "../../api/subscriptions";
import { formatBytes } from "../../lib/format";
import { nodeKey } from "../../lib/refs";
import {
  applicationProblem,
  subscriptionHost,
  subscriptionProblem,
  subscriptionTime,
} from "../../lib/subscriptions";
import {
  getWindowBodyContainer,
  InlineAlert,
  modalFixedProps,
  scrollExpandedIntoView,
} from "../../components/Primitives";
import { useApplyResult } from "../../components/ApplyResultSnackbar";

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
  quotaTone: "blue" | "amber" | "red";
  cardTone: "ok" | "warn" | "error";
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
  if (unix == null) return "尚无记录";
  const diffSec = Math.max(0, Math.floor(Date.now() / 1000) - unix);
  if (diffSec < 60) return "刚刚";
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins} 分钟前`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours} 小时前`;
  const days = Math.floor(hours / 24);
  return `${days} 天前`;
}

export function formatIntervalLabel(mins: number | null): string {
  if (!mins) return "手动更新";
  if (mins % 1440 === 0) {
    const days = mins / 1440;
    return days === 1 ? "每天自动更新" : `每 ${days} 天更新`;
  }
  if (mins % 60 === 0) {
    return `每 ${mins / 60} 小时更新`;
  }
  return `每 ${mins} 分钟更新`;
}

export function toneColor(tone: "blue" | "amber" | "red"): string {
  if (tone === "red") return "var(--semi-color-danger)";
  if (tone === "amber") return "var(--semi-color-warning)";
  return "var(--semi-color-primary)";
}

export function deriveSubscriptionVM(
  sub: Subscription,
  busyIds: Set<string>,
  listeners: Listener[],
  runtimeStatus?: Pick<RuntimeStatus, "core" | "last_apply">,
): SubscriptionVM {
  const busy = busyIds.has(sub.id);
  const host = subscriptionHost(sub.url);
  const failedReason = subscriptionProblem(sub, runtimeStatus);
  const skippedTailscale =
    sub.last_result && "Ok" in sub.last_result
      ? (sub.last_result.Ok.skipped_tailscale ?? 0)
      : 0;

  const usage = sub.info?.usage ?? null;
  const uploadBytes = usage?.upload ?? null;
  const downloadBytes = usage?.download ?? null;
  const used =
    uploadBytes != null || downloadBytes != null
      ? (uploadBytes ?? 0) + (downloadBytes ?? 0)
      : null;
  const total = usage?.total ?? null;
  const hasQuota = used != null && total != null && total > 0;
  const pct =
    used != null && total != null && total > 0
      ? Math.min(100, Math.round((used / total) * 100))
      : 0;
  const remaining =
    used != null && total != null && total > 0 ? Math.max(0, total - used) : null;

  const days = usage?.expire
    ? Math.max(0, Math.ceil((usage.expire * 1000 - Date.now()) / 86400000))
    : null;
  const daysLabel = days != null ? (days === 0 ? "今日到期" : `${days} 天`) : null;
  const expireDateText = usage?.expire
    ? new Date(usage.expire * 1000).toLocaleDateString("zh-CN")
    : null;

  const quotaTone: "blue" | "amber" | "red" =
    pct >= 100 ? "red" : pct >= 85 || (days != null && days <= 5) ? "amber" : "blue";

  const cardTone: "ok" | "warn" | "error" = failedReason
    ? "error"
    : hasQuota && (quotaTone === "amber" || quotaTone === "red")
      ? "warn"
      : "ok";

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
    exactUpdated: subscriptionTime(sub.last_updated),
    intervalLabel: formatIntervalLabel(sub.update_interval_mins),
    nextAtText: !sub.update_interval_mins ? "仅手动更新" : subscriptionTime(nextAt),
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
  tone: "blue" | "amber" | "red";
  slim?: boolean;
}) {
  return (
    <Progress
      percent={pct}
      stroke={toneColor(tone)}
      size={slim ? "small" : "default"}
      showInfo={false}
      aria-label="流量使用率"
      style={{ margin: 0 }}
    />
  );
}

/** On-demand metadata popover keeping main cards clean (AGENTS.md 减少常驻说明). */
export function SubscriptionInfoPopover({
  vm,
  position = "bottomRight",
}: {
  vm: SubscriptionVM;
  position?: "bottomLeft" | "bottomRight" | "bottom";
}) {
  const rows: { k: string; v: string }[] = [
    {
      k: "最近同步",
      v: `${vm.exactUpdated}${vm.sub.last_updated ? `（${vm.relativeUpdated}）` : ""}`,
    },
    { k: "更新计划", v: vm.intervalLabel },
    ...(vm.sub.update_interval_mins ? [{ k: "下次更新", v: vm.nextAtText }] : []),
    { k: "备用代理", v: vm.fallbackLabel ?? "未设置（直连）" },
    ...(vm.hasQuota
      ? [
          {
            k: "上行 / 下行",
            v: `${formatBytes(vm.uploadBytes ?? 0)} / ${formatBytes(vm.downloadBytes ?? 0)}`,
          },
          {
            k: "到期日期",
            v: `${vm.expireDateText ?? "未提供"}${vm.daysLabel ? `（${vm.daysLabel}）` : ""}`,
          },
        ]
      : []),
    ...(vm.skippedTailscale > 0
      ? [{ k: "节点过滤", v: `已跳过 ${vm.skippedTailscale} 个 Tailscale` }]
      : []),
  ];

  return (
    <Popover
      trigger="click"
      clickToHide
      position={position}
      getPopupContainer={getWindowBodyContainer}
      content={
        <div
          style={{
            width: 276,
            padding: "12px 14px",
            display: "flex",
            flexDirection: "column",
            gap: 8,
          }}
          onClick={(e) => e.stopPropagation()}
        >
          <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
            <Typography.Text strong>{vm.sub.name}</Typography.Text>
            <Typography.Text type="tertiary" size="small" style={{ wordBreak: "break-all" }}>
              {vm.host}
            </Typography.Text>
          </div>

          <Divider margin={0} />

          <div
            className="tabular-nums"
            style={{
              display: "grid",
              gridTemplateColumns: "auto 1fr",
              columnGap: 12,
              rowGap: 6,
              alignItems: "baseline",
            }}
          >
            {rows.map((row) => (
              <div key={row.k} style={{ display: "contents" }}>
                <Typography.Text type="tertiary" size="small" style={{ whiteSpace: "nowrap" }}>
                  {row.k}
                </Typography.Text>
                <Typography.Text
                  size="small"
                  ellipsis={{ showTooltip: true }}
                  style={{ textAlign: "right", fontWeight: 500, minWidth: 0 }}
                >
                  {row.v}
                </Typography.Text>
              </div>
            ))}
          </div>

          {!vm.hasQuota && (
            <div
              style={{
                padding: "6px 8px",
                borderRadius: "var(--semi-border-radius-small)",
                backgroundColor: "var(--semi-color-fill-0)",
                border: "1px solid var(--semi-color-border)",
              }}
            >
              <Typography.Text type="tertiary" size="small" style={{ lineHeight: 1.45 }}>
                套餐余量与到期时间由订阅服务提供，Routa 不使用本地流量进行估算。
              </Typography.Text>
            </div>
          )}
        </div>
      }
    >
      <span style={{ display: "inline-flex" }} onClick={(e) => e.stopPropagation()}>
        <Button
          size="small"
          theme="borderless"
          type="tertiary"
          aria-label={`查看 ${vm.sub.name} 详细信息`}
          title="查看详细参数与同步信息"
          icon={<IconInfoCircle size="small" />}
          style={{ width: 24, height: 24, padding: 0 }}
        />
      </span>
    </Popover>
  );
}

/** Single unified fixed-height Modal across Edit -> Preview steps (no width/height jump). */
export function SubscriptionFormModal({
  subscription,
  showAdvanced = false,
  onSavedRefresh,
  onClose,
}: {
  subscription: Subscription;
  showAdvanced?: boolean;
  onSavedRefresh?: (sub: Subscription) => void;
  onClose: () => void;
}) {
  const { data: model } = useModel();
  const saveSub = useSaveSubscription({ errorFeedback: "local" });
  const subCmds = useSubscriptionCommands();
  const { show: showOutcome } = useApplyResult();

  const subscriptions = model?.subscriptions ?? [];
  const listeners = useMemo(() => (model?.listeners ?? []), [model]);
  const isEdit = subscriptions.some((s) => s.id === subscription.id);

  const [name, setName] = useState(subscription.name);
  const [url, setUrl] = useState(subscription.url);
  const [intervalMins, setIntervalMins] = useState<number | null>(
    subscription.update_interval_mins,
  );
  const [fallbackListener, setFallbackListener] = useState<string | null>(
    subscription.fallback_listener ?? null,
  );
  const [preview, setPreview] = useState<SubscriptionPreview | null>(null);
  const [replacementKey, setReplacementKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [urlErr, setUrlErr] = useState("");
  const [submitErr, setSubmitErr] = useState("");
  const urlRef = useRef<HTMLInputElement>(null);
  const advCollapseRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (showAdvanced) {
      scrollExpandedIntoView(advCollapseRef.current, 120);
    }
  }, [showAdvanced]);

  let validUrl = false;
  try {
    validUrl = ["https:", "http:"].includes(new URL(url.trim()).protocol);
  } catch {
    validUrl = false;
  }

  const replacementOptions = useMemo(() => {
    if (!preview) return [];
    const fromSelf = preview.subscription.nodes.map((n) => ({
      ref: { subscription_id: preview.subscription.id, name: n.name } as NodeRef,
      label: n.name,
    }));
    const fromOthers = subscriptions
      .filter((s) => s.id !== preview.subscription.id)
      .flatMap((s) =>
        s.nodes.map((n) => ({
          ref: { subscription_id: s.id, name: n.name } as NodeRef,
          label: `${s.name} / ${n.name}`,
        })),
      );
    const fromManual = (model?.manual_nodes ?? []).map((n) => ({
      ref: { manual_id: n.id } as NodeRef,
      label: `手动 / ${n.name}`,
    }));
    return [...fromSelf, ...fromOthers, ...fromManual];
  }, [preview, subscriptions, model?.manual_nodes]);

  const applyPreview = async (
    p: SubscriptionPreview,
    rep: NodeRef | null,
    successLabel: string,
  ) => {
    const outcome = await subCmds.commit(p, rep);
    showOutcome(outcome);
    if (!applicationProblem(outcome)) {
      Toast.success({
        content: `${successLabel} · ${p.subscription.nodes.length} 个节点`,
        duration: 1.8,
        showClose: false,
      });
    }
    onClose();
  };

  const handleSubmit = async () => {
    if (!validUrl) {
      setUrlErr(url.trim() ? "请输入有效的 HTTP 或 HTTPS 订阅地址" : "请粘贴订阅 URL 地址");
      urlRef.current?.focus();
      return;
    }
    setUrlErr("");
    setSubmitErr("");

    const cleanUrl = url.trim();
    const urlChanged = isEdit && cleanUrl !== subscription.url;
    const hostname = subscriptionHost(cleanUrl);
    const finalName = name.trim() || (hostname !== "地址无效" ? hostname : "新订阅");

    const nextSub: Subscription = {
      ...subscription,
      name: finalName,
      url: cleanUrl,
      update_interval_mins: intervalMins,
      fallback_listener: fallbackListener,
      fallback_exit: listeners.find((l) => l.id === fallbackListener)?.exit ?? null,
    };

    setBusy(true);
    try {
      if (!isEdit) {
        const p = await subCmds.preview(nextSub);
        await applyPreview(p, null, "订阅已添加");
      } else if (urlChanged) {
        const p = await subCmds.preview(nextSub);
        if (p.affected.length > 0) {
          setReplacementKey("");
          setPreview(p);
        } else {
          await applyPreview(p, null, "订阅已保存并更新");
        }
      } else {
        await saveSub.mutateAsync(nextSub);
        onClose();
        onSavedRefresh?.(nextSub);
      }
    } catch (e) {
      setSubmitErr(subscriptionError(e));
    } finally {
      setBusy(false);
    }
  };

  const confirmPreview = async () => {
    if (!preview) return;
    const rep =
      replacementOptions.find((o) => nodeKey(o.ref) === replacementKey)?.ref ?? null;
    setBusy(true);
    setSubmitErr("");
    try {
      await applyPreview(preview, rep, "订阅已保存并更新");
    } catch (e) {
      setSubmitErr(subscriptionError(e));
    } finally {
      setBusy(false);
    }
  };

  const advFallbackName = fallbackListener
    ? (listeners.find((l) => l.id === fallbackListener)?.name ?? "已配置备用代理")
    : "直连拉取";
  const advSummary = `${formatIntervalLabel(intervalMins)} · ${fallbackListener ? `备用：${advFallbackName}` : advFallbackName}`;

  return (
    <Modal
      visible
      title={
        <div style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
          <span>{preview ? "预览并确认订阅" : isEdit ? "编辑订阅" : "添加订阅"}</span>
        </div>
      }
      onCancel={busy ? undefined : onClose}
      width={560}
      {...modalFixedProps("sm")}
      footer={
        preview ? (
          <div
            style={{
              display: "flex",
              justifyContent: "space-between",
              alignItems: "center",
              gap: 8,
            }}
          >
            <Button
              disabled={busy}
              onClick={() => {
                setSubmitErr("");
                setPreview(null);
              }}
            >
              返回修改
            </Button>
            <div style={{ display: "flex", gap: 8 }}>
              <Button disabled={busy} onClick={onClose}>
                保留原配置
              </Button>
              <Button
                theme="solid"
                type="primary"
                loading={busy}
                disabled={preview.affected.length > 0 && !replacementKey}
                onClick={() => void confirmPreview()}
              >
                确认并应用
              </Button>
            </div>
          </div>
        ) : (
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 10,
            }}
          >
            <div style={{ minWidth: 0, flex: 1, textAlign: "left" }}>
              {submitErr && (
                <Typography.Text role="alert" type="danger" size="small" strong>
                  {submitErr}
                </Typography.Text>
              )}
            </div>
            <div style={{ display: "flex", gap: 8, flexShrink: 0 }}>
              <Button disabled={busy} onClick={onClose}>
                取消
              </Button>
              <Button
                theme="solid"
                type="primary"
                loading={busy}
                onClick={() => void handleSubmit()}
              >
                {isEdit ? "保存" : "添加"}
              </Button>
            </div>
          </div>
        )
      }
    >
      {preview ? (
        <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
          {submitErr && <InlineAlert type="danger" description={submitErr} />}

          <div
            style={{
              padding: 14,
              borderRadius: "var(--semi-border-radius-medium)",
              backgroundColor: "var(--semi-color-fill-0)",
              border: "1px solid var(--semi-color-border)",
            }}
          >
            <Typography.Text strong style={{ fontSize: 15 }}>
              {preview.subscription.name}
            </Typography.Text>
            <Typography.Text
              type="tertiary"
              size="small"
              style={{ display: "block", marginTop: 2 }}
            >
              {subscriptionHost(preview.subscription.url)}
              {preview.via_proxy ? " · 经备用代理拉取" : ""}
            </Typography.Text>
            <div className="tabular-nums" style={{ marginTop: 8, fontSize: 20, fontWeight: 600 }}>
              {preview.subscription.nodes.length}{" "}
              <Typography.Text type="secondary" size="small" style={{ fontWeight: 400 }}>
                个节点 · 新增 {preview.added.length} 个 · 移除 {preview.removed.length} 个
                {preview.skipped_tailscale > 0
                  ? ` · 跳过 ${preview.skipped_tailscale} 个 Tailscale`
                  : ""}
              </Typography.Text>
            </div>
          </div>

          {preview.affected.length > 0 && (
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              <InlineAlert
                type="warning"
                description={`被移除节点仍由 ${preview.affected.join("、")} 使用，请选择替代节点后应用。`}
              />
              <Select
                placeholder="选择替代节点"
                value={replacementKey || undefined}
                onChange={(v) => setReplacementKey(String(v))}
                style={{ width: "100%" }}
                optionList={replacementOptions.map((o) => ({
                  value: nodeKey(o.ref),
                  label: o.label,
                }))}
              />
            </div>
          )}

          <div
            style={{
              border: "1px solid var(--semi-color-border)",
              borderRadius: "var(--semi-border-radius-medium)",
              overflowY: "auto",
              maxHeight: 168,
            }}
          >
            {preview.subscription.nodes.map((n, i) => (
              <div
                key={`${n.name}-${i}`}
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  padding: "8px 12px",
                  borderTop: i > 0 ? "1px solid var(--semi-color-border)" : "none",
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
        <div style={{ display: "flex", flexDirection: "column", gap: 15 }}>
          <div>
            <Typography.Text strong size="small" style={{ display: "block", marginBottom: 6 }}>
              名称（可选）
            </Typography.Text>
            <Input
              placeholder="留空将自动使用订阅域名"
              value={name}
              onChange={(v) => {
                setName(v);
                if (submitErr) setSubmitErr("");
              }}
            />
          </div>

          <div>
            <Typography.Text strong size="small" style={{ display: "block", marginBottom: 6 }}>
              订阅 URL
            </Typography.Text>
            <Input
              ref={urlRef}
              placeholder="https://…"
              mode={isEdit ? "password" : undefined}
              value={url}
              validateStatus={urlErr || (url.length > 0 && !validUrl) ? "error" : "default"}
              onChange={(v) => {
                setUrl(v);
                if (urlErr) setUrlErr("");
                if (submitErr) setSubmitErr("");
              }}
            />
            {(urlErr || (url.length > 0 && !validUrl)) && (
              <Typography.Text
                type="danger"
                size="small"
                style={{ marginTop: 4, display: "block" }}
              >
                {urlErr || "请输入有效的 HTTP 或 HTTPS 订阅地址"}
              </Typography.Text>
            )}
          </div>

          <div ref={advCollapseRef}>
            <Collapse
              defaultActiveKey={showAdvanced ? ["adv"] : []}
              onChange={(keys) => {
                if (Array.isArray(keys) ? keys.length > 0 : Boolean(keys)) {
                  scrollExpandedIntoView(advCollapseRef.current);
                }
              }}
            >
              <Collapse.Panel
                header={
                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      width: "100%",
                      paddingRight: 8,
                    }}
                  >
                    <span>高级选项</span>
                    <span style={{ fontSize: 12, fontWeight: 400, color: "var(--semi-color-text-2)" }}>
                      {advSummary}
                    </span>
                  </div>
                }
                itemKey="adv"
              >
                <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
                  <div>
                    <Typography.Text size="small" style={{ display: "block", marginBottom: 4 }}>
                      自动更新间隔
                    </Typography.Text>
                    <Select
                      style={{ width: "100%" }}
                      value={intervalMins ?? 0}
                      onChange={(v) => setIntervalMins(Number(v) > 0 ? Number(v) : null)}
                      optionList={[
                        { value: 0, label: "仅手动更新" },
                        { value: 360, label: "每 6 小时" },
                        { value: 720, label: "每 12 小时" },
                        { value: 1440, label: "每天（24 小时）" },
                        { value: 4320, label: "每 3 天" },
                        { value: 10080, label: "每 7 天" },
                      ]}
                    />
                  </div>
                  <div>
                    <Typography.Text size="small" style={{ display: "block", marginBottom: 4 }}>
                      备用代理（直连拉取失败时通过此代理重试）
                    </Typography.Text>
                    <Select
                      style={{ width: "100%" }}
                      value={fallbackListener ?? ""}
                      onChange={(v) => setFallbackListener(v ? String(v) : null)}
                      optionList={[
                        { value: "", label: "不使用" },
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

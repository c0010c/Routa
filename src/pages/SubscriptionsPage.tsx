import { useMemo, useState } from "react";
import {
  Button,
  Collapse,
  Empty,
  Input,
  Modal,
  Popover,
  Progress,
  Select,
  Tag,
  Toast,
  Typography,
} from "@douyinfe/semi-ui-19";
import {
  IconAlertTriangle,
  IconCheckCircleStroked,
  IconInfoCircle,
  IconPlus,
  IconRefresh,
  IconSearch,
} from "@douyinfe/semi-icons";
import { useNavigate } from "react-router-dom";
import type { NodeRef, Subscription, SubscriptionPreview } from "../bindings";
import {
  errorMessage,
  useModel,
  useRefreshSubscription,
  useSaveSubscription,
} from "../api/client";
import { subscriptionError, useSubscriptionCommands } from "../api/subscriptions";
import { formatBytes } from "../lib/format";
import { visibleListeners } from "../lib/hidden";
import { nodeLabel } from "../lib/refs";
import { NodePickerModal } from "../components/NodePickerModal";
import {
  ActionMenu,
  getWindowBodyContainer,
  InlineAlert,
  PageFrame,
  PickerTrigger,
} from "../components/Primitives";
import { useApplyResult } from "../components/ApplyResultSnackbar";
import "./subscriptions/subscriptions.css";

const INTERVAL_OPTIONS = [
  { value: 0, label: "手动更新" },
  { value: 360, label: "每 6 小时" },
  { value: 720, label: "每 12 小时" },
  { value: 1440, label: "每 24 小时" },
  { value: 4320, label: "每 3 天" },
  { value: 10080, label: "每 7 天" },
];

function formatUnixTime(sec: number | null | undefined): string {
  if (!sec) return "尚未同步";
  const d = new Date(sec * 1000);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function formatInterval(mins: number | null): string {
  if (!mins || mins <= 0) return "仅手动";
  if (mins % 1440 === 0) return `每 ${mins / 1440} 天`;
  if (mins % 60 === 0) return `每 ${mins / 60} 小时`;
  return `每 ${mins} 分钟`;
}

function SubscriptionFormModal({
  initial,
  onClose,
}: {
  initial: Subscription | null;
  onClose: () => void;
}) {
  const { data: model } = useModel();
  const saveSub = useSaveSubscription({ errorFeedback: "local" });
  const subCmds = useSubscriptionCommands();
  const isEdit = Boolean(initial);

  const [name, setName] = useState(initial?.name ?? "");
  const [url, setUrl] = useState(initial?.url ?? "");
  const [intervalMins, setIntervalMins] = useState<number>(initial?.update_interval_mins ?? 1440);
  const [fallbackListener, setFallbackListener] = useState<string>(
    initial?.fallback_listener ?? "__none__",
  );
  const [previewing, setPreviewing] = useState(false);
  const [committing, setCommitting] = useState(false);
  const [preview, setPreview] = useState<SubscriptionPreview | null>(null);
  const [replacement, setReplacement] = useState<NodeRef | null>(null);
  const [pickingReplacement, setPickingReplacement] = useState(false);
  const [error, setError] = useState("");

  const listeners = useMemo(() => (model ? visibleListeners(model) : []), [model]);

  const buildDraft = (): Subscription => ({
    id: initial?.id ?? `sub-${Date.now()}`,
    name: name.trim(),
    url: url.trim(),
    update_interval_mins: intervalMins > 0 ? intervalMins : null,
    fallback_exit: initial?.fallback_exit ?? null,
    fallback_listener: fallbackListener === "__none__" ? null : fallbackListener,
    last_updated: initial?.last_updated ?? null,
    last_result: initial?.last_result ?? null,
    nodes: initial?.nodes ?? [],
    info: initial?.info ?? null,
  });

  const handlePreview = async () => {
    setError("");
    if (!name.trim()) {
      setError("请输入订阅名称");
      return;
    }
    if (!url.trim()) {
      setError("请输入订阅链接 URL");
      return;
    }
    setPreviewing(true);
    try {
      const p = await subCmds.preview(buildDraft());
      setPreview(p);
    } catch (e) {
      setError(subscriptionError(e));
    } finally {
      setPreviewing(false);
    }
  };

  const handleSave = async () => {
    setError("");
    if (!name.trim()) {
      setError("请输入订阅名称");
      return;
    }
    if (!url.trim()) {
      setError("请输入订阅链接 URL");
      return;
    }
    setCommitting(true);
    try {
      if (preview) {
        await subCmds.commit(preview, replacement);
      } else {
        await saveSub.mutateAsync(buildDraft());
      }
      Toast.success({ content: isEdit ? "订阅已更新" : "订阅已添加", duration: 1.6, showClose: false });
      onClose();
    } catch (e) {
      setError(subscriptionError(e));
    } finally {
      setCommitting(false);
    }
  };

  return (
    <>
      <Modal
        visible
        title={isEdit ? `编辑订阅 · ${initial?.name}` : "添加订阅"}
        onCancel={committing || previewing ? undefined : onClose}
        width={560}
        className="routa-fixed-modal routa-modal-h-md"
        getPopupContainer={getWindowBodyContainer}
        footer={
          <div style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
            <Button
              className="routa-btn-neutral"
              loading={previewing}
              disabled={committing}
              onClick={() => void handlePreview()}
            >
              预览节点
            </Button>
            <div style={{ display: "flex", gap: 8 }}>
              <Button
                className="routa-btn-neutral"
                disabled={committing || previewing}
                onClick={onClose}
              >
                取消
              </Button>
              <Button
                theme="solid"
                type="primary"
                loading={committing}
                disabled={previewing}
                onClick={() => void handleSave()}
              >
                {preview ? "确认并保存" : isEdit ? "保存修改" : "保存订阅"}
              </Button>
            </div>
          </div>
        }
      >
        <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
          {error && <InlineAlert type="danger" description={error} />}

          <div>
            <Typography.Text size="small" strong style={{ display: "block", marginBottom: 6 }}>
              名称
            </Typography.Text>
            <Input value={name} onChange={setName} placeholder="例如：日常高速专线" />
          </div>

          <div>
            <Typography.Text size="small" strong style={{ display: "block", marginBottom: 6 }}>
              订阅 URL
            </Typography.Text>
            <Input
              value={url}
              onChange={(v) => {
                setUrl(v);
                setPreview(null);
              }}
              placeholder="https://example.com/subscribe?token=..."
            />
          </div>

          <Collapse>
            <Collapse.Panel
              itemKey="adv"
              header={
                <span style={{ fontSize: 13 }}>
                  高级选项{" "}
                  <span style={{ color: "#8c96a6", fontWeight: 400, marginLeft: 6 }}>
                    {formatInterval(intervalMins)} ·{" "}
                    {fallbackListener === "__none__" ? "无备用代理" : "已设备用代理"}
                  </span>
                </span>
              }
            >
              <div style={{ display: "flex", flexDirection: "column", gap: 12, paddingTop: 4 }}>
                <div>
                  <Typography.Text size="small" type="secondary" style={{ display: "block", marginBottom: 4 }}>
                    自动更新频率
                  </Typography.Text>
                  <Select
                    style={{ width: "100%" }}
                    value={intervalMins}
                    onChange={(v) => setIntervalMins(Number(v))}
                    optionList={INTERVAL_OPTIONS}
                  />
                </div>
                <div>
                  <Typography.Text size="small" type="secondary" style={{ display: "block", marginBottom: 4 }}>
                    直连失败时的备用本地代理
                  </Typography.Text>
                  <Select
                    style={{ width: "100%" }}
                    value={fallbackListener}
                    onChange={(v) => setFallbackListener(String(v))}
                    optionList={[
                      { value: "__none__", label: "不使用备用代理（仅直连拉取）" },
                      ...listeners.map((l) => ({
                        value: l.id,
                        label: `${l.name} (:${l.port})`,
                      })),
                    ]}
                  />
                </div>
              </div>
            </Collapse.Panel>
          </Collapse>

          {preview && (
            <div
              style={{
                padding: 12,
                borderRadius: 10,
                background: "#f8fafc",
                border: "1px solid #e5e8ef",
                display: "flex",
                flexDirection: "column",
                gap: 8,
              }}
            >
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                <Typography.Text strong size="small">
                  节点预览结果（共 {preview.subscription.nodes.length} 个）
                </Typography.Text>
                <div style={{ display: "flex", gap: 6 }}>
                  {preview.added.length > 0 && (
                    <Tag size="small" color="green">
                      +{preview.added.length} 新增
                    </Tag>
                  )}
                  {preview.removed.length > 0 && (
                    <Tag size="small" color="red">
                      -{preview.removed.length} 移除
                    </Tag>
                  )}
                </div>
              </div>
              {preview.affected.length > 0 && (
                <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                  <InlineAlert
                    type="warning"
                    description={`以下位置引用了将被移除的节点：${preview.affected.join("、")}。可选择替代节点一并切换。`}
                  />
                  <PickerTrigger
                    label={
                      replacement && model ? nodeLabel(model, replacement) : "选择替代节点（可选）"
                    }
                    hasValue={Boolean(replacement)}
                    onClick={() => setPickingReplacement(true)}
                  />
                </div>
              )}
            </div>
          )}
        </div>
      </Modal>

      {pickingReplacement && (
        <NodePickerModal
          visible
          nested
          title="选择替代节点"
          value={replacement}
          onCancel={() => setPickingReplacement(false)}
          onPick={(node) => {
            setReplacement(node);
            setPickingReplacement(false);
          }}
        />
      )}
    </>
  );
}

export function SubscriptionsPage() {
  const navigate = useNavigate();
  const { data: model } = useModel();
  const refreshSub = useRefreshSubscription();
  const subCmds = useSubscriptionCommands();
  const { showError } = useApplyResult();

  const [search, setSearch] = useState("");
  const [formTarget, setFormTarget] = useState<{ open: boolean; sub: Subscription | null }>({
    open: false,
    sub: null,
  });
  const [deleting, setDeleting] = useState<Subscription | null>(null);
  const [deleteReplacement, setDeleteReplacement] = useState<NodeRef | null>(null);
  const [pickingDeleteRep, setPickingDeleteRep] = useState(false);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [refreshingId, setRefreshingId] = useState<string | null>(null);
  const [undoToken, setUndoToken] = useState<{ token: string; name: string } | null>(null);

  const subscriptions = model?.subscriptions ?? [];
  const listeners = useMemo(() => (model ? visibleListeners(model) : []), [model]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return subscriptions;
    return subscriptions.filter((s) => `${s.name} ${s.url}`.toLowerCase().includes(q));
  }, [subscriptions, search]);

  const handleRefresh = async (s: Subscription) => {
    setRefreshingId(s.id);
    try {
      const res = await refreshSub.mutateAsync(s.id);
      if ("Ok" in res) {
        Toast.success({
          content: `订阅「${s.name}」已更新（${res.Ok.node_count} 个节点）`,
          duration: 1.8,
          showClose: false,
        });
      } else {
        showError(`订阅「${s.name}」更新失败：${res.Failed.reason}`);
      }
    } catch (e) {
      showError(errorMessage(e));
    } finally {
      setRefreshingId(null);
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleting) return;
    setDeleteBusy(true);
    try {
      const res = await subCmds.remove(deleting.id, deleteReplacement);
      setUndoToken({ token: res.token, name: deleting.name });
      setDeleting(null);
      setDeleteReplacement(null);
    } catch (e) {
      showError(subscriptionError(e));
    } finally {
      setDeleteBusy(false);
    }
  };

  const handleRestore = async () => {
    if (!undoToken) return;
    try {
      await subCmds.restore(undoToken.token);
      Toast.success({ content: `已恢复订阅「${undoToken.name}」`, duration: 1.8, showClose: false });
      setUndoToken(null);
    } catch (e) {
      showError(subscriptionError(e));
    }
  };

  return (
    <PageFrame
      title="订阅"
      extra={
        <Button
          theme="solid"
          type="primary"
          icon={<IconPlus />}
          onClick={() => setFormTarget({ open: true, sub: null })}
        >
          添加订阅
        </Button>
      }
      toolbar={
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, flexWrap: "wrap" }}>
          <Input
            prefix={<IconSearch />}
            placeholder="搜索订阅名称或链接"
            value={search}
            onChange={setSearch}
            showClear
            style={{ width: 260 }}
          />
          {undoToken && (
            <InlineAlert
              type="info"
              description={`已删除订阅「${undoToken.name}」`}
              action={
                <Button size="small" theme="light" type="primary" onClick={() => void handleRestore()}>
                  撤销删除
                </Button>
              }
            />
          )}
        </div>
      }
    >
      {filtered.length === 0 ? (
        <div style={{ padding: "64px 0", display: "flex", flexDirection: "column", alignItems: "center", gap: 10 }}>
          <Empty description={search.trim() ? "未找到匹配订阅" : "暂无订阅，点击右上角添加"} />
          {search.trim() && (
            <Button size="small" className="routa-btn-neutral" onClick={() => setSearch("")}>
              清空筛选条件
            </Button>
          )}
        </div>
      ) : (
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(340px, 1fr))", gap: 14 }}>
          {filtered.map((s) => {
            const failed = Boolean(s.last_result && "Failed" in s.last_result);
            const failReason = s.last_result && "Failed" in s.last_result ? s.last_result.Failed.reason : "";
            const usage = s.info?.usage;
            const used = (usage?.upload ?? 0) + (usage?.download ?? 0);
            const total = usage?.total ?? 0;
            const remaining = total > 0 ? Math.max(0, total - used) : null;
            const pct = total > 0 ? Math.min(100, Math.round((used / total) * 100)) : null;
            const days =
              usage?.expire != null
                ? Math.max(0, Math.ceil((usage.expire - Math.floor(Date.now() / 1000)) / 86400))
                : null;
            const isWarn = !failed && ((pct !== null && pct >= 85) || (days !== null && days <= 5));
            const fallbackLis = listeners.find((l) => l.id === s.fallback_listener);
            const nextUpdateUnix =
              s.last_updated && s.update_interval_mins
                ? s.last_updated + s.update_interval_mins * 60
                : null;

            return (
              <div
                key={s.id}
                style={{
                  background: "#ffffff",
                  borderRadius: 14,
                  padding: "16px 18px",
                  border: `1px solid ${failed ? "#fecaca" : isWarn ? "#fde68a" : "#e5e8ef"}`,
                  boxShadow: "0 1px 3px rgba(11, 27, 51, 0.03)",
                  display: "flex",
                  flexDirection: "column",
                  gap: 12,
                }}
              >
                <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 10 }}>
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                      <Typography.Text strong style={{ fontSize: 15 }} className="routa-ellipsis">
                        {s.name}
                      </Typography.Text>
                      <Tag size="small" color="white" style={{ background: "#f1f5f9", color: "#475569" }}>
                        {s.nodes.length} 节点
                      </Tag>
                    </div>
                    <div style={{ display: "flex", alignItems: "center", gap: 6, marginTop: 4 }}>
                      {failed ? (
                        <Tag size="small" color="red" prefixIcon={<IconAlertTriangle size="extra-small" />}>
                          同步失败
                        </Tag>
                      ) : (
                        <Tag size="small" color="green" prefixIcon={<IconCheckCircleStroked size="extra-small" />}>
                          已同步
                        </Tag>
                      )}
                      <Typography.Text type="tertiary" size="small" className="tabular-nums">
                        {formatUnixTime(s.last_updated)}
                      </Typography.Text>
                    </div>
                  </div>

                  <div style={{ display: "flex", alignItems: "center", gap: 4, flexShrink: 0 }}>
                    <Popover
                      trigger="click"
                      position="bottomRight"
                      content={
                        <div style={{ width: 280, padding: 14, display: "flex", flexDirection: "column", gap: 8, fontSize: 12.5 }}>
                          <Typography.Text strong>订阅详情</Typography.Text>
                          <div style={{ display: "flex", justifyContent: "space-between" }}>
                            <span style={{ color: "#647082" }}>最近同步</span>
                            <span className="tabular-nums">{formatUnixTime(s.last_updated)}</span>
                          </div>
                          <div style={{ display: "flex", justifyContent: "space-between" }}>
                            <span style={{ color: "#647082" }}>更新计划</span>
                            <span>{formatInterval(s.update_interval_mins)}</span>
                          </div>
                          <div style={{ display: "flex", justifyContent: "space-between" }}>
                            <span style={{ color: "#647082" }}>下次更新</span>
                            <span className="tabular-nums">{formatUnixTime(nextUpdateUnix)}</span>
                          </div>
                          <div style={{ display: "flex", justifyContent: "space-between" }}>
                            <span style={{ color: "#647082" }}>备用代理</span>
                            <span>{fallbackLis ? `${fallbackLis.name} (:${fallbackLis.port})` : "未设置"}</span>
                          </div>
                          {usage && (
                            <>
                              <div style={{ display: "flex", justifyContent: "space-between" }}>
                                <span style={{ color: "#647082" }}>上行 / 下行</span>
                                <span className="tabular-nums">
                                  {formatBytes(usage.upload ?? 0)} / {formatBytes(usage.download ?? 0)}
                                </span>
                              </div>
                              <div style={{ display: "flex", justifyContent: "space-between" }}>
                                <span style={{ color: "#647082" }}>到期日期</span>
                                <span className="tabular-nums">{formatUnixTime(usage.expire)}</span>
                              </div>
                            </>
                          )}
                        </div>
                      }
                    >
                      <button
                        type="button"
                        className="routa-info-btn"
                        aria-label={`${s.name} 详情`}
                      >
                        <IconInfoCircle size="small" />
                      </button>
                    </Popover>

                    <ActionMenu
                      label={s.name}
                      items={[
                        {
                          label: "查看节点",
                          onClick: () => navigate(`/nodes?sub=${encodeURIComponent(s.id)}`),
                        },
                        {
                          label: "编辑订阅",
                          onClick: () => setFormTarget({ open: true, sub: s }),
                        },
                        {
                          label: "删除订阅",
                          danger: true,
                          dividerBefore: true,
                          onClick: () => {
                            setDeleteReplacement(null);
                            setDeleting(s);
                          },
                        },
                      ]}
                    />
                  </div>
                </div>

                {failed ? (
                  <div
                    style={{
                      padding: "10px 12px",
                      borderRadius: 8,
                      background: "#fef2f2",
                      border: "1px solid #fecaca",
                      display: "flex",
                      flexDirection: "column",
                      gap: 6,
                    }}
                  >
                    <Typography.Text type="danger" size="small" style={{ wordBreak: "break-word" }}>
                      {failReason}
                    </Typography.Text>
                    {!fallbackLis && (
                      <Button
                        size="small"
                        theme="borderless"
                        type="primary"
                        style={{ alignSelf: "flex-start", padding: 0, height: 20 }}
                        onClick={() => setFormTarget({ open: true, sub: s })}
                      >
                        设置备用代理 →
                      </Button>
                    )}
                  </div>
                ) : pct !== null ? (
                  <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                    <div style={{ display: "flex", justifyContent: "space-between", fontSize: 12.5 }}>
                      <span className="tabular-nums" style={{ fontWeight: 600, color: isWarn ? "#B45309" : "#0B1B33" }}>
                        剩余 {formatBytes(remaining ?? 0)}
                      </span>
                      <span className="tabular-nums" style={{ color: isWarn ? "#B45309" : "#647082" }}>
                        {days !== null ? `${days} 天到期 · ` : ""}
                        已用 {pct}%
                      </span>
                    </div>
                    <Progress
                      percent={pct}
                      size="small"
                      stroke={isWarn ? "#D97706" : "#0071E6"}
                      orbitStroke="#eef2f7"
                    />
                  </div>
                ) : (
                  <Typography.Text type="tertiary" size="small">
                    服务商未返回流量配额信息
                  </Typography.Text>
                )}

                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", paddingTop: 4, borderTop: "1px solid #f1f4f9" }}>
                  <Button
                    size="small"
                    theme="borderless"
                    onClick={() => navigate(`/nodes?sub=${encodeURIComponent(s.id)}`)}
                  >
                    查看节点
                  </Button>
                  <Button
                    size="small"
                    className="routa-btn-neutral"
                    icon={<IconRefresh size="small" />}
                    loading={refreshingId === s.id}
                    onClick={() => void handleRefresh(s)}
                  >
                    {failed ? "重试" : "更新"}
                  </Button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {formTarget.open && (
        <SubscriptionFormModal
          initial={formTarget.sub}
          onClose={() => setFormTarget({ open: false, sub: null })}
        />
      )}

      <Modal
        visible={deleting !== null}
        title="删除订阅"
        onCancel={deleteBusy ? undefined : () => setDeleting(null)}
        width={480}
        className="routa-fixed-modal"
        getPopupContainer={getWindowBodyContainer}
        footer={
          <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
            <Button className="routa-btn-neutral" disabled={deleteBusy} onClick={() => setDeleting(null)}>
              取消
            </Button>
            <Button
              theme="solid"
              type="danger"
              loading={deleteBusy}
              onClick={() => void handleConfirmDelete()}
            >
              确认删除
            </Button>
          </div>
        }
      >
        <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          <Typography.Text>
            确定要删除订阅「<strong>{deleting?.name}</strong>」及其包含的{" "}
            {deleting?.nodes.length ?? 0} 个节点吗？
          </Typography.Text>
          <div>
            <Typography.Text size="small" type="secondary" style={{ display: "block", marginBottom: 4 }}>
              若该订阅节点正在被代理或分流规则使用，可指定替代节点（可选）
            </Typography.Text>
            <PickerTrigger
              label={
                deleteReplacement && model
                  ? nodeLabel(model, deleteReplacement)
                  : "不指定替代节点"
              }
              hasValue={Boolean(deleteReplacement)}
              onClick={() => setPickingDeleteRep(true)}
            />
          </div>
        </div>
      </Modal>

      {pickingDeleteRep && (
        <NodePickerModal
          visible
          nested
          title="选择替代节点"
          value={deleteReplacement}
          onCancel={() => setPickingDeleteRep(false)}
          onPick={(node) => {
            setDeleteReplacement(node);
            setPickingDeleteRep(false);
          }}
        />
      )}
    </PageFrame>
  );
}

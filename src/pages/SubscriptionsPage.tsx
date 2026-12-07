import { useEffect, useMemo, useState } from "react";
import { Button, Empty, Input, Toast } from "@douyinfe/semi-ui-19";
import { IconPlus, IconRefresh, IconSearch } from "@douyinfe/semi-icons";
import { useNavigate, useSearchParams } from "react-router-dom";
import { commands, type Subscription } from "../bindings";
import {
  useDeleteSubscription,
  useModel,
  useRefreshSubscription,
  useStatus,
} from "../api/client";
import { subscriptionError, useSubscriptionCommands } from "../api/subscriptions";
import {
  applicationProblem,
  subscriptionHost,
  subscriptionProblem,
  subscriptionUsages,
} from "../lib/subscriptions";
import { ConfirmDeleteModal } from "../components/ConfirmModal";
import { PageFrame } from "../components/Primitives";
import { useApplyResult } from "../components/ApplyResultSnackbar";
import {
  deriveSubscriptionVM,
  SubscriptionFormModal,
} from "./subscriptions/shared";
import { SchemeGlowCards } from "./subscriptions/SchemeGlowCards";

export function SubscriptionsPage() {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const { data: model } = useModel();
  const { data: status } = useStatus();
  const refreshSub = useRefreshSubscription();
  const deleteSub = useDeleteSubscription();
  const subCmds = useSubscriptionCommands();
  const { show: showApplyResult, showError } = useApplyResult();

  const [search, setSearch] = useState("");
  const [busyIds, setBusyIds] = useState<Set<string>>(() => new Set());
  const [batchUpdating, setBatchUpdating] = useState(false);
  const [editing, setEditing] = useState<{ sub: Subscription; advanced?: boolean } | null>(
    null,
  );
  const [deleting, setDeleting] = useState<Subscription | null>(null);

  useEffect(() => {
    if (searchParams.get("add") !== "1") return;
    const prefillUrl = (searchParams.get("url") ?? "").trim();
    setEditing({
      sub: {
        id: `sub-${Date.now()}`,
        name: "",
        url: prefillUrl,
        update_interval_mins: 1440,
        fallback_exit: null,
        fallback_listener: null,
        last_updated: null,
        last_result: null,
        nodes: [],
        info: null,
      },
    });
    setSearchParams({}, { replace: true });
  }, [searchParams, setSearchParams]);

  const subscriptions = model?.subscriptions ?? [];
  const listeners = useMemo(() => (model?.listeners ?? []), [model]);

  const shown = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return subscriptions;
    return subscriptions.filter((s) =>
      `${s.name} ${subscriptionHost(s.url)}`.toLowerCase().includes(q),
    );
  }, [subscriptions, search]);

  const vms = useMemo(
    () => shown.map((s) => deriveSubscriptionVM(s, busyIds, listeners, status)),
    [shown, busyIds, listeners, status],
  );

  const totalNodes = subscriptions.reduce((sum, s) => sum + s.nodes.length, 0);
  const failedCount = subscriptions.filter((s) =>
    Boolean(subscriptionProblem(s, status)),
  ).length;
  const fetchFailedCount = subscriptions.filter((s) =>
    Boolean(s.last_result && "Failed" in s.last_result),
  ).length;

  const handleUpdate = async (s: Subscription, forceFetch = false) => {
    setBusyIds((prev) => new Set([...prev, s.id]));
    try {
      const isFetchFailed = Boolean(s.last_result && "Failed" in s.last_result);
      const isApplyOnlyFailure = !forceFetch && !isFetchFailed && Boolean(subscriptionProblem(s, status));
      if (isApplyOnlyFailure) {
        const outcome = await subCmds.retry(s.id);
        showApplyResult(outcome);
        if (!applicationProblem(outcome)) {
          Toast.success({
            content: `${s.name} 配置已重新应用`,
            duration: 1.8,
            showClose: false,
          });
        }
        return;
      }
      const res = await refreshSub.mutateAsync(s.id);
      if ("Ok" in res) {
        const [freshModel, freshStatus] = await Promise.all([
          commands.getModel(),
          commands.getStatus(),
        ]);
        const freshSub = freshModel.subscriptions.find((x) => x.id === s.id);
        const applyErr = freshSub ? subscriptionProblem(freshSub, freshStatus) : null;
        if (applyErr) {
          showError(`${s.name} 已拉取 ${res.Ok.node_count} 个节点，但${applyErr}`);
        } else {
          Toast.success({
            content: `${s.name} 更新成功 · ${res.Ok.node_count} 个节点`,
            duration: 1.8,
            showClose: false,
          });
        }
      } else {
        showError(`${s.name} 更新失败：${res.Failed.reason}`);
      }
    } catch (e) {
      showError(subscriptionError(e));
    } finally {
      setBusyIds((prev) => {
        const next = new Set(prev);
        next.delete(s.id);
        return next;
      });
    }
  };

  const handleUpdateAll = async () => {
    setBatchUpdating(true);
    try {
      for (const s of subscriptions) {
        await handleUpdate(s, true);
      }
    } finally {
      setBatchUpdating(false);
    }
  };

  const deletingUsages = useMemo(
    () => (deleting && model ? subscriptionUsages(model, deleting.id) : []),
    [deleting, model],
  );

  const handleConfirmDelete = async () => {
    if (!deleting) return;
    const removedName = deleting.name;
    try {
      await deleteSub.mutateAsync(deleting.id);
      setDeleting(null);
      Toast.success({
        content: `已删除订阅「${removedName}」`,
        duration: 1.6,
        showClose: false,
      });
    } catch {
      // useDeleteSubscription handles error feedback
    }
  };

  const subtitle =
    failedCount > 0
      ? `${subscriptions.length} 个订阅 · ${totalNodes} 个节点 · ${failedCount} 个${fetchFailedCount === failedCount ? "拉取失败" : "异常"}`
      : `${subscriptions.length} 个订阅 · ${totalNodes} 个节点`;

  return (
    <PageFrame
      title="订阅"
      subtitle={subtitle}
      extra={
        <>
          <Button
            icon={<IconRefresh />}
            loading={batchUpdating}
            disabled={!subscriptions.length}
            onClick={() => void handleUpdateAll()}
          >
            {batchUpdating ? "更新中…" : "全部更新"}
          </Button>
          <Button
            theme="solid"
            type="primary"
            icon={<IconPlus />}
            onClick={() =>
              setEditing({
                sub: {
                  id: `sub-${Date.now()}`,
                  name: "",
                  url: "",
                  update_interval_mins: 1440,
                  fallback_exit: null,
                  fallback_listener: null,
                  last_updated: null,
                  last_result: null,
                  nodes: [],
                  info: null,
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
            height: "100%",
            minHeight: 280,
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            justifyContent: "center",
            gap: 10,
          }}
        >
          <Empty
            description={subscriptions.length ? "没有匹配的订阅" : "粘贴订阅地址即可开始添加"}
          />
          {subscriptions.length > 0 && search.trim() && (
            <Button size="small" onClick={() => setSearch("")}>
              清空筛选条件
            </Button>
          )}
        </div>
      ) : (
        <SchemeGlowCards
          items={vms}
          onUpdate={(s) => void handleUpdate(s)}
          onViewNodes={(subId) => navigate(`/nodes?sub=${encodeURIComponent(subId)}`)}
          onEdit={(sub) => setEditing({ sub })}
          onEditAdvanced={(sub) => setEditing({ sub, advanced: true })}
          onDelete={(sub) => setDeleting(sub)}
        />
      )}

      {editing && (
        <SubscriptionFormModal
          subscription={editing.sub}
          showAdvanced={editing.advanced}
          onSavedRefresh={(sub) => void handleUpdate(sub, true)}
          onClose={() => setEditing(null)}
        />
      )}

      <ConfirmDeleteModal
        visible={deleting !== null}
        title="删除订阅"
        text={`确定删除订阅「${deleting?.name ?? ""}」吗？将移除其 ${deleting?.nodes.length ?? 0} 个节点，不会取消服务商处的套餐。`}
        warningNote={
          deletingUsages.length > 0
            ? `当前正被 ${deletingUsages.join("、")} 使用，删除后相关配置将变为节点缺失状态。`
            : undefined
        }
        loading={deleteSub.isPending}
        onCancel={() => setDeleting(null)}
        onConfirm={handleConfirmDelete}
      />
    </PageFrame>
  );
}

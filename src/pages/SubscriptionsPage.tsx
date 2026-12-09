import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button, Empty, Input, Toast } from "@douyinfe/semi-ui-19";
import { IconPlus, IconRefresh, IconSearch } from "@douyinfe/semi-icons";
import { useNavigate, useSearchParams } from "react-router-dom";
import { commands, type Subscription } from "../bindings";
import {
  formatBackendText,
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
  const { t, i18n } = useTranslation("subscriptions");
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
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [shown, busyIds, listeners, status, i18n.language],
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
            content: t("toast.reapplied", { name: s.name }),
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
          showError(
            t("toast.fetchedWithError", {
              name: s.name,
              count: res.Ok.node_count,
              error: applyErr,
            }),
          );
        } else {
          Toast.success({
            content: t("toast.updated", { name: s.name, count: res.Ok.node_count }),
            duration: 1.8,
            showClose: false,
          });
        }
      } else {
        showError(t("toast.updateFailed", { name: s.name, reason: formatBackendText(res.Failed.reason) }));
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
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [deleting, model, i18n.language],
  );

  const handleConfirmDelete = async () => {
    if (!deleting) return;
    const removedName = deleting.name;
    try {
      await deleteSub.mutateAsync(deleting.id);
      setDeleting(null);
      Toast.success({
        content: t("toast.deleted", { name: removedName }),
        duration: 1.6,
        showClose: false,
      });
    } catch {
      // useDeleteSubscription handles error feedback
    }
  };

  const subtitle =
    failedCount > 0
      ? fetchFailedCount === failedCount
        ? t("page.subtitleFetchFailed", {
            subs: subscriptions.length,
            nodes: totalNodes,
            failed: failedCount,
          })
        : t("page.subtitleIssue", {
            subs: subscriptions.length,
            nodes: totalNodes,
            failed: failedCount,
          })
      : t("page.subtitle", { subs: subscriptions.length, nodes: totalNodes });

  return (
    <PageFrame
      title={t("page.title")}
      subtitle={subtitle}
      extra={
        <>
          <Button
            icon={<IconRefresh />}
            loading={batchUpdating}
            disabled={!subscriptions.length}
            onClick={() => void handleUpdateAll()}
          >
            {batchUpdating ? t("page.updating") : t("page.updateAll")}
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
            {t("page.add")}
          </Button>
        </>
      }
      toolbar={
        <Input
          prefix={<IconSearch />}
          placeholder={t("page.searchPlaceholder")}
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
            description={subscriptions.length ? t("page.emptyFiltered") : t("page.empty")}
          />
          {subscriptions.length > 0 && search.trim() && (
            <Button size="small" onClick={() => setSearch("")}>
              {t("page.clearFilters")}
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
        title={t("deleteModal.title")}
        text={t("deleteModal.text", {
          name: deleting?.name ?? "",
          count: deleting?.nodes.length ?? 0,
        })}
        warningNote={
          deletingUsages.length > 0
            ? t("deleteModal.warningNote", {
                usages: deletingUsages.join(t("listSep")),
              })
            : undefined
        }
        loading={deleteSub.isPending}
        onCancel={() => setDeleting(null)}
        onConfirm={handleConfirmDelete}
      />
    </PageFrame>
  );
}

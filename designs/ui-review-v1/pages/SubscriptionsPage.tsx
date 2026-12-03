import Add from "@mui/icons-material/Add";
import LanguageOutlined from "@mui/icons-material/LanguageOutlined";
import Refresh from "@mui/icons-material/Refresh";
import {
  Alert,
  Box,
  Button,
  CircularProgress,
  DialogActions,
  DialogContent,
  DialogTitle,
  FormControl,
  FormHelperText,
  InputAdornment,
  InputLabel,
  LinearProgress,
  MenuItem,
  Paper,
  Select,
  Stack,
  TextField,
  Tooltip,
  Typography,
} from "@mui/material";
import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { errorMessage, isValidationError, useModel, useSaveSubscription, useStatus } from "../../../src/api/client";
import {
  subscriptionError,
  useSubscriptionCommands,
  useSubscriptionFeedback,
  type SubscriptionNotice,
} from "../../../src/api/subscriptions";
import type { Model, NodeRef, RuntimeStatus, Subscription, SubscriptionPreview } from "../../../src/bindings";
import { useApplyResult } from "../../../src/components/ApplyResultSnackbar";
import { BusyLabel } from "../../../src/components/BusyLabel";
import { EmptyState } from "../../../src/components/EmptyState";
import { FixedCardGrid } from "../../../src/components/FixedCardGrid";
import { IntervalInput } from "../../../src/components/IntervalInput";
import { RowActions } from "../../../src/components/RowActions";
import { SearchField } from "../../../src/components/SearchField";
import { formatBytes } from "../../../src/lib/format";
import { visibleListeners } from "../../../src/lib/hidden";
import { nodeKey } from "../../../src/lib/refs";
import {
  applicationProblem,
  subscriptionHost,
  subscriptionProblem,
  subscriptionTime,
  subscriptionUsages,
} from "../../../src/lib/subscriptions";
import { fieldErrors, type FieldErrors } from "../../../src/lib/validation";
import { FormDialog } from "../ui/FormDialog";
import { HelpTip } from "../ui/HelpTip";
import { PageShell } from "../ui/Layout";

export function newSubscription(): Subscription {
  return {
    id: crypto.randomUUID(),
    name: "",
    url: "",
    update_interval_mins: 1440,
    fallback_exit: null,
    last_updated: null,
    last_result: null,
    nodes: [],
  };
}

function Quota({ subscription: s }: { subscription: Subscription }) {
  const usage = s.info?.usage;
  const used = usage?.upload != null && usage.download != null ? usage.upload + usage.download : null;
  const total = usage?.total;
  const days = usage?.expire ? Math.max(0, Math.ceil((usage.expire * 1000 - Date.now()) / 86400000)) : null;
  return (
    <Box sx={{ height: 60 }}>
      {used != null && total ? (
        <>
          <Box sx={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: 1 }}>
            <Typography sx={{ fontWeight: 600, fontSize: 17 }}>
              {formatBytes(Math.max(0, total - used))}
              <Box component="span" sx={{ fontSize: 11, color: "text.secondary", ml: 0.5, fontWeight: 400 }}>
                剩余
              </Box>
            </Typography>
            <Typography variant="caption" color="text.secondary" sx={{ fontSize: 11 }}>
              已用 {formatBytes(used)} / {formatBytes(total)}
            </Typography>
          </Box>
          <LinearProgress
            variant="determinate"
            value={Math.min(100, (used / total) * 100)}
            color={used >= total ? "error" : used / total >= 0.9 ? "warning" : "primary"}
            aria-label="套餐已用流量"
            sx={{ height: 4, borderRadius: 3, my: 1 }}
          />
        </>
      ) : (
        <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between", minHeight: 34 }}>
          <Typography variant="caption" color="text.secondary">
            流量信息未提供
          </Typography>
          <HelpTip label="流量说明">套餐余量由订阅服务商返回，不使用本地统计流量估算。</HelpTip>
        </Box>
      )}
      <Box sx={{ display: "flex", justifyContent: "space-between", gap: 1 }}>
        <Typography variant="caption" color="text.secondary" sx={{ fontSize: 11 }}>
          {usage?.expire ? `${new Date(usage.expire * 1000).toLocaleDateString("zh-CN")} 到期` : "到期时间未提供"}
        </Typography>
        {days != null && (
          <Typography variant="caption" color={days <= 3 ? "warning.main" : "text.secondary"} sx={{ fontSize: 11 }}>
            {days === 0 ? "已到期或今日到期" : `剩余 ${days} 天`}
          </Typography>
        )}
      </Box>
    </Box>
  );
}

function SubscriptionCard({
  subscription: s,
  busy,
  disabled = false,
  runtime,
  onUpdate,
  onEdit,
  onDelete,
}: {
  subscription: Subscription;
  busy: boolean;
  disabled?: boolean;
  runtime?: Pick<RuntimeStatus, "core" | "last_apply">;
  onUpdate: () => void;
  onEdit: (advanced?: boolean) => void;
  onDelete: () => void;
}) {
  const problem = subscriptionProblem(s, runtime);
  const failedApply = !!problem && !(s.last_result && "Failed" in s.last_result);
  const lastSuccess = s.info?.last_success ?? (s.last_result && "Ok" in s.last_result && !problem ? s.last_updated : null);
  const next = s.last_updated != null && s.update_interval_mins ? s.last_updated + s.update_interval_mins * 60 : null;
  return (
    <Paper component="article" aria-label={s.name} sx={{ height: 276, overflow: "hidden", display: "flex", flexDirection: "column" }}>
      <Box sx={{ p: 2, display: "flex", flexDirection: "column", gap: 1.5, flex: 1, minHeight: 0 }}>
        <Box sx={{ display: "flex", alignItems: "center", gap: 1 }}>
          <Box
            sx={{
              display: "grid",
              placeItems: "center",
              width: 32,
              height: 32,
              flexShrink: 0,
              bgcolor: "action.hover",
              borderRadius: 1,
            }}
          >
            <LanguageOutlined sx={{ fontSize: 18, color: "primary.main" }} />
          </Box>
          <Box sx={{ minWidth: 0 }}>
            <Typography noWrap title={s.name} sx={{ fontSize: 16, fontWeight: 600 }}>
              {s.name}
            </Typography>
            <Typography variant="caption" color="text.secondary" noWrap sx={{ display: "block", fontSize: 11 }}>
              {subscriptionHost(s.url)}
            </Typography>
          </Box>
        </Box>
        <Box sx={{ display: "flex", justifyContent: "space-between", alignItems: "center", minHeight: 18 }}>
          <Box
            sx={{
              display: "flex",
              alignItems: "center",
              gap: 0.5,
              color: problem ? "error.main" : busy ? "primary.main" : s.last_result ? "success.main" : "text.secondary",
            }}
          >
            {busy ? (
              <CircularProgress size={10} />
            ) : (
              <Box sx={{ width: 6, height: 6, borderRadius: "50%", bgcolor: "currentColor", flexShrink: 0 }} />
            )}
            <Tooltip title={!busy && problem ? problem : ""}>
              <Typography variant="caption">
                {busy ? "正在更新…" : problem ? (failedApply ? "配置未生效" : "更新失败（悬停查看原因）") : s.last_result ? "更新成功" : "尚未更新"}
              </Typography>
            </Tooltip>
          </Box>
          <Typography variant="caption" color="text.secondary" sx={{ fontSize: 11 }}>
            {s.nodes.length} 个节点
          </Typography>
        </Box>
        <Quota subscription={s} />
        <Box
          component="dl"
          sx={{
            m: 0,
            display: "grid",
            gridTemplateColumns: "1fr auto",
            rowGap: 0.5,
            fontSize: 12,
            color: "text.secondary",
            "& dd": { m: 0, textAlign: "right" },
          }}
        >
          <Box component="dt">最近成功</Box>
          <Box component="dd">{subscriptionTime(lastSuccess)}</Box>
          <Box component="dt">下次更新</Box>
          <Box component="dd">
            {!s.update_interval_mins
              ? "手动更新"
              : next
                ? next * 1000 < Date.now()
                  ? "等待更新"
                  : subscriptionTime(next)
                : "等待首次更新"}
          </Box>
        </Box>
      </Box>
      <Box sx={{ height: 49, flexShrink: 0, borderTop: 1, borderColor: "divider", display: "flex", alignItems: "center", gap: 1.5, px: 2 }}>
        <Button size="small" variant="outlined" disabled={busy || disabled} onClick={onUpdate} sx={{ minWidth: 68 }}>
          {busy ? "更新中…" : problem ? "重试更新" : "更新"}
        </Button>
        <Button size="small" component={Link} to={`/nodes?source=${encodeURIComponent(s.id)}`}>
          查看节点
        </Button>
        <Box sx={{ ml: "auto" }}>
          <RowActions
            label={s.name}
            items={[
              { label: "编辑订阅", onClick: () => onEdit(), disabled: busy || disabled },
              ...(problem ? [{ label: "设置备用代理", onClick: () => onEdit(true), disabled: busy || disabled }] : []),
              { label: "删除订阅", danger: true, disabled: busy || disabled, onClick: onDelete },
            ]}
          />
        </Box>
      </Box>
    </Paper>
  );
}

function SubscriptionReviewDialog({
  preview: p,
  busy,
  onConfirm,
  onClose,
  error,
}: {
  preview: SubscriptionPreview;
  busy: boolean;
  onConfirm: (replacement: NodeRef | null) => void;
  onClose: () => void;
  error?: string;
}) {
  const [replacement, setReplacement] = useState("");
  return (
    <FormDialog size="md" onClose={onClose} busy={busy} fullWidth maxWidth="sm">
      <DialogTitle>预览并确认订阅</DialogTitle>
      <DialogContent>
        <Stack spacing={2} sx={{ pt: 1 }}>
          <Box sx={{ p: 2, bgcolor: "action.hover", borderRadius: 1 }}>
            <Typography sx={{ fontWeight: 600 }}>{p.subscription.name}</Typography>
            <Typography variant="caption" color="text.secondary">
              {subscriptionHost(p.subscription.url)}
            </Typography>
            <Typography sx={{ mt: 1.25, fontSize: 22, fontWeight: 600 }}>
              {p.subscription.nodes.length}{" "}
              <Box component="span" sx={{ fontSize: 13, fontWeight: 400 }}>
                个节点
              </Box>
            </Typography>
            <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5 }}>
              新增 {p.added.length} 个 · 移除 {p.removed.length} 个
            </Typography>
          </Box>
          {!!p.affected.length && (
            <>
              <Alert severity="warning">
                被移除的节点仍由以下位置使用：{p.affected.join("、")}。选择替代节点后应用，相关连接可能重建。
              </Alert>
              <TextField
                select
                size="small"
                label="替代节点"
                value={replacement}
                onChange={(e) => setReplacement(e.target.value)}
                disabled={busy}
              >
                {p.subscription.nodes.map((n) => (
                  <MenuItem key={n.name} value={n.name}>
                    {n.name}
                  </MenuItem>
                ))}
              </TextField>
            </>
          )}
          <Typography variant="subtitle2">节点预览</Typography>
          <Box sx={{ border: 1, borderColor: "divider", borderRadius: 1 }}>
            {p.subscription.nodes.slice(0, 8).map((n, idx, arr) => (
              <Box
                key={n.name}
                sx={{
                  display: "flex",
                  justifyContent: "space-between",
                  gap: 2,
                  px: 1.5,
                  py: 0.85,
                  borderBottom: idx === arr.length - 1 ? 0 : 1,
                  borderColor: "divider",
                }}
              >
                <Typography variant="body2" sx={{ overflowWrap: "anywhere" }}>
                  {n.name}
                </Typography>
                <Typography variant="caption" color="text.secondary">
                  {n.proxy_type}
                </Typography>
              </Box>
            ))}
          </Box>
          {p.subscription.nodes.length > 8 && (
            <Typography variant="caption" color="text.secondary">
              另有 {p.subscription.nodes.length - 8} 个节点，确认后可在节点页查看全部。
            </Typography>
          )}
          {error && <Alert severity="error">{error}</Alert>}
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button disabled={busy} onClick={onClose}>
          保留原配置
        </Button>
        <Button
          variant="contained"
          disabled={busy || (!!p.affected.length && !replacement)}
          onClick={() => onConfirm(replacement ? { subscription_id: p.subscription.id, name: replacement } : null)}
        >
          <BusyLabel busy={busy} idle="确认并应用" pending="正在应用…" />
        </Button>
      </DialogActions>
    </FormDialog>
  );
}

function SubscriptionDialog({
  subscription,
  onClose,
  notify: onNotify,
  showAdvanced = false,
}: {
  subscription: Subscription;
  onClose: () => void;
  notify?: SubscriptionNotice;
  showAdvanced?: boolean;
}) {
  const model = useModel();
  const save = useSaveSubscription({ errorFeedback: "local", applyFeedback: false });
  const actions = useSubscriptionCommands();
  const feedback = useApplyResult();
  const notify: SubscriptionNotice = onNotify ?? ((text, severity = "success") => feedback.showMessage(text, severity));
  const [preview, setPreview] = useState<SubscriptionPreview | null>(null);
  const [busy, setBusy] = useState(false);
  const [previewError, setPreviewError] = useState("");
  const [revealUrl, setRevealUrl] = useState(false);
  const [name, setName] = useState(subscription.name);
  const [url, setUrl] = useState(subscription.url);
  const [interval, setIntervalMins] = useState(subscription.update_interval_mins);
  const initialFallback =
    subscription.fallback_listener ??
    (model.data ? visibleListeners(model.data) : []).find((l) => l.exit === subscription.fallback_exit)?.id ??
    null;
  const [fallback, setFallback] = useState(initialFallback);
  const [intervalValid, setIntervalValid] = useState(true);
  const [errs, setErrs] = useState<FieldErrors>({ form: [] });

  const dirty =
    name !== subscription.name ||
    url !== subscription.url ||
    interval !== subscription.update_interval_mins ||
    fallback !== initialFallback;

  const exits = (model.data ? visibleListeners(model.data) : []).filter((l) => l.exit).map((l) => ({ id: l.id, name: l.name }));
  const isEdit = model.data?.subscriptions.some((s) => s.id === subscription.id);

  let validUrl = false;
  try {
    validUrl = ["https:", "http:"].includes(new URL(url.trim()).protocol);
  } catch {
    /* invalid */
  }

  const suggestedName = () => {
    let base = "订阅";
    try {
      base = new URL(url.trim()).hostname || base;
    } catch {
      /* ignore */
    }
    const names = new Set((model.data?.subscriptions ?? []).filter((s) => s.id !== subscription.id).map((s) => s.name));
    let next = base;
    for (let i = 2; names.has(next); i++) next = `${base} ${i}`;
    return next;
  };

  const submit = async () => {
    setErrs({ form: [] });
    setPreviewError("");
    try {
      const next: Subscription = {
        ...subscription,
        name: name.trim() || suggestedName(),
        url: url.trim(),
        update_interval_mins: interval,
        fallback_listener: fallback,
        fallback_exit: model.data?.listeners.find((l) => l.id === fallback)?.exit ?? null,
      };
      if (!isEdit || next.url !== subscription.url) {
        setBusy(true);
        setPreview(await actions.preview(next));
      } else {
        const outcome = await save.mutateAsync(next);
        const problem = applicationProblem(outcome);
        notify(problem ?? "订阅设置已保存", problem ? "error" : "success");
        onClose();
      }
    } catch (e) {
      if (isValidationError(e)) setErrs(fieldErrors(e.errors));
      else {
        setErrs({ form: [errorMessage(e)] });
        notify(subscriptionError(e), "error");
      }
    } finally {
      setBusy(false);
    }
  };

  const confirm = async (replacement: NodeRef | null) => {
    if (!preview) return;
    setBusy(true);
    setPreviewError("");
    try {
      const outcome = await actions.commit(preview, replacement);
      const problem = applicationProblem(outcome);
      notify(problem ?? `订阅已更新 · ${preview.subscription.nodes.length} 个节点`, problem ? "error" : "success");
      onClose();
    } catch (e) {
      setPreviewError(subscriptionError(e));
    } finally {
      setBusy(false);
    }
  };

  if (preview) {
    return (
      <SubscriptionReviewDialog
        preview={preview}
        busy={busy}
        error={previewError}
        onConfirm={(r) => void confirm(r)}
        onClose={() => !busy && setPreview(null)}
      />
    );
  }

  return (
    <FormDialog size="md" dirty={dirty} busy={busy || save.isPending} onClose={onClose} fullWidth maxWidth="sm">
      <DialogTitle>{isEdit ? "编辑订阅" : "添加订阅"}</DialogTitle>
      <DialogContent>
        <Stack spacing={2} sx={{ pt: 1 }}>
          {errs.form.length > 0 && (
            <Alert severity="error" role="alert">
              {errs.form.map((m) => (
                <div key={m}>{m}</div>
              ))}
            </Alert>
          )}
          <TextField
            autoFocus={!isEdit}
            label="订阅地址 (URL)"
            type={isEdit && !revealUrl ? "password" : "text"}
            slotProps={{
              input: {
                endAdornment: isEdit ? (
                  <InputAdornment position="end">
                    <Button size="small" onClick={() => setRevealUrl(!revealUrl)}>
                      {revealUrl ? "隐藏" : "显示"}
                    </Button>
                  </InputAdornment>
                ) : undefined,
              },
            }}
            placeholder="https://example.com/api/v1/client/subscribe?token=..."
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            error={url.length > 0 && !validUrl}
            helperText={url.length > 0 && !validUrl ? "请输入有效的 HTTP 或 HTTPS 订阅地址" : "支持 Clash / mihomo YAML 或 Base64 节点列表"}
          />
          <TextField
            label="显示名称（可选，留空自动使用域名）"
            value={name}
            onChange={(e) => {
              setName(e.target.value);
              setErrs((x) => ({ ...x, name: undefined }));
            }}
            error={!!errs.name}
            helperText={errs.name}
          />
          <Box component="details" open={showAdvanced || undefined}>
            <Box component="summary" sx={{ cursor: "pointer", color: "text.secondary", fontSize: 13, mb: 1.5 }}>
              更新周期与备用下载代理
            </Box>
            <Stack spacing={2}>
              <IntervalInput
                label="自动更新间隔"
                value={interval}
                onChange={setIntervalMins}
                onValidityChange={setIntervalValid}
                defaultMins={1440}
              />
              <FormControl size="small">
                <InputLabel id="s-fallback">备用下载代理</InputLabel>
                <Select
                  labelId="s-fallback"
                  label="备用下载代理"
                  value={fallback ?? ""}
                  onChange={(e) => setFallback(e.target.value === "" ? null : e.target.value)}
                >
                  <MenuItem value="">不使用（仅直连下载）</MenuItem>
                  {exits.map((x) => (
                    <MenuItem key={x.id} value={x.id}>
                      {x.name}
                    </MenuItem>
                  ))}
                </Select>
                <FormHelperText>直连无法访问订阅源时，自动通过该代理重试拉取</FormHelperText>
              </FormControl>
            </Stack>
          </Box>
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button disabled={busy || save.isPending} onClick={onClose}>
          取消
        </Button>
        <Button
          variant="contained"
          disabled={busy || save.isPending || !intervalValid || !validUrl}
          onClick={() => void submit()}
        >
          {busy ? "正在拉取预览…" : !isEdit || url.trim() !== subscription.url ? "预览节点" : "保存"}
        </Button>
      </DialogActions>
    </FormDialog>
  );
}

function DeleteSubscription({
  sub,
  model,
  busy,
  error,
  onClose,
  onConfirm,
}: {
  sub: Subscription;
  model: Model;
  busy: boolean;
  error: string;
  onClose: () => void;
  onConfirm: (replacement: NodeRef | null) => void;
}) {
  const [value, setValue] = useState("");
  const usages = subscriptionUsages(model, sub.id);
  const options: { ref: NodeRef; label: string }[] = [
    ...model.subscriptions
      .filter((s) => s.id !== sub.id)
      .flatMap((s) => s.nodes.map((n) => ({ ref: { subscription_id: s.id, name: n.name }, label: `${s.name} / ${n.name}` }))),
    ...model.manual_nodes.map((n) => ({ ref: { manual_id: n.id }, label: `手动 / ${n.name}` })),
  ];
  return (
    <FormDialog size={usages.length ? "md" : "sm"} onClose={onClose} busy={busy} fullWidth maxWidth="sm">
      <DialogTitle>删除「{sub.name}」？</DialogTitle>
      <DialogContent>
        <Stack spacing={2} sx={{ pt: 1 }}>
          <Typography variant="body2">
            将移除该订阅及其 {sub.nodes.length} 个节点，不会影响服务商处的套餐状态。删除后可在通知栏点击「撤销」恢复。
          </Typography>
          {!!usages.length && (
            <>
              <Alert severity="warning">
                以下位置仍在使用此订阅节点：{usages.join("、")}。请指定替代节点后再删除。
              </Alert>
              <TextField select label="替代节点" value={value} onChange={(e) => setValue(e.target.value)} disabled={busy}>
                {options.map((o) => (
                  <MenuItem key={nodeKey(o.ref)} value={nodeKey(o.ref)}>
                    {o.label}
                  </MenuItem>
                ))}
              </TextField>
            </>
          )}
          {error && <Alert severity="error">{error}</Alert>}
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button disabled={busy} onClick={onClose}>
          取消
        </Button>
        <Button
          color="error"
          variant="contained"
          loading={busy}
          disabled={!!usages.length && !value}
          onClick={() => onConfirm(options.find((o) => nodeKey(o.ref) === value)?.ref ?? null)}
        >
          {usages.length ? "替换引用并删除" : "删除订阅"}
        </Button>
      </DialogActions>
    </FormDialog>
  );
}

export function SubscriptionsPage() {
  const model = useModel();
  const runtime = useStatus();
  const latestModel = useRef(model.data);
  latestModel.current = model.data;
  const actions = useSubscriptionCommands();
  const feedback = useSubscriptionFeedback();
  const [search, setSearch] = useState("");
  const [editing, setEditing] = useState<{ sub: Subscription; advanced?: boolean } | null>(null);
  const [review, setReview] = useState<SubscriptionPreview | null>(null);
  const [deleting, setDeleting] = useState<Subscription | null>(null);
  const [operation, setOperation] = useState(false);
  const [error, setError] = useState("");
  const locks = useRef(new Set<string>());
  const [pending, setPending] = useState<Set<string>>(new Set());
  const [batch, setBatch] = useState(false);
  const reviewQueue = useRef<{ preview: SubscriptionPreview; done: () => void }[]>([]);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      reviewQueue.current.splice(0).forEach((item) => item.done());
    };
  }, []);

  const finishReview = () => {
    const current = reviewQueue.current.shift();
    setReview(reviewQueue.current[0]?.preview ?? null);
    setError("");
    current?.done();
  };

  const resultNotice = (s: Subscription, out: Awaited<ReturnType<typeof actions.commit>>) => {
    const problem = applicationProblem(out);
    feedback.notify(problem ?? `${s.name} 更新成功 · ${s.nodes.length} 个节点`, problem ? "error" : "success");
  };

  const update = async (s: Subscription) => {
    if (locks.current.has(s.id)) return;
    locks.current.add(s.id);
    setPending(new Set(locks.current));
    try {
      const p = await actions.preview(s);
      if (!mounted.current) return;
      if (p.affected.length) {
        await new Promise<void>((done) => {
          reviewQueue.current.push({ preview: p, done });
          if (reviewQueue.current.length === 1) {
            setError("");
            setReview(p);
          }
        });
        return;
      }
      resultNotice(p.subscription, await actions.commit(p, null));
    } catch (e) {
      feedback.notify(`${s.name} 更新失败：${subscriptionError(e)}。原有节点未被替换。`, "error", {
        label: "设置备用代理",
        run: () => setEditing({ sub: s, advanced: true }),
      });
    } finally {
      locks.current.delete(s.id);
      setPending(new Set(locks.current));
    }
  };

  const updateAll = async () => {
    setBatch(true);
    try {
      const ids = latestModel.current?.subscriptions.map((s) => s.id) ?? [];
      for (const id of ids) {
        if (!mounted.current) break;
        const sub = latestModel.current?.subscriptions.find((s) => s.id === id);
        if (sub) await update(sub);
      }
    } finally {
      if (mounted.current) setBatch(false);
    }
  };

  const m = model.data;
  const query = search.trim().toLowerCase();
  const shown = (m?.subscriptions ?? []).filter((s) => `${s.name} ${subscriptionHost(s.url)}`.toLowerCase().includes(query));

  return (
    <PageShell
      title="订阅"
      subtitle={
        m
          ? `${m.subscriptions.length} 个订阅 · 共 ${m.subscriptions.reduce((n, s) => n + s.nodes.length, 0)} 个节点`
          : undefined
      }
      actions={
        <>
          <Button
            variant="outlined"
            startIcon={<Refresh />}
            disabled={!m || batch || !!pending.size || !m.subscriptions.length}
            onClick={() => void updateAll()}
          >
            {batch ? "全部更新中…" : "全部更新"}
          </Button>
          <Button variant="contained" startIcon={<Add />} onClick={() => setEditing({ sub: newSubscription() })}>
            添加订阅
          </Button>
        </>
      }
      toolbar={
        m && m.subscriptions.length > 0 ? (
          <SearchField label="搜索订阅名称或域名" value={search} onChange={setSearch} sx={{ maxWidth: 320 }} />
        ) : undefined
      }
    >
      {!m ? (
        <Typography color="text.secondary" sx={{ py: 6, textAlign: "center" }}>
          正在读取订阅…
        </Typography>
      ) : shown.length === 0 ? (
        <EmptyState
          icon={<LanguageOutlined />}
          title={m.subscriptions.length ? "没有匹配的订阅" : "从一个订阅开始"}
          description={!m.subscriptions.length ? "粘贴 Clash / mihomo 订阅地址，先预览节点列表，确认后再应用。" : undefined}
          action={
            !m.subscriptions.length ? (
              <Button variant="contained" onClick={() => setEditing({ sub: newSubscription() })}>
                添加订阅
              </Button>
            ) : (
              <Button onClick={() => setSearch("")}>清除搜索</Button>
            )
          }
        />
      ) : (
        <FixedCardGrid width={340} sx={{ gap: 1.75 }}>
          {shown.map((s) => (
            <SubscriptionCard
              key={s.id}
              subscription={s}
              busy={pending.has(s.id)}
              disabled={batch}
              runtime={runtime.data}
              onUpdate={() => void update(s)}
              onEdit={(advanced) => setEditing({ sub: s, advanced })}
              onDelete={() => {
                setError("");
                setDeleting(s);
              }}
            />
          ))}
        </FixedCardGrid>
      )}

      {editing && (
        <SubscriptionDialog
          key={editing.sub.id}
          subscription={editing.sub}
          showAdvanced={editing.advanced}
          notify={feedback.notify}
          onClose={() => setEditing(null)}
        />
      )}
      {review && (
        <SubscriptionReviewDialog
          key={review.subscription.id}
          preview={review}
          busy={operation}
          error={error}
          onClose={() => {
            if (!operation) {
              finishReview();
              feedback.notify("已保留原配置，本次预览未应用", "info");
            }
          }}
          onConfirm={async (replacement) => {
            setOperation(true);
            setError("");
            try {
              resultNotice(review.subscription, await actions.commit(review, replacement));
              finishReview();
            } catch (e) {
              setError(subscriptionError(e));
            } finally {
              setOperation(false);
            }
          }}
        />
      )}
      {deleting && m && (
        <DeleteSubscription
          sub={deleting}
          model={m}
          busy={operation}
          error={error}
          onClose={() => !operation && setDeleting(null)}
          onConfirm={async (replacement) => {
            setOperation(true);
            setError("");
            try {
              const deleted = await actions.remove(deleting.id, replacement);
              const problem = applicationProblem(deleted.outcome);
              feedback.notify(problem ?? `已删除「${deleting.name}」`, problem ? "error" : "success", {
                label: "撤销",
                run: async () => {
                  try {
                    const out = await actions.restore(deleted.token);
                    const p = applicationProblem(out);
                    feedback.notify(p ?? "订阅及原有引用已恢复", p ? "error" : "success");
                  } catch (e) {
                    feedback.notify(subscriptionError(e), "error");
                  }
                },
              });
              setDeleting(null);
            } catch (e) {
              setError(subscriptionError(e));
            } finally {
              setOperation(false);
            }
          }}
        />
      )}
      {feedback.element}
    </PageShell>
  );
}

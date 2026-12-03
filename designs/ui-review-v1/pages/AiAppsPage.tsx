import ArrowForward from "@mui/icons-material/ArrowForward";
import Refresh from "@mui/icons-material/Refresh";
import {
  Box,
  Button,
  ButtonBase,
  CircularProgress,
  Link as MuiLink,
  Paper,
  Stack,
  Switch,
  Tooltip,
  Typography,
} from "@mui/material";
import { useQueryClient } from "@tanstack/react-query";
import { useRef, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import {
  useAiAppConflicts,
  useAiAppDelay,
  useAiApps,
  useDisableAiApp,
  useEnableAiApp,
  useLaunchAiApp,
} from "../../../src/api/aiApps";
import { errorMessage, isValidationError, useModel, validationText } from "../../../src/api/client";
import { desktopApi, useDesktopMutation, useDesktopState } from "../../../src/api/desktop";
import { useProcRouteStatus } from "../../../src/api/procroute";
import { commands, type AiAppConflict, type AiAppView, type Model, type NodeRef } from "../../../src/bindings";
import { ConflictDialog, ResetDialog } from "../../../src/components/AiAppDialogs";
import { useApplyResult } from "../../../src/components/ApplyResultSnackbar";
import { DelayText } from "../../../src/components/DelayText";
import { ProcessRoutingAlerts } from "../../../src/components/ProcessRoutingAlerts";
import { ruleExit } from "../../../src/lib/hidden";
import { nodeLabel } from "../../../src/lib/refs";
import { NodePickerDialog } from "../dialogs/NodeDialogs";
import { HelpTip } from "../ui/HelpTip";
import { PageShell } from "../ui/Layout";

function AppIcon({ src }: { src: string }) {
  return (
    <Box
      component="img"
      src={src}
      alt=""
      sx={{
        width: 48,
        height: 48,
        boxSizing: "border-box",
        objectFit: "contain",
        borderRadius: 2.5,
      }}
    />
  );
}

/**
 * Upgraded StatusBadge:
 * - Minimum 28x28px hit target (fixes the inaccessible 8x8px dot).
 * - Held conflict state shows a clear clickable warning pill ("移交冲突") instead of a mystery yellow dot.
 */
function StatusBadge({
  app,
  busy,
  onTransfer,
}: {
  app: AiAppView;
  busy: boolean;
  onTransfer(): void;
}) {
  const status = useProcRouteStatus();
  const view = app.rule_id ? status.data?.actions[app.rule_id] : undefined;
  const live = app.enabled;
  const failed = live && view?.action !== "Pending" && !!view?.reason;
  const held = live && !failed && app.held.length > 0;
  const state = failed ? "red" : held ? "yellow" : live && view?.action === "Proxy" ? "green" : "gray";
  const color = { green: "success.main", red: "error.main", yellow: "warning.main", gray: "action.disabled" }[state];

  if (held) {
    const lines = app.held.map((h) => `${h.process} 当前由进程分流规则「${h.rule_name}」管理`);
    return (
      <Tooltip title={<Box sx={{ whiteSpace: "pre-line" }}>{[...lines, "点击一键移交给当前 AI 应用"].join("\n")}</Box>}>
        <ButtonBase
          aria-label={`把 ${app.name} 的冲突进程移交给 AI 应用`}
          disabled={busy}
          onClick={onTransfer}
          sx={{
            position: "absolute",
            top: 8,
            right: 8,
            minHeight: 24,
            px: 1,
            borderRadius: 3,
            display: "inline-flex",
            alignItems: "center",
            gap: 0.5,
            fontSize: 11,
            fontWeight: 600,
            color: "warning.main",
            border: 1,
            borderColor: "warning.main",
            bgcolor: "background.paper",
            "&:hover": { bgcolor: "action.hover" },
          }}
        >
          <Box component="span" sx={{ width: 6, height: 6, borderRadius: "50%", bgcolor: "warning.main" }} />
          移交冲突
        </ButtonBase>
      </Tooltip>
    );
  }

  if (failed) {
    return (
      <Tooltip title={view?.reason ?? "分流异常"}>
        <Box
          tabIndex={0}
          role="status"
          aria-label={`${app.name} 异常：${view?.reason ?? ""}`}
          sx={{
            position: "absolute",
            top: 8,
            right: 8,
            minHeight: 24,
            px: 0.9,
            borderRadius: 3,
            display: "inline-flex",
            alignItems: "center",
            gap: 0.5,
            fontSize: 11,
            fontWeight: 600,
            color: "error.main",
            border: 1,
            borderColor: "error.main",
          }}
        >
          <Box component="span" sx={{ width: 6, height: 6, borderRadius: "50%", bgcolor: "error.main" }} />
          异常
        </Box>
      </Tooltip>
    );
  }

  return (
    <Tooltip title={state === "green" ? "独立代理已生效" : "未启用代理"}>
      <Box
        sx={{
          position: "absolute",
          top: 6,
          right: 6,
          width: 28,
          height: 28,
          display: "grid",
          placeItems: "center",
        }}
      >
        <Box component="span" sx={{ width: 8, height: 8, borderRadius: "50%", bgcolor: color }} />
      </Box>
    </Tooltip>
  );
}

function UpgradedAiAppCard({
  app,
  model,
  busy,
  onToggle,
  onLaunch,
  onPickNode,
  onTransfer,
}: {
  app: AiAppView;
  model: Model;
  busy: boolean;
  onToggle(on: boolean): void;
  onLaunch(): void;
  onPickNode(node: NodeRef): void;
  onTransfer(): void;
}) {
  const [picking, setPicking] = useState(false);
  const { showError } = useApplyResult();
  const rule = model.process_routing.rules.find((r) => r.id === app.rule_id);
  const proxyName = rule ? ruleExit(model, rule)?.name : undefined;
  const delay = useAiAppDelay(app.id, proxyName);

  const cardSx = {
    position: "relative",
    p: 2.25,
    minHeight: 232,
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 1,
    bgcolor: "background.paper",
  } as const;

  if (!app.installed) {
    return (
      <Paper sx={{ ...cardSx, opacity: 0.55 }}>
        <Box sx={{ pt: 1, display: "flex", flexDirection: "column", alignItems: "center", gap: 1 }}>
          <AppIcon src={app.icon} />
          <Typography variant="subtitle2" sx={{ fontWeight: 600 }}>
            {app.name}
          </Typography>
        </Box>
        <Typography variant="caption" color="text.secondary">
          本机尚未检测到安装
        </Typography>
        <MuiLink
          component="button"
          variant="body2"
          onClick={async () => {
            const r = await commands.openAiAppDownload(app.id);
            if (r.status === "error") showError(r.error);
          }}
        >
          前往官网下载 →
        </MuiLink>
      </Paper>
    );
  }

  return (
    <Paper sx={cardSx}>
      <StatusBadge app={app} busy={busy} onTransfer={onTransfer} />
      <Stack spacing={0.75} sx={{ alignItems: "center", pt: 0.5 }}>
        <AppIcon src={app.icon} />
        <Typography variant="subtitle2" sx={{ fontWeight: 600 }}>
          {app.name}
        </Typography>
      </Stack>

      {/* Fixed-height node + latency slot so toggling never shifts the bottom controls */}
      <Stack spacing={0.5} sx={{ alignItems: "center", width: "100%", minHeight: 58, justifyContent: "center" }}>
        <Button
          size="small"
          variant="outlined"
          color="inherit"
          disabled={busy}
          onClick={() => setPicking(true)}
          sx={{ maxWidth: "100%", px: 1.25 }}
        >
          <Box component="span" sx={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
            {app.node ? nodeLabel(model, app.node) : "选择专属节点"}
          </Box>
        </Button>
        <Box sx={{ height: 22, display: "flex", alignItems: "center", justifyContent: "center" }}>
          {proxyName ? (
            <Tooltip title="点击测试该应用目标站点延迟">
              <ButtonBase
                aria-label={`测量 ${app.name} 的延迟`}
                onClick={delay.measure}
                sx={{ borderRadius: 0.5, px: 0.75, gap: 0.5, "&:hover": { bgcolor: "action.hover" } }}
              >
                <DelayText
                  result={delay.result}
                  pending={delay.pending}
                  kind="proxy"
                  variant="card"
                  tooltip={false}
                  emptyText="测速"
                />
                <Refresh sx={{ fontSize: 12, color: "text.secondary", visibility: delay.pending ? "hidden" : undefined }} />
              </ButtonBase>
            </Tooltip>
          ) : (
            <Typography variant="caption" color="text.disabled">
              开启后可测速
            </Typography>
          )}
        </Box>
      </Stack>

      <Stack direction="row" spacing={1.25} sx={{ alignItems: "center" }}>
        <Switch
          size="small"
          checked={app.enabled}
          disabled={busy}
          color="primary"
          onChange={(e) => onToggle(e.target.checked)}
          slotProps={{ input: { "aria-label": `${app.name} 代理开关` } }}
        />
        <Button
          size="small"
          variant={app.running ? "outlined" : "contained"}
          loading={busy}
          loadingIndicator={<CircularProgress size={14} color="inherit" />}
          onClick={onLaunch}
        >
          {app.running ? "运行中 · 唤起" : "启动"}
        </Button>
      </Stack>

      {picking && (
        <NodePickerDialog
          title={`选择节点 · ${app.name}`}
          value={app.node}
          onClose={() => setPicking(false)}
          onPick={(node) => {
            setPicking(false);
            onPickNode(node);
          }}
        />
      )}
    </Paper>
  );
}

function useAiAppFlow() {
  const qc = useQueryClient();
  const apply = useApplyResult();
  const prefs = useDesktopState().data?.preferences;
  const savePrefs = useDesktopMutation(desktopApi.preferences);
  const enable = useEnableAiApp();
  const disable = useDisableAiApp();
  const launchApp = useLaunchAiApp();
  const conflicts = useAiAppConflicts();
  const changeRuleNode = useDesktopMutation((a: [string, NodeRef]) => desktopApi.changeNode(a[0], a[1]));
  const [picked, setPicked] = useState<Record<string, NodeRef>>({});
  const [dialog, setDialog] = useState<ReactNode>(null);
  const inFlight = useRef(new Set<string>());
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());

  const ask = <T,>(render: (done: (v: T) => void) => ReactNode) =>
    new Promise<T>((resolve) =>
      setDialog(
        render((v) => {
          setDialog(null);
          resolve(v);
        }),
      ),
    );
  const nodeOf = (app: AiAppView) => app.node ?? picked[app.id] ?? null;
  const fail = (e: unknown) => apply.showError(isValidationError(e) ? validationText(e.errors) : errorMessage(e));

  const guarded = async (app: AiAppView, run: () => Promise<void>) => {
    if (inFlight.current.has(app.id)) return;
    inFlight.current.add(app.id);
    setBusy(new Set(inFlight.current));
    try {
      await run();
    } catch (e) {
      fail(e);
    } finally {
      inFlight.current.delete(app.id);
      setBusy(new Set(inFlight.current));
      void qc.invalidateQueries({ queryKey: ["aiApps"] });
    }
  };

  const pickNode = (app: AiAppView) =>
    ask<NodeRef | null>((done) => (
      <NodePickerDialog title={`选择节点 · ${app.name}`} value={null} onClose={() => done(null)} onPick={done} />
    ));
  const confirmReset = async (app: AiAppView) => {
    if (prefs?.skip_ai_reset_prompt) return true;
    const answer = await ask<{ dontAsk: boolean } | null>((done) => (
      <ResetDialog appName={app.name} onCancel={() => done(null)} onConfirm={(dontAsk) => done({ dontAsk })} />
    ));
    if (!answer) return false;
    if (answer.dontAsk && prefs) {
      try {
        await savePrefs.mutateAsync({ ...prefs, skip_ai_reset_prompt: true });
      } catch (e) {
        fail(e);
      }
    }
    return true;
  };
  const confirmConflicts = (found: AiAppConflict[]) =>
    ask<boolean>((done) => <ConflictDialog conflicts={found} onCancel={() => done(false)} onConfirm={() => done(true)} />);

  const enableFlow = async (app: AiAppView) => {
    const node = nodeOf(app) ?? (await pickNode(app));
    if (!node) return false;
    setPicked((p) => ({ ...p, [app.id]: node }));
    const found = await conflicts.mutateAsync(app.id);
    if (found.length > 0 && !(await confirmConflicts(found))) return false;
    if (app.running && !(await confirmReset(app))) return false;
    await enable.mutateAsync(app.id, node);
    return true;
  };

  return {
    nodeOf,
    isBusy: (app: AiAppView) => busy.has(app.id),
    dialogs: dialog,
    transfer: (app: AiAppView) =>
      guarded(app, async () => {
        await enableFlow(app);
      }),
    toggle: (app: AiAppView, on: boolean) =>
      guarded(app, async () => {
        if (on) await enableFlow(app);
        else if (!app.running || (await confirmReset(app))) await disable.mutateAsync(app.id);
      }),
    launch: (app: AiAppView) =>
      guarded(app, async () => {
        if (!app.running && !app.enabled && !(await enableFlow(app))) return;
        await launchApp.mutateAsync(app.id);
      }),
    changeNode: async (app: AiAppView, node: NodeRef) => {
      const ruleId = app.rule_id;
      if (!ruleId) return setPicked((p) => ({ ...p, [app.id]: node }));
      await guarded(app, async () => {
        if (app.enabled && app.running && !(await confirmReset(app))) return;
        await changeRuleNode.mutateAsync([ruleId, node]);
      });
    },
  };
}

export function AiAppsPage() {
  const model = useModel().data;
  const apps = useAiApps().data;
  const status = useProcRouteStatus();
  const flow = useAiAppFlow();

  return (
    <PageShell
      title={
        <Stack direction="row" spacing={0.5} sx={{ alignItems: "center" }}>
          <span>AI 应用</span>
          <HelpTip label="AI 应用分流说明">
            为常用桌面 AI 客户端指定独立节点，无需开启系统全局代理；默认启用故障阻断以防止真实 IP 意外直连。
          </HelpTip>
        </Stack>
      }
      footer={
        <Stack
          direction="row"
          sx={{
            justifyContent: "space-between",
            alignItems: "center",
            pt: 1,
            borderTop: 1,
            borderColor: "divider",
          }}
        >
          <Typography variant="caption" color="text.secondary">
            需要代理其他桌面应用或 CLI 工具？
          </Typography>
          <Button size="small" component={Link} to="/process-routing" endIcon={<ArrowForward fontSize="small" />}>
            前往进程分流自定义规则
          </Button>
        </Stack>
      }
    >
      {status.data && (
        <Box sx={{ "&:has(.MuiAlert-root)": { mb: 2 }, display: "grid", gap: 1.5 }}>
          <ProcessRoutingAlerts status={status.data} />
        </Box>
      )}
      {!model || !apps ? (
        <Typography color="text.secondary" sx={{ py: 6, textAlign: "center" }}>
          正在扫描本地 AI 应用…
        </Typography>
      ) : (
        <Box sx={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(210px, 1fr))", gap: 2 }}>
          {apps.map((app) => (
            <UpgradedAiAppCard
              key={app.id}
              app={{ ...app, node: flow.nodeOf(app) }}
              model={model}
              busy={flow.isBusy(app)}
              onToggle={(v) => void flow.toggle(app, v)}
              onLaunch={() => void flow.launch(app)}
              onPickNode={(n) => void flow.changeNode(app, n)}
              onTransfer={() => void flow.transfer(app)}
            />
          ))}
        </Box>
      )}
      {flow.dialogs}
    </PageShell>
  );
}

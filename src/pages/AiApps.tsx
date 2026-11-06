import Add from "@mui/icons-material/Add";
import AutoAwesomeOutlined from "@mui/icons-material/AutoAwesomeOutlined";
import InfoOutlined from "@mui/icons-material/InfoOutlined";
import Refresh from "@mui/icons-material/Refresh";
import { Alert, Box, Button, IconButton, LinearProgress, Paper, Skeleton, Stack, Tooltip, Typography } from "@mui/material";
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { AiAppErrorException, useAiApps, useAiLaunch, useAiSetEnabled, useAiSetTarget, useRescanAiApps } from "../api/aiApps";
import { errorMessage, useModel, useStatus, useTraffic } from "../api/client";
import { useProcRouteStatus } from "../api/procroute";
import type { AiAppView, AiConflict, AiTarget, DelayBook, Model } from "../bindings";
import { useApplyResult } from "../components/ApplyResultSnackbar";
import { EmptyState } from "../components/EmptyState";
import { FixedCardGrid } from "../components/FixedCardGrid";
import { aiRuleId, nodeLine, nodeTooltip, targetLabel } from "../lib/aiApps";
import { proxyNameOf } from "../lib/refs";
import { AddAiAppDialog } from "./ai/AddAiAppDialog";
import { AiAppDialog } from "./ai/AiAppDialog";
import { AiConflictDialog } from "./ai/AiConflictDialog";
import { AiNodeDialog, type AiNodeMode } from "./ai/AiNodeDialog";
import { AppCard } from "./ai/AppCard";
import { ComponentAlerts } from "./ProcessRouting";

const PAGE_INFO = [
  "启动时扫描一次本机安装的 AI 应用，清单与图标从网上自动更新。",
  "打开开关后，应用的流量通过所选节点代理，应用本身不需要设置代理。",
].join("\n");

const CARD_WIDTH = 260;

/** One request to turn an app's proxy on, optionally launching it once the proxy is confirmed. */
interface RunRequest {
  launch: boolean;
  target?: AiTarget;
  disable?: string[];
  /** Names of the rules in `disable`, mentioned in the result toast. */
  disabledNames?: string[];
}

function SkeletonCards() {
  return (
    <>
      <Typography variant="caption" color="text.secondary" sx={{ display: "block", mb: 1.5 }}>
        正在扫描本机的 AI 应用…
      </Typography>
      <FixedCardGrid width={CARD_WIDTH} stretch sx={{ gap: 1.5 }}>
        {[0, 1, 2, 3, 4, 5].map((i) => (
          <Paper key={i} sx={{ height: 72, boxSizing: "border-box", p: "12px 6px 12px 14px", display: "flex", alignItems: "center", gap: "10px" }}>
            <Skeleton variant="rounded" width={40} height={40} sx={{ borderRadius: "8px" }} />
            <Box sx={{ flex: 1 }}>
              <Skeleton variant="rounded" height={16} width="55%" />
              <Skeleton variant="rounded" height={12} width="35%" sx={{ mt: 1 }} />
            </Box>
            <Skeleton variant="rounded" width={34} height={14} sx={{ borderRadius: "7px", mr: 1.5 }} />
          </Paper>
        ))}
      </FixedCardGrid>
    </>
  );
}

function delayOf(m: Model | undefined, delays: DelayBook | undefined, t: AiTarget | null) {
  if (!m || !t || !("Node" in t)) return undefined;
  const proxy = proxyNameOf(m, t.Node.node);
  return proxy ? delays?.[proxy] : undefined;
}

export function AiAppsPage() {
  const apps = useAiApps();
  const model = useModel();
  const status = useStatus();
  const proc = useProcRouteStatus();
  const traffic = useTraffic();
  const rescan = useRescanAiApps();
  const setEnabled = useAiSetEnabled();
  const setTarget = useAiSetTarget();
  const launch = useAiLaunch();
  const feedback = useApplyResult();
  const qc = useQueryClient();
  // Requested switch position while setEnabled / setTarget is in flight.
  const [pending, setPending] = useState<Record<string, boolean>>({});
  // "proxy": a proxy-then-launch run is enabling the proxy; "start": the app is being started.
  const [launching, setLaunching] = useState<Record<string, "proxy" | "start">>({});
  const [nodeReq, setNodeReq] = useState<{ id: string; mode: AiNodeMode } | null>(null);
  const [conflict, setConflict] = useState<{ id: string; req: RunRequest; rules: AiConflict[] } | null>(null);
  const [missingFor, setMissingFor] = useState<string | null>(null);
  // The details dialog (by app id) and the add-app dialog.
  const [openId, setOpenId] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);

  const m = model.data;
  const list = (apps.data ?? []).filter((a) => a.installed);
  const find = (id: string) => list.find((a) => a.id === id);
  const component = proc.data?.component;
  const routingOn = m?.process_routing.enabled ?? true;
  const label = (t: AiTarget | null) => (t && m ? targetLabel(m, t) : null) ?? "";

  const mark = <T,>(set: (f: (s: Record<string, T>) => Record<string, T>) => void, id: string, v: T | null) =>
    set((s) => {
      const next = { ...s };
      if (v === null) delete next[id];
      else next[id] = v;
      return next;
    });

  async function run(app: AiAppView, req: RunRequest) {
    if (component === "NotInstalled") {
      setMissingFor(app.name);
      return;
    }
    const target = req.target ?? (app.target_valid ? app.target : null);
    if (!target) {
      setNodeReq({ id: app.id, mode: req.launch ? "launch" : "enable" });
      return;
    }
    const enabling = !!req.target || !!req.disable?.length || !app.enabled || !routingOn;
    let stage: "enable" | "launch" = "enable";
    // Prototype: confirming a conflict reports 「已禁用规则「R」」; it leads the result toast.
    const done = (text: string) =>
      feedback.showMessage(req.disabledNames?.length ? `已禁用规则「${req.disabledNames.join("」「")}」，${text}` : text, "success");
    try {
      if (req.launch) mark(setLaunching, app.id, "proxy");
      if (enabling) {
        mark(setPending, app.id, true);
        await setEnabled.mutateAsync(app.id, true, req.target ?? null, req.disable ?? []);
        mark(setPending, app.id, null);
      }
      if (!req.launch) {
        done(routingOn ? `已开启「${app.name}」的代理` : `已开启「${app.name}」的代理，并恢复了进程分流`);
        return;
      }
      stage = "launch";
      mark(setLaunching, app.id, "start");
      const outcome = await launch.mutateAsync(app.id);
      const node = label(target);
      done(
        outcome === "Focused"
          ? enabling
            ? `已为「${app.name}」开启代理并切换到它的窗口。它之前建立的连接仍是直连，重启应用后全部走代理`
            : `已切换到「${app.name}」的窗口`
          : enabling
            ? `已开启代理（${node}）并启动「${app.name}」`
            : `已启动「${app.name}」，流量通过 ${node} 代理`,
      );
    } catch (e) {
      // Launch failures are already reported by the launch hook.
      if (stage === "launch") return;
      if (!(e instanceof AiAppErrorException)) {
        feedback.showError(errorMessage(e));
        return;
      }
      const err = e.error;
      if (err === "NeedsTarget") setNodeReq({ id: app.id, mode: req.launch ? "launch" : "enable" });
      else if (err === "ComponentMissing") {
        setMissingFor(app.name);
        void qc.invalidateQueries({ queryKey: ["procroute"] });
      } else if ("Conflict" in err) setConflict({ id: app.id, req, rules: err.Conflict.rules });
      else feedback.showError(err.Invalid.message);
    } finally {
      mark(setPending, app.id, null);
      mark(setLaunching, app.id, null);
    }
  }

  async function turnOff(app: AiAppView) {
    mark(setPending, app.id, false);
    try {
      await setEnabled.mutateAsync(app.id, false, null, []);
      feedback.showMessage(`已关闭「${app.name}」的代理，节点选择已保留`, "success");
    } catch (e) {
      feedback.showError(errorMessage(e));
    } finally {
      mark(setPending, app.id, null);
    }
  }

  async function pickNode(app: AiAppView, target: AiTarget) {
    mark(setPending, app.id, app.enabled);
    try {
      await setTarget.mutateAsync(app.id, target);
      feedback.showMessage(
        app.enabled ? `「${app.name}」已切换到 ${label(target)}` : `「${app.name}」将在开启代理时使用 ${label(target)}`,
        "success",
      );
    } catch {
      // Reported by the hook.
    } finally {
      mark(setPending, app.id, null);
    }
  }

  async function doRescan() {
    const before = new Set(list.map((a) => a.id));
    try {
      const after = (await rescan.mutateAsync()).filter((a) => a.installed);
      const found = after.filter((a) => !before.has(a.id));
      feedback.showMessage(
        before.size === 0
          ? `扫描完成，找到 ${after.length} 个 AI 应用`
          : found.length
            ? `扫描完成，清单已更新：新发现 ${found.map((a) => a.name).join("、")}`
            : "扫描完成，没有新应用",
        "success",
      );
    } catch {
      // Reported by the hook.
    }
  }

  const nodeApp = nodeReq ? find(nodeReq.id) : undefined;
  const conflictApp = conflict ? find(conflict.id) : undefined;
  const openApp = openId ? find(openId) : undefined;

  let body;
  if (apps.isPending) body = <SkeletonCards />;
  else if (apps.isError && !apps.data)
    body = (
      <Alert
        severity="error"
        action={
          <Button color="inherit" disabled={apps.isFetching} onClick={() => void apps.refetch()}>
            重试
          </Button>
        }
      >
        {`读取 AI 应用失败：${errorMessage(apps.error)}`}
      </Alert>
    );
  else if (list.length === 0)
    body = (
      <EmptyState
        icon={<AutoAwesomeOutlined />}
        title="没有找到已安装的 AI 应用"
        description="支持 ChatGPT、Claude、Cursor、VS Code 等常见应用。装在其他位置时，可以手动指定；也可以添加任意程序。"
        action={
          <Stack direction="row" spacing={1} sx={{ justifyContent: "center" }}>
            <Button variant="contained" onClick={() => setAdding(true)}>
              添加应用
            </Button>
            <Button variant="outlined" disabled={rescan.isPending} onClick={() => void doRescan()}>
              重新扫描
            </Button>
          </Stack>
        }
      />
    );
  else
    body = (
      <FixedCardGrid width={CARD_WIDTH} stretch sx={{ gap: 1.5 }}>
        {list.map((a) => {
          const line = nodeLine(a, {
            pending: a.id in pending || launching[a.id] === "proxy",
            launching: launching[a.id] === "start",
            label: a.target && m ? targetLabel(m, a.target) : null,
          });
          return (
            <AppCard
              key={a.id}
              app={a}
              line={line}
              tooltip={nodeTooltip(a, traffic?.per_listener_rate[aiRuleId(a.id)])}
              busy={a.id in launching}
              on={pending[a.id] ?? a.enabled}
              delay={delayOf(m, status.data?.delays, a.target)}
              onToggle={(on) => void (on ? run(a, { launch: false }) : turnOff(a))}
              onLaunch={() => void run(a, { launch: true })}
              onPickNode={() => setNodeReq({ id: a.id, mode: "pick" })}
              onOpen={() => setOpenId(a.id)}
            />
          );
        })}
      </FixedCardGrid>
    );

  return (
    <Stack spacing={2} sx={{ position: "relative" }}>
      {rescan.isPending && list.length > 0 && (
        <LinearProgress aria-label="正在重新扫描" sx={{ position: "absolute", top: -24, left: 0, right: 0, height: 3 }} />
      )}
      <Stack direction="row" spacing={2} sx={{ justifyContent: "space-between", alignItems: "center" }}>
        <Stack direction="row" spacing={1} sx={{ alignItems: "center" }}>
          <Typography variant="h5">AI 应用</Typography>
          <Tooltip title={<Box sx={{ whiteSpace: "pre-line" }}>{PAGE_INFO}</Box>} placement="bottom-start">
            <InfoOutlined aria-label="AI 应用说明" tabIndex={0} sx={{ fontSize: 20, color: "text.secondary" }} />
          </Tooltip>
        </Stack>
        <Stack direction="row" spacing={1} sx={{ alignItems: "center" }}>
          <Tooltip title="重新扫描">
            <span>
              <IconButton aria-label="重新扫描" disabled={rescan.isPending} onClick={() => void doRescan()}>
                <Refresh />
              </IconButton>
            </span>
          </Tooltip>
          <Button variant="outlined" startIcon={<Add />} onClick={() => setAdding(true)}>
            添加应用
          </Button>
        </Stack>
      </Stack>
      {proc.data && m && (
        <ComponentAlerts
          status={proc.data}
          enabled={m.process_routing.enabled}
          onExit={m.process_routing.on_routa_exit}
          copy={{
            notInstalled: missingFor
              ? `需要先安装分流组件，「${missingFor}」才能走代理`
              : "AI 应用的代理需要先安装分流组件（需要管理员授权），装好后才会生效。",
            install: "安装分流组件",
            paused: "进程分流已暂停，AI 应用的代理暂不生效。",
          }}
        />
      )}
      <Box>{body}</Box>
      {openApp && (
        <AiAppDialog
          key={openApp.id}
          app={openApp}
          onClose={() => setOpenId(null)}
          onLaunch={() => void run(openApp, { launch: true })}
        />
      )}
      {adding && <AddAiAppDialog onClose={() => setAdding(false)} />}
      {nodeReq && nodeApp && (
        <AiNodeDialog
          app={nodeApp}
          mode={nodeReq.mode}
          initial={nodeApp.target_valid ? nodeApp.target : null}
          onClose={() => setNodeReq(null)}
          onConfirm={(target) => {
            setNodeReq(null);
            if (nodeReq.mode === "pick") void pickNode(nodeApp, target);
            else void run(nodeApp, { launch: nodeReq.mode === "launch", target });
          }}
        />
      )}
      {conflict && conflictApp && (
        <AiConflictDialog
          app={conflictApp}
          conflicts={conflict.rules}
          launch={conflict.req.launch}
          onClose={() => setConflict(null)}
          onConfirm={() => {
            setConflict(null);
            void run(conflictApp, {
              ...conflict.req,
              disable: [...(conflict.req.disable ?? []), ...conflict.rules.map((r) => r.rule_id)],
              disabledNames: [...(conflict.req.disabledNames ?? []), ...conflict.rules.map((r) => r.rule_name)],
            });
          }}
        />
      )}
    </Stack>
  );
}

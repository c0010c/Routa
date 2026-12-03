import ChevronRight from "@mui/icons-material/ChevronRight";
import ExpandMore from "@mui/icons-material/ExpandMore";
import LanOutlined from "@mui/icons-material/LanOutlined";
import MemoryOutlined from "@mui/icons-material/MemoryOutlined";
import {
  Alert,
  Box,
  Button,
  ButtonBase,
  Chip,
  MenuItem,
  Paper,
  Stack,
  TextField,
  Tooltip,
  Typography,
} from "@mui/material";
import { useQuery } from "@tanstack/react-query";
import { useRef, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import {
  errorMessage,
  unwrap,
  useCoreControl,
  useModel,
  useResetTraffic,
  useSaveProxy,
  useStatus,
  useTestDelays,
  useTraffic,
} from "../../../src/api/client";
import { desktopApi, useDesktopMutation, type CaptureMode } from "../../../src/api/desktop";
import { commands, type Exit, type Listener, type Model } from "../../../src/bindings";
import { AdminRelaunchDialog } from "../../../src/components/AdminRelaunchDialog";
import { BusyLabel } from "../../../src/components/BusyLabel";
import { ConfirmDeleteDialog } from "../../../src/components/ConfirmDeleteDialog";
import { DelayText } from "../../../src/components/DelayText";
import { useInterface } from "../../../src/components/InterfaceProvider";
import { Onboarding } from "../../../src/components/Onboarding";
import { formatBytes, formatRate } from "../../../src/lib/format";
import { visibleListeners } from "../../../src/lib/hidden";
import { collectProblems } from "../../../src/lib/problems";
import { expandMembers, nodeLabel } from "../../../src/lib/refs";
import { ListenerDialog, newListener } from "../dialogs/ListenerDialog";
import { ListenerNodeDialog } from "../dialogs/NodeDialogs";
import { HelpTip } from "../ui/HelpTip";

const TYPE_TEXT = { Mixed: "混合", Http: "HTTP", Socks: "SOCKS5" } as const;
const STRATEGY_TEXT = {
  Select: "手动选择",
  UrlTest: "自动测速",
  Fallback: "故障转移",
  LoadBalance: "负载均衡",
} as const;

function proxyLabel(listener: Listener) {
  return `${listener.name} · ${TYPE_TEXT[listener.listener_type]} :${listener.port}`;
}

function nodeInfo(model: Model | undefined, listener: Listener | undefined) {
  if (!model) return { label: "正在读取节点…", strategy: "", valid: false, switchable: false };
  if (!listener) return { label: "尚未选择默认代理", strategy: "", valid: false, switchable: false };
  const exit = model.exits.find((e) => e.id === listener.exit);
  if (!exit) {
    return {
      label: listener.exit ? "出口已不存在" : "未配置出口",
      strategy: "",
      valid: false,
      switchable: false,
    };
  }
  if (exit.kind === "Direct") return { label: "直连", strategy: "直连出口", valid: true, switchable: false };
  if ("Node" in exit.kind) {
    const ref = exit.kind.Node.node;
    return {
      label: nodeLabel(model, ref),
      strategy: "固定节点",
      valid: expandMembers(model, [ref]).length > 0,
      switchable: true,
    };
  }
  const group = exit.kind.Group;
  const members = expandMembers(model, group.members);
  const selected = group.strategy === "Select" ? group.selected : null;
  return {
    label: selected ? nodeLabel(model, selected) : members.length ? "由内核自动选择" : "没有可用节点",
    strategy: STRATEGY_TEXT[group.strategy],
    valid: members.length > 0 && (!selected || expandMembers(model, [selected]).length > 0),
    switchable: group.strategy === "Select",
  };
}

function StatusCard({
  label,
  icon,
  value,
  color,
  hint,
  action,
  children,
}: {
  label: string;
  icon: ReactNode;
  value: string;
  color: string;
  hint?: string;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <Paper component="section" aria-label={label} sx={{ p: 2.25, minWidth: 0, minHeight: 156, display: "flex", flexDirection: "column" }}>
      <Stack direction="row" sx={{ alignItems: "center", justifyContent: "space-between", height: 24 }}>
        <Stack direction="row" spacing={0.75} sx={{ alignItems: "center", color: "text.secondary" }}>
          {icon}
          <Typography variant="body2">{label}</Typography>
          {hint && <HelpTip label={`${label}说明`}>{hint}</HelpTip>}
        </Stack>
        {action}
      </Stack>
      <Stack direction="row" spacing={1.25} sx={{ alignItems: "center", my: 1.25, minHeight: 30 }} aria-live="polite">
        <Box
          aria-hidden
          sx={{
            width: 9,
            height: 9,
            borderRadius: "50%",
            bgcolor: color,
            flex: "none",
          }}
        />
        <Typography sx={{ fontSize: 20, fontWeight: 600 }}>{value}</Typography>
      </Stack>
      <Box sx={{ mt: "auto", minHeight: 38, color: "text.secondary", typography: "caption" }}>{children}</Box>
    </Paper>
  );
}

export function OverviewPage() {
  const model = useModel(),
    status = useStatus(),
    tick = useTraffic(),
    reset = useResetTraffic(),
    test = useTestDelays();
  const ui = useInterface();
  const desktop = ui?.state;
  const bind = useDesktopMutation(desktopApi.bind),
    connect = useDesktopMutation(desktopApi.connect);
  const core = useCoreControl();
  const saveProxy = useSaveProxy();
  const [error, setError] = useState("");
  const [confirmReset, setConfirmReset] = useState(false);
  const [adminDialog, setAdminDialog] = useState(false);
  const [creating, setCreating] = useState<Listener | null>(null);
  const [switchingNode, setSwitchingNode] = useState<{ exitId: string; listenerName: string } | null>(null);
  const operation = useRef(false);

  const m = model.data,
    s = status.data;
  const desktopReady = !!desktop && !ui?.error;
  const dataReady = desktopReady && !!m && !!s && !model.error && !status.error;
  const busy = bind.isPending || connect.isPending || core.isPending;
  const requested = desktop?.requested;
  const defaultId = desktop?.preferences.listener_id;
  const listener = m?.listeners.find((l) => l.id === defaultId);
  const node = nodeInfo(m, listener);
  const connection = desktopReady && !status.error && s?.core === "Running" ? desktop.connection : null;
  const active = connection === "System" || connection === "Tun";
  const captureId = requested === "System" ? (desktop?.system_listener_id ?? defaultId) : defaultId;
  const captureListener = m?.listeners.find((l) => l.id === captureId);
  const captureNode = nodeInfo(m, captureListener);

  const groupExits = [listener, captureListener]
    .map((l) => m?.exits.find((e) => e.id === l?.exit))
    .filter((e): e is Exit => !!e && typeof e.kind === "object" && "Group" in e.kind);
  const names = [...new Set(groupExits.map((e) => e.name))];
  const groupNow = useQuery({
    queryKey: ["groupNow", ...names],
    queryFn: async () => unwrap(await commands.groupNow(names)),
    enabled: names.length > 0 && s?.core === "Running" && !status.error && !model.error,
    refetchInterval: 5000,
  });

  const currentNode = (l: Listener | undefined, fallback: string) => {
    const exit = m?.exits.find((e) => e.id === l?.exit);
    if (!exit || typeof exit.kind !== "object" || !("Group" in exit.kind)) return fallback;
    if (exit.kind.Group.strategy === "LoadBalance") return "按连接分配节点";
    if (s?.core !== "Running") return fallback;
    const now = groupNow.data?.[exit.name];
    if (!now) return fallback;
    const prefix = `${exit.name}/`;
    return now.startsWith(prefix) ? now.slice(prefix.length) : now;
  };

  const coreKind = s ? (typeof s.core === "object" ? "Crashed" : s.core) : undefined;
  const coreValue = status.error
    ? "状态未知"
    : !s
      ? "读取中…"
      : coreKind === "Running"
        ? "运行中"
        : coreKind === "Starting"
          ? "启动中"
          : coreKind === "Stopped"
            ? "已停止"
            : "已崩溃";

  const captureValue = !desktop || !s
    ? "读取中…"
    : active
      ? connection === "System"
        ? "系统代理已开启"
        : "TUN 已开启"
      : connect.isPending
        ? "切换中…"
        : requested === "System" || requested === "Tun"
          ? "尚未生效"
          : "未开启全局接管";

  const available = (m ? visibleListeners(m) : []).filter((l) => l.listener_type !== "Http" && !l.auth);
  const unavailableSelection = !!defaultId && !available.some((l) => l.id === defaultId);
  const validListener = !!listener?.user_enabled && node.valid && !unavailableSelection;

  const systemReason = !dataReady
    ? "请等待状态读取成功"
    : !validListener
      ? "请先选择可用的默认代理与节点"
      : listener?.listener_type !== "Mixed"
        ? "系统代理需要 Mixed 混合类型代理"
        : !["127.0.0.1", "0.0.0.0", "localhost"].includes(listener.listen)
          ? "系统代理需要监听本机 IPv4 地址"
          : "";
  const tunReason = !dataReady ? "请等待状态读取成功" : !validListener ? "请先选择可用的默认代理与节点" : "";

  const changeCapture = async (mode: CaptureMode) => {
    if (mode === "Tun" && requested !== "Tun" && !desktop?.is_admin) {
      setAdminDialog(true);
      return;
    }
    if (operation.current) return;
    operation.current = true;
    setError("");
    try {
      await connect.mutateAsync(requested === mode ? null : mode);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      operation.current = false;
    }
  };

  const traffic = tick ?? s?.traffic;
  const problems = m && s ? collectProblems(m, s) : [];
  const visible = m ? visibleListeners(m) : [];
  const effectiveCount = s && m ? s.effective_listeners.filter((id) => visible.some((v) => v.id === id)).length : 0;
  const nodeCount = m ? m.manual_nodes.length + m.subscriptions.reduce((n, x) => n + x.nodes.length, 0) : 0;
  const hasProxy = visible.some((l) => l.exit !== null);
  const defaultExit = m?.exits.find((e) => e.id === listener?.exit);
  const defaultDelay = defaultExit && s ? s.delays[defaultExit.name] : undefined;

  const quickStart = async () => {
    if (!m) return;
    const l = { ...newListener(visible), name: "直连代理" };
    await saveProxy.mutateAsync(l, { id: `proxy-${l.id}`, name: `代理-${l.id}`, interface: null, kind: "Direct" });
    await bind.mutateAsync(l.id);
  };

  return (
    <Stack spacing={2}>
      <Typography variant="h5">概览</Typography>

      {m && !hasProxy && !active && (
        <Onboarding
          nodes={nodeCount}
          proxyReady={validListener}
          systemReason={systemReason}
          busy={busy || saveProxy.isPending}
          onNewProxy={() => setCreating(newListener(visible))}
          onQuickStart={() => void quickStart().catch((e) => setError(errorMessage(e)))}
          onCapture={() => void changeCapture("System")}
        />
      )}

      {problems.length > 0 && (
        <Stack spacing={1}>
          {problems.map((p) => (
            <Alert key={p} severity="warning">
              {p}
            </Alert>
          ))}
        </Stack>
      )}

      <Box
        sx={{
          display: "grid",
          gridTemplateColumns: { xs: "1fr", sm: "minmax(0, .9fr) minmax(0, 1.25fr)" },
          gap: 1.75,
        }}
      >
        <StatusCard
          label="内核状态"
          icon={<MemoryOutlined sx={{ fontSize: 17 }} />}
          value={coreValue}
          color={
            coreKind === "Running"
              ? "success.main"
              : coreKind === "Crashed"
                ? "error.main"
                : coreKind === "Starting"
                  ? "warning.main"
                  : "text.disabled"
          }
          action={
            <Stack direction="row" spacing={0.5}>
              {(coreKind === "Stopped" || coreKind === "Crashed") && (
                <Button size="small" disabled={busy} onClick={() => core.start.mutate()}>
                  启动
                </Button>
              )}
              {coreKind === "Running" && (
                <>
                  <Button size="small" disabled={busy} onClick={() => core.restart.mutate()}>
                    重启
                  </Button>
                  <Button size="small" color="inherit" disabled={busy} onClick={() => core.stop.mutate()} sx={{ color: "text.secondary" }}>
                    停止
                  </Button>
                </>
              )}
            </Stack>
          }
        >
          <div>{m ? `mihomo · 控制端口 ${m.settings.controller_port}` : "正在读取配置…"}</div>
          <div>生效代理端口：{m && s ? `${effectiveCount} / ${visible.length}` : "—"}</div>
        </StatusCard>

        <StatusCard
          label="系统接管"
          icon={<LanOutlined sx={{ fontSize: 17 }} />}
          value={captureValue}
          color={active ? "primary.main" : requested ? "warning.main" : "text.disabled"}
          hint={"系统代理仅接管遵循系统代理的应用；TUN 通过虚拟网卡接管全局流量（需管理员权限）。\n关闭此处后，独立开启的「AI 应用」与「进程分流」规则仍继续工作。"}
          action={
            <Button size="small" component={Link} to="/diagnostics" sx={{ color: "text.secondary" }}>
              故障诊断
            </Button>
          }
        >
          {active && captureListener ? (
            <>
              <div>入口：{proxyLabel(captureListener)}</div>
              <div>当前出口：{currentNode(captureListener, captureNode.label)}</div>
            </>
          ) : (
            <>
              <div>系统代理与 TUN 均已关闭</div>
              <div>独立代理端口与已启用的进程分流规则仍正常转发</div>
            </>
          )}
        </StatusCard>
      </Box>

      <Box
        sx={{
          display: "grid",
          gridTemplateColumns: { xs: "repeat(2, minmax(0, 1fr))", md: "repeat(4, minmax(0, 1fr))" },
          gap: 1.5,
        }}
      >
        {[
          ["下载速率", traffic && s?.core === "Running" ? formatRate(traffic.total_rate.down) : "—"],
          ["上传速率", traffic && s?.core === "Running" ? formatRate(traffic.total_rate.up) : "—"],
          ["累计流量", traffic ? formatBytes(traffic.totals.total.up + traffic.totals.total.down) : "—"],
          ["活跃分流规则", m ? `${m.process_routing.rules.filter((r) => r.user_enabled).length} 条启用` : "—"],
        ].map(([label, value]) => (
          <Paper key={label} sx={{ p: 1.75, minWidth: 0 }}>
            <Stack direction="row" sx={{ alignItems: "center", justifyContent: "space-between", minHeight: 22 }}>
              <Typography variant="caption" color="text.secondary">
                {label}
              </Typography>
              {label === "累计流量" && (
                <Button
                  size="small"
                  sx={{ minWidth: 0, px: 0.5, py: 0, fontSize: 12 }}
                  disabled={!traffic || reset.isPending}
                  onClick={() => setConfirmReset(true)}
                >
                  清零
                </Button>
              )}
            </Stack>
            <Typography variant="h6" sx={{ fontVariantNumeric: "tabular-nums", mt: 0.25 }}>
              {value}
            </Typography>
          </Paper>
        ))}
      </Box>

      <Paper component="section" aria-label="快捷连接与接管设置" sx={{ p: 2.5 }}>
        <Stack spacing={2}>
          <Stack direction="row" sx={{ justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 1 }}>
            <Typography variant="subtitle1" sx={{ fontWeight: 600 }}>
              默认代理与全局接管
            </Typography>
            <Button size="small" component={Link} to="/listeners" endIcon={<ChevronRight fontSize="small" />}>
              管理全部代理端口
            </Button>
          </Stack>

          <Box
            sx={{
              display: "grid",
              gridTemplateColumns: { xs: "1fr", md: "minmax(0, 1fr) minmax(0, 1.15fr)" },
              gap: 2,
              alignItems: "stretch",
            }}
          >
            <TextField
              select
              label="默认代理端口"
              value={defaultId ?? ""}
              disabled={!dataReady || !!requested || busy}
              helperText={requested ? "开启系统接管期间锁定默认端口，关闭后可更换" : "用于开启系统代理或 TUN 虚拟网卡"}
              onChange={(e) => void bind.mutateAsync(e.target.value).catch((err) => setError(errorMessage(err)))}
            >
              <MenuItem value="" disabled>
                {available.length ? "选择代理端口" : "暂无可用代理"}
              </MenuItem>
              {available.map((l) => (
                <MenuItem key={l.id} value={l.id}>
                  {proxyLabel(l)}
                </MenuItem>
              ))}
            </TextField>

            <Paper
              sx={{
                px: 2,
                py: 1.25,
                bgcolor: "background.default",
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 1.5,
                minHeight: 58,
              }}
            >
              <Box sx={{ minWidth: 0, flex: 1 }}>
                <Stack direction="row" spacing={0.75} sx={{ alignItems: "center" }}>
                  <Typography variant="caption" color="text.secondary">
                    当前出口节点
                  </Typography>
                  {node.strategy && <Chip size="small" label={node.strategy} sx={{ height: 18, fontSize: 11 }} />}
                </Stack>
                {listener && defaultExit && node.switchable ? (
                  <ButtonBase
                    onClick={() => setSwitchingNode({ exitId: defaultExit.id, listenerName: listener.name })}
                    sx={{
                      mt: 0.25,
                      borderRadius: 0.75,
                      px: 0.5,
                      ml: -0.5,
                      color: "primary.main",
                      display: "inline-flex",
                      alignItems: "center",
                      gap: 0.5,
                      maxWidth: "100%",
                      "&:hover": { bgcolor: "action.hover" },
                    }}
                  >
                    <Typography noWrap sx={{ fontWeight: 600, fontSize: 16 }}>
                      {currentNode(listener, node.label)}
                    </Typography>
                    <ExpandMore sx={{ fontSize: 16 }} />
                  </ButtonBase>
                ) : (
                  <Typography noWrap sx={{ fontWeight: 600, fontSize: 15, mt: 0.25 }}>
                    {currentNode(listener, node.label)}
                  </Typography>
                )}
              </Box>
              {defaultExit && (
                <Tooltip title="点击重新测量默认代理延迟">
                  <ButtonBase
                    disabled={test.isPending || s?.core !== "Running"}
                    onClick={() => void test.mutateAsync([defaultExit.name]).catch(() => {})}
                    sx={{ px: 1, py: 0.5, borderRadius: 1, "&:hover": { bgcolor: "action.hover" } }}
                  >
                    <DelayText
                      result={defaultDelay}
                      pending={test.isPending}
                      running={s?.core === "Running"}
                      variant="card"
                      tooltip={false}
                      emptyText="测速"
                    />
                  </ButtonBase>
                </Tooltip>
              )}
            </Paper>
          </Box>

          <Stack
            direction="row"
            sx={{
              justifyContent: "space-between",
              alignItems: "center",
              flexWrap: "wrap",
              gap: 1.5,
              pt: 0.5,
            }}
          >
            <Stack direction="row" spacing={1.25} sx={{ alignItems: "center", flexWrap: "wrap" }}>
              {(["System", "Tun"] as const).map((mode) => {
                const closing = requested === mode;
                const reason = closing ? "" : mode === "System" ? systemReason : tunReason;
                const name = mode === "System" ? "系统代理" : "TUN";
                const isPrimary = !requested && mode === "System";
                return (
                  <Tooltip key={mode} title={reason}>
                    <span>
                      <Button
                        variant={isPrimary ? "contained" : "outlined"}
                        color="primary"
                        aria-pressed={connection === mode}
                        disabled={!desktopReady || busy || !!reason || (!closing && coreKind === "Starting")}
                        onClick={() => void changeCapture(mode)}
                        sx={
                          closing
                            ? {
                                borderColor: "primary.main",
                                color: "primary.main",
                                bgcolor: "action.selected",
                              }
                            : undefined
                        }
                      >
                        <BusyLabel
                          busy={connect.isPending && connect.variables === (closing ? null : mode)}
                          idle={
                            closing
                              ? `关闭${mode === "Tun" ? " TUN" : name}`
                              : `开启${mode === "Tun" ? " TUN" : name}${mode === "Tun" && desktop && !desktop.is_admin ? " (需管理员)" : ""}`
                          }
                          pending={`正在${closing ? "关闭" : "开启"}${name}…`}
                        />
                      </Button>
                    </span>
                  </Tooltip>
                );
              })}
            </Stack>

            <Stack direction="row" spacing={1} sx={{ alignItems: "center" }}>
              <Typography variant="caption" color="text.secondary">
                只想代理特定软件？
              </Typography>
              <Button size="small" component={Link} to="/ai-apps">
                AI 应用
              </Button>
              <Button size="small" component={Link} to="/process-routing">
                进程分流
              </Button>
            </Stack>
          </Stack>

          {error && <Alert severity="error">{error}</Alert>}
        </Stack>
      </Paper>

      {creating && (
        <ListenerDialog
          listener={creating}
          onClose={() => setCreating(null)}
          onSaved={(l) => void bind.mutateAsync(l.id).catch((e) => setError(errorMessage(e)))}
        />
      )}
      {switchingNode && (
        <ListenerNodeDialog
          exitId={switchingNode.exitId}
          listenerName={switchingNode.listenerName}
          onClose={() => setSwitchingNode(null)}
          onSwitched={() => {
            if (defaultExit) void test.mutateAsync([defaultExit.name]).catch(() => {});
          }}
        />
      )}
      {adminDialog && <AdminRelaunchDialog onClose={() => setAdminDialog(false)} />}
      {confirmReset && (
        <ConfirmDeleteDialog
          title="清零流量"
          confirmLabel="清零"
          text="确定清零累计流量统计吗？"
          onConfirm={() => reset.mutateAsync()}
          onClose={() => setConfirmReset(false)}
        />
      )}
    </Stack>
  );
}

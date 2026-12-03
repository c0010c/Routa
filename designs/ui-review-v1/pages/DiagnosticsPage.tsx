import ArrowBackOutlined from "@mui/icons-material/ArrowBackOutlined";
import ContentCopyOutlined from "@mui/icons-material/ContentCopyOutlined";
import RefreshOutlined from "@mui/icons-material/RefreshOutlined";
import { Alert, Box, Button, IconButton, Paper, Stack, Typography } from "@mui/material";
import { useNavigate } from "react-router-dom";
import { useModel, useOpenLogDir, useStatus } from "../../../src/api/client";
import type { CaptureMode } from "../../../src/api/desktop";
import { useProcRouteStatus } from "../../../src/api/procroute";
import type { ComponentState } from "../../../src/bindings";
import { useApplyResult } from "../../../src/components/ApplyResultSnackbar";
import { useInterface } from "../../../src/components/InterfaceProvider";

function formatCapture(mode: CaptureMode | null | undefined): { text: string; tone: string } {
  switch (mode) {
    case "System":
      return { text: "系统代理已开启", tone: "success.main" };
    case "Tun":
      return { text: "TUN 虚拟网卡已开启", tone: "success.main" };
    case "Apps":
      return { text: "指定应用代理已开启", tone: "success.main" };
    default:
      return { text: "未开启全局接管", tone: "text.disabled" };
  }
}

function formatComponent(c: ComponentState | undefined): { text: string; tone: string } {
  if (!c) return { text: "正在读取…", tone: "text.disabled" };
  if (typeof c === "object" && "Error" in c) {
    return { text: `服务异常（${c.Error.message}）`, tone: "error.main" };
  }
  switch (c) {
    case "Running":
      return { text: "运行正常", tone: "success.main" };
    case "Stopped":
      return { text: "已停止", tone: "warning.main" };
    case "NotInstalled":
      return { text: "尚未安装", tone: "text.disabled" };
    case "NeedsUpdate":
      return { text: "版本待更新", tone: "warning.main" };
    case "OwnedByOtherUser":
      return { text: "被其他 Windows 账户占用", tone: "warning.main" };
    default:
      return { text: "状态未知", tone: "warning.main" };
  }
}

/**
 * Upgraded DiagnosticsPage:
 * 1. Fixes raw English enum leaks ("System", "Running", "NeedsUpdate" -> localized Chinese + status dots).
 * 2. Always includes a Back button so navigating from Overview or Settings never strands the user.
 * 3. Adds 1-click "复制诊断摘要" for easy troubleshooting / GitHub issue reporting.
 */
export function DiagnosticsPage() {
  const navigate = useNavigate();
  const model = useModel(),
    status = useStatus(),
    routing = useProcRouteStatus(),
    logs = useOpenLogDir();
  const ui = useInterface();
  const notify = useApplyResult();

  const st = status.data,
    p = ui?.state?.preferences,
    l = model.data?.listeners.find((x) => x.id === p?.listener_id);

  const coreItem = !st
    ? { text: "正在读取…", tone: "text.disabled" }
    : st.core === "Running"
      ? { text: "运行中", tone: "success.main" }
      : st.core === "Starting"
        ? { text: "启动中", tone: "warning.main" }
        : st.core === "Stopped"
          ? { text: "已停止", tone: "text.disabled" }
          : { text: "异常退出", tone: "error.main" };

  const listenerEffective =
    !l ? { text: "尚未绑定默认代理", tone: "text.disabled" } : st?.effective_listeners.includes(l.id)
      ? { text: `已生效（${l.name} · ${l.listen}:${l.port}）`, tone: "success.main" }
      : { text: `未生效（${l.name} · ${l.listen}:${l.port}）`, tone: "warning.main" };

  const conflicts =
    st?.failed_listeners
      .filter((x) => !model.data?.listeners.some((h) => h.hidden && h.id === x.id))
      .map((x) => `${x.name} (:${x.port})`) ?? [];

  const captureItem = formatCapture(ui?.state?.connection);
  const componentItem = formatComponent(routing.data?.component);

  const rows: { label: string; value: string; tone?: string }[] = [
    { label: "mihomo 内核状态", value: coreItem.text, tone: coreItem.tone },
    { label: "默认代理端口", value: listenerEffective.text, tone: listenerEffective.tone },
    {
      label: "端口冲突检查",
      value: conflicts.length ? `发现冲突：${conflicts.join("、")}` : "正常，未发现端口冲突",
      tone: conflicts.length ? "error.main" : "success.main",
    },
    { label: "系统接管状态", value: captureItem.text, tone: captureItem.tone },
    { label: "进程分流服务 (RoutaProcSvc)", value: componentItem.text, tone: componentItem.tone },
    {
      label: "当前运行权限",
      value: ui?.state?.is_admin ? "管理员权限（支持开启 TUN）" : "标准用户权限（开启 TUN 时需提权重启）",
    },
  ];

  const copySummary = async () => {
    const text = rows.map((r) => `${r.label}：${r.value}`).join("\n");
    try {
      await navigator.clipboard.writeText(text);
      notify.showMessage("诊断摘要已复制到剪贴板", "success");
    } catch {
      notify.showError("复制失败，请直接框选文字复制");
    }
  };

  return (
    <Stack spacing={2.5} sx={{ maxWidth: 760 }}>
      <Stack direction="row" spacing={1} sx={{ alignItems: "center" }}>
        <IconButton aria-label="返回上一页" onClick={() => (window.history.length > 1 ? navigate(-1) : navigate("/"))}>
          <ArrowBackOutlined />
        </IconButton>
        <Typography variant="h5">故障诊断</Typography>
      </Stack>

      {[st?.startup_error, st?.save_error, ui?.state?.error]
        .filter(Boolean)
        .map((text, i) => (
          <Alert key={i} severity="error">
            {text}
          </Alert>
        ))}

      <Paper data-selectable="true">
        {rows.map((r, idx) => (
          <Stack
            key={r.label}
            direction="row"
            spacing={2}
            sx={{
              px: 2.25,
              py: 1.75,
              borderBottom: idx === rows.length - 1 ? 0 : 1,
              borderColor: "divider",
              justifyContent: "space-between",
              alignItems: "center",
              flexWrap: "wrap",
            }}
          >
            <Typography sx={{ fontWeight: 500 }}>{r.label}</Typography>
            <Stack direction="row" spacing={1} sx={{ alignItems: "center" }}>
              {r.tone && <Box sx={{ width: 8, height: 8, borderRadius: "50%", bgcolor: r.tone, flexShrink: 0 }} />}
              <Typography color="text.secondary">{r.value}</Typography>
            </Stack>
          </Stack>
        ))}
      </Paper>

      <Stack direction="row" spacing={1.25} sx={{ flexWrap: "wrap" }}>
        <Button
          variant="contained"
          startIcon={<RefreshOutlined />}
          onClick={() => {
            void model.refetch();
            void status.refetch();
            void routing.refetch();
            ui?.retry();
          }}
        >
          重新检查
        </Button>
        <Button variant="outlined" startIcon={<ContentCopyOutlined />} onClick={() => void copySummary()}>
          复制诊断摘要
        </Button>
        <Button variant="outlined" onClick={() => logs.mutate()} disabled={logs.isPending}>
          打开日志目录
        </Button>
      </Stack>
    </Stack>
  );
}

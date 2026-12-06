import { useMemo, useState, type ReactNode } from "react";
import { Button, Card, Toast, Typography } from "@douyinfe/semi-ui-19";
import { IconArrowLeft } from "@douyinfe/semi-icons";
import { useNavigate } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { useCoreControl, useModel, useOpenLogDir, useStatus } from "../api/client";
import { useDesktopState } from "../api/desktop";
import {
  useProcRouteInstall,
  useProcRouteRetry,
  useProcRouteStatus,
} from "../api/procroute";
import { serviceLabel, tunLabel, guardLabel } from "../lib/routingStatus";
import { resolveDefaultListenerId } from "../lib/overviewModel";
import { getLastNonDiagRoute } from "../components/AppShell";
import { CoreActionGroup } from "../components/OverviewShared";
import { PageFrame } from "../components/Primitives";

interface DiagRow {
  label: string;
  value: string;
  tone: "ok" | "warn" | "err" | "neutral";
  action?: ReactNode;
}

const TONE_STYLES = {
  ok: { dot: "#12A150", text: "#0F7B0F", bg: "transparent", border: "transparent" },
  warn: { dot: "#D97706", text: "#B45309", bg: "#fffbeb", border: "#fde68a" },
  err: { dot: "#C42B1C", text: "#B91C1C", bg: "#fef2f2", border: "#fecaca" },
  neutral: { dot: "#94A3B8", text: "#647082", bg: "transparent", border: "transparent" },
} as const;

export function DiagnosticsPage() {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { data: model } = useModel();
  const { data: status } = useStatus();
  const { data: desktop } = useDesktopState();
  const { data: procStatus } = useProcRouteStatus();
  const coreCtrl = useCoreControl();
  const openLogDir = useOpenLogDir();
  const installComp = useProcRouteInstall();
  const retryComp = useProcRouteRetry();

  const [checking, setChecking] = useState(false);

  const backRoute = getLastNonDiagRoute();
  const backPath = backRoute.path;
  const backName = backRoute.label;

  const core = status?.core;
  const component = procStatus?.component;
  const connectionMode = desktop?.connection ?? null;
  const listeners = useMemo(() => (model?.listeners ?? []), [model]);
  const effectiveIds = useMemo(
    () => new Set(status?.effective_listeners ?? []),
    [status],
  );

  const defaultListenerId = resolveDefaultListenerId(desktop);
  const listener = listeners.find((l) => l.id === defaultListenerId) ?? listeners[0];
  const conflictListener = status?.failed_listeners[0];

  const captureLabel =
    connectionMode === "System"
      ? "系统代理已开启"
      : connectionMode === "Tun"
        ? "TUN 虚拟网卡已开启"
        : status?.tun_mode === "Auto" ? "应用分流正在使用 TUN" : "未开启（仅本地端口）";

  const componentBusy = installComp.isPending || retryComp.isPending;
  const corePendingAction: "start" | "stop" | "restart" | null = coreCtrl.start.isPending
    ? "start"
    : coreCtrl.stop.isPending
      ? "stop"
      : coreCtrl.restart.isPending
        ? "restart"
        : null;
  const blockingCount = useMemo(
    () =>
      (model?.process_routing.rules ?? []).filter(
        (r) => r.user_enabled && r.on_fault === "Block",
      ).length,
    [model],
  );
  const coreVersionLabel = status?.core_version
    ? /^\d/.test(status.core_version)
      ? `v${status.core_version}`
      : status.core_version
    : "v1.19.33";
  const controllerPort = model?.settings.controller_port ?? 9090;

  const listenerEffective = Boolean(
    listener && core === "Running" && listener.user_enabled && effectiveIds.has(listener.id),
  );

  const coreStateText =
    core === "Running"
      ? "运行正常"
      : core === "Starting"
        ? "启动中…"
        : !core || core === "Stopped"
          ? "已停止"
          : "异常退出";

  const rows: DiagRow[] = [
    {
      label: "mihomo 内核",
      value: `${coreStateText}（${coreVersionLabel} · :${controllerPort}）`,
      tone: core === "Running" ? "ok" : core === "Starting" ? "warn" : "err",
      action: (
        <CoreActionGroup
          core={core}
          pendingAction={corePendingAction}
          blockingCount={blockingCount}
          onStart={() => coreCtrl.start.mutate()}
          onRestart={() => coreCtrl.restart.mutate()}
          onStop={() => coreCtrl.stop.mutate()}
        />
      ),
    },
    {
      label: "默认接管入口",
      value: listener ? `${listener.name}（${listener.listen}:${listener.port}）` : "尚未绑定",
      tone: listener ? "ok" : "warn",
    },
    {
      label: "入口监听生效状态",
      value: listenerEffective ? "已生效" : "未生效",
      tone: listenerEffective ? "ok" : "warn",
    },
    {
      label: "本地端口冲突检查",
      value: conflictListener ? `端口 ${conflictListener.port} 冲突` : "无冲突",
      tone: conflictListener ? "err" : "ok",
    },
    {
      label: "系统代理 / TUN",
      value: captureLabel,
      tone: connectionMode ? "ok" : "neutral",
    },
    {
      label: "TUN 网卡", value: tunLabel(procStatus), tone: procStatus?.tun_ready ? "ok" : "neutral",
    },
    {
      label: "系统级阻断", value: guardLabel(procStatus?.guard_state),
      tone: typeof procStatus?.guard_state === "object" ? "warn" : procStatus?.guard_state === "Active" ? "ok" : "neutral",
    },
    {
      label: "TUN 路由冲突", value: status?.tun_route_warning ?? (procStatus?.guard_state === "Unsupported" ? "本平台不支持" : status ? "未发现冲突" : "检测中…"),
      tone: status?.tun_route_warning ? "warn" : "neutral",
    },
    {
      label: "服务组件",
      value: serviceLabel(component),
      tone:
        component === "Running"
          ? "ok"
          : typeof component === "object" && component !== null
            ? "err"
            : "warn",
      action:
        procStatus?.guard_state !== "Unsupported" && component && component !== "Running" && component !== "OwnedByOtherUser" ? (
          <Button
            size="small"
            theme="light"
            type="warning"
            loading={componentBusy}
            onClick={() =>
              component === "Stopped" || (typeof component === "object" && component !== null)
                ? retryComp.mutate()
                : installComp.mutate()
            }
          >
            {component === "Stopped" ? "启动组件" : "立即修复"}
          </Button>
        ) : undefined,
    },
  ];

  const handleRecheck = async () => {
    setChecking(true);
    try {
      await Promise.all([
        qc.refetchQueries({ queryKey: ["model"] }),
        qc.refetchQueries({ queryKey: ["status"] }),
        qc.refetchQueries({ queryKey: ["procroute"] }),
        qc.refetchQueries({ queryKey: ["desktop"] }),
      ]);
      Toast.success({
        content: "诊断检查已完成，当前状态已更新",
        duration: 1.6,
        showClose: false,
      });
    } finally {
      setChecking(false);
    }
  };

  return (
    <PageFrame
      maxWidth={680}
      title={
        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          <Button
            size="small"
            icon={<IconArrowLeft size="small" />}
            onClick={() => navigate(backPath)}
          >
            返回{backName}
          </Button>
          <Typography.Title heading={3} style={{ margin: 0, lineHeight: 1.25 }}>
            故障诊断
          </Typography.Title>
        </div>
      }
    >
      <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
        <Card
          bodyStyle={{ padding: 0 }}
          style={{ borderRadius: 12, border: "1px solid #e5e8ef", overflow: "hidden" }}
        >
          {rows.map((r, i) => {
            const st = TONE_STYLES[r.tone];
            const isPill = r.tone === "warn" || r.tone === "err";
            return (
              <div
                key={r.label}
                style={{
                  padding: "13px 18px",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 12,
                  borderTop: i > 0 ? "1px solid #eef1f6" : "none",
                }}
              >
                <Typography.Text strong style={{ color: "#0B1B33", fontSize: 13.5 }}>
                  {r.label}
                </Typography.Text>

                <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                  <span
                    className="tabular-nums"
                    style={{
                      display: "inline-flex",
                      alignItems: "center",
                      gap: 6,
                      fontSize: 13,
                      fontWeight: r.tone === "neutral" ? 400 : 600,
                      color: st.text,
                      background: st.bg,
                      border: isPill ? `1px solid ${st.border}` : "none",
                      borderRadius: 999,
                      padding: isPill ? "2px 10px" : 0,
                    }}
                  >
                    <span
                      style={{
                        width: 7,
                        height: 7,
                        borderRadius: "50%",
                        background: st.dot,
                        flexShrink: 0,
                      }}
                    />
                    <span>{r.value}</span>
                  </span>
                  {r.action}
                </div>
              </div>
            );
          })}
        </Card>

        <div style={{ display: "flex", gap: 10 }}>
          <Button
            theme="solid"
            type="primary"
            loading={checking}
            onClick={() => void handleRecheck()}
          >
            重新检查
          </Button>
          <Button onClick={() => openLogDir.mutate()}>
            打开内核日志目录
          </Button>
        </div>
      </div>
    </PageFrame>
  );
}

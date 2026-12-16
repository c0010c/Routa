import { useMemo, useState, type ReactNode } from "react";
import { Button, Card, Toast, Typography } from "@douyinfe/semi-ui-19";
import { IconArrowLeft, IconArrowRight } from "@douyinfe/semi-icons";
import { useTranslation } from "react-i18next";
import { isRtlLocale } from "../i18n";
import { useNavigate } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { formatBackendText, useCoreControl, useModel, useOpenLogDir, useStatus } from "../api/client";
import { useDesktopState } from "../api/desktop";
import {
  useProcRouteInstall,
  useProcRouteRetry,
  useProcRouteStatus,
} from "../api/procroute";
import { serviceLabel, tunLabel, guardLabel } from "../lib/routingStatus";
import { resolveDesktopCapabilities } from "../lib/processRule";
import { resolveDefaultListenerId } from "../lib/overviewModel";
import { getLastNonDiagRoute } from "../components/AppShell";
import { CoreActionGroup } from "../components/OverviewShared";
import { PageFrame } from "../components/Primitives";

interface DiagRow {
  id: string;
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
  const { t, i18n } = useTranslation("diagnostics");
  const rtl = isRtlLocale(i18n.language);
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
  const effectiveCaps = resolveDesktopCapabilities(desktop?.capabilities);
  const tunSupported =
    effectiveCaps?.tun ?? procStatus?.guard_state !== "Unsupported";
  const processRoutingSupported =
    effectiveCaps?.process_routing ?? procStatus?.guard_state !== "Unsupported";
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
      ? t("capture.system")
      : connectionMode === "Tun"
        ? t("capture.tun")
        : status?.tun_mode === "Auto"
          ? t("capture.autoTun")
          : t("capture.off");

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
      ? t("core.running")
      : core === "Starting"
        ? t("core.starting")
        : !core || core === "Stopped"
          ? t("core.stopped")
          : t("core.crashed");

  const rows: DiagRow[] = [
    {
      id: "core",
      label: t("rows.coreLabel"),
      value: t("rows.coreValue", {
        state: coreStateText,
        version: coreVersionLabel,
        port: controllerPort,
      }),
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
      id: "default-entry",
      label: t("rows.defaultEntryLabel"),
      value: listener
        ? t("rows.defaultEntryValue", {
            name: listener.name,
            listen: listener.listen,
            port: listener.port,
          })
        : t("rows.defaultEntryUnbound"),
      tone: listener ? "ok" : "warn",
    },
    {
      id: "entry-status",
      label: t("rows.entryStatusLabel"),
      value: listenerEffective ? t("rows.effective") : t("rows.notEffective"),
      tone: listenerEffective ? "ok" : "warn",
    },
    {
      id: "port-conflict",
      label: t("rows.portConflictLabel"),
      value: conflictListener
        ? t("rows.portConflictFound", { port: conflictListener.port })
        : t("rows.portConflictNone"),
      tone: conflictListener ? "err" : "ok",
    },
    {
      id: "capture",
      label: t("rows.captureLabel"),
      value: captureLabel,
      tone: connectionMode ? "ok" : "neutral",
    },
    {
      id: "tun-adapter",
      label: t("rows.tunAdapterLabel"),
      value: tunLabel(procStatus),
      tone: procStatus?.tun_ready ? "ok" : "neutral",
    },
    {
      id: "guard",
      label: t("rows.guardLabel"),
      value: guardLabel(procStatus?.guard_state),
      tone: typeof procStatus?.guard_state === "object" ? "warn" : procStatus?.guard_state === "Active" ? "ok" : "neutral",
    },
    {
      id: "tun-route-conflict",
      label: t("rows.tunRouteConflictLabel"),
      value:
        (status?.tun_route_warning ? formatBackendText(status.tun_route_warning) : null) ??
        (!tunSupported
          ? t("rows.unsupported")
          : status
            ? t("rows.noRouteConflict")
            : t("rows.checking")),
      tone: status?.tun_route_warning ? "warn" : "neutral",
    },
    {
      id: "service",
      label: t("rows.serviceLabel"),
      value: serviceLabel(component),
      tone:
        component === "Running"
          ? "ok"
          : typeof component === "object" && component !== null
            ? "err"
            : "warn",
      action:
        processRoutingSupported && component && component !== "Running" && component !== "OwnedByOtherUser" ? (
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
            {component === "Stopped" ? t("actions.startComponent") : t("actions.repairNow")}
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
        content: t("toast.rechecked"),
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
            icon={rtl ? <IconArrowRight size="small" /> : <IconArrowLeft size="small" />}
            onClick={() => navigate(backPath)}
          >
            {t("actions.backTo", { name: backName })}
          </Button>
          <Typography.Title heading={3} style={{ margin: 0, lineHeight: 1.25 }}>
            {t("pageTitle")}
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
                key={r.id}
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
            {t("actions.recheck")}
          </Button>
          <Button onClick={() => openLogDir.mutate()}>
            {t("actions.openLogDir")}
          </Button>
        </div>
      </div>
    </PageFrame>
  );
}

import { useState } from "react";
import { Button, Popover, Spin, Tag, Tooltip, Typography } from "@douyinfe/semi-ui-19";
import {
  IconAlertTriangle,
  IconCheckCircleStroked,
  IconChevronDown,
  IconPlay,
  IconRefresh,
  IconStop,
} from "@douyinfe/semi-icons";
import { Link, useNavigate } from "react-router-dom";
import type { CaptureMode, CoreState, DesktopState, ProxyMode, RuntimeStatus } from "../bindings";
import type { OverviewProblem } from "../lib/overviewModel";
import { getWindowBodyContainer } from "./Primitives";

export function ProblemsCapsule({
  problems,
  compact = false,
  onCoreAction,
  onRetrySubscription,
  onResolvePortConflict,
}: {
  problems: OverviewProblem[];
  compact?: boolean;
  onCoreAction: (action: "start" | "restart") => void;
  onRetrySubscription: (id: string) => Promise<void>;
  onResolvePortConflict?: (listenerId: string) => Promise<void>;
}) {
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);

  const hasError = problems.some((p) => p.severity === "error");

  if (problems.length === 0) {
    return (
      <Tag
        size="large"
        color="green"
        shape="circle"
        prefixIcon={<IconCheckCircleStroked size="small" />}
        style={{
          height: 28,
          padding: "0 11px",
          fontWeight: 500,
          flexShrink: 0,
        }}
      >
        {compact ? "运行健康" : "运行健康 · 无异常"}
      </Tag>
    );
  }

  const primary = problems[0];

  const handleAction = async (p: OverviewProblem) => {
    if (p.category === "core") {
      onCoreAction(p.id === "core-crashed" ? "restart" : "start");
      setOpen(false);
      return;
    }
    if (p.subscriptionId) {
      setBusyId(p.id);
      try {
        await onRetrySubscription(p.subscriptionId);
      } finally {
        setBusyId(null);
      }
      return;
    }
    if (p.listenerId && onResolvePortConflict) {
      setBusyId(p.id);
      try {
        await onResolvePortConflict(p.listenerId);
      } finally {
        setBusyId(null);
      }
      return;
    }
    if (p.targetPath) {
      setOpen(false);
      navigate(p.targetPath);
    }
  };

  return (
    <Popover
      visible={open}
      onVisibleChange={setOpen}
      trigger="click"
      position="topRight"
      getPopupContainer={getWindowBodyContainer}
      content={
        <div style={{ width: 350, padding: 14, display: "flex", flexDirection: "column", gap: 10 }}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
            <Typography.Text strong style={{ fontSize: 13.5 }}>
              运行提醒（{problems.length}）
            </Typography.Text>
            <Button
              size="small"
              theme="borderless"
              onClick={() => {
                setOpen(false);
                navigate("/diagnostics");
              }}
            >
              故障诊断
            </Button>
          </div>

          <div
            style={{
              display: "flex",
              flexDirection: "column",
              gap: 8,
              maxHeight: 260,
              overflowY: "auto",
            }}
          >
            {problems.map((p) => (
              <div
                key={p.id}
                style={{
                  padding: "10px 12px",
                  borderRadius: "var(--semi-border-radius-medium)",
                  background:
                    p.severity === "error"
                      ? "var(--semi-color-danger-light-default)"
                      : "var(--semi-color-warning-light-default)",
                  border: `1px solid ${
                    p.severity === "error"
                      ? "var(--semi-color-danger-light-active)"
                      : "var(--semi-color-warning-light-active)"
                  }`,
                  display: "flex",
                  alignItems: "flex-start",
                  justifyContent: "space-between",
                  gap: 10,
                }}
              >
                <div style={{ minWidth: 0, flex: 1 }}>
                  <Typography.Text
                    strong
                    style={{
                      display: "block",
                      fontSize: 13,
                      color:
                        p.severity === "error"
                          ? "var(--semi-color-danger-active)"
                          : "var(--semi-color-warning-active)",
                    }}
                  >
                    {p.title}
                  </Typography.Text>
                  <Typography.Text
                    type="secondary"
                    size="small"
                    style={{
                      display: "block",
                      marginTop: 2,
                      lineHeight: 1.45,
                      wordBreak: "break-word",
                    }}
                  >
                    {p.detail}
                  </Typography.Text>
                </div>
                <Button
                  size="small"
                  loading={busyId === p.id}
                  theme={p.severity === "error" ? "solid" : "light"}
                  type={p.severity === "error" ? "danger" : "warning"}
                  style={{ flexShrink: 0 }}
                  onClick={() => void handleAction(p)}
                >
                  {p.actionLabel}
                </Button>
              </div>
            ))}
          </div>
        </div>
      }
    >
      <span style={{ display: "inline-flex", flexShrink: 0 }}>
        <Button
          size="small"
          theme="light"
          type={hasError ? "danger" : "warning"}
          icon={<IconAlertTriangle size="small" />}
          style={{
            height: 28,
            padding: "0 10px",
            borderRadius: 999,
            maxWidth: compact ? 200 : 300,
            fontWeight: 600,
          }}
        >
          <span
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 4,
              minWidth: 0,
              maxWidth: compact ? 150 : 250,
            }}
          >
            <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
              {problems.length === 1
                ? compact
                  ? "1 项注意"
                  : `1 项注意 · ${primary.title}`
                : `${problems.length} 项提醒`}
            </span>
            <IconChevronDown size="extra-small" style={{ flexShrink: 0, opacity: 0.7 }} />
          </span>
        </Button>
      </span>
    </Popover>
  );
}

export function CoreActionGroup({
  core,
  pendingAction,
  blockingCount,
  onStart,
  onRestart,
  onStop,
}: {
  core: CoreState | undefined;
  pendingAction?: "start" | "stop" | "restart" | null;
  blockingCount: number;
  onStart: () => void;
  onRestart: () => void;
  onStop: () => void;
}) {
  const [confirmStop, setConfirmStop] = useState(false);

  const statusLabel =
    core === "Starting" || pendingAction === "start"
      ? "启动中…"
      : pendingAction === "stop"
        ? "停止中…"
        : pendingAction === "restart"
          ? "重启中…"
          : null;

  if (statusLabel) {
    return (
      <div style={{ display: "inline-flex", alignItems: "center", gap: 6, height: 28 }}>
        <Spin size="small" />
        <Typography.Text type="secondary" size="small">
          {statusLabel}
        </Typography.Text>
      </div>
    );
  }

  return (
    <div style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
      {(!core || core === "Stopped" || typeof core === "object") && (
        <Button
          size="small"
          theme="solid"
          type="primary"
          icon={<IconPlay size="small" />}
          onClick={onStart}
        >
          启动内核
        </Button>
      )}
      {(core === "Running" || typeof core === "object") && (
        <Tooltip content="重启 mihomo 内核">
          <span style={{ display: "inline-flex" }}>
            <Button
              size="small"
              theme="borderless"
              icon={<IconRefresh size="small" />}
              onClick={onRestart}
            >
              重启
            </Button>
          </span>
        </Tooltip>
      )}
      {core === "Running" && (
        <Popover
          visible={confirmStop}
          onVisibleChange={setConfirmStop}
          trigger="click"
          position="topLeft"
          getPopupContainer={getWindowBodyContainer}
          content={
            <div style={{ width: 284, padding: 12, display: "flex", flexDirection: "column", gap: 10 }}>
              <Typography.Text strong style={{ fontSize: 13 }}>
                确认停止 mihomo 内核？
              </Typography.Text>
              <Typography.Text type="secondary" size="small" style={{ lineHeight: 1.5 }}>
                停止后，系统接管、本地代理端口及应用分流规则将暂停转发。
              </Typography.Text>
              {blockingCount > 0 && (
                <div
                  style={{
                    padding: "7px 9px",
                    borderRadius: "var(--semi-border-radius-small)",
                    background: "var(--semi-color-warning-light-default)",
                    border: "1px solid var(--semi-color-warning-light-active)",
                    color: "var(--semi-color-warning-active)",
                    fontSize: 11.5,
                    lineHeight: 1.45,
                  }}
                >
                  当前有 <strong>{blockingCount} 项</strong>
                  应用/分流规则启用了「故障阻断」，内核停止期间对应程序将被拦截断网以防裸连。
                </div>
              )}
              <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
                <Button size="small" onClick={() => setConfirmStop(false)}>
                  取消
                </Button>
                <Button
                  size="small"
                  theme="solid"
                  type="danger"
                  onClick={() => {
                    setConfirmStop(false);
                    onStop();
                  }}
                >
                  确认停止
                </Button>
              </div>
            </div>
          }
        >
          <span style={{ display: "inline-flex" }}>
            <Button
              size="small"
              theme="borderless"
              type="danger"
              icon={<IconStop size="small" />}
            >
              停止
            </Button>
          </span>
        </Popover>
      )}
    </div>
  );
}

export function AppRoutingIndicator({
  autoTun,
  mode,
  count,
}: {
  autoTun: DesktopState["auto_tun"];
  mode?: RuntimeStatus["tun_mode"];
  count: number;
}) {
  const label =
    mode === "Auto" && autoTun?.apps
      ? `应用分流 · ${autoTun.apps} ›`
      : mode && typeof mode === "object" && count > 0
        ? `含 ${count} 个应用分流 ›`
        : null;
  if (!label) return null;
  return (
    <Link
      to="/apps"
      aria-label={label}
      style={{
        display: "inline-flex",
        textDecoration: "none",
      }}
    >
      <Tag size="small" color="blue" type="light">
        {label}
      </Tag>
    </Link>
  );
}

const SEGMENT_BAR_STYLE = {
  display: "inline-flex",
  alignItems: "center",
  gap: 2,
  padding: 2,
  borderRadius: "var(--semi-border-radius-medium)",
  background: "var(--semi-color-fill-0)",
  border: "1px solid var(--semi-color-border)",
} as const;

export function CaptureModeSegment({
  connectionMode,
  switchingMode,
  systemReason,
  tunReason,
  showTun = true,
  onSelect,
}: {
  connectionMode: CaptureMode | null;
  switchingMode?: CaptureMode | null;
  systemReason: string;
  tunReason: string;
  showTun?: boolean;
  onSelect: (mode: CaptureMode | null) => void;
}) {
  const items: { key: "Off" | "System" | "Tun"; label: string; reason: string }[] = [
    { key: "Off", label: "关闭", reason: "" },
    { key: "System", label: "系统代理", reason: connectionMode === "System" ? "" : systemReason },
    { key: "Tun", label: "TUN", reason: tunReason },
  ];

  return (
    <div role="group" aria-label="系统接管方式" style={SEGMENT_BAR_STYLE}>
      {items
        .filter((item) => showTun || item.key !== "Tun")
        .map((item) => {
          const isOff = item.key === "Off";
          const isSwitchingHere = switchingMode === item.key;
          const active =
            isSwitchingHere ||
            (switchingMode == null &&
              (isOff ? connectionMode === null : connectionMode === item.key));
          const disabled = Boolean(switchingMode) || (!isOff && !active && !!item.reason);
          const btn = (
            <Button
              key={item.key}
              size="small"
              theme={active ? "solid" : "borderless"}
              type={active ? (isOff ? "tertiary" : "primary") : "tertiary"}
              disabled={disabled}
              aria-pressed={active}
              aria-busy={isSwitchingHere || undefined}
              onClick={() => onSelect(item.key === "Off" ? null : item.key)}
              style={{
                height: 24,
                padding: "0 10px",
                fontSize: 12,
                fontWeight: active ? 600 : 500,
                position: "relative",
              }}
            >
              <span style={{ opacity: isSwitchingHere ? 0 : 1 }}>{item.label}</span>
              {isSwitchingHere && (
                <span
                  aria-hidden="true"
                  style={{
                    position: "absolute",
                    inset: 0,
                    display: "inline-flex",
                    alignItems: "center",
                    justifyContent: "center",
                  }}
                >
                  <Spin size="small" />
                </span>
              )}
            </Button>
          );
          return item.reason ? (
            <Tooltip key={item.key} content={item.reason}>
              <span style={{ display: "inline-flex" }}>{btn}</span>
            </Tooltip>
          ) : (
            btn
          );
        })}
    </div>
  );
}

export function ProxyModeSegment({
  mode,
  switching,
  dimmed = false,
  onSelect,
}: {
  mode: ProxyMode;
  switching?: ProxyMode | null;
  dimmed?: boolean;
  onSelect: (mode: ProxyMode) => void;
}) {
  const items: { key: ProxyMode; label: string }[] = [
    { key: "Rule", label: "规则" },
    { key: "Global", label: "全局" },
    { key: "Direct", label: "直连" },
  ];
  return (
    <div
      role="group"
      aria-label="分流模式"
      style={{
        ...SEGMENT_BAR_STYLE,
        opacity: dimmed ? 0.6 : 1,
        transition: "opacity 0.14s ease",
      }}
    >
      {items.map((item) => {
        const active = (switching ?? mode) === item.key;
        return (
          <Button
            key={item.key}
            size="small"
            theme={active ? "light" : "borderless"}
            type={active ? "primary" : "tertiary"}
            disabled={Boolean(switching)}
            aria-pressed={active}
            onClick={() => {
              if (item.key !== mode) onSelect(item.key);
            }}
            style={{
              height: 24,
              padding: "0 9px",
              fontSize: 12,
              fontWeight: active ? 600 : 500,
            }}
          >
            {item.label}
          </Button>
        );
      })}
    </div>
  );
}

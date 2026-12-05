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
import type { CaptureMode, CoreState, Listener, DesktopState, RuntimeStatus } from "../bindings";
import type { OverviewProblem } from "../lib/overviewModel";
import { TYPE_LABEL } from "../lib/overviewModel";
import { getWindowBodyContainer, InfoButton } from "./Primitives";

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
      <div
        style={{
          height: 30,
          padding: "0 11px",
          borderRadius: 999,
          background: "#f0fdf4",
          border: "1px solid #bbf7d0",
          color: "#0F7B0F",
          fontSize: 12,
          fontWeight: 500,
          display: "inline-flex",
          alignItems: "center",
          gap: 6,
          whiteSpace: "nowrap",
          flexShrink: 0,
        }}
      >
        <IconCheckCircleStroked size="small" />
        <span>{compact ? "运行健康" : "运行健康 · 无异常"}</span>
      </div>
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
                  borderRadius: 8,
                  background: p.severity === "error" ? "#fef2f2" : "#fffbeb",
                  border: `1px solid ${p.severity === "error" ? "#fecaca" : "#fde68a"}`,
                  display: "flex",
                  alignItems: "flex-start",
                  justifyContent: "space-between",
                  gap: 10,
                }}
              >
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div
                    style={{
                      fontSize: 13,
                      fontWeight: 600,
                      color: p.severity === "error" ? "#991b1b" : "#92400e",
                    }}
                  >
                    {p.title}
                  </div>
                  <div
                    style={{
                      fontSize: 12,
                      color: "#4b5668",
                      marginTop: 2,
                      lineHeight: 1.45,
                      wordBreak: "break-word",
                    }}
                  >
                    {p.detail}
                  </div>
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
      <button
        type="button"
        style={{
          height: 30,
          padding: "0 10px 0 9px",
          borderRadius: 999,
          background: hasError ? "#fef2f2" : "#fffbeb",
          border: `1px solid ${hasError ? "#fecaca" : "#fde68a"}`,
          color: hasError ? "#b91c1c" : "#b45309",
          fontSize: 12,
          fontWeight: 600,
          display: "inline-flex",
          alignItems: "center",
          gap: 6,
          cursor: "pointer",
          maxWidth: compact ? 200 : 300,
          flexShrink: 0,
        }}
      >
        <IconAlertTriangle size="small" style={{ flexShrink: 0 }} />
        <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
          {problems.length === 1
            ? compact
              ? "1 项注意"
              : `1 项注意 · ${primary.title}`
            : `${problems.length} 项提醒`}
        </span>
        <IconChevronDown size="extra-small" style={{ flexShrink: 0, opacity: 0.7 }} />
      </button>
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
              <div style={{ fontSize: 13, fontWeight: 600, color: "#0B1B33" }}>
                确认停止 mihomo 内核？
              </div>
              <div style={{ fontSize: 12, color: "#647082", lineHeight: 1.5 }}>
                停止后，系统接管、本地代理端口及应用分流规则将暂停转发。
              </div>
              {blockingCount > 0 && (
                <div
                  style={{
                    padding: "7px 9px",
                    borderRadius: 7,
                    background: "#fffbeb",
                    border: "1px solid #fde68a",
                    color: "#92400e",
                    fontSize: 11.5,
                    lineHeight: 1.45,
                  }}
                >
                  当前有 <strong>{blockingCount} 项</strong>
                  应用/分流规则启用了「故障阻断」，内核停止期间对应程序将被拦截断网以防裸连。
                </div>
              )}
              <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
                <Button
                  size="small"
                  className="routa-btn-neutral"
                  onClick={() => setConfirmStop(false)}
                >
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
              type="tertiary"
              className="routa-icon-danger"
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

export function AppRoutingIndicator({ autoTun, mode, count }: {
  autoTun: DesktopState["auto_tun"];
  mode?: RuntimeStatus["tun_mode"];
  count: number;
}) {
  const label = mode === "Auto" && autoTun?.apps
    ? `应用分流使用中 · ${autoTun.apps} 个应用`
    : mode && typeof mode === "object" && count > 0 ? `含 ${count} 个应用分流` : null;
  if (!label) return null;
  return <Link to="/apps" style={{ fontSize: 12, color: "#647082" }}>{label}</Link>;
}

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
    <div className="routa-capture-seg" role="group" aria-label="系统接管方式">
      {items.filter(item => showTun || item.key !== "Tun").map((item) => {
        const isSwitchingHere = switchingMode === item.key;
        const active =
          isSwitchingHere ||
          (switchingMode == null &&
            (item.key === "Off"
              ? connectionMode === null
              : connectionMode === item.key));
        const disabled =
          Boolean(switchingMode) || (item.key !== "Off" && !active && !!item.reason);
        const btn = (
          <button
            key={item.key}
            type="button"
            disabled={disabled}
            aria-pressed={active}
            className={`routa-capture-seg-btn ${active ? "active" : ""} ${item.key === "Off" ? "off" : ""}`}
            style={{ display: "inline-flex", alignItems: "center", gap: 5 }}
            onClick={() => onSelect(item.key === "Off" ? null : item.key)}
          >
            {isSwitchingHere && <Spin size="small" />}
            <span>{isSwitchingHere ? "开启中…" : item.label}</span>
          </button>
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

export function DefaultListenerPicker({
  current,
  listeners,
  onPick,
  compact = false,
}: {
  current: Listener | undefined;
  listeners: Listener[];
  onPick: (id: string) => void;
  compact?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const available = listeners.filter((l) => l.listener_type !== "Http" && !l.auth);

  return (
    <Popover
      visible={open}
      onVisibleChange={setOpen}
      trigger="click"
      position="bottomLeft"
      content={
        <div style={{ width: 276, padding: 10, display: "flex", flexDirection: "column", gap: 6 }}>
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              padding: "2px 4px",
            }}
          >
            <Typography.Text strong size="small">
              默认接管代理
            </Typography.Text>
            <InfoButton
              label="查看默认接管代理限制说明"
              content="仅支持无认证的 Mixed / SOCKS5 本地代理作为默认接管入口"
            />
          </div>
          {available.length === 0 ? (
            <Typography.Text type="tertiary" size="small" style={{ padding: "8px 4px" }}>
              暂无可用的无认证 Mixed / SOCKS5 代理
            </Typography.Text>
          ) : (
            available.map((l) => {
              const selected = current?.id === l.id;
              return (
                <button
                  key={l.id}
                  type="button"
                  onClick={() => {
                    onPick(l.id);
                    setOpen(false);
                  }}
                  style={{
                    border: `1px solid ${selected ? "#93c5fd" : "#eef1f6"}`,
                    background: selected ? "#eff6ff" : "#ffffff",
                    borderRadius: 8,
                    padding: "8px 10px",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    cursor: "pointer",
                    textAlign: "left",
                  }}
                >
                  <div style={{ minWidth: 0 }}>
                    <div
                      style={{
                        fontSize: 13,
                        fontWeight: 600,
                        color: selected ? "#0066d6" : "#0B1B33",
                      }}
                    >
                      {l.name}
                    </div>
                    <div className="tabular-nums" style={{ fontSize: 11.5, color: "#647082" }}>
                      {TYPE_LABEL[l.listener_type]} · :{l.port}
                    </div>
                  </div>
                  {selected && (
                    <Tag size="small" color="blue">
                      当前
                    </Tag>
                  )}
                </button>
              );
            })
          )}
        </div>
      }
    >
      <button
        type="button"
        style={{
          display: "inline-flex",
          alignItems: "center",
          gap: 6,
          height: compact ? 28 : 34,
          padding: compact ? "0 8px" : "0 10px",
          borderRadius: 8,
          border: "1px solid #dce4f0",
          background: "#ffffff",
          color: "#0B1B33",
          fontSize: compact ? 12.5 : 13,
          fontWeight: 600,
          cursor: "pointer",
          maxWidth: "100%",
        }}
      >
        <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
          {current ? current.name : "选择代理"}
        </span>
        {current && (
          <span
            className="tabular-nums"
            style={{ fontSize: 11.5, fontWeight: 500, color: "#647082" }}
          >
            :{current.port}
          </span>
        )}
        <IconChevronDown size="extra-small" style={{ color: "#8c96a6", flexShrink: 0 }} />
      </button>
    </Popover>
  );
}

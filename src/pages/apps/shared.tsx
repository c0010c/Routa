import { useState } from "react";
import {
  Button,
  Card,
  Checkbox,
  Modal,
  Spin,
  Switch,
  Tooltip,
  Typography,
} from "@douyinfe/semi-ui-19";
import { IconExternalOpen, IconRefresh } from "@douyinfe/semi-icons";
import type {
  AppConflict,
  AppView,
  ComponentState,
  CoreState,
  DelayResult,
  Model,
  RuleView,
} from "../../bindings";
import { AppIcon } from "../../components/AppIcons";
import { InlineAlert, modalFixedProps } from "../../components/Primitives";
import { delayText, delayTone } from "../../lib/format";
import { expandMembers } from "../../lib/refs";

export type Tone = "ok" | "off" | "warn" | "error" | "pending";
export type IssueActionKind = "transfer" | "start-core" | "fix-component" | "diagnostics";

export interface AppStatus {
  tone: Tone;
  label: string;
  detail: string;
  short: string;
  action?: IssueActionKind;
  actionLabel?: string;
}

export function isAppNodeValid(model: Model | undefined, app: AppView): boolean {
  if (!app.node) return true;
  if (!model) return true;
  return expandMembers(model, [app.node]).length > 0;
}

export function deriveStatus(
  app: AppView,
  ruleActions: Partial<Record<string, RuleView>> | undefined,
  core: CoreState | undefined,
  component: ComponentState | undefined,
): AppStatus {
  if (!app.enabled) {
    return { tone: "off", label: "未启用", detail: "分流已关闭，流量使用默认出口", short: "未启用" };
  }
  if (core !== "Running") {
    const canStart = core !== "Starting";
    return {
      tone: "warn",
      label: "未生效",
      detail: core === "Starting" ? "内核正在启动，请稍候" : "内核未运行，点击立即启动内核",
      short: core === "Starting" ? "内核启动中" : "内核未运行",
      action: canStart ? "start-core" : undefined,
      actionLabel: canStart ? "内核未运行 · 点击启动" : undefined,
    };
  }
  if (!component) {
    return { tone: "pending", label: "生效中", detail: "正在等待服务组件确认", short: "等待确认" };
  }
  if (component !== "Running") {
    const canFix = component !== "OwnedByOtherUser";
    return {
      tone: typeof component === "object" ? "error" : "warn",
      label: "未生效",
      detail:
        component === "OwnedByOtherUser"
          ? "服务组件正被其他系统用户占用"
          : "服务组件未就绪，点击立即修复",
      short: component === "OwnedByOtherUser" ? "组件被占用" : "组件未就绪",
      action: canFix ? "fix-component" : undefined,
      actionLabel: canFix ? "组件未就绪 · 点击修复" : undefined,
    };
  }
  const view = app.rule_id && ruleActions ? ruleActions[app.rule_id] : undefined;
  if (view && (view.action === "Failed" || (view.reason && view.action !== "Pending"))) {
    return {
      tone: "error",
      label: "异常",
      detail: view.reason ?? "分流规则应用失败",
      short: "规则异常",
      action: "diagnostics",
      actionLabel: "规则异常 · 查看诊断",
    };
  }
  if (app.held.length > 0) {
    const h = app.held[0];
    return {
      tone: "warn",
      label: "规则冲突",
      detail: `${h.process} 仍由「${h.rule_name}」管理，点击移交给当前应用`,
      short: "进程冲突",
      action: "transfer",
      actionLabel: "规则冲突 · 点击移交",
    };
  }
  if (app.target === "Direct" && view?.action === "Direct") {
    return { tone: "ok", label: "已直连", detail: "直连规则已生效", short: "" };
  }
  if (view?.action === "Proxy") {
    return { tone: "ok", label: "已加速", detail: "代理规则已生效", short: "" };
  }
  return { tone: "pending", label: "生效中", detail: "正在等待服务组件确认", short: "等待确认" };
}

export interface CardProps {
  app: AppView;
  status: AppStatus;
  delay?: DelayResult;
  busy: boolean;
  delayPending: boolean;
  coreRunning: boolean;
  nodeText: string;
  nodeValid: boolean;
  onToggle: (on: boolean) => void;
  onLaunch: () => void;
  onDirectLaunch?: () => void;
  onPickNode: () => void;
  onTestDelay: () => void;
  onIssueAction: (kind: IssueActionKind) => void;
  onEdit: () => void;
  onReset?: () => void;
  onRemoveOrHide: () => void;
}

export function DelayBadge({
  app,
  delay,
  pending,
  coreRunning,
  embedded = false,
  onClick,
}: {
  app: AppView;
  delay?: DelayResult;
  pending: boolean;
  coreRunning: boolean;
  embedded?: boolean;
  onClick: () => void;
}) {
  const canClick = !pending && coreRunning;
  const text = pending
    ? "测速中"
    : !coreRunning
      ? "未运行"
      : delay?.stale
        ? "待重测"
        : delay
          ? delayText(delay)
          : "测速";
  const tone =
    pending || !coreRunning || !delay || delay.stale ? "muted" : delayTone(delay.ms);
  const color =
    tone === "green"
      ? "var(--semi-color-success)"
      : tone === "amber"
        ? "var(--semi-color-warning)"
        : tone === "red"
          ? "var(--semi-color-danger)"
          : "var(--semi-color-text-2)";

  return (
    <Button
      size="small"
      theme={embedded ? "borderless" : "light"}
      type="tertiary"
      className="tabular-nums"
      disabled={!canClick}
      aria-label={canClick ? `重新测量 ${app.name} 延迟，当前 ${text}` : `${app.name} 延迟 ${text}`}
      style={{
        color,
        fontWeight: 600,
        fontSize: 12,
        padding: embedded ? "0 10px" : "0 8px",
        height: embedded ? 32 : undefined,
        flexShrink: 0,
      }}
      onClick={(e) => {
        e.stopPropagation();
        if (canClick) onClick();
      }}
    >
      {pending ? <Spin size="small" /> : text}
    </Button>
  );
}

export const DelayChip = DelayBadge;

export function ProxySwitch({
  app,
  busy,
  onToggle,
}: Pick<CardProps, "app" | "busy" | "onToggle">) {
  return (
    <Tooltip content={app.enabled ? "关闭应用分流" : "开启应用分流"}>
      <span style={{ display: "inline-flex" }} onClick={(e) => e.stopPropagation()}>
        <Switch
          size="small"
          checked={app.enabled}
          disabled={busy}
          aria-label={`${app.name} 分流开关`}
          onChange={(checked) => onToggle(checked)}
        />
      </span>
    </Tooltip>
  );
}

export function UninstalledSection({
  apps,
  onDownload,
}: {
  apps: AppView[];
  onDownload: (app: AppView) => void;
}) {
  if (!apps.length) return null;
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 10, paddingTop: 4 }}>
      <div style={{ display: "flex", alignItems: "baseline", gap: 8, flexWrap: "wrap" }}>
        <Typography.Text strong style={{ fontSize: 13 }}>
          未安装的预置应用
        </Typography.Text>
        <Typography.Text type="tertiary" size="small">
          点击前往官网下载，安装后自动识别
        </Typography.Text>
      </div>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 10 }}>
        {apps.map((app) => (
          <Card
            key={app.id}
            bordered
            shadows="hover"
            bodyStyle={{ padding: 0 }}
          >
            <Button
              theme="borderless"
              type="tertiary"
              onClick={() => onDownload(app)}
              style={{
                height: 42,
                padding: "0 12px 0 10px",
                color: "var(--semi-color-text-0)",
                fontWeight: 500,
              }}
            >
              <span style={{ display: "inline-flex", alignItems: "center", gap: 10 }}>
                <span style={{ display: "inline-flex", opacity: 0.85 }}>
                  <AppIcon id={app.id} name={app.name} icon={app.icon} size={24} />
                </span>
                <span>{app.name}</span>
                <IconExternalOpen size="small" style={{ color: "var(--semi-color-text-2)" }} />
              </span>
            </Button>
          </Card>
        ))}
      </div>
    </div>
  );
}

export function HiddenSection({
  apps,
  onRestore,
}: {
  apps: AppView[];
  onRestore: (app: AppView) => void;
}) {
  if (!apps.length) return null;
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 10, paddingTop: 4 }}>
      <div style={{ display: "flex", alignItems: "baseline", gap: 8, flexWrap: "wrap" }}>
        <Typography.Text strong style={{ fontSize: 13 }}>
          已隐藏的内置应用
        </Typography.Text>
        <Typography.Text type="tertiary" size="small">
          点击恢复显示
        </Typography.Text>
      </div>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 10 }}>
        {apps.map((app) => (
          <Card
            key={app.id}
            bordered
            shadows="hover"
            bodyStyle={{ padding: 0 }}
          >
            <Button
              theme="borderless"
              type="tertiary"
              onClick={() => onRestore(app)}
              style={{
                height: 42,
                padding: "0 12px 0 10px",
                color: "var(--semi-color-text-0)",
                fontWeight: 500,
              }}
            >
              <span style={{ display: "inline-flex", alignItems: "center", gap: 10 }}>
                <span style={{ display: "inline-flex", opacity: 0.85 }}>
                  <AppIcon id={app.id} name={app.name} icon={app.icon} size={22} />
                </span>
                <span>{app.name}</span>
                <IconRefresh size="small" style={{ color: "var(--semi-color-text-2)" }} />
              </span>
            </Button>
          </Card>
        ))}
      </div>
    </div>
  );
}

/** Merged single confirmation modal for conflict transfer + running disconnect warning. */
export function UnifiedActionModal({
  visible,
  app,
  conflicts,
  showDisconnect,
  mode,
  onCancel,
  onConfirm,
}: {
  visible: boolean;
  app: AppView;
  conflicts: AppConflict[];
  showDisconnect: boolean;
  mode: "transfer" | "enable" | "enable-and-launch" | "disconnect-only";
  onCancel: () => void;
  onConfirm: (dontAskAgain: boolean) => void;
}) {
  const [dontAsk, setDontAsk] = useState(false);

  const title =
    mode === "transfer"
      ? `移交进程冲突 · ${app.name}`
      : mode === "enable" || mode === "enable-and-launch"
        ? `与进程分流规则冲突 · ${app.name}`
        : `断开 ${app.name} 的现有连接`;

  const confirmText =
    mode === "transfer"
      ? "确认移交"
      : mode === "enable-and-launch"
        ? "移交并启动"
        : mode === "enable"
          ? "移交并开启"
          : "继续";

  return (
    <Modal
      visible={visible}
      title={title}
      onCancel={onCancel}
      width={460}
      {...modalFixedProps("delete")}
      footer={
        <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
          <Button onClick={onCancel}>取消</Button>
          <Button theme="solid" type="primary" onClick={() => onConfirm(dontAsk)}>
            {confirmText}
          </Button>
        </div>
      }
    >
      <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        {conflicts.map((c) => (
          <InlineAlert
            key={`${c.rule_id}:${c.process}`}
            type="warning"
            description={
              <div>
                <Typography.Text strong style={{ display: "block", fontSize: 13.5 }}>
                  规则「{c.rule_name}」里的 {c.process} 也在分流。
                </Typography.Text>
                <Typography.Text
                  type="secondary"
                  size="small"
                  style={{ marginTop: 4, display: "block" }}
                >
                  {c.removes_rule
                    ? "确认后会删除该手动规则，由应用统一管理。"
                    : "确认后会把它从该规则中移除，规则里的其他进程不受影响。"}
                </Typography.Text>
              </div>
            }
          />
        ))}

        {showDisconnect && (
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            <Typography.Text style={{ lineHeight: 1.6 }}>
              {conflicts.length > 0 ? "同时会" : "会"}断开 {app.name}{" "}
              已有的连接，让它重新通过新路由连接，应用可能会短暂显示重连。
            </Typography.Text>
            <Checkbox checked={dontAsk} onChange={(e) => setDontAsk(Boolean(e.target.checked))}>
              下次不再提示
            </Checkbox>
          </div>
        )}
      </div>
    </Modal>
  );
}

import { useState } from "react";
import { useTranslation } from "react-i18next";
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
import { formatBackendText } from "../../api/client";
import { AppIcon } from "../../components/AppIcons";
import { InlineAlert, modalFixedProps } from "../../components/Primitives";
import { delayText, delayTone, delayToneColor } from "../../lib/format";
import { expandMembers } from "../../lib/refs";
import i18n from "../../i18n";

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
    return {
      tone: "off",
      label: i18n.t("apps:status.offLabel"),
      detail: i18n.t("apps:status.offDetail"),
      short: i18n.t("apps:status.offShort"),
    };
  }
  if (core !== "Running") {
    const canStart = core !== "Starting";
    return {
      tone: "warn",
      label: i18n.t("apps:status.inactiveLabel"),
      detail:
        core === "Starting"
          ? i18n.t("apps:status.coreStartingDetail")
          : i18n.t("apps:status.coreStoppedDetail"),
      short:
        core === "Starting"
          ? i18n.t("apps:status.coreStartingShort")
          : i18n.t("apps:status.coreStoppedShort"),
      action: canStart ? "start-core" : undefined,
      actionLabel: canStart ? i18n.t("apps:status.coreStoppedAction") : undefined,
    };
  }
  if (!component) {
    return {
      tone: "pending",
      label: i18n.t("apps:status.pendingLabel"),
      detail: i18n.t("apps:status.pendingDetail"),
      short: i18n.t("apps:status.pendingShort"),
    };
  }
  if (component !== "Running") {
    const canFix = component !== "OwnedByOtherUser";
    return {
      tone: typeof component === "object" ? "error" : "warn",
      label: i18n.t("apps:status.inactiveLabel"),
      detail:
        component === "OwnedByOtherUser"
          ? i18n.t("apps:status.compOwnedDetail")
          : i18n.t("apps:status.compNotReadyDetail"),
      short:
        component === "OwnedByOtherUser"
          ? i18n.t("apps:status.compOwnedShort")
          : i18n.t("apps:status.compNotReadyShort"),
      action: canFix ? "fix-component" : undefined,
      actionLabel: canFix ? i18n.t("apps:status.compNotReadyAction") : undefined,
    };
  }
  const view = app.rule_id && ruleActions ? ruleActions[app.rule_id] : undefined;
  if (view && (view.action === "Failed" || (view.reason && view.action !== "Pending"))) {
    return {
      tone: "error",
      label: i18n.t("apps:status.errorLabel"),
      detail: formatBackendText(view.reason) || i18n.t("apps:status.errorFallbackDetail"),
      short: i18n.t("apps:status.errorShort"),
      action: "diagnostics",
      actionLabel: i18n.t("apps:status.errorAction"),
    };
  }
  if (app.held.length > 0) {
    const h = app.held[0];
    return {
      tone: "warn",
      label: i18n.t("apps:status.conflictLabel"),
      detail: i18n.t("apps:status.conflictDetail", {
        process: h.process,
        ruleName: h.rule_name,
      }),
      short: i18n.t("apps:status.conflictShort"),
      action: "transfer",
      actionLabel: i18n.t("apps:status.conflictAction"),
    };
  }
  if (app.target === "Direct" && view?.action === "Direct") {
    return {
      tone: "ok",
      label: i18n.t("apps:status.directOkLabel"),
      detail: i18n.t("apps:status.directOkDetail"),
      short: "",
    };
  }
  if (view?.action === "Proxy") {
    return {
      tone: "ok",
      label: i18n.t("apps:status.proxyOkLabel"),
      detail: i18n.t("apps:status.proxyOkDetail"),
      short: "",
    };
  }
  return {
    tone: "pending",
    label: i18n.t("apps:status.pendingLabel"),
    detail: i18n.t("apps:status.pendingDetail"),
    short: i18n.t("apps:status.pendingShort"),
  };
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
  const { t } = useTranslation("apps");
  const canClick = !pending && coreRunning;
  const text = pending
    ? t("delay.testing")
    : !coreRunning
      ? t("delay.stopped")
      : delay?.stale
        ? t("delay.stale")
        : delay
          ? delayText(delay)
          : t("delay.test");
  const tone =
    pending || !coreRunning || !delay || delay.stale ? "muted" : delayTone(delay.ms);
  const color = delayToneColor(tone);

  return (
    <Button
      size="small"
      theme={embedded ? "borderless" : "light"}
      type="tertiary"
      className="tabular-nums"
      disabled={!canClick}
      aria-label={
        canClick
          ? t("delay.ariaRetest", { name: app.name, text })
          : t("delay.ariaValue", { name: app.name, text })
      }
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
  const { t } = useTranslation("apps");
  return (
    <Tooltip content={app.enabled ? t("switch.disableTooltip") : t("switch.enableTooltip")}>
      <span style={{ display: "inline-flex" }} onClick={(e) => e.stopPropagation()}>
        <Switch
          size="small"
          checked={app.enabled}
          disabled={busy}
          aria-label={t("switch.ariaLabel", { name: app.name })}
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
  const { t } = useTranslation("apps");
  if (!apps.length) return null;
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 10, paddingTop: 4 }}>
      <div style={{ display: "flex", alignItems: "baseline", gap: 8, flexWrap: "wrap" }}>
        <Typography.Text strong style={{ fontSize: 13 }}>
          {t("uninstalled.title")}
        </Typography.Text>
        <Typography.Text type="tertiary" size="small">
          {t("uninstalled.subtitle")}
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
  const { t } = useTranslation("apps");
  if (!apps.length) return null;
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 10, paddingTop: 4 }}>
      <div style={{ display: "flex", alignItems: "baseline", gap: 8, flexWrap: "wrap" }}>
        <Typography.Text strong style={{ fontSize: 13 }}>
          {t("hidden.title")}
        </Typography.Text>
        <Typography.Text type="tertiary" size="small">
          {t("hidden.subtitle")}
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
  const { t } = useTranslation("apps");
  const [dontAsk, setDontAsk] = useState(false);

  const title =
    mode === "transfer"
      ? t("unifiedModal.titleTransfer", { name: app.name })
      : mode === "enable" || mode === "enable-and-launch"
        ? t("unifiedModal.titleConflict", { name: app.name })
        : t("unifiedModal.titleDisconnect", { name: app.name });

  const confirmText =
    mode === "transfer"
      ? t("unifiedModal.confirmTransfer")
      : mode === "enable-and-launch"
        ? t("unifiedModal.confirmEnableAndLaunch")
        : mode === "enable"
          ? t("unifiedModal.confirmEnable")
          : t("unifiedModal.confirmDisconnect");

  return (
    <Modal
      visible={visible}
      title={title}
      onCancel={onCancel}
      width={460}
      {...modalFixedProps("delete")}
      footer={
        <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
          <Button onClick={onCancel}>{t("actions.cancel")}</Button>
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
                  {t("unifiedModal.conflictTitle", {
                    ruleName: c.rule_name,
                    process: c.process,
                  })}
                </Typography.Text>
                <Typography.Text
                  type="secondary"
                  size="small"
                  style={{ marginTop: 4, display: "block" }}
                >
                  {c.removes_rule
                    ? t("unifiedModal.conflictRemovesRule")
                    : t("unifiedModal.conflictKeepsRule")}
                </Typography.Text>
              </div>
            }
          />
        ))}

        {showDisconnect && (
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            <Typography.Text style={{ lineHeight: 1.6 }}>
              {conflicts.length > 0
                ? t("unifiedModal.disconnectWithConflict", { name: app.name })
                : t("unifiedModal.disconnectOnly", { name: app.name })}
            </Typography.Text>
            <Checkbox checked={dontAsk} onChange={(e) => setDontAsk(Boolean(e.target.checked))}>
              {t("unifiedModal.dontAskAgain")}
            </Checkbox>
          </div>
        )}
      </div>
    </Modal>
  );
}

import { useEffect, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { isRtlLocale } from "../i18n";
import { Button, Popover, Tag, Typography } from "@douyinfe/semi-ui-19";
import {
  IconAlertTriangle,
  IconInfoCircle,
  IconPlay,
} from "@douyinfe/semi-icons";
import { formatBackendText, useCoreControl, useStatus } from "../api/client";
import { useDesktopState } from "../api/desktop";
import {
  useProcRouteInstall,
  useProcRouteRetry,
  useProcRouteStatus,
} from "../api/procroute";
import { getWindowBodyContainer } from "./Primitives";

/**
 * Delays turning a transient boolean condition visible so brief 1-2s state
 * transitions (e.g. TUN initializing after resume) never flash an alert.
 */
function useDelayedFlag(active: boolean, delayMs = 2000): boolean {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    if (!active) {
      setShown(false);
      return;
    }
    const timer = window.setTimeout(() => setShown(true), delayMs);
    return () => window.clearTimeout(timer);
  }, [active, delayMs]);
  return active && shown;
}

interface StatusPillModel {
  color: "amber" | "red" | "blue" | "grey";
  icon: ReactNode;
  label: string;
  title: string;
  description: string;
  actions?: ReactNode;
}

/**
 * Compact title-row status pill shared by AppsPage and ProcessRoutingPage.
 * Eliminates in-flow banners so the search bar and card/rule lists never jump.
 */
export function ProcessRoutingStatusPill({
  includeCore = true,
}: {
  includeCore?: boolean;
}) {
  const { t, i18n } = useTranslation("processRouting");
  const { data: status } = useStatus();
  const { data: procStatus } = useProcRouteStatus();
  const coreCtrl = useCoreControl();
  const installComp = useProcRouteInstall();
  const retryComp = useProcRouteRetry();

  const [popOpen, setPopOpen] = useState(false);

  const core = status?.core;
  const component = procStatus?.component;
  const componentBusy = installComp.isPending || retryComp.isPending;
  const coreBusy = coreCtrl.start.isPending || coreCtrl.restart.isPending;

  const rawTunNotReady = Boolean(
    component === "Running" && status && status.tun_mode !== "Off" && !procStatus?.tun_ready,
  );
  const rawCoreStarting = includeCore && core === "Starting";

  const showTunNotReady = useDelayedFlag(rawTunNotReady, 2000);
  const showCoreStarting = useDelayedFlag(rawCoreStarting, 2000);

  const { data: desktop } = useDesktopState();
  const unsupported = desktop?.capabilities?.process_routing === false;

  if (unsupported) {
    return (
      <Tag size="small" shape="circle" color="grey">
        {t("alerts.unsupportedPill")}
      </Tag>
    );
  }

  // Build health alert model if any
  const coreStopped = includeCore && Boolean(core && core !== "Running" && core !== "Starting");
  const coreCrashed = includeCore && typeof core === "object" && core !== null;
  const coreBad = coreStopped || showCoreStarting;
  const compBad = Boolean(component && component !== "Running");

  let pill: StatusPillModel | null = null;

  if (coreBad && compBad && component) {
    const compError =
      typeof component === "object" && component !== null && "Error" in component;
    const compActionText =
      component === "NotInstalled"
        ? t("alerts.installComp")
        : component === "NeedsUpdate"
          ? t("alerts.updateComp")
          : component === "Stopped"
            ? t("alerts.startComp")
            : compError
              ? t("alerts.repairComp")
              : null;
    pill = {
      color: coreCrashed || compError ? "red" : "amber",
      icon: <IconAlertTriangle size="extra-small" />,
      label: t("alerts.bothLabel"),
      title: t("alerts.bothTitle"),
      description: rawCoreStarting
        ? t("alerts.bothStarting")
        : coreCrashed
          ? t("alerts.bothCrashed")
          : t("alerts.bothStopped"),
      actions: (
        <>
          {compActionText && (
            <Button
              size="small"
              loading={componentBusy}
              onClick={() =>
                component === "Stopped" || compError
                  ? retryComp.mutate()
                  : installComp.mutate()
              }
            >
              {compActionText}
            </Button>
          )}
          {!rawCoreStarting && (
            <Button
              size="small"
              theme="solid"
              type={coreCrashed ? "danger" : "primary"}
              loading={coreBusy}
              icon={<IconPlay size="small" />}
              onClick={() =>
                coreCrashed ? coreCtrl.restart.mutate() : coreCtrl.start.mutate()
              }
            >
              {coreCrashed ? t("alerts.restartCore") : t("alerts.startCore")}
            </Button>
          )}
        </>
      ),
    };
  } else if (compBad && component) {
    if (component === "NotInstalled") {
      pill = {
        color: "blue",
        icon: <IconInfoCircle size="extra-small" />,
        label: t("alerts.notInstalledLabel"),
        title: t("alerts.notInstalledTitle"),
        description: t("alerts.notInstalledDesc"),
        actions: (
          <Button
            size="small"
            theme="solid"
            type="primary"
            loading={componentBusy}
            onClick={() => installComp.mutate()}
          >
            {t("alerts.installComp")}
          </Button>
        ),
      };
    } else if (component === "NeedsUpdate") {
      pill = {
        color: "amber",
        icon: <IconAlertTriangle size="extra-small" />,
        label: t("alerts.needsUpdateLabel"),
        title: t("alerts.needsUpdateTitle"),
        description: t("alerts.needsUpdateDesc"),
        actions: (
          <Button
            size="small"
            theme="solid"
            type="warning"
            loading={componentBusy}
            onClick={() => installComp.mutate()}
          >
            {t("alerts.updateComp")}
          </Button>
        ),
      };
    } else if (component === "Stopped") {
      pill = {
        color: "amber",
        icon: <IconAlertTriangle size="extra-small" />,
        label: t("alerts.stoppedLabel"),
        title: t("alerts.stoppedTitle"),
        description: t("alerts.stoppedDesc"),
        actions: (
          <Button
            size="small"
            theme="solid"
            type="warning"
            loading={componentBusy}
            onClick={() => retryComp.mutate()}
          >
            {t("alerts.startComp")}
          </Button>
        ),
      };
    } else if (typeof component === "object" && "Error" in component) {
      pill = {
        color: "red",
        icon: <IconAlertTriangle size="extra-small" />,
        label: t("alerts.errorLabel"),
        title: t("alerts.errorTitle"),
        description: t("alerts.errorDesc", { message: formatBackendText(component.Error.message) }),
        actions: (
          <>
            <Button
              size="small"
              loading={componentBusy}
              onClick={() => retryComp.mutate()}
            >
              {t("alerts.retry")}
            </Button>
            <Button
              size="small"
              theme="solid"
              type="danger"
              loading={componentBusy}
              onClick={() => installComp.mutate()}
            >
              {t("alerts.repairComp")}
            </Button>
          </>
        ),
      };
    } else if (component === "OwnedByOtherUser") {
      pill = {
        color: "amber",
        icon: <IconAlertTriangle size="extra-small" />,
        label: t("alerts.ownedLabel"),
        title: t("alerts.ownedTitle"),
        description: t("alerts.ownedDesc"),
      };
    }
  } else if (coreBad) {
    pill = {
      color: coreCrashed ? "red" : "amber",
      icon: <IconAlertTriangle size="extra-small" />,
      label: rawCoreStarting
        ? t("alerts.coreStartingLabel")
        : coreCrashed
          ? t("alerts.coreCrashedLabel")
          : t("alerts.coreStoppedLabel"),
      title: rawCoreStarting
        ? t("alerts.coreStartingTitle")
        : coreCrashed
          ? t("alerts.coreCrashedTitle")
          : t("alerts.coreStoppedTitle"),
      description: rawCoreStarting
        ? t("alerts.coreStartingDesc")
        : t("alerts.coreStoppedDesc"),
      actions: !rawCoreStarting ? (
        <Button
          size="small"
          theme="solid"
          type={coreCrashed ? "danger" : "primary"}
          loading={coreBusy}
          icon={<IconPlay size="small" />}
          onClick={() =>
            coreCrashed ? coreCtrl.restart.mutate() : coreCtrl.start.mutate()
          }
        >
          {coreCrashed ? t("alerts.restartCore") : t("alerts.startCore")}
        </Button>
      ) : undefined,
    };
  } else {
    const warnings: string[] = [];
    if (status?.tun_route_warning) warnings.push(formatBackendText(status.tun_route_warning));
    if (procStatus && typeof procStatus.guard_state === "object") {
      warnings.push(
        t("alerts.guardDegraded", { reason: formatBackendText(procStatus.guard_state.Degraded.reason) }),
      );
    }
    if (showTunNotReady) {
      warnings.push(t("alerts.tunNotReady"));
    }
    if (warnings.length > 0) {
      pill = {
        color: "amber",
        icon: <IconAlertTriangle size="extra-small" />,
        label: warnings.length === 1 ? warnings[0] : t("alerts.multipleWarnings", { count: warnings.length }),
        title: t("alerts.warningsTitle"),
        description: warnings.join(t("alerts.warningSep")),
      };
    }
  }

  if (!pill) return null;

  return (
    <Popover
      visible={popOpen}
      onVisibleChange={setPopOpen}
      trigger="click"
      position={isRtlLocale(i18n.language) ? "bottomRight" : "bottomLeft"}
      spacing={8}
      getPopupContainer={getWindowBodyContainer}
      content={
        <div style={{ width: 312, padding: 14, display: "flex", flexDirection: "column", gap: 8 }}>
          <Typography.Text strong style={{ fontSize: 13.5 }}>
            {pill.title}
          </Typography.Text>
          <Typography.Text type="secondary" size="small" style={{ lineHeight: 1.6 }}>
            {pill.description}
          </Typography.Text>
          {pill.actions && (
            <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, paddingTop: 4 }}>
              {pill.actions}
            </div>
          )}
        </div>
      }
    >
      <span style={{ display: "inline-flex", cursor: "pointer" }}>
        <Tag size="small" shape="circle" color={pill.color} prefixIcon={pill.icon}>
          {pill.label}
        </Tag>
      </span>
    </Popover>
  );
}

/** @deprecated Prefer ProcessRoutingStatusPill in PageFrame title row. */
export const ProcessRoutingAlerts = ProcessRoutingStatusPill;

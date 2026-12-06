import { useEffect, useState, type ReactNode } from "react";
import { Button, Popover, Tag, Typography } from "@douyinfe/semi-ui-19";
import {
  IconAlertTriangle,
  IconInfoCircle,
  IconPlay,
} from "@douyinfe/semi-icons";
import { useCoreControl, useStatus } from "../api/client";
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

  const unsupported = procStatus?.guard_state === "Unsupported";

  if (unsupported) {
    return (
      <Tag size="small" shape="circle" color="grey">
        当前平台暂不支持分流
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
        ? "安装组件"
        : component === "NeedsUpdate"
          ? "更新组件"
          : component === "Stopped"
            ? "启动组件"
            : compError
              ? "修复组件"
              : null;
    pill = {
      color: coreCrashed || compError ? "red" : "amber",
      icon: <IconAlertTriangle size="extra-small" />,
      label: "服务未就绪 · 点击处理",
      title: "内核与服务组件未就绪",
      description: `mihomo 内核${rawCoreStarting ? "正在启动" : coreCrashed ? "异常退出" : "未运行"}且服务组件未就绪，规则暂无法转发。`,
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
              {coreCrashed ? "重启内核" : "启动内核"}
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
        label: "需安装服务组件",
        title: "需要安装服务组件",
        description: "进程分流需要先安装服务组件（需要管理员授权），装好后规则才会生效。",
        actions: (
          <Button
            size="small"
            theme="solid"
            type="primary"
            loading={componentBusy}
            onClick={() => installComp.mutate()}
          >
            安装组件
          </Button>
        ),
      };
    } else if (component === "NeedsUpdate") {
      pill = {
        color: "amber",
        icon: <IconAlertTriangle size="extra-small" />,
        label: "服务组件需更新",
        title: "服务组件版本不匹配",
        description: "分流服务与当前程序版本不匹配。更新需要管理员权限，期间进程分流会短暂中断。",
        actions: (
          <Button
            size="small"
            theme="solid"
            type="warning"
            loading={componentBusy}
            onClick={() => installComp.mutate()}
          >
            更新组件
          </Button>
        ),
      };
    } else if (component === "Stopped") {
      pill = {
        color: "amber",
        icon: <IconAlertTriangle size="extra-small" />,
        label: "服务组件已停止",
        title: "服务组件已停止",
        description: "服务组件已停止，已启用的规则暂时无法生效。",
        actions: (
          <Button
            size="small"
            theme="solid"
            type="warning"
            loading={componentBusy}
            onClick={() => retryComp.mutate()}
          >
            启动组件
          </Button>
        ),
      };
    } else if (typeof component === "object" && "Error" in component) {
      pill = {
        color: "red",
        icon: <IconAlertTriangle size="extra-small" />,
        label: "服务组件异常",
        title: "服务组件异常",
        description: `服务组件异常：${component.Error.message}`,
        actions: (
          <>
            <Button
              size="small"
              loading={componentBusy}
              onClick={() => retryComp.mutate()}
            >
              重试
            </Button>
            <Button
              size="small"
              theme="solid"
              type="danger"
              loading={componentBusy}
              onClick={() => installComp.mutate()}
            >
              修复组件
            </Button>
          </>
        ),
      };
    } else if (component === "OwnedByOtherUser") {
      pill = {
        color: "amber",
        icon: <IconAlertTriangle size="extra-small" />,
        label: "服务组件被占用",
        title: "服务组件被其他用户占用",
        description: "服务组件被其他 Windows 用户占用，请在该用户下卸载组件后重试。",
      };
    }
  } else if (coreBad) {
    pill = {
      color: coreCrashed ? "red" : "amber",
      icon: <IconAlertTriangle size="extra-small" />,
      label: rawCoreStarting ? "内核启动中…" : coreCrashed ? "内核异常退出" : "内核未运行",
      title: rawCoreStarting ? "mihomo 内核正在启动" : coreCrashed ? "mihomo 内核异常退出" : "mihomo 内核未运行",
      description: rawCoreStarting
        ? "mihomo 内核正在启动中，进程分流规则即将生效。"
        : "mihomo 内核当前已停止，应用与进程分流规则暂无法转发。",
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
          {coreCrashed ? "重启内核" : "启动内核"}
        </Button>
      ) : undefined,
    };
  } else {
    const warnings: string[] = [];
    if (status?.tun_route_warning) warnings.push(status.tun_route_warning);
    if (procStatus && typeof procStatus.guard_state === "object") {
      warnings.push(`系统级阻断已降级：${procStatus.guard_state.Degraded.reason}`);
    }
    if (showTunNotReady) {
      warnings.push("TUN 网卡尚未就绪");
    }
    if (warnings.length > 0) {
      pill = {
        color: "amber",
        icon: <IconAlertTriangle size="extra-small" />,
        label: warnings.length === 1 ? warnings[0] : `${warnings.length} 项运行提示`,
        title: "运行状态提示",
        description: warnings.join("；"),
      };
    }
  }

  if (!pill) return null;

  return (
    <Popover
      visible={popOpen}
      onVisibleChange={setPopOpen}
      trigger="click"
      position="bottomLeft"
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

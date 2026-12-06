import type { ReactNode } from "react";
import { Badge, Button, Card, Tag, Tooltip, Typography } from "@douyinfe/semi-ui-19";
import {
  IconAlertTriangle,
  IconChevronDown,
  IconChevronRight,
  IconLink,
  IconPlay,
} from "@douyinfe/semi-icons";
import { AppIcon } from "../../components/AppIcons";
import { ActionMenu, type ActionMenuItem } from "../../components/Primitives";
import { DelayBadge, ProxySwitch, type CardProps } from "./shared";

function BlockShieldIcon() {
  return (
    <svg
      width="13"
      height="13"
      viewBox="0 0 16 16"
      fill="none"
      aria-hidden="true"
      style={{ display: "block" }}
    >
      <path
        d="M8 1.6L2.8 3.7v4.1c0 3.3 2.2 5.9 5.2 6.7 3-.8 5.2-3.4 5.2-6.7V3.7L8 1.6Z"
        stroke="currentColor"
        strokeWidth="1.45"
        strokeLinejoin="round"
      />
      <path
        d="M5.7 8.1l1.6 1.5 3.1-3.2"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/**
 * 应用加速卡片
 * - on_fault === 'Block'：主启动按钮绝不裸连，按缺失状态引导「选节点并启动 / 开代理并启动」，
 *   正常态为「启动应用」，运行中为「切到前台」；极少数排障可在 ⋯ 菜单中使用「临时直连启动」。
 * - on_fault === 'Direct'：保持开关管分流、未开代理显示「直连启动」。
 * - 异常胶囊仅在绑定真实修复动作时渲染为按钮，否则为静态状态标签。
 */
export function CardGlow(p: CardProps) {
  const { app, status, busy, nodeText, nodeValid } = p;
  const hasNode = !!app.node;
  const hasTarget = hasNode || app.target === "Direct";
  const hasLaunch = app.can_launch;
  const isBuiltin = app.source !== "custom";
  const isIssue = status.tone === "warn" || status.tone === "error";
  const isBlockProtected = app.on_fault === "Block";
  const canEscapeDirect =
    hasLaunch && !app.running && isBlockProtected && !app.enabled && Boolean(p.onDirectLaunch);

  const ctaMode: "running" | "idle" | "direct" = app.running
    ? "running"
    : app.enabled || isBlockProtected
      ? "idle"
      : "direct";

  const ctaLabel = app.running
    ? "切到前台"
    : isBlockProtected
      ? !hasNode || !nodeValid
        ? "选节点并启动"
        : !app.enabled
          ? "开代理并启动"
          : "启动应用"
      : app.enabled
        ? "启动应用"
        : "直连启动";

  const menuItems: ActionMenuItem[] = [
    { label: "编辑配置", onClick: p.onEdit },
    ...(canEscapeDirect && p.onDirectLaunch
      ? [{ label: "临时直连启动", onClick: p.onDirectLaunch }]
      : []),
    ...(isBuiltin && app.customized && p.onReset
      ? [{ label: "恢复默认", onClick: p.onReset }]
      : []),
    {
      label: isBuiltin ? "隐藏应用" : "删除应用",
      danger: !isBuiltin,
      dividerBefore: true,
      onClick: p.onRemoveOrHide,
    },
  ];

  const isInvalidNode = hasNode && !nodeValid;
  const targetDisplay = hasTarget ? (nodeValid ? nodeText : `${nodeText}（已失效）`) : "";

  const metaParts: ReactNode[] = [];
  if (status.tone === "ok" || status.tone === "pending") {
    const dotColor =
      status.tone === "ok" ? "var(--semi-color-success)" : "var(--semi-color-primary)";
    metaParts.push(
      <span
        key="status"
        style={{
          display: "inline-flex",
          alignItems: "center",
          gap: 5,
          fontSize: 12,
          fontWeight: 500,
          color: dotColor,
        }}
      >
        <span
          aria-hidden="true"
          style={{
            width: 6,
            height: 6,
            borderRadius: "50%",
            background: dotColor,
            flexShrink: 0,
          }}
        />
        {status.label}
      </span>,
    );
  }
  if (app.running) {
    metaParts.push(
      <Typography.Text key="running" type="secondary" size="small">
        运行中
      </Typography.Text>,
    );
  }
  if (metaParts.length === 0) {
    metaParts.push(
      <Typography.Text key="source" type="tertiary" size="small">
        {app.source === "custom" ? "自定义应用" : app.customized ? "内置预置 · 已修改" : "内置预置"}
      </Typography.Text>,
    );
  } else if (app.source === "custom") {
    metaParts.push(
      <Typography.Text key="source" type="tertiary" size="small">
        自定义
      </Typography.Text>,
    );
  } else if (app.customized) {
    metaParts.push(
      <Typography.Text key="customized" type="tertiary" size="small">
        已修改
      </Typography.Text>,
    );
  }

  return (
    <Card
      bordered
      shadows="hover"
      style={{
        height: "100%",
        borderColor:
          status.tone === "error"
            ? "var(--semi-color-danger-light-active)"
            : status.tone === "warn"
              ? "var(--semi-color-warning-light-active)"
              : status.tone === "ok"
                ? "var(--semi-color-success-light-active)"
                : undefined,
      }}
      bodyStyle={{
        padding: 14,
        height: "100%",
        boxSizing: "border-box",
        display: "flex",
        flexDirection: "column",
        gap: 12,
      }}
    >
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 8,
        }}
      >
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 10,
            minWidth: 0,
            flex: 1,
          }}
        >
          <div style={{ flexShrink: 0, display: "inline-flex" }}>
            {app.running && !isIssue ? (
              <Badge dot type="success">
                <AppIcon id={app.id} name={app.name} icon={app.icon} size={36} />
              </Badge>
            ) : (
              <AppIcon id={app.id} name={app.name} icon={app.icon} size={36} />
            )}
          </div>

          <div
            style={{
              display: "flex",
              flexDirection: "column",
              gap: 2,
              minWidth: 0,
              flex: 1,
            }}
          >
            <div
              style={{
                display: "flex",
                alignItems: "center",
                gap: 5,
                minWidth: 0,
              }}
            >
              <Typography.Text
                strong
                style={{
                  fontSize: 14.5,
                  lineHeight: 1.25,
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap",
                }}
              >
                {app.name}
              </Typography.Text>
              {isBlockProtected && (
                <Tooltip
                  content="已开启代理不可用时阻断联网，主按钮启动将确保先经由代理节点"
                  position="top"
                >
                  <span
                    aria-label="已开启故障阻断保护"
                    style={{
                      display: "inline-flex",
                      alignItems: "center",
                      justifyContent: "center",
                      color: app.enabled
                        ? "var(--semi-color-primary)"
                        : "var(--semi-color-text-2)",
                      opacity: app.enabled ? 0.9 : 0.65,
                      flexShrink: 0,
                      cursor: "help",
                    }}
                  >
                    <BlockShieldIcon />
                  </span>
                </Tooltip>
              )}
            </div>

            <div style={{ minHeight: 20, display: "flex", alignItems: "center", minWidth: 0 }}>
              {isIssue ? (
                status.action && status.actionLabel ? (
                  <Tooltip content={status.detail}>
                    <span style={{ display: "inline-flex", maxWidth: "100%" }}>
                      <Button
                        size="small"
                        theme="light"
                        type={status.tone === "error" ? "danger" : "warning"}
                        icon={<IconAlertTriangle size="extra-small" />}
                        onClick={() => p.onIssueAction(status.action!)}
                        style={{
                          height: 20,
                          padding: "0 7px",
                          fontSize: 11.5,
                          maxWidth: "100%",
                        }}
                      >
                        <span
                          style={{
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                            whiteSpace: "nowrap",
                          }}
                        >
                          {status.actionLabel}
                        </span>
                        <IconChevronRight
                          size="extra-small"
                          style={{ flexShrink: 0, marginLeft: 2 }}
                        />
                      </Button>
                    </span>
                  </Tooltip>
                ) : (
                  <Tooltip content={status.detail}>
                    <span style={{ display: "inline-flex", maxWidth: "100%" }}>
                      <Tag
                        size="small"
                        color={status.tone === "error" ? "red" : "amber"}
                        type="light"
                        prefixIcon={<IconAlertTriangle size="extra-small" />}
                      >
                        {status.short}
                      </Tag>
                    </span>
                  </Tooltip>
                )
              ) : (
                <div
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 5,
                    minWidth: 0,
                    overflow: "hidden",
                    whiteSpace: "nowrap",
                  }}
                >
                  {metaParts.map((part, idx) => (
                    <span
                      key={idx}
                      style={{ display: "inline-flex", alignItems: "center", gap: 5 }}
                    >
                      {idx > 0 && (
                        <Typography.Text type="quaternary" size="small" aria-hidden="true">
                          ·
                        </Typography.Text>
                      )}
                      {part}
                    </span>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
          <ActionMenu label={`${app.name} `} items={menuItems} size="small" />
          <ProxySwitch app={app} busy={busy} onToggle={p.onToggle} />
        </div>
      </div>

      <div
        style={{
          display: "flex",
          alignItems: "center",
          height: 34,
          borderRadius: 6,
          overflow: "hidden",
          background: isInvalidNode
            ? "var(--semi-color-danger-light-default)"
            : "var(--semi-color-fill-0)",
          border: isInvalidNode
            ? `1px solid ${app.enabled ? "var(--semi-color-danger-light-active)" : "var(--semi-color-danger-light-hover)"}`
            : "1px solid transparent",
        }}
      >
        <div style={{ flex: 1, minWidth: 0 }}>
          <Tooltip content={hasTarget ? nodeText : "点击选择出口节点"} position="top">
            <span style={{ display: "block", width: "100%" }}>
              <Button
                block
                disabled={busy}
                theme="borderless"
                type={isInvalidNode ? "danger" : "tertiary"}
                aria-label={targetDisplay || "选择出口节点"}
                onClick={p.onPickNode}
                icon={<IconChevronDown size="small" />}
                iconPosition="right"
                style={{
                  height: 32,
                  padding: "0 10px",
                  justifyContent: "space-between",
                  fontSize: 12.5,
                  fontWeight: hasTarget ? 500 : 400,
                  color: isInvalidNode
                    ? "var(--semi-color-danger)"
                    : hasTarget
                      ? "var(--semi-color-text-0)"
                      : "var(--semi-color-text-3)",
                }}
              >
                <span
                  style={{
                    display: "block",
                    maxWidth: "100%",
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                    whiteSpace: "nowrap",
                    textAlign: "left",
                  }}
                >
                  {hasTarget ? targetDisplay : "选择出口节点"}
                </span>
              </Button>
            </span>
          </Tooltip>
        </div>
        {hasNode && nodeValid && (
          <>
            <span
              aria-hidden="true"
              style={{
                width: 1,
                height: 16,
                background: "var(--semi-color-border)",
                flexShrink: 0,
              }}
            />
            <DelayBadge
              app={app}
              delay={p.delay}
              pending={p.delayPending}
              coreRunning={p.coreRunning}
              embedded
              onClick={p.onTestDelay}
            />
          </>
        )}
      </div>

      {hasLaunch ? (
        <Button
          block
          loading={busy}
          disabled={busy}
          theme={ctaMode === "idle" ? "light" : "outline"}
          type={ctaMode === "idle" ? "primary" : "tertiary"}
          icon={app.running ? <IconChevronRight size="small" /> : <IconPlay size="small" />}
          iconPosition={app.running ? "right" : "left"}
          onClick={p.onLaunch}
          style={{ marginTop: "auto" }}
        >
          {ctaLabel}
        </Button>
      ) : (
        <Button
          block
          theme="borderless"
          type="tertiary"
          icon={<IconLink size="small" />}
          onClick={p.onEdit}
          style={{
            marginTop: "auto",
            border: "1px dashed var(--semi-color-border)",
            color: "var(--semi-color-text-2)",
            fontWeight: 400,
          }}
        >
          绑定启动程序
        </Button>
      )}
    </Card>
  );
}

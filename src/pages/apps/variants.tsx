import { useTranslation } from "react-i18next";
import { Button, Card, Tag, Tooltip, Typography } from "@douyinfe/semi-ui-19";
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
export function CardGlow(p: CardProps & {
  dragHandle?: React.ReactNode;
  pinned?: boolean;
  onPin?: () => void;
  onEarlier?: () => void;
  onLater?: () => void;
}) {
  const { t } = useTranslation("apps");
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
    ? t("card.ctaFocus")
    : isBlockProtected
      ? !hasNode || !nodeValid
        ? t("card.ctaPickAndLaunch")
        : !app.enabled
          ? t("card.ctaEnableAndLaunch")
          : t("card.ctaLaunch")
      : app.enabled
        ? t("card.ctaLaunch")
        : t("card.ctaDirectLaunch");

  const menuItems: ActionMenuItem[] = [
    ...(p.onPin ? [{
      label: t(p.pinned ? "card.unpin" : "card.pin"),
      onClick: p.onPin,
      restoreFocus: "keyboard" as const,
    }] : []),
    ...(p.onEarlier ? [{ label: t("card.moveEarlier"), onClick: p.onEarlier, restoreFocus: true }] : []),
    ...(p.onLater ? [{ label: t("card.moveLater"), onClick: p.onLater, restoreFocus: true }] : []),
    { label: t("card.menuEdit"), onClick: p.onEdit },
    ...(canEscapeDirect && p.onDirectLaunch
      ? [{ label: t("card.menuDirectLaunchOnce"), onClick: p.onDirectLaunch }]
      : []),
    ...(isBuiltin && app.customized && p.onReset
      ? [{ label: t("card.menuRestoreDefault"), onClick: p.onReset }]
      : []),
    {
      label: isBuiltin ? t("card.menuHide") : t("card.menuDelete"),
      danger: !isBuiltin,
      dividerBefore: true,
      onClick: p.onRemoveOrHide,
    },
  ];

  const isInvalidNode = hasNode && !nodeValid;
  const targetDisplay = hasTarget
    ? nodeValid
      ? nodeText
      : t("card.invalidNode", { name: nodeText })
    : "";

  const statusTagColor =
    status.tone === "ok"
      ? app.target === "Direct"
        ? "teal"
        : "green"
      : status.tone === "pending"
        ? "blue"
        : "grey";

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
            {p.dragHandle}
            <AppIcon id={app.id} name={app.name} icon={app.icon} size={36} />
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
                ellipsis={{ showTooltip: true }}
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
                  content={t("card.blockShieldTooltip")}
                  position="top"
                >
                  <span
                    aria-label={t("card.blockShieldAria")}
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
                          style={{ flexShrink: 0, marginInlineStart: 2 }}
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
                    gap: 6,
                    minWidth: 0,
                    overflow: "hidden",
                    whiteSpace: "nowrap",
                  }}
                >
                  <Tag size="small" type="light" color={statusTagColor}>
                    {status.label}
                  </Tag>
                  {app.running && (
                    <Typography.Text type="secondary" size="small">
                      {t("card.running")}
                    </Typography.Text>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
          <ActionMenu label={`${app.name} `} items={menuItems} size="small"
            triggerId={p.onPin ? `app-actions-${app.id}` : undefined} />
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
          <Tooltip content={hasTarget ? nodeText : t("card.pickNodeTooltip")} position="top">
            <span style={{ display: "block", width: "100%" }}>
              <Button
                block
                disabled={busy}
                theme="borderless"
                type={isInvalidNode ? "danger" : "tertiary"}
                aria-label={targetDisplay || t("card.pickNodePlaceholder")}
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
                    textAlign: "start",
                  }}
                >
                  {hasTarget ? targetDisplay : t("card.pickNodePlaceholder")}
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
          {t("card.bindLaunchPath")}
        </Button>
      )}
    </Card>
  );
}

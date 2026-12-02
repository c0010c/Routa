import type { CSSProperties, ReactNode } from "react";
import { Banner, Dropdown, Tooltip, Typography } from "@douyinfe/semi-ui-19";
import { IconChevronDown, IconInfoCircle, IconMore } from "@douyinfe/semi-icons";

/** Returns the dedicated overlay portal root inside the window body below the 40px titlebar. */
export function getWindowBodyContainer(): HTMLElement {
  return (
    document.getElementById("routa-portal-root") ??
    document.getElementById("routa-window-body") ??
    document.body
  );
}

/** Smoothly scrolls an expanded collapsible block into view inside a fixed-height modal. */
export function scrollExpandedIntoView(el: HTMLElement | null, delayMs = 265) {
  if (!el) return;
  window.setTimeout(() => {
    el.scrollIntoView({ behavior: "smooth", block: "end" });
  }, delayMs);
}

/** Keyboard-accessible ⓘ tooltip trigger. */
export function InfoButton({
  content,
  label = "查看说明",
  position = "top",
}: {
  content: ReactNode;
  label?: string;
  position?: "top" | "bottom" | "left" | "right" | "bottomLeft" | "bottomRight";
}) {
  return (
    <Tooltip content={content} position={position}>
      <button
        type="button"
        className="routa-info-btn"
        aria-label={label}
        onClick={(e) => e.stopPropagation()}
      >
        <IconInfoCircle size="small" />
      </button>
    </Tooltip>
  );
}

/**
 * 4-part Flex page layout eliminating all `100vh` hardcoded heights and double scrollbars.
 * Header, toolbar, and footer stay fixed while `children` scrolls internally.
 */
export function PageFrame({
  title,
  subtitle,
  extra,
  toolbar,
  footer,
  maxWidth = 1120,
  scrollable = true,
  children,
}: {
  title: ReactNode;
  subtitle?: ReactNode;
  extra?: ReactNode;
  toolbar?: ReactNode;
  footer?: ReactNode;
  maxWidth?: number;
  scrollable?: boolean;
  children: ReactNode;
}) {
  return (
    <div
      className="routa-page-frame"
      style={{ maxWidth, width: "100%", minWidth: 0, margin: "0 auto" }}
    >
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 12,
          flexWrap: "wrap",
          flexShrink: 0,
        }}
      >
        <div style={{ minWidth: 0 }}>
          {typeof title === "string" ? (
            <Typography.Title heading={3} style={{ margin: 0, lineHeight: 1.25 }}>
              {title}
            </Typography.Title>
          ) : (
            title
          )}
          {subtitle && (
            <Typography.Text
              type="tertiary"
              size="small"
              className="tabular-nums"
              style={{ display: "block", marginTop: 2 }}
            >
              {subtitle}
            </Typography.Text>
          )}
        </div>
        {extra && (
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>{extra}</div>
        )}
      </div>

      {toolbar && <div style={{ flexShrink: 0 }}>{toolbar}</div>}

      <div
        className={scrollable ? "routa-scroll-panel" : undefined}
        style={{
          flex: 1,
          minHeight: 0,
          minWidth: 0,
          display: scrollable ? "block" : "flex",
          flexDirection: scrollable ? undefined : "column",
          paddingRight: scrollable ? 4 : 0,
        }}
      >
        {children}
      </div>

      {footer && <div style={{ flexShrink: 0 }}>{footer}</div>}
    </div>
  );
}

/** Non-dismissible inline alert banner. */
export function InlineAlert({
  type,
  description,
  action,
}: {
  type: "info" | "warning" | "danger" | "success";
  description: ReactNode;
  action?: ReactNode;
}) {
  return (
    <Banner
      type={type}
      fullMode={false}
      bordered
      closeIcon={null}
      description={
        action ? (
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 12,
              flexWrap: "wrap",
            }}
          >
            <span style={{ flex: 1, minWidth: 0 }}>{description}</span>
            <div style={{ display: "flex", alignItems: "center", gap: 8, flexShrink: 0 }}>
              {action}
            </div>
          </div>
        ) : (
          description
        )
      }
    />
  );
}

export interface ActionMenuItem {
  label: string;
  danger?: boolean;
  disabled?: boolean;
  dividerBefore?: boolean;
  onClick: () => void;
}

/** Dropdown menu with native button trigger. */
export function ActionMenu({
  label,
  items,
  size = "small",
}: {
  label: string;
  items: ActionMenuItem[];
  size?: "small" | "default";
}) {
  const dim = size === "small" ? 28 : 32;
  return (
    <Dropdown
      trigger="click"
      clickToHide
      position="bottomRight"
      render={
        <Dropdown.Menu>
          {items.map((item, idx) => (
            <span key={item.label + idx}>
              {item.dividerBefore && <Dropdown.Divider />}
              <Dropdown.Item
                type={item.danger ? "danger" : undefined}
                disabled={item.disabled}
                onClick={() => item.onClick()}
              >
                {item.label}
              </Dropdown.Item>
            </span>
          ))}
        </Dropdown.Menu>
      }
    >
      <button
        type="button"
        className="nd-icon-btn"
        aria-label={`${label}更多操作`}
        style={{ width: dim, height: dim }}
        onClick={(e) => e.stopPropagation()}
      >
        <IconMore size="small" />
      </button>
    </Dropdown>
  );
}

/** Native full-width selector trigger avoiding Semi Button center-alignment squeeze. */
export function PickerTrigger({
  label,
  placeholder = "选择节点",
  hasValue = true,
  error = false,
  disabled = false,
  onClick,
  ariaLabel,
  style,
}: {
  label: string;
  placeholder?: string;
  hasValue?: boolean;
  error?: boolean;
  disabled?: boolean;
  onClick: () => void;
  ariaLabel?: string;
  style?: CSSProperties;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      aria-label={ariaLabel ?? label}
      onClick={onClick}
      className={`routa-picker-trigger ${!hasValue ? "placeholder" : ""} ${error ? "error" : ""}`}
      style={style}
    >
      <span className="routa-picker-trigger-label">{hasValue ? label : placeholder}</span>
      <IconChevronDown
        size="small"
        style={{ color: error ? "#c42b1c" : "#8c96a6", flexShrink: 0 }}
      />
    </button>
  );
}

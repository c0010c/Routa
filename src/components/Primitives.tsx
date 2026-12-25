import { useRef, type CSSProperties, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Banner, Button, Dropdown, Tooltip, Typography } from "@douyinfe/semi-ui-19";
import { IconChevronDown, IconInfoCircle, IconMore } from "@douyinfe/semi-icons";
import { isRtlLocale } from "../i18n";

/** Returns the dedicated overlay portal root inside the window body below the 40px titlebar. */
export function getWindowBodyContainer(): HTMLElement {
  return (
    document.getElementById("routa-portal-root") ??
    document.getElementById("routa-window-body") ??
    document.body
  );
}

const MODAL_HEIGHT_MAP = {
  delete: 320,
  sm: 420,
  md: 500,
  lg: 620,
} as const;

export type ModalHeightTier = keyof typeof MODAL_HEIGHT_MAP;

/**
 * Native Semi Modal props enforcing fixed height, fixed header/footer,
 * internal body scrolling, and small-screen max-height clamping (AGENTS.md).
 */
export function modalFixedProps(
  tier: ModalHeightTier,
  opts?: { flexBody?: boolean },
): {
  centered: true;
  getPopupContainer: () => HTMLElement;
  style: CSSProperties;
  bodyStyle: CSSProperties;
} {
  const px = MODAL_HEIGHT_MAP[tier];
  return {
    centered: true,
    getPopupContainer: getWindowBodyContainer,
    style: {
      height: `min(${px}px, calc(100vh - 72px))`,
      maxHeight: "calc(100vh - 72px)",
    },
    bodyStyle: opts?.flexBody
      ? {
          overflow: "hidden",
          display: "flex",
          flexDirection: "column",
          minHeight: 0,
        }
      : {
          overflowY: "auto",
          overflowX: "hidden",
          minHeight: 0,
        },
  };
}

/** Smoothly scrolls an expanded collapsible block into view inside a fixed-height modal. */
export function scrollExpandedIntoView(el: HTMLElement | null, delayMs = 265) {
  if (!el) return;
  window.setTimeout(() => {
    el.scrollIntoView?.({ behavior: "smooth", block: "end" });
  }, delayMs);
}

/** Keyboard-accessible ⓘ tooltip trigger using Semi native Button. */
export function InfoButton({
  content,
  label,
  position = "top",
}: {
  content: ReactNode;
  label?: string;
  position?: "top" | "bottom" | "left" | "right" | "bottomLeft" | "bottomRight";
}) {
  const { t } = useTranslation("common");
  return (
    <Tooltip content={content} position={position}>
      <span style={{ display: "inline-flex" }} onClick={(e) => e.stopPropagation()}>
        <Button
          size="small"
          theme="borderless"
          type="tertiary"
          aria-label={label ?? t("primitives.infoLabel")}
          icon={<IconInfoCircle size="small" />}
          style={{ width: 22, height: 22, padding: 0 }}
        />
      </span>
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
      style={{
        height: "100%",
        display: "flex",
        flexDirection: "column",
        minHeight: 0,
        gap: 14,
        maxWidth,
        width: "100%",
        minWidth: 0,
        margin: "0 auto",
      }}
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
        style={{
          flex: 1,
          minHeight: 0,
          minWidth: 0,
          overflowY: scrollable ? "auto" : undefined,
          display: scrollable ? "block" : "flex",
          flexDirection: scrollable ? undefined : "column",
          paddingInlineEnd: scrollable ? 4 : 0,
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
  restoreFocus?: boolean | "keyboard";
  danger?: boolean;
  disabled?: boolean;
  dividerBefore?: boolean;
  onClick: () => void;
}

/** Dropdown menu with Semi native Button trigger. */
export function ActionMenu({
  label,
  items,
  triggerId,
  size = "small",
}: {
  label: string;
  items: ActionMenuItem[];
  triggerId?: string;
  size?: "small" | "default";
}) {
  const { t, i18n } = useTranslation("common");
  const trigger = useRef<HTMLElement | null>(null);
  return (
    <Dropdown
      trigger="click"
      clickToHide
      position={isRtlLocale(i18n.language) ? "bottomLeft" : "bottomRight"}
      render={
        <Dropdown.Menu>
          {items.map((item, idx) => (
            <span key={item.label + idx}>
              {item.dividerBefore && <Dropdown.Divider />}
              <Dropdown.Item
                type={item.danger ? "danger" : undefined}
                disabled={item.disabled}
                onClick={(event) => {
                  item.onClick();
                  if (item.restoreFocus === true || (item.restoreFocus === "keyboard" && event.detail === 0)) {
                    // Moving a card between sections remounts its button.
                    requestAnimationFrame(() => {
                      const button = triggerId ? document.getElementById(triggerId) : trigger.current;
                      button?.focus();
                    });
                  }
                }}
              >
                {item.label}
              </Dropdown.Item>
            </span>
          ))}
        </Dropdown.Menu>
      }
    >
      <Button
        id={triggerId}
        size={size}
        theme="borderless"
        type="tertiary"
        onClick={(e) => {
          trigger.current = e.currentTarget;
          e.stopPropagation();
        }}
        onKeyDown={e => {
          // Dropdown already forwards Enter/Space to click.
          if (e.key === "Enter" || e.key === " ") e.preventDefault();
        }}
        aria-label={t("primitives.moreActionsAria", { label })}
        icon={<IconMore size="small" />}
      />
    </Dropdown>
  );
}

/** Full-width selector trigger built on Semi native Button matching Semi Select aesthetics. */
export function PickerTrigger({
  label,
  placeholder,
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
  const { t } = useTranslation("common");
  const resolvedPlaceholder = placeholder ?? t("primitives.selectNode");
  return (
    <Button
      block
      disabled={disabled}
      theme={error ? "outline" : "light"}
      type={error ? "danger" : "tertiary"}
      aria-label={ariaLabel ?? label}
      onClick={onClick}
      icon={<IconChevronDown size="small" />}
      iconPosition="right"
      style={{
        justifyContent: "space-between",
        fontWeight: hasValue ? 500 : 400,
        color: error
          ? "var(--semi-color-danger)"
          : hasValue
            ? "var(--semi-color-text-0)"
            : "var(--semi-color-text-2)",
        ...style,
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
        {hasValue ? label : resolvedPlaceholder}
      </span>
    </Button>
  );
}

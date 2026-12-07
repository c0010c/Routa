import { Spin, Tag, Typography } from "@douyinfe/semi-ui-19";
import type { DelayResult } from "../bindings";
import { delayText, delayTone } from "../lib/format";

const TAG_COLOR_MAP = {
  green: "green",
  blue: "blue",
  amber: "amber",
  red: "red",
} as const;

const TEXT_TYPE_MAP = {
  green: "success",
  amber: "warning",
  red: "danger",
} as const;

export function DelayBadge({
  result,
  pending = false,
  running = true,
  disabled = false,
  emptyText = "未测试",
  target,
  capsule = false,
  onClick,
}: {
  result?: DelayResult;
  pending?: boolean;
  running?: boolean;
  disabled?: boolean;
  emptyText?: string;
  target?: string;
  capsule?: boolean;
  onClick?: () => void;
}) {
  const fresh = !pending && running && !disabled && Boolean(result && !result.stale);
  const numeric = fresh && result?.ms != null;
  const text = pending
    ? "测量中…"
    : disabled
      ? "—"
      : !running
        ? "内核未运行"
        : result?.stale
          ? "待重测"
          : result
            ? delayText(result)
            : emptyText;

  const tone = fresh ? delayTone(result!.ms) : null;
  const canClick = Boolean(onClick && !pending && running && !disabled);

  const handleActivate = () => {
    if (canClick) onClick?.();
  };

  if (capsule) {
    return (
      <span
        role={canClick ? "button" : undefined}
        tabIndex={canClick ? 0 : undefined}
        aria-label={canClick ? `重新测量 ${target ?? ""} 延迟，当前 ${text}` : undefined}
        onClick={
          canClick
            ? (e) => {
                e.stopPropagation();
                handleActivate();
              }
            : undefined
        }
        onKeyDown={
          canClick
            ? (e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  e.stopPropagation();
                  handleActivate();
                }
              }
            : undefined
        }
        style={{ display: "inline-flex", cursor: canClick ? "pointer" : "default" }}
      >
        <Tag
          size="small"
          shape="circle"
          color={tone ? TAG_COLOR_MAP[tone] : "grey"}
          prefixIcon={pending ? <Spin size="small" /> : undefined}
        >
          <span className="tabular-nums">{text}</span>
        </Tag>
      </span>
    );
  }

  return (
    <Typography.Text
      size="small"
      strong={numeric}
      type={tone ? (tone === "blue" ? undefined : TEXT_TYPE_MAP[tone]) : "tertiary"}
      className="tabular-nums"
      role={canClick ? "button" : undefined}
      tabIndex={canClick ? 0 : undefined}
      aria-label={canClick ? `重新测量 ${target ?? ""} 延迟，当前 ${text}` : undefined}
      onClick={
        canClick
          ? (e) => {
              e.stopPropagation();
              handleActivate();
            }
          : undefined
      }
      onKeyDown={
        canClick
          ? (e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                e.stopPropagation();
                handleActivate();
              }
            }
          : undefined
      }
      style={{
        display: "inline-flex",
        alignItems: "center",
        gap: 4,
        color: tone === "blue" ? "var(--semi-color-primary)" : undefined,
        cursor: canClick ? "pointer" : "default",
        whiteSpace: "nowrap",
      }}
    >
      {pending && <Spin size="small" />}
      {text}
    </Typography.Text>
  );
}

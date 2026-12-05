import { Dropdown, Spin, Tooltip } from "@douyinfe/semi-ui-19";
import {
  IconAlertTriangle,
  IconChevronDown,
  IconChevronRight,
  IconMore,
  IconPlay,
  IconSetting,
} from "@douyinfe/semi-icons";
import { AppIcon } from "../../components/AppIcons";
import { DelayChip, ProxySwitch, TONE_COLOR, type CardProps } from "./shared";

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
 * - 异常胶囊仅在绑定真实修复动作时渲染为按钮，否则为静态状态文本。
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

  return (
    <div className={`v2-glow-card ${app.enabled ? "is-on" : "is-off"} tone-${status.tone}`}>
      <div className="v2-glow-top">
        <div className="v2-glow-head-left">
          <div className="v2-glow-icon-wrap">
            <AppIcon id={app.id} name={app.name} icon={app.icon} size={36} />
            {app.running && !isIssue && <span className="v2-live-badge" title="正在运行" />}
          </div>

          <div className="v2-glow-meta">
            <div className="v2-glow-name-row">
              <span className="v2-glow-name">{app.name}</span>
              {isBlockProtected && (
                <Tooltip
                  content="已开启代理不可用时阻断联网，主按钮启动将确保先经由代理节点"
                  position="top"
                >
                  <span className="v2-block-shield" aria-label="已开启故障阻断保护">
                    <BlockShieldIcon />
                  </span>
                </Tooltip>
              )}
              {app.source === "custom" ? (
                <span className="v2-custom-tag">自定义</span>
              ) : app.customized ? (
                <span className="v2-custom-tag modified">已修改</span>
              ) : null}
            </div>
            <div className="v2-glow-sub">
              {isIssue ? (
                status.action && status.actionLabel ? (
                  <div
                    style={{
                      display: "inline-flex",
                      alignItems: "center",
                      gap: 6,
                      maxWidth: "100%",
                    }}
                  >
                    <Tooltip content={status.detail}>
                      <button
                        type="button"
                        className={`v2-inline-alert ${status.tone}`}
                        onClick={() => p.onIssueAction(status.action!)}
                      >
                        <IconAlertTriangle size="extra-small" />
                        <span>{status.actionLabel}</span>
                        <IconChevronRight
                          size="extra-small"
                          style={{ flexShrink: 0, opacity: 0.8 }}
                        />
                      </button>
                    </Tooltip>
                  </div>
                ) : (
                  <Tooltip content={status.detail}>
                    <span className={`v2-inline-alert static ${status.tone}`}>
                      <IconAlertTriangle size="extra-small" />
                      <span>{status.short}</span>
                    </span>
                  </Tooltip>
                )
              ) : (
                <span className="v2-status-line">
                  <span className="v2-dot" style={{ background: TONE_COLOR[status.tone] }} />
                  <span>{status.label}</span>
                  {hasLaunch && (
                    <>
                      <span className="v2-mid-dot">·</span>
                      <span className="v2-run-text">{app.running ? "运行中" : "未运行"}</span>
                    </>
                  )}
                </span>
              )}
            </div>
          </div>
        </div>

        <div className="v2-glow-top-actions">
          <Dropdown
            trigger="click"
            clickToHide
            position="bottomRight"
            render={
              <Dropdown.Menu>
                <Dropdown.Item onClick={p.onEdit}>编辑配置</Dropdown.Item>
                {canEscapeDirect && (
                  <Dropdown.Item onClick={p.onDirectLaunch}>临时直连启动</Dropdown.Item>
                )}
                {isBuiltin && app.customized && p.onReset && (
                  <Dropdown.Item onClick={p.onReset}>恢复默认</Dropdown.Item>
                )}
                <Dropdown.Divider />
                <Dropdown.Item
                  type={isBuiltin ? undefined : "danger"}
                  onClick={p.onRemoveOrHide}
                >
                  {isBuiltin ? "隐藏应用" : "删除应用"}
                </Dropdown.Item>
              </Dropdown.Menu>
            }
          >
            <button
              type="button"
              className="v2-card-more-btn"
              aria-label={`${app.name} 更多操作`}
              onClick={(e) => e.stopPropagation()}
            >
              <IconMore size="small" />
            </button>
          </Dropdown>
          <ProxySwitch app={app} busy={busy} onToggle={p.onToggle} />
        </div>
      </div>

      <div
        className={`v2-surface-pill ${!app.enabled ? "dim" : ""} ${hasNode && !nodeValid ? "err" : ""}`}
      >
        <Tooltip content={hasTarget ? nodeText : "点击选择出口节点"} position="top">
          <button
            type="button"
            className="v2-surface-pill-main"
            disabled={busy}
            onClick={p.onPickNode}
          >
            <span className={`v2-node-name ${!hasTarget ? "empty" : ""}`}>
              {hasTarget ? (nodeValid ? nodeText : `${nodeText}（失效）`) : "选择出口节点"}
            </span>
            <IconChevronDown size="small" className="v2-chev" />
          </button>
        </Tooltip>
        {hasNode && nodeValid && (
          <DelayChip
            app={app}
            delay={p.delay}
            pending={p.delayPending}
            coreRunning={p.coreRunning}
            onClick={p.onTestDelay}
          />
        )}
      </div>

      {hasLaunch ? (
        <button
          type="button"
          disabled={busy}
          className={`v2-glow-cta ${ctaMode}`}
          onClick={p.onLaunch}
        >
          {busy ? (
            <Spin size="small" />
          ) : app.running ? (
            <>
              <span>{ctaLabel}</span>
              <IconChevronRight size="small" />
            </>
          ) : (
            <>
              <IconPlay size="small" />
              <span>{ctaLabel}</span>
            </>
          )}
        </button>
      ) : (
        <button type="button" className="v2-glow-cta unbound" onClick={p.onEdit}>
          <IconSetting size="small" />
          <span>绑定启动程序</span>
        </button>
      )}
    </div>
  );
}

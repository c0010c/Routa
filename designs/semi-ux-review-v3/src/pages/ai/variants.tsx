import type React from 'react';
import { Dropdown, Spin, Tooltip } from '@douyinfe/semi-ui';
import {
  IconAlertTriangle,
  IconChevronDown,
  IconChevronRight,
  IconMore,
  IconPlay,
  IconSetting,
} from '@douyinfe/semi-icons';
import { AiAppIcon } from '../../components/AiAppIcons';
import { DiffBadge } from '../../components/DiffAnnotations';
import { brandOf, DelayChip, ProxySwitch, TONE_COLOR, type CardProps } from './shared';

/**
 * 品牌微光卡 (Ambient Glow)
 * - 开关管分流，按钮管启动：未开代理时底部呈现白底细描边「直连启动」；
 * - 异常胶囊仅在绑定真实修复动作时渲染为按钮，否则为静态状态文本。
 */
export function CardGlow(p: CardProps) {
  const { app, status, busy, nodeText, nodeValid } = p;
  const brand = brandOf(app);
  const hasNode = !!app.node;
  const hasLaunch = Boolean(app.launch_path?.trim());
  const isBuiltin = app.source !== 'custom';
  const isIssue = status.tone === 'warn' || status.tone === 'error';

  return (
    <div
      className={`v2-glow-card ${app.enabled ? 'is-on' : 'is-off'} tone-${status.tone}`}
      style={{ '--brand-rgb': brand.rgb, '--brand-hex': brand.hex } as React.CSSProperties}
    >
      <div className="v2-glow-ambient" aria-hidden />

      <div className="v2-glow-top">
        <div className="v2-glow-icon-wrap">
          <AiAppIcon id={app.id} name={app.name} accentColor={app.accent_color} size={44} />
          {app.running && !isIssue && <span className="v2-live-badge" title="正在运行" />}
        </div>

        <div className="v2-glow-top-actions">
          <Dropdown
            trigger="click"
            clickToHide
            position="bottomRight"
            render={
              <Dropdown.Menu>
                <Dropdown.Item onClick={p.onEdit}>编辑配置</Dropdown.Item>
                {isBuiltin && app.customized && p.onReset && (
                  <Dropdown.Item onClick={p.onReset}>恢复默认</Dropdown.Item>
                )}
                <Dropdown.Divider />
                <Dropdown.Item
                  type={isBuiltin ? undefined : 'danger'}
                  onClick={p.onRemoveOrHide}
                >
                  {isBuiltin ? '隐藏应用' : '删除应用'}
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

      <div className="v2-glow-meta">
        <div className="v2-glow-name-row">
          <span className="v2-glow-name">{app.name}</span>
          {app.source === 'custom' ? (
            <span className="v2-custom-tag">自定义</span>
          ) : app.customized ? (
            <span className="v2-custom-tag modified">已修改</span>
          ) : null}
        </div>
        <div className="v2-glow-sub">
          {isIssue ? (
            status.action && status.actionLabel ? (
              <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, maxWidth: '100%' }}>
                <Tooltip content={status.detail}>
                  <button
                    type="button"
                    className={`v2-inline-alert ${status.tone}`}
                    onClick={() => p.onIssueAction(status.action!)}
                  >
                    <IconAlertTriangle size="extra-small" />
                    <span>{status.actionLabel}</span>
                    <IconChevronRight size="extra-small" style={{ flexShrink: 0, opacity: 0.8 }} />
                  </button>
                </Tooltip>
                <DiffBadge id={3} position="top" />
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
              <span className="v2-mid-dot">·</span>
              <span className="v2-run-text">
                {app.running ? '运行中' : `未运行（关联 ${app.processes.length} 项）`}
              </span>
            </span>
          )}
        </div>
      </div>

      <div className={`v2-surface-pill ${!app.enabled ? 'dim' : ''} ${hasNode && !nodeValid ? 'err' : ''}`}>
        <Tooltip content={hasNode ? nodeText : '点击选择出口节点'} position="top">
          <button
            type="button"
            className="v2-surface-pill-main"
            disabled={busy}
            onClick={p.onPickNode}
          >
            <span className={`v2-node-name ${!hasNode ? 'empty' : ''}`}>
              {hasNode ? (nodeValid ? nodeText : `${nodeText}（失效）`) : '选择出口节点'}
            </span>
            <IconChevronDown size="small" className="v2-chev" />
          </button>
        </Tooltip>
        {hasNode && nodeValid && (
          <DelayChip
            app={app}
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
          className={`v2-glow-cta ${app.running ? 'running' : app.enabled ? 'idle' : 'direct'}`}
          onClick={p.onLaunch}
        >
          {busy ? (
            <Spin size="small" />
          ) : app.running ? (
            <>
              <span>切到前台</span>
              <IconChevronRight size="small" />
            </>
          ) : app.enabled ? (
            <>
              <IconPlay size="small" />
              <span>启动应用</span>
            </>
          ) : (
            <>
              <IconPlay size="small" />
              <span>直连启动</span>
            </>
          )}
        </button>
      ) : (
        <button
          type="button"
          className="v2-glow-cta unbound"
          onClick={p.onEdit}
        >
          <IconSetting size="small" />
          <span>绑定启动程序</span>
        </button>
      )}
    </div>
  );
}

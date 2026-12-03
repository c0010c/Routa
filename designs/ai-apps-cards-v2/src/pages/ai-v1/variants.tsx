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
import { brandOf, DelayChip, ProxySwitch, TONE_COLOR, type CardProps } from './shared';

/**
 * 品牌微光卡 (Ambient Glow) — 正式重构版
 * 顶部品牌柔光随代理开关亮起；右上角轻量「···」收纳配置/恢复默认/隐藏或删除；
 * 无启动程序的应用卡片退为简洁的「绑定启动程序」轻提示。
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
          {app.running && <span className="v2-live-badge" title="正在运行" />}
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
          {app.source === 'custom' && <span className="v2-custom-tag">自定义</span>}
        </div>
        <div className="v2-glow-sub">
          {isIssue ? (
            <Tooltip content={status.detail}>
              <button
                type="button"
                className={`v2-inline-alert ${status.tone}`}
                onClick={status.canTransfer ? p.onTransfer : undefined}
              >
                <IconAlertTriangle size="extra-small" />
                <span>{status.canTransfer ? `${status.label} · 点击移交` : status.short}</span>
              </button>
            </Tooltip>
          ) : (
            <span className="v2-status-line">
              <span className="v2-dot" style={{ background: TONE_COLOR[status.tone] }} />
              <span>{status.label}</span>
              <span className="v2-mid-dot">·</span>
              <span className="v2-run-text">
                {app.running ? '运行中' : `${app.processes.length} 个进程`}
              </span>
            </span>
          )}
        </div>
      </div>

      <div className={`v2-surface-pill ${!app.enabled ? 'dim' : ''} ${hasNode && !nodeValid ? 'err' : ''}`}>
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
          className={`v2-glow-cta ${app.running ? 'running' : 'idle'}`}
          onClick={p.onLaunch}
        >
          {busy ? (
            <Spin size="small" />
          ) : app.running ? (
            <>
              <span>切到前台</span>
              <IconChevronRight size="small" />
            </>
          ) : (
            <>
              <IconPlay size="small" />
              <span>{app.enabled ? '启动应用' : '开启代理并启动'}</span>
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

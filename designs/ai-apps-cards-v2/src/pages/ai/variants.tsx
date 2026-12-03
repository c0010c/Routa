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
 * 品牌微光卡 (Ambient Glow · 审查优化版 v2)
 * - 开关与启动解耦：右上角开关管代理，底部按钮遵循当前代理状态启动（保留直连启动能力，消除未代理卡纯黑按钮喧宾夺主）
 * - 右上角「···」常驻淡灰可见且扩大热区与间距，避免误触开关
 * - 异常胶囊全部具备真实修复动作（移交冲突 / 启动内核 / 修复组件 / 打开诊断），无假按钮
 * - 内置应用被修改后展示轻量「已修改」标识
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
      className={`v3-glow-card ${app.enabled ? 'is-on' : 'is-off'} tone-${status.tone}`}
      style={{ '--brand-rgb': brand.rgb, '--brand-hex': brand.hex } as React.CSSProperties}
    >
      <div className="v3-glow-ambient" aria-hidden="true" />

      <div className="v3-glow-top">
        <div className="v3-glow-icon-wrap">
          <AiAppIcon id={app.id} name={app.name} accentColor={app.accent_color} size={42} />
          {app.running && (
            <Tooltip content="正在运行">
              <span className="v3-live-badge" role="status" aria-label="正在运行" />
            </Tooltip>
          )}
        </div>

        <div className="v3-glow-top-actions">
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
              className="v3-card-more-btn"
              aria-label={`${app.name} 更多操作`}
              onClick={(e) => e.stopPropagation()}
            >
              <IconMore size="small" />
            </button>
          </Dropdown>
          <ProxySwitch app={app} busy={busy} onToggle={p.onToggle} />
        </div>
      </div>

      <div className="v3-glow-meta">
        <div className="v3-glow-name-row">
          <span className="v3-glow-name" title={app.name}>
            {app.name}
          </span>
          {app.source === 'custom' && <span className="v3-meta-tag">自定义</span>}
          {isBuiltin && app.customized && <span className="v3-meta-tag modified">已修改</span>}
        </div>
        <div className="v3-glow-sub">
          {isIssue && status.actionKind ? (
            <Tooltip content={status.detail}>
              <button
                type="button"
                className={`v3-inline-alert ${status.tone}`}
                onClick={() => p.onStatusAction(status.actionKind!)}
              >
                <IconAlertTriangle size="extra-small" />
                <span>{status.actionText ?? status.label}</span>
              </button>
            </Tooltip>
          ) : (
            <Tooltip content={status.detail}>
              <span className="v3-status-line">
                <span className="v3-dot" style={{ background: TONE_COLOR[status.tone] }} />
                <span>{status.label}</span>
                <span className="v3-mid-dot">·</span>
                <span className="v3-run-text">
                  {app.running ? '运行中' : `${app.processes.length} 个进程`}
                </span>
              </span>
            </Tooltip>
          )}
        </div>
      </div>

      <div className={`v3-surface-pill ${!app.enabled ? 'dim' : ''} ${hasNode && !nodeValid ? 'err' : ''}`}>
        <button
          type="button"
          aria-label={`选择 ${app.name} 的出口节点`}
          className="v3-surface-pill-main"
          disabled={busy}
          onClick={p.onPickNode}
        >
          <span className={`v3-node-name ${!hasNode ? 'empty' : ''}`}>
            {hasNode ? (nodeValid ? nodeText : `${nodeText}（失效）`) : '选择出口节点'}
          </span>
          <IconChevronDown size="small" className="v3-chev" />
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
          className={`v3-glow-cta ${app.running ? 'running' : app.enabled ? 'proxied' : 'direct'}`}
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
              <span>{app.enabled ? '启动应用' : '直连启动'}</span>
            </>
          )}
        </button>
      ) : (
        <button
          type="button"
          className="v3-glow-cta unbound"
          onClick={p.onEdit}
        >
          <IconSetting size="small" />
          <span>绑定启动程序</span>
        </button>
      )}
    </div>
  );
}

import { useState } from 'react';
import { Button, Checkbox, Modal, Popover, Spin, Tag, Toast, Tooltip, Typography } from '@douyinfe/semi-ui';
import { IconArrowUp } from '@douyinfe/semi-icons';
import { BrandLockup } from './Brand';
import { DiffBadge, TitleBarDiffControls } from './DiffAnnotations';
import { getWindowBodyContainer } from './Primitives';
import { useRouta } from '../store/RoutaStore';
import { ruleLabel } from '../lib/refs';

const GITHUB_URL = 'https://github.com/c0010c/Routa';

function GitHubIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M12 2C6.477 2 2 6.484 2 12.017c0 4.425 2.865 8.18 6.839 9.504.5.092.682-.217.682-.483 0-.237-.008-.868-.013-1.703-2.782.605-3.369-1.343-3.369-1.343-.454-1.158-1.11-1.466-1.11-1.466-.908-.62.069-.608.069-.608 1.003.07 1.53 1.032 1.53 1.032.892 1.53 2.341 1.088 2.91.832.092-.647.35-1.088.636-1.338-2.22-.253-4.555-1.113-4.555-4.951 0-1.093.39-1.988 1.029-2.688-.103-.253-.446-1.272.098-2.65 0 0 .84-.27 2.75 1.026A9.564 9.564 0 0 1 12 6.844a9.59 9.59 0 0 1 2.504.337c1.909-1.296 2.747-1.027 2.747-1.027.546 1.379.202 2.398.1 2.651.64.7 1.028 1.595 1.028 2.688 0 3.848-2.339 4.695-4.566 4.943.359.309.678.92.678 1.855 0 1.338-.012 2.419-.012 2.747 0 .268.18.58.688.482A10.02 10.02 0 0 0 22 12.017C22 6.484 17.522 2 12 2Z" />
    </svg>
  );
}

function MinimizeIcon() {
  return (
    <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
      <line x1="0" y1="5" x2="10" y2="5" stroke="currentColor" strokeWidth="1.15" />
    </svg>
  );
}

function MaximizeIcon({ maximized }: { maximized: boolean }) {
  if (maximized) {
    return (
      <svg width="10" height="10" viewBox="0 0 10 10" fill="none" aria-hidden="true">
        <path d="M2.5 2.5V1h6.5v6.5H7.5" stroke="currentColor" strokeWidth="1.1" />
        <rect x="1" y="2.5" width="6.5" height="6.5" stroke="currentColor" strokeWidth="1.1" />
      </svg>
    );
  }
  return (
    <svg width="10" height="10" viewBox="0 0 10 10" fill="none" aria-hidden="true">
      <rect x="1" y="1" width="8" height="8" rx="0.8" stroke="currentColor" strokeWidth="1.15" />
    </svg>
  );
}

function CloseIcon() {
  return (
    <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
      <path d="M1 1l8 8M9 1L1 9" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
    </svg>
  );
}

/** Downgrades to quiet dot+version badge once viewed so it doesn't compete permanently (#12). */
function TitleBarUpdatePill() {
  const { updateState, installUpdate } = useRouta();
  const [open, setOpen] = useState(false);
  const [viewed, setViewed] = useState(false);

  if (updateState.kind === 'Idle') return null;

  if (updateState.kind === 'Checking') {
    return (
      <span className="routa-titlebar-update-pill" style={{ cursor: 'default' }}>
        <Spin size="small" />
        <span>检查更新中…</span>
      </span>
    );
  }

  if (updateState.kind === 'Downloading') {
    return (
      <span className="routa-titlebar-update-pill" style={{ cursor: 'default' }}>
        <Spin size="small" />
        <span className="tabular-nums">下载 v{updateState.version} ({updateState.progress}%)</span>
      </span>
    );
  }

  if (updateState.kind === 'Installing') {
    return (
      <span className="routa-titlebar-update-pill" style={{ cursor: 'default' }}>
        <Spin size="small" />
        <span>正在升级 v{updateState.version}…</span>
      </span>
    );
  }

  const noteLines = updateState.notes
    .split('\n')
    .map((l) => l.replace(/^[•·\-]\s*/, '').trim())
    .filter(Boolean);

  return (
    <Popover
      visible={open}
      onVisibleChange={(next) => {
        setOpen(next);
        if (next) setViewed(true);
      }}
      trigger="click"
      position="bottomRight"
      spacing={8}
      content={
        <div style={{ width: 324, padding: 16, display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <Typography.Text strong style={{ fontSize: 14 }}>
              新版本 v{updateState.version} 已就绪
            </Typography.Text>
            <Tag size="small" color="blue">
              可升级
            </Tag>
          </div>
          <ul
            style={{
              margin: 0,
              paddingLeft: 16,
              color: '#4b5668',
              fontSize: 12.5,
              lineHeight: 1.65,
              display: 'flex',
              flexDirection: 'column',
              gap: 3,
            }}
          >
            {noteLines.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
          <Typography.Text type="tertiary" size="small" style={{ lineHeight: 1.5 }}>
            升级时 Routa 会退出并重启，代理将短暂断开；安装前会自动校验签名。
          </Typography.Text>
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, paddingTop: 4 }}>
            <Button
              size="small"
              className="routa-btn-neutral"
              onClick={() => {
                setViewed(true);
                setOpen(false);
              }}
            >
              稍后
            </Button>
            <Button
              size="small"
              theme="solid"
              type="primary"
              onClick={() => {
                setOpen(false);
                installUpdate();
              }}
            >
              立即升级
            </Button>
          </div>
        </div>
      }
    >
      <button
        type="button"
        className={`routa-titlebar-update-pill ${viewed ? 'viewed' : ''}`}
        aria-label={`发现新版本 v${updateState.version}，点击查看详情并升级`}
        onClick={(e) => {
          e.stopPropagation();
          setOpen((v) => !v);
          setViewed(true);
        }}
      >
        <span className="routa-update-dot" />
        {!viewed && <IconArrowUp size="extra-small" />}
        <span className="tabular-nums">{viewed ? `v${updateState.version}` : `升级到 v${updateState.version}`}</span>
      </button>
    </Popover>
  );
}

export function WindowTitleBar() {
  const {
    windowMaximized,
    setWindowMaximized,
    preferences,
    settings,
    updateSettings,
    processRules,
  } = useRouta();
  const [exitOpen, setExitOpen] = useState(false);
  const [dontAsk, setDontAsk] = useState(false);

  const blockingRules = processRules.filter((r) => r.user_enabled && r.on_fault === 'Block');

  const handleClose = () => {
    if (preferences.close_to_tray) {
      Toast.info({ content: '已最小化到系统托盘（可在「设置 → 常规」修改）', duration: 1.8, showClose: false });
      return;
    }
    if (settings.exit_prompt && blockingRules.length > 0) {
      setDontAsk(false);
      setExitOpen(true);
      return;
    }
    Toast.info({ content: 'Routa 已退出（原型演示）', duration: 1.8, showClose: false });
  };

  return (
    <>
      <header
        className="routa-titlebar"
        aria-label="窗口标题栏"
        onDoubleClick={(e) => {
          if ((e.target as HTMLElement).closest('button, a')) return;
          setWindowMaximized(!windowMaximized);
        }}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 10,
            paddingLeft: 16,
            minWidth: 0,
          }}
        >
          <BrandLockup height={21} />
        </div>

        <div style={{ display: 'flex', alignItems: 'center', height: '100%' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, paddingRight: 10 }}>
            <TitleBarDiffControls />
            <div style={{ width: 1, height: 14, background: '#e5e8ef', margin: '0 2px' }} />
            <TitleBarUpdatePill />
            <DiffBadge id={12} position="bottomRight" />

            <Tooltip content="GitHub 仓库 · github.com/c0010c/Routa" position="bottom">
              <a
                href={GITHUB_URL}
                target="_blank"
                rel="noopener noreferrer"
                aria-label="打开 Routa GitHub 仓库"
                className="routa-titlebar-icon-btn"
              >
                <GitHubIcon />
              </a>
            </Tooltip>
          </div>

          <div
            style={{
              width: 1,
              height: 16,
              background: '#e5e8ef',
              marginRight: 2,
              flexShrink: 0,
            }}
          />

          <div style={{ display: 'flex', alignItems: 'stretch', height: '100%' }}>
            <Tooltip content="最小化" position="bottom">
              <button
                type="button"
                aria-label="最小化"
                className="routa-win-btn"
                onClick={() => Toast.info({ content: '窗口已最小化到任务栏（原型演示）', duration: 1.6, showClose: false })}
              >
                <MinimizeIcon />
              </button>
            </Tooltip>

            <Tooltip content={windowMaximized ? '向下还原窗口' : '最大化'} position="bottom">
              <button
                type="button"
                aria-label={windowMaximized ? '向下还原窗口' : '最大化'}
                className="routa-win-btn"
                onClick={() => setWindowMaximized(!windowMaximized)}
              >
                <MaximizeIcon maximized={windowMaximized} />
              </button>
            </Tooltip>

            <Tooltip content={preferences.close_to_tray ? '关闭（最小化到托盘）' : '关闭并退出'} position="bottomRight">
              <button
                type="button"
                aria-label="关闭"
                className="routa-win-btn close"
                onClick={handleClose}
              >
                <CloseIcon />
              </button>
            </Tooltip>
          </div>
        </div>
      </header>

      <Modal
        visible={exitOpen}
        title="退出 Routa？"
        onCancel={() => setExitOpen(false)}
        width={480}
        className="routa-fixed-modal routa-modal-h-delete"
        getPopupContainer={getWindowBodyContainer}
        footer={
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
            <Button className="routa-btn-neutral" onClick={() => setExitOpen(false)}>
              取消
            </Button>
            <Button
              className="routa-btn-neutral"
              onClick={() => {
                if (dontAsk) updateSettings({ exit_prompt: false });
                setExitOpen(false);
                Toast.info({ content: '已退出 Routa，所选规则继续保持断网阻断（原型演示）', duration: 2, showClose: false });
              }}
            >
              保持阻断并退出
            </Button>
            <Button
              theme="solid"
              type="primary"
              onClick={() => {
                if (dontAsk) updateSettings({ exit_prompt: false });
                setExitOpen(false);
                Toast.success({ content: '本次退出已临时解除阻断，下次启动自动恢复', duration: 2, showClose: false });
              }}
            >
              本次退出解除阻断
            </Button>
          </div>
        }
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <Typography.Text style={{ lineHeight: 1.65 }}>
            以下规则开启了故障阻断，退出后对应程序会断网直到 Routa 再次运行：
            <strong>{blockingRules.map(ruleLabel).join('、')}</strong>
          </Typography.Text>
          <Typography.Text type="secondary" size="small">
            选择「本次退出解除阻断」后，退出期间相关程序可正常直连，下次启动 Routa 时自动恢复阻断保护。
          </Typography.Text>
          <Checkbox checked={dontAsk} onChange={(e) => setDontAsk(Boolean(e.target.checked))}>
            不再提示
          </Checkbox>
        </div>
      </Modal>
    </>
  );
}

import { useEffect, useState } from "react";
import { Button, Popover, Spin, Tag, Tooltip, Typography } from "@douyinfe/semi-ui-19";
import { IconArrowUp } from "@douyinfe/semi-icons";
import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { BrandLockup } from "./BrandLockup";
import { installUpdate, useUpdate } from "../api/update";
import { useDesktopState } from "../api/desktop";
import { commands } from "../bindings";
import { errorMessage } from "../api/client";
import { useApplyResult } from "./ApplyResultSnackbar";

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

function TitleBarUpdatePill() {
  const { data: update } = useUpdate();
  const { showError } = useApplyResult();
  const [open, setOpen] = useState(false);
  const [viewedVersion, setViewedVersion] = useState<string | null>(null);
  const [installing, setInstalling] = useState(false);

  const state = update?.state;
  if (!state || state.kind === "Idle" || state.kind === "Unsupported" || state.kind === "Failed") {
    return null;
  }

  if (state.kind === "Checking") {
    return (
      <span className="routa-titlebar-update-pill" style={{ cursor: "default" }}>
        <Spin size="small" />
        <span>检查更新中…</span>
      </span>
    );
  }

  if (state.kind === "Downloading") {
    const pct =
      state.total && state.total > 0
        ? Math.min(100, Math.round((state.received / state.total) * 100))
        : null;
    return (
      <span className="routa-titlebar-update-pill" style={{ cursor: "default" }}>
        <Spin size="small" />
        <span className="tabular-nums">
          下载 v{state.version}
          {pct !== null ? ` (${pct}%)` : ""}
        </span>
      </span>
    );
  }

  if (installing) {
    return (
      <span className="routa-titlebar-update-pill" style={{ cursor: "default" }}>
        <Spin size="small" />
        <span>正在升级 v{state.version}…</span>
      </span>
    );
  }

  const noteLines = (state.notes ?? "")
    .split("\n")
    .map((l) => l.replace(/^[•·\-*]\s*/, "").trim())
    .filter(Boolean);

  const handleInstall = async () => {
    setOpen(false);
    setInstalling(true);
    try {
      await installUpdate();
    } catch (e) {
      setInstalling(false);
      showError(errorMessage(e));
    }
  };

  const viewed = viewedVersion === state.version;

  return (
    <Popover
      visible={open}
      onVisibleChange={(next) => {
        setOpen(next);
        if (next) setViewedVersion(state.version);
      }}
      trigger="click"
      position="bottomRight"
      spacing={8}
      content={
        <div style={{ width: 324, padding: 16, display: "flex", flexDirection: "column", gap: 10 }}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
            <Typography.Text strong style={{ fontSize: 14 }}>
              新版本 v{state.version} 已就绪
            </Typography.Text>
            <Tag size="small" color="blue">
              可升级
            </Tag>
          </div>
          {noteLines.length > 0 && (
            <ul
              style={{
                margin: 0,
                paddingLeft: 16,
                color: "#4b5668",
                fontSize: 12.5,
                lineHeight: 1.65,
                display: "flex",
                flexDirection: "column",
                gap: 3,
                maxHeight: 180,
                overflowY: "auto",
              }}
            >
              {noteLines.map((line, i) => (
                <li key={`${i}-${line}`}>{line}</li>
              ))}
            </ul>
          )}
          <Typography.Text type="tertiary" size="small" style={{ lineHeight: 1.5 }}>
            升级时 Routa 会退出并重启，代理将短暂断开；安装前会自动校验签名。
          </Typography.Text>
          <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, paddingTop: 4 }}>
            <Button
              size="small"
              className="routa-btn-neutral"
              onClick={() => {
                setViewedVersion(state.version);
                setOpen(false);
              }}
            >
              稍后
            </Button>
            <Button size="small" theme="solid" type="primary" onClick={() => void handleInstall()}>
              立即升级
            </Button>
          </div>
        </div>
      }
    >
      <button
        type="button"
        className={`routa-titlebar-update-pill ${viewed ? "viewed" : ""}`}
        aria-label={`发现新版本 v${state.version}，点击查看详情并升级`}
        onClick={(e) => {
          e.stopPropagation();
          setOpen((v) => !v);
          setViewedVersion(state.version);
        }}
      >
        <span className="routa-update-dot" />
        {!viewed && <IconArrowUp size="extra-small" />}
        <span className="tabular-nums">
          {viewed ? `v${state.version}` : `升级到 v${state.version}`}
        </span>
      </button>
    </Popover>
  );
}

export function WindowTitleBar() {
  const { data: desktop } = useDesktopState();
  const { showError } = useApplyResult();
  const [maximized, setMaximized] = useState(false);
  const closeToTray = desktop?.preferences.close_to_tray ?? true;

  useEffect(() => {
    if (!isTauri()) return;
    const win = getCurrentWindow();
    let disposed = false;
    void win
      .isMaximized()
      .then((m) => {
        if (!disposed) setMaximized(m);
      })
      .catch(() => {});
    const unlistenPromise = win
      .onResized(() => {
        void win
          .isMaximized()
          .then((m) => {
            if (!disposed) setMaximized(m);
          })
          .catch(() => {});
      })
      .catch(() => () => {});
    return () => {
      disposed = true;
      void unlistenPromise.then((u) => u());
    };
  }, []);

  const handleMinimize = () => {
    if (!isTauri()) return;
    void getCurrentWindow().minimize().catch(() => {});
  };

  const handleToggleMaximize = () => {
    if (!isTauri()) return;
    void getCurrentWindow()
      .toggleMaximize()
      .then(() => getCurrentWindow().isMaximized())
      .then(setMaximized)
      .catch(() => {});
  };

  const handleClose = () => {
    if (!isTauri()) return;
    void getCurrentWindow().close().catch(() => {});
  };

  const handleOpenGitHub = () => {
    void commands.openProjectLink("GitHub").then((r) => {
      if (r.status === "error") showError(r.error);
    });
  };

  return (
    <header
      className="routa-titlebar"
      aria-label="窗口标题栏"
      data-tauri-drag-region
      onMouseDown={(e) => {
        if (!isTauri() || e.button !== 0) return;
        if (!e.currentTarget.contains(e.target as Node)) return;
        if ((e.target as HTMLElement).closest("button, a, input, [role='button']")) return;
        if (e.detail === 2) return;
        void getCurrentWindow().startDragging().catch(() => {});
      }}
      onDoubleClick={(e) => {
        if (!e.currentTarget.contains(e.target as Node)) return;
        if ((e.target as HTMLElement).closest("button, a, input, [role='button']")) return;
        handleToggleMaximize();
      }}
    >
      <div
        data-tauri-drag-region
        style={{
          display: "flex",
          alignItems: "center",
          gap: 10,
          paddingLeft: 16,
          minWidth: 0,
          height: "100%",
        }}
      >
        <BrandLockup height={21} />
      </div>

      <div style={{ display: "flex", alignItems: "center", height: "100%" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 6, paddingRight: 10 }}>
          <div style={{ width: 1, height: 14, background: "#e5e8ef", margin: "0 2px" }} />
          <TitleBarUpdatePill />
          <Tooltip content="GitHub 仓库 · github.com/c0010c/Routa" position="bottom">
            <button
              type="button"
              aria-label="打开 Routa GitHub 仓库"
              className="routa-titlebar-icon-btn"
              style={{ border: "none", background: "transparent", cursor: "pointer" }}
              onClick={handleOpenGitHub}
            >
              <GitHubIcon />
            </button>
          </Tooltip>
        </div>

        <div
          style={{
            width: 1,
            height: 16,
            background: "#e5e8ef",
            marginRight: 2,
            flexShrink: 0,
          }}
        />

        <div style={{ display: "flex", alignItems: "stretch", height: "100%" }}>
          <Tooltip content="最小化" position="bottom">
            <button
              type="button"
              aria-label="最小化"
              className="routa-win-btn"
              onClick={handleMinimize}
            >
              <MinimizeIcon />
            </button>
          </Tooltip>

          <Tooltip content={maximized ? "向下还原窗口" : "最大化"} position="bottom">
            <button
              type="button"
              aria-label={maximized ? "向下还原窗口" : "最大化"}
              className="routa-win-btn"
              onClick={handleToggleMaximize}
            >
              <MaximizeIcon maximized={maximized} />
            </button>
          </Tooltip>

          <Tooltip
            content={closeToTray ? "关闭（最小化到托盘）" : "关闭并退出"}
            position="bottomRight"
          >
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
  );
}

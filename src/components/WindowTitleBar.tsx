import { useEffect, useState, type CSSProperties } from "react";
import { Button, Divider, Layout, Popover, Spin, Tag, Tooltip, Typography } from "@douyinfe/semi-ui-19";
import { IconArrowUp } from "@douyinfe/semi-icons";
import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { useTranslation } from "react-i18next";
import { BrandLockup } from "./BrandLockup";
import { installUpdate, useUpdate } from "../api/update";
import { useDesktopState } from "../api/desktop";
import { commands } from "../bindings";
import { errorMessage } from "../api/client";
import { useApplyResult } from "./ApplyResultSnackbar";
import { isRtlLocale } from "../i18n";
import { detectDesktopPlatform } from "../lib/processRule";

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
  const { t, i18n } = useTranslation("common");
  const rtl = isRtlLocale(i18n.language);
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
      <Tag size="large" shape="circle" color="blue" prefixIcon={<Spin size="small" />}>
        {t("titleBar.checkingUpdate")}
      </Tag>
    );
  }

  if (state.kind === "Downloading") {
    const pct =
      state.total && state.total > 0
        ? Math.min(100, Math.round((state.received / state.total) * 100))
        : null;
    return (
      <Tag size="large" shape="circle" color="blue" prefixIcon={<Spin size="small" />}>
        <span className="tabular-nums">
          {t("titleBar.downloading", {
            version: state.version,
            pct: pct !== null ? ` (${pct}%)` : "",
          })}
        </span>
      </Tag>
    );
  }

  if (installing) {
    return (
      <Tag size="large" shape="circle" color="blue" prefixIcon={<Spin size="small" />}>
        {t("titleBar.upgrading", { version: state.version })}
      </Tag>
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
      position={rtl ? "bottomLeft" : "bottomRight"}
      spacing={8}
      content={
        <div style={{ width: 324, padding: 16, display: "flex", flexDirection: "column", gap: 10 }}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
            <Typography.Text strong style={{ fontSize: 14 }}>
              {t("titleBar.readyTitle", { version: state.version })}
            </Typography.Text>
            <Tag size="small" color="blue">
              {t("titleBar.upgradable")}
            </Tag>
          </div>
          {noteLines.length > 0 && (
            <ul
              style={{
                margin: 0,
                paddingInlineStart: 16,
                color: "var(--semi-color-text-1)",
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
            {t("titleBar.upgradeHint")}
          </Typography.Text>
          <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, paddingTop: 4 }}>
            <Button
              size="small"
              onClick={() => {
                setViewedVersion(state.version);
                setOpen(false);
              }}
            >
              {t("titleBar.later")}
            </Button>
            <Button size="small" theme="solid" type="primary" onClick={() => void handleInstall()}>
              {t("titleBar.upgradeNow")}
            </Button>
          </div>
        </div>
      }
    >
      <span style={{ display: "inline-flex" }}>
        <Button
          size="small"
          theme="light"
          type={viewed ? "tertiary" : "primary"}
          icon={!viewed ? <IconArrowUp size="small" /> : undefined}
          aria-label={t("titleBar.newVersionAria", { version: state.version })}
          style={{ borderRadius: 999 }}
          onClick={(e) => {
            e.stopPropagation();
            setOpen((v) => !v);
            setViewedVersion(state.version);
          }}
        >
          <span className="tabular-nums">
            {viewed ? `v${state.version}` : t("titleBar.upgradeTo", { version: state.version })}
          </span>
        </Button>
      </span>
    </Popover>
  );
}

type ResizeDirection = Parameters<ReturnType<typeof getCurrentWindow>["startResizeDragging"]>[0];

const RESIZE_HANDLES: { direction: ResizeDirection; style: CSSProperties }[] = [
  { direction: "North", style: { top: 0, left: 8, right: 8, height: 4, cursor: "ns-resize" } },
  { direction: "South", style: { bottom: 0, left: 8, right: 8, height: 5, cursor: "ns-resize" } },
  { direction: "West", style: { top: 8, bottom: 8, left: 0, width: 5, cursor: "ew-resize" } },
  { direction: "East", style: { top: 8, bottom: 8, right: 0, width: 5, cursor: "ew-resize" } },
  { direction: "NorthWest", style: { top: 0, left: 0, width: 8, height: 8, cursor: "nwse-resize" } },
  { direction: "NorthEast", style: { top: 0, right: 0, width: 8, height: 8, cursor: "nesw-resize" } },
  { direction: "SouthWest", style: { bottom: 0, left: 0, width: 8, height: 8, cursor: "nesw-resize" } },
  { direction: "SouthEast", style: { bottom: 0, right: 0, width: 8, height: 8, cursor: "nwse-resize" } },
];

export function useWindowFrameState() {
  const [maximized, setMaximized] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);

  useEffect(() => {
    if (!isTauri()) return;
    const win = getCurrentWindow();
    let disposed = false;
    const syncWindowState = () => {
      void win
        .isMaximized()
        .then((m) => {
          if (!disposed) setMaximized(m);
        })
        .catch(() => {});
      void win
        .isFullscreen()
        .then((fs) => {
          if (!disposed) setFullscreen(fs);
        })
        .catch(() => {});
    };
    syncWindowState();
    const unlistenPromise = win
      .onResized(() => {
        syncWindowState();
      })
      .catch(() => () => {});
    return () => {
      disposed = true;
      void unlistenPromise.then((u) => u());
    };
  }, []);

  return { maximized, fullscreen, setMaximized };
}

export function WindowResizeHandles({ active }: { active: boolean }) {
  if (!active || !isTauri()) return null;
  return (
    <>
      {RESIZE_HANDLES.map(({ direction, style }) => (
        <div
          key={direction}
          aria-hidden="true"
          onMouseDown={(e) => {
            if (e.button !== 0) return;
            e.preventDefault();
            e.stopPropagation();
            void getCurrentWindow().startResizeDragging(direction).catch(() => {});
          }}
          style={{
            position: "fixed",
            zIndex: 9999,
            userSelect: "none",
            ...style,
          }}
        />
      ))}
    </>
  );
}

export function WindowTitleBar({
  maximized: controlledMaximized,
  fullscreen: controlledFullscreen,
  onMaximizedChange,
}: {
  maximized?: boolean;
  fullscreen?: boolean;
  onMaximizedChange?: (next: boolean) => void;
} = {}) {
  const { t, i18n } = useTranslation("common");
  const { data: desktop } = useDesktopState();
  const { showError } = useApplyResult();
  const [internalMaximized, setInternalMaximized] = useState(false);
  const [internalFullscreen, setInternalFullscreen] = useState(false);
  const [closeHover, setCloseHover] = useState(false);
  const maximized = controlledMaximized ?? internalMaximized;
  const fullscreen = controlledFullscreen ?? internalFullscreen;
  const setMaximized = onMaximizedChange ?? setInternalMaximized;
  const closeToTray = desktop?.preferences.close_to_tray ?? true;
  const rtl = isRtlLocale(i18n.language);
  const isMac = detectDesktopPlatform(desktop?.platform) === "macos";

  useEffect(() => {
    if ((controlledMaximized !== undefined && controlledFullscreen !== undefined) || !isTauri()) {
      return;
    }
    const win = getCurrentWindow();
    let disposed = false;
    const syncState = () => {
      if (controlledMaximized === undefined) {
        void win
          .isMaximized()
          .then((m) => {
            if (!disposed) setInternalMaximized(m);
          })
          .catch(() => {});
      }
      if (controlledFullscreen === undefined) {
        void win
          .isFullscreen()
          .then((fs) => {
            if (!disposed) setInternalFullscreen(fs);
          })
          .catch(() => {});
      }
    };
    syncState();
    const unlistenPromise = win
      .onResized(() => {
        syncState();
      })
      .catch(() => () => {});
    return () => {
      disposed = true;
      void unlistenPromise.then((u) => u());
    };
  }, [controlledMaximized, controlledFullscreen]);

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
      if (r.status === "error") showError(errorMessage(r.error));
    });
  };

  const windowControls = (
    <div style={{ display: "flex", alignItems: "stretch", height: "100%" }}>
      <Tooltip content={t("titleBar.minimize")} position="bottom">
        <span style={{ display: "inline-flex", height: "100%" }}>
          <Button
            theme="borderless"
            type="tertiary"
            aria-label={t("titleBar.minimize")}
            icon={<MinimizeIcon />}
            onClick={handleMinimize}
            style={{ width: 46, height: "100%", borderRadius: 0 }}
          />
        </span>
      </Tooltip>

      <Tooltip content={maximized ? t("titleBar.restore") : t("titleBar.maximize")} position="bottom">
        <span style={{ display: "inline-flex", height: "100%" }}>
          <Button
            theme="borderless"
            type="tertiary"
            aria-label={maximized ? t("titleBar.restore") : t("titleBar.maximize")}
            icon={<MaximizeIcon maximized={maximized} />}
            onClick={handleToggleMaximize}
            style={{ width: 46, height: "100%", borderRadius: 0 }}
          />
        </span>
      </Tooltip>

      <Tooltip
        content={closeToTray ? t("titleBar.closeToTray") : t("titleBar.closeAndExit")}
        position={rtl ? "bottomLeft" : "bottomRight"}
      >
        <span
          style={{ display: "inline-flex", height: "100%" }}
          onMouseEnter={() => setCloseHover(true)}
          onMouseLeave={() => setCloseHover(false)}
        >
          <Button
            theme={closeHover ? "solid" : "borderless"}
            type={closeHover ? "danger" : "tertiary"}
            aria-label={t("titleBar.close")}
            icon={<CloseIcon />}
            onClick={handleClose}
            style={{ width: 46, height: "100%", borderRadius: 0 }}
          />
        </span>
      </Tooltip>
    </div>
  );

  return (
    <Layout.Header
      tagName="header"
      aria-label={t("titleBar.ariaLabel")}
      style={{
        height: 40,
        flexShrink: 0,
        background: "var(--semi-color-bg-1)",
        borderBottom: "1px solid var(--semi-color-border)",
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        // Physical left padding reserves space for macOS red/yellow/green traffic lights
        // regardless of LTR vs RTL (`ar` / `fa-IR`) document direction.
        paddingLeft: isMac ? (fullscreen ? 16 : 78) : undefined,
        userSelect: "none",
        zIndex: 20,
      }}
    >
      <div
        data-tauri-drag-region
        onMouseDown={(e) => {
          if (!isTauri() || e.button !== 0) return;
          if ((e.target as HTMLElement).closest("button, a, input, [role='button']")) return;
          if (e.detail === 2) return;
          void getCurrentWindow().startDragging().catch(() => {});
        }}
        onDoubleClick={
          isMac
            ? undefined
            : (e) => {
                if ((e.target as HTMLElement).closest("button, a, input, [role='button']")) return;
                handleToggleMaximize();
              }
        }
        style={{
          display: "flex",
          alignItems: "center",
          gap: 10,
          paddingInlineStart: isMac && !rtl ? 0 : 16,
          flex: 1,
          minWidth: 0,
          height: "100%",
        }}
      >
        <BrandLockup height={21} />
      </div>

      <div style={{ display: "flex", alignItems: "center", height: "100%" }}>
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 6,
            paddingInlineEnd: isMac ? (rtl ? 0 : 12) : 8,
          }}
        >
          <TitleBarUpdatePill />
          <Tooltip content={t("titleBar.githubTooltip")} position="bottom">
            <span style={{ display: "inline-flex" }}>
              <Button
                size="small"
                theme="borderless"
                type="tertiary"
                aria-label={t("titleBar.githubAria")}
                icon={<GitHubIcon />}
                onClick={handleOpenGitHub}
              />
            </span>
          </Tooltip>
        </div>

        {!isMac && (
          <>
            <Divider layout="vertical" margin={2} style={{ height: 16 }} />
            {windowControls}
          </>
        )}
      </div>
    </Layout.Header>
  );
}

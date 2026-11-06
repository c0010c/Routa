import KeyboardArrowDown from "@mui/icons-material/KeyboardArrowDown";
import PlayArrowRounded from "@mui/icons-material/PlayArrowRounded";
import WarningAmberOutlined from "@mui/icons-material/WarningAmberOutlined";
import { alpha, Box, ButtonBase, CircularProgress, Paper, Switch, Tooltip, Typography } from "@mui/material";
import type { MouseEvent, ReactNode } from "react";
import type { AiAppView, DelayResult } from "../../bindings";
import { DelayText } from "../../components/DelayText";
import { NOT_FOUND, type NodeLine } from "../../lib/aiApps";

/** Palette keys for letter avatars; one is picked per app by hashing its id. */
const AVATAR_COLORS = ["primary", "secondary", "success", "info", "warning", "error"] as const;

function avatarColor(id: string) {
  const h = [...id].reduce((acc, c) => (acc * 31 + c.charCodeAt(0)) >>> 0, 0);
  return AVATAR_COLORS[h % AVATAR_COLORS.length];
}

/** The app's icon, or its first letter on a palette color when it has none. */
export function AppAvatar({ app, size = 40 }: { app: Pick<AiAppView, "id" | "name" | "icon">; size?: number }) {
  if (app.icon)
    return (
      <Box sx={{ width: size, height: size, borderRadius: "8px", display: "grid", placeItems: "center", flexShrink: 0 }}>
        <Box component="img" src={app.icon} alt="" sx={{ width: size * 0.8, height: size * 0.8 }} />
      </Box>
    );
  const color = avatarColor(app.id);
  return (
    <Box
      aria-hidden
      sx={{
        width: size, height: size, borderRadius: "8px", display: "grid", placeItems: "center", flexShrink: 0,
        bgcolor: `${color}.main`, color: `${color}.contrastText`, fontWeight: 700, fontSize: size * 0.45,
      }}
    >
      {[...app.name][0] ?? "?"}
    </Box>
  );
}

const stop = (e: MouseEvent) => e.stopPropagation();

function Spinner() {
  return <CircularProgress size={12} color="inherit" sx={{ flexShrink: 0 }} />;
}

/** The second row: node name and delay, a dead-node warning, or progress of the current action. */
function NodeLineView({ line, launch, delay, onPickNode }: {
  line: NodeLine; launch: boolean; delay?: DelayResult; onPickNode: () => void;
}) {
  const muted = { color: "text.secondary" };
  const base = {
    display: "inline-flex", alignItems: "center", gap: "6px", maxWidth: "100%", whiteSpace: "nowrap", overflow: "hidden",
    m: "2px 0 0 -6px", p: "1px 4px 1px 6px", borderRadius: "4px", fontSize: 13, lineHeight: "20px",
  } as const;
  if (line.kind === "pending" || line.kind === "launching") {
    const text = line.kind === "launching" ? "正在启动…" : launch ? "正在开启代理，随后启动…" : "正在应用…";
    return (
      <Box component="span" aria-live="polite" sx={{ ...base, ...muted }}>
        <Spinner />
        {text}
      </Box>
    );
  }
  let content: ReactNode;
  let color: string | undefined;
  if (line.kind === "dead" || line.kind === "missing") {
    color = "warning.main";
    content = (
      <>
        <WarningAmberOutlined sx={{ fontSize: 18, opacity: 0.7 }} />
        <Box component="span" sx={{ overflow: "hidden", textOverflow: "ellipsis" }}>
          {line.kind === "missing" ? NOT_FOUND : line.policy === "block" ? "节点已失效，已阻断" : "节点已失效，暂按直连"}
        </Box>
      </>
    );
  } else if (line.kind === "none") {
    color = "text.secondary";
    content = "选择节点";
  } else {
    color = line.on ? undefined : "text.secondary";
    content = (
      <>
        <Box component="span" sx={{ overflow: "hidden", textOverflow: "ellipsis" }}>{line.label}</Box>
        {line.on && delay && <DelayText result={delay} tooltip={false} />}
      </>
    );
  }
  return (
    <ButtonBase
      onClick={(e) => {
        stop(e);
        onPickNode();
      }}
      sx={{ ...base, color, justifyContent: "flex-start", "&:hover": { bgcolor: "action.hover" }, "& .MuiTypography-root": { fontSize: 13 } }}
    >
      {content}
      <KeyboardArrowDown sx={{ fontSize: 18, opacity: 0.7, flexShrink: 0 }} />
    </ButtonBase>
  );
}

/** One AI app: a single 72px row with the launch icon, name, node line and proxy switch. */
export function AppCard({
  app, line, tooltip, busy, on, delay, onToggle, onLaunch, onPickNode, onOpen,
}: {
  app: AiAppView;
  line: NodeLine;
  tooltip: string;
  /** A proxy-then-launch run for this app is in progress. */
  busy: boolean;
  /** Switch position (the requested state while a change is pending). */
  on: boolean;
  delay?: DelayResult;
  onToggle: (on: boolean) => void;
  onLaunch: () => void;
  onPickNode: () => void;
  onOpen: () => void;
}) {
  const working = busy || line.kind === "pending" || line.kind === "launching";
  const cannotLaunch = !app.launchable && !app.running;
  const launchTip = app.running
    ? `${app.name} 正在运行，点击切换到它`
    : cannotLaunch
      ? `找不到「${app.name}」的程序位置，点卡片指定`
      : app.enabled
        ? `启动 ${app.name}`
        : `开启代理并启动 ${app.name}`;
  return (
    <Paper
      role="button"
      tabIndex={0}
      aria-label={`${app.name} 详情`}
      onClick={onOpen}
      onKeyDown={(e) => {
        if (e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) {
          e.preventDefault();
          onOpen();
        }
      }}
      sx={{
        height: 72, boxSizing: "border-box", p: "12px 6px 12px 14px", display: "flex", alignItems: "center", gap: "10px",
        cursor: "pointer", minWidth: 0,
        "&:hover": { bgcolor: "action.hover", borderColor: "action.disabled" },
        "&:focus-visible": { outline: "2px solid", outlineColor: "primary.main", outlineOffset: 2 },
      }}
    >
      <Tooltip title={launchTip} placement="bottom-start">
        {/* Clicks are stopped here: a disabled ButtonBase lets them fall through to this span. */}
        <span onClick={stop} style={{ display: "block", flexShrink: 0 }}>
          <ButtonBase
            aria-label={`启动 ${app.name}`}
            disabled={working || cannotLaunch}
            onClick={(e) => {
              stop(e);
              onLaunch();
            }}
            sx={{
              position: "relative", borderRadius: "8px", display: "block", flexShrink: 0,
              "&:hover .launch-overlay, &.Mui-focusVisible .launch-overlay": { opacity: app.running ? 0 : 1 },
              "&:hover": app.running ? { outline: "2px solid", outlineColor: "success.main", outlineOffset: 1 } : {},
            }}
          >
            <AppAvatar app={app} />
            <Box
              className="launch-overlay"
              sx={(t) => ({
                position: "absolute", inset: 0, borderRadius: "8px", display: "grid", placeItems: "center",
                bgcolor: alpha(t.palette.common.black, 0.55), color: "common.white",
                opacity: busy ? 1 : 0, transition: "opacity 120ms",
              })}
            >
              {busy ? <Spinner /> : <PlayArrowRounded />}
            </Box>
            {app.running && (
              <Box
                aria-label="正在运行"
                sx={{
                  position: "absolute", right: -3, bottom: -3, width: 12, height: 12, borderRadius: "50%", boxSizing: "border-box",
                  bgcolor: "success.main", border: 2, borderColor: "background.paper",
                }}
              />
            )}
          </ButtonBase>
        </span>
      </Tooltip>
      <Box sx={{ flex: "1 1 auto", minWidth: 0 }}>
        <Tooltip title={<Box sx={{ whiteSpace: "pre-line" }}>{tooltip}</Box>} placement="bottom-start">
          <Typography noWrap sx={{ fontWeight: 600, fontSize: 15, lineHeight: "22px" }}>
            {app.name}
          </Typography>
        </Tooltip>
        <NodeLineView line={line} launch={busy} delay={delay} onPickNode={onPickNode} />
      </Box>
      {/* Wrapper stops clicks even while the switch is disabled. */}
      <Box onClick={stop} sx={{ flexShrink: 0, display: "flex" }}>
        <Switch
          size="small"
          checked={on}
          disabled={working}
          onChange={(_, checked) => onToggle(checked)}
          slotProps={{ input: { "aria-label": `代理 ${app.name}` } }}
        />
      </Box>
    </Paper>
  );
}

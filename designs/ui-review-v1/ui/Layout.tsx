import AltRouteOutlined from "@mui/icons-material/AltRouteOutlined";
import ArticleOutlined from "@mui/icons-material/ArticleOutlined";
import AutoAwesomeOutlined from "@mui/icons-material/AutoAwesomeOutlined";
import CableOutlined from "@mui/icons-material/CableOutlined";
import DnsOutlined from "@mui/icons-material/DnsOutlined";
import LanguageOutlined from "@mui/icons-material/LanguageOutlined";
import SettingsOutlined from "@mui/icons-material/SettingsOutlined";
import SpaceDashboardOutlined from "@mui/icons-material/SpaceDashboardOutlined";
import SwapHorizOutlined from "@mui/icons-material/SwapHorizOutlined";
import TuneOutlined from "@mui/icons-material/TuneOutlined";
import {
  Box,
  Button,
  Chip,
  Collapse,
  Divider,
  Drawer,
  FormControlLabel,
  List,
  ListItemButton,
  ListItemIcon,
  ListItemText,
  MenuItem,
  Paper,
  Stack,
  Switch,
  TextField,
  Typography,
} from "@mui/material";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import pkg from "../../../package.json";
import { clearMonitorFocus, useMonitorFocus } from "../../../src/api/monitorFocus";
import { UpdateNavButton } from "../../../src/components/UpdateNavButton";
import { UpdateNotice } from "../../../src/components/UpdateNotice";
import {
  resetScenario,
  SCENARIOS,
  setAdminMode,
  setScenario,
  usePrototypeStore,
  type ScenarioId,
} from "../mockBackend";
import { BrandLockup } from "./BrandLockup";

const DRAWER_WIDTH = 188;

export const NAV_PAGES = [
  { path: "/", label: "概览", icon: <SpaceDashboardOutlined /> },
  { path: "/listeners", label: "代理", icon: <SwapHorizOutlined /> },
  { path: "/ai-apps", label: "AI 应用", icon: <AutoAwesomeOutlined /> },
  { path: "/process-routing", label: "进程分流", icon: <AltRouteOutlined /> },
  { path: "/subscriptions", label: "订阅", icon: <LanguageOutlined /> },
  { path: "/nodes", label: "节点", icon: <DnsOutlined /> },
  { path: "/connections", label: "活动连接", icon: <CableOutlined />, dividerBefore: true },
  { path: "/logs", label: "日志", icon: <ArticleOutlined /> },
  { path: "/settings", label: "设置", icon: <SettingsOutlined /> },
];

function isCurrent(path: string, current: string): boolean {
  if (path === "/settings" && current === "/diagnostics") return true;
  return path === "/" ? current === "/" : current === path || current.startsWith(`${path}/`);
}

function useMonitorFocusNavigation() {
  const focus = useMonitorFocus();
  const navigate = useNavigate();
  const handled = useRef<typeof focus>(null);
  const { pathname: current } = useLocation();
  const pathname = useRef(current);
  useEffect(() => {
    pathname.current = current;
  }, [current]);
  useEffect(() => {
    if (focus === handled.current) return;
    handled.current = focus;
    if (!focus) return;
    const go = (to: string, path: string) => navigate(to, { replace: pathname.current === path });
    if (typeof focus === "object") return void go("/nodes", "/nodes");
    if (focus === "Listeners") go("/listeners", "/listeners");
    else go("/settings?tab=network", "/settings");
    clearMonitorFocus();
  }, [focus, navigate]);
}

/**
 * Floating collapsible prototype scenario bar (browser preview only, never ships to src/).
 */
function PrototypeWorkbench() {
  const [open, setOpen] = useState(false);
  const qc = useQueryClient();
  const demo = usePrototypeStore();

  const applyScenario = async (id: ScenarioId) => {
    setScenario(id);
    await qc.invalidateQueries();
  };

  return (
    <Paper
      elevation={6}
      sx={{
        position: "fixed",
        right: 16,
        bottom: 16,
        zIndex: 1250,
        borderRadius: 2,
        bgcolor: "background.paper",
        borderColor: "primary.main",
        overflow: "hidden",
        maxWidth: 340,
      }}
    >
      <Stack
        direction="row"
        spacing={1}
        sx={{
          px: 1.5,
          py: 0.75,
          alignItems: "center",
          justifyContent: "space-between",
          bgcolor: "action.selected",
        }}
      >
        <Stack direction="row" spacing={0.75} sx={{ alignItems: "center" }}>
          <TuneOutlined sx={{ fontSize: 16, color: "primary.main" }} />
          <Typography variant="caption" sx={{ fontWeight: 600 }}>
            浏览器交互预览台
          </Typography>
          <Chip
            size="small"
            label={SCENARIOS.find((s) => s.id === demo.scenario)?.label}
            sx={{ height: 18, fontSize: 11 }}
          />
        </Stack>
        <Button size="small" sx={{ minWidth: 0, px: 0.75, py: 0 }} onClick={() => setOpen((v) => !v)}>
          {open ? "收起" : "切换场景"}
        </Button>
      </Stack>
      <Collapse in={open}>
        <Stack spacing={1.5} sx={{ p: 1.75 }}>
          <TextField
            select
            size="small"
            label="演示数据场景"
            value={demo.scenario}
            onChange={(e) => void applyScenario(e.target.value as ScenarioId)}
          >
            {SCENARIOS.map((s) => (
              <MenuItem key={s.id} value={s.id}>
                {s.label}
              </MenuItem>
            ))}
          </TextField>
          <Typography variant="caption" color="text.secondary">
            {SCENARIOS.find((s) => s.id === demo.scenario)?.summary}
          </Typography>
          <Stack direction="row" spacing={1} sx={{ alignItems: "center", justifyContent: "space-between" }}>
            <FormControlLabel
              sx={{ mr: 0 }}
              control={
                <Switch
                  size="small"
                  checked={demo.desktop.is_admin}
                  onChange={(_, checked) => {
                    setAdminMode(checked);
                    void qc.invalidateQueries({ queryKey: ["desktop"] });
                  }}
                />
              }
              label={<Typography variant="caption">模拟管理员权限（测试 TUN）</Typography>}
            />
            <Button
              size="small"
              onClick={async () => {
                resetScenario();
                await qc.invalidateQueries();
              }}
            >
              重置场景
            </Button>
          </Stack>
        </Stack>
      </Collapse>
    </Paper>
  );
}

/**
 * Standard fixed-header + scrollable-body page layout so toolbars never scroll away
 * and loading states never jump page height.
 */
export function PageShell({
  title,
  subtitle,
  leading,
  actions,
  toolbar,
  footer,
  scroll = true,
  children,
}: {
  title: ReactNode;
  subtitle?: ReactNode;
  leading?: ReactNode;
  actions?: ReactNode;
  toolbar?: ReactNode;
  footer?: ReactNode;
  scroll?: boolean;
  children: ReactNode;
}) {
  return (
    <Stack spacing={2} sx={{ height: scroll ? "calc(100dvh - 48px)" : "auto", minHeight: 0 }}>
      <Stack
        direction="row"
        sx={{
          justifyContent: "space-between",
          alignItems: "center",
          gap: 2,
          flexWrap: "wrap",
          flexShrink: 0,
        }}
      >
        <Stack direction="row" spacing={1} sx={{ alignItems: "center", minWidth: 0 }}>
          {leading}
          <Box sx={{ minWidth: 0 }}>
            <Typography variant="h5">{title}</Typography>
            {subtitle && (
              <Typography variant="caption" color="text.secondary" sx={{ display: "block", mt: 0.25 }}>
                {subtitle}
              </Typography>
            )}
          </Box>
        </Stack>
        {actions && (
          <Stack direction="row" spacing={1} sx={{ alignItems: "center", flexWrap: "wrap" }}>
            {actions}
          </Stack>
        )}
      </Stack>
      {toolbar && <Box sx={{ flexShrink: 0 }}>{toolbar}</Box>}
      <Box
        sx={
          scroll
            ? {
                flex: 1,
                minHeight: 0,
                overflowY: "auto",
                scrollbarGutter: "stable",
                pr: 0.5,
              }
            : { minWidth: 0 }
        }
      >
        {children}
      </Box>
      {footer && <Box sx={{ flexShrink: 0 }}>{footer}</Box>}
    </Stack>
  );
}

export function UnifiedLayout({ children }: { children: ReactNode }) {
  const { pathname } = useLocation();
  useMonitorFocusNavigation();

  return (
    <Box
      sx={{
        display: "flex",
        height: "100dvh",
        bgcolor: "background.default",
      }}
    >
      <Drawer
        variant="permanent"
        sx={{
          width: DRAWER_WIDTH,
          flexShrink: 0,
          "& .MuiDrawer-paper": {
            width: DRAWER_WIDTH,
            boxSizing: "border-box",
            borderRight: 1,
            borderColor: "divider",
            bgcolor: "background.default",
          },
        }}
      >
        <Stack direction="row" sx={{ alignItems: "center", px: 2.25, pt: 2.25, pb: 1.5 }}>
          <BrandLockup height={28} />
        </Stack>
        <List
          component="nav"
          aria-label="主导航"
          sx={{ px: 1.25, flex: 1, display: "flex", flexDirection: "column" }}
        >
          {NAV_PAGES.map((p) => {
            const isSettings = p.path === "/settings";
            const item = (
              <ListItemButton
                key={p.path}
                component={Link}
                to={p.path}
                selected={isCurrent(p.path, pathname)}
                sx={{
                  mb: 0.25,
                  flexGrow: 0,
                  minHeight: 38,
                  mt: isSettings ? "auto" : 0,
                }}
              >
                <ListItemIcon sx={{ minWidth: 34, color: "inherit" }}>{p.icon}</ListItemIcon>
                <ListItemText primary={p.label} slotProps={{ primary: { sx: { fontSize: 14 } } }} />
              </ListItemButton>
            );
            if (!isSettings) {
              return p.dividerBefore ? (
                <Box key={p.path}>
                  <Divider sx={{ my: 0.75, mx: 1 }} />
                  {item}
                </Box>
              ) : (
                item
              );
            }
            return (
              <Box key={p.path} sx={{ position: "relative", mt: "auto", display: "flex", flexDirection: "column" }}>
                {item}
                <Box sx={{ position: "absolute", right: 10, top: 19, transform: "translateY(-50%)" }}>
                  <UpdateNavButton />
                </Box>
              </Box>
            );
          })}
        </List>
        <Typography variant="caption" sx={{ px: 2.25, pb: 1.75, pt: 0.5, color: "text.secondary" }}>
          v{pkg.version}
        </Typography>
      </Drawer>
      <Box
        component="main"
        sx={{
          flexGrow: 1,
          p: 3,
          minWidth: 0,
          overflowY: "auto",
          scrollbarGutter: "stable",
        }}
      >
        {children}
      </Box>
      <UpdateNotice />
      <PrototypeWorkbench />
    </Box>
  );
}

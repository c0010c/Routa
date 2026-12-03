import { useEffect, useRef, useState, type ReactNode } from "react";
import { Tooltip, Typography } from "@douyinfe/semi-ui-19";
import {
  IconActivity,
  IconBolt,
  IconBranch,
  IconGlobe,
  IconHome,
  IconLink,
  IconServer,
  IconSetting,
  IconSidebar,
  IconTerminal,
} from "@douyinfe/semi-icons";
import { useLocation, useNavigate } from "react-router-dom";
import { WindowTitleBar } from "./WindowTitleBar";
import { configureRoutaToast } from "./ApplyResultSnackbar";
import { useStatus } from "../api/client";
import { clearMonitorFocus, useMonitorFocus } from "../api/monitorFocus";
import pkg from "../../package.json";

interface NavGroupDef {
  label: string;
  items: { path: string; label: string; icon: ReactNode }[];
}

const NAV_GROUPS: NavGroupDef[] = [
  {
    label: "常用",
    items: [
      { path: "/", label: "概览", icon: <IconHome /> },
      { path: "/listeners", label: "代理", icon: <IconActivity /> },
      { path: "/ai-apps", label: "应用", icon: <IconBolt /> },
      { path: "/process-routing", label: "进程分流", icon: <IconBranch /> },
    ],
  },
  {
    label: "资源",
    items: [
      { path: "/subscriptions", label: "订阅", icon: <IconGlobe /> },
      { path: "/nodes", label: "节点", icon: <IconServer /> },
    ],
  },
  {
    label: "观测",
    items: [
      { path: "/connections", label: "连接", icon: <IconLink /> },
      { path: "/logs", label: "日志", icon: <IconTerminal /> },
    ],
  },
];

let lastNonDiagRoute = "/settings";

export const ROUTE_LABEL_BY_PATH: Record<string, string> = {
  "/": "概览",
  "/listeners": "代理",
  "/ai-apps": "应用",
  "/process-routing": "进程分流",
  "/subscriptions": "订阅",
  "/nodes": "节点",
  "/connections": "连接",
  "/logs": "日志",
  "/settings": "设置",
};

export function getLastNonDiagRoute(): { path: string; label: string } {
  const cleanPath = lastNonDiagRoute.split("?")[0] || "/settings";
  return {
    path: lastNonDiagRoute,
    label: ROUTE_LABEL_BY_PATH[cleanPath] ?? "设置",
  };
}

function isPathActive(path: string, current: string): boolean {
  return path === "/"
    ? current === "/"
    : current === path || current.startsWith(`${path}/`);
}

/**
 * Routes a system notification click (`monitor-focus`) to its target page.
 * A node focus stays in the store for the Nodes page to consume and highlight.
 */
export function useMonitorFocusNavigation() {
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
    const go = (to: string, path: string) =>
      navigate(to, { replace: pathname.current === path });
    if (typeof focus === "object") return void go("/nodes", "/nodes");
    if (focus === "Listeners") go("/listeners", "/listeners");
    else go("/settings?tab=network", "/settings");
    clearMonitorFocus();
  }, [focus, navigate]);
}

export function AppShell({ children }: { children: ReactNode }) {
  const { pathname, search } = useLocation();
  const navigate = useNavigate();
  const { data: status } = useStatus();
  useMonitorFocusNavigation();

  const core = status?.core;
  const coreDown = core !== undefined && core !== "Running" && core !== "Starting";
  const coreFailed = typeof core === "object" && core !== null && "Crashed" in core;

  const [userCollapsed, setUserCollapsed] = useState<boolean | null>(null);
  const [isNarrow, setIsNarrow] = useState(
    () => typeof window !== "undefined" && window.innerWidth < 1024,
  );
  const [isShort, setIsShort] = useState(
    () => typeof window !== "undefined" && window.innerHeight < 700,
  );
  const lastNonDiagPath = useRef<string>("/");

  useEffect(() => {
    configureRoutaToast();
  }, []);

  useEffect(() => {
    if (pathname !== "/diagnostics") {
      lastNonDiagPath.current = pathname;
      lastNonDiagRoute = `${pathname}${search}`;
    }
  }, [pathname, search]);

  useEffect(() => {
    let prevNarrow = window.innerWidth < 1024;
    const onResize = () => {
      const nextNarrow = window.innerWidth < 1024;
      setIsNarrow(nextNarrow);
      setIsShort(window.innerHeight < 700);
      if (nextNarrow !== prevNarrow) {
        setUserCollapsed(null);
        prevNarrow = nextNarrow;
      }
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  const collapsed = userCollapsed !== null ? userCollapsed : isNarrow;
  const siderWidth = collapsed ? 56 : 196;

  const activePathname = pathname === "/diagnostics" ? lastNonDiagPath.current : pathname;

  return (
    <div className="routa-window-host">
      <div className="routa-window-shell">
        <WindowTitleBar />

        <div id="routa-window-body" className="routa-window-body">
          <aside
            className="routa-sider"
            style={{ width: siderWidth, minWidth: siderWidth, maxWidth: siderWidth }}
          >
            <nav
              aria-label="主导航"
              style={{
                flex: 1,
                minHeight: 0,
                padding: collapsed ? "10px 8px 8px" : "8px 10px 8px",
                display: "flex",
                flexDirection: "column",
                overflowY: "auto",
              }}
            >
              {NAV_GROUPS.map((group, gIdx) => (
                <div
                  key={group.label}
                  style={{ display: "flex", flexDirection: "column", gap: 2 }}
                >
                  {collapsed ? (
                    gIdx > 0 && <div className="routa-nav-group-divider" />
                  ) : (
                    <div
                      className="routa-nav-group-label"
                      style={{ paddingTop: gIdx === 0 ? 4 : 12 }}
                    >
                      {group.label}
                    </div>
                  )}

                  {group.items.map((item) => {
                    const active = isPathActive(item.path, activePathname);
                    const showCoreDot = item.path === "/" && coreDown;
                    const dotTitle = coreFailed ? "内核运行异常" : "内核已停止";
                    const btn = (
                      <button
                        key={item.path}
                        type="button"
                        aria-label={showCoreDot ? `${item.label}（${dotTitle}）` : item.label}
                        aria-current={active ? "page" : undefined}
                        className={`routa-nav-item ${collapsed ? "collapsed" : ""} ${active ? "active" : ""}`}
                        onClick={() => navigate(item.path)}
                      >
                        <span
                          style={{
                            position: "relative",
                            display: "inline-flex",
                            fontSize: 16,
                            flexShrink: 0,
                          }}
                        >
                          {item.icon}
                          {collapsed && showCoreDot && (
                            <span
                              title={dotTitle}
                              style={{
                                position: "absolute",
                                top: -2,
                                right: -3,
                                width: 6,
                                height: 6,
                                borderRadius: "50%",
                                background: coreFailed ? "#DC2626" : "#D97706",
                                boxShadow: "0 0 0 1.5px #ffffff",
                              }}
                            />
                          )}
                        </span>
                        {!collapsed && (
                          <span style={{ flex: 1, textAlign: "left" }}>{item.label}</span>
                        )}
                        {!collapsed && showCoreDot && (
                          <span
                            title={dotTitle}
                            style={{
                              width: 6,
                              height: 6,
                              borderRadius: "50%",
                              background: coreFailed ? "#DC2626" : "#D97706",
                              flexShrink: 0,
                            }}
                          />
                        )}
                      </button>
                    );
                    return collapsed ? (
                      <Tooltip
                        key={item.path}
                        content={showCoreDot ? `${item.label} · ${dotTitle}` : item.label}
                        position="right"
                        spacing={12}
                        showArrow={false}
                        mouseEnterDelay={140}
                        mouseLeaveDelay={0}
                        className="routa-sider-tooltip"
                      >
                        {btn}
                      </Tooltip>
                    ) : (
                      btn
                    );
                  })}
                </div>
              ))}

              <div style={{ marginTop: "auto", paddingTop: 10 }}>
                {(() => {
                  const active = isPathActive("/settings", activePathname);
                  const btn = (
                    <button
                      type="button"
                      aria-label="设置"
                      aria-current={active ? "page" : undefined}
                      className={`routa-nav-item ${collapsed ? "collapsed" : ""} ${active ? "active" : ""}`}
                      onClick={() => navigate("/settings")}
                    >
                      <span style={{ display: "inline-flex", fontSize: 16, flexShrink: 0 }}>
                        <IconSetting />
                      </span>
                      {!collapsed && <span>设置</span>}
                    </button>
                  );
                  return collapsed ? (
                    <Tooltip
                      content="设置"
                      position="right"
                      spacing={12}
                      showArrow={false}
                      mouseEnterDelay={140}
                      mouseLeaveDelay={0}
                      className="routa-sider-tooltip"
                    >
                      {btn}
                    </Tooltip>
                  ) : (
                    btn
                  );
                })()}
              </div>
            </nav>

            <div
              style={{
                position: "relative",
                padding: collapsed ? "8px 6px 10px" : "10px 12px 12px 14px",
                borderTop: "1px solid #f1f4f9",
                display: "flex",
                flexDirection: collapsed ? "column" : "row",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 6,
              }}
            >
              {!collapsed && (
                <Typography.Text type="tertiary" size="small" className="tabular-nums">
                  v{pkg.version}
                </Typography.Text>
              )}

              <div style={{ display: "inline-flex", alignItems: "center", gap: 3 }}>
                <Tooltip
                  key={collapsed ? "expand" : "collapse"}
                  content={collapsed ? "展开侧边栏" : "收起侧边栏"}
                  position="right"
                  spacing={10}
                  showArrow={false}
                  mouseEnterDelay={160}
                  mouseLeaveDelay={0}
                  className="routa-sider-tooltip"
                >
                  <button
                    type="button"
                    className="nd-icon-btn"
                    aria-label={collapsed ? "展开侧边栏" : "收起侧边栏"}
                    style={{ width: 28, height: 28 }}
                    onClick={(e) => {
                      e.currentTarget.blur();
                      setUserCollapsed(!collapsed);
                    }}
                  >
                    <IconSidebar />
                  </button>
                </Tooltip>
              </div>
            </div>
          </aside>

          <main
            className="routa-main"
            style={{
              flex: 1,
              minWidth: 0,
              minHeight: 0,
              padding: isNarrow || isShort ? "14px 18px" : "20px 26px",
              background: "#f4f6f9",
              display: "flex",
              flexDirection: "column",
              overflow: "hidden",
            }}
          >
            {children}
          </main>
          <div id="routa-portal-root" className="routa-portal-root" />
        </div>
      </div>
    </div>
  );
}

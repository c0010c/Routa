import { useEffect, useState, type ReactNode } from 'react';
import { Button, Popover, Select, Tag, Tooltip, Typography } from '@douyinfe/semi-ui';
import {
  IconActivity,
  IconBolt,
  IconBranch,
  IconGlobe,
  IconHome,
  IconLink,
  IconRefresh,
  IconServer,
  IconSetting,
  IconSidebar,
  IconTerminal,
} from '@douyinfe/semi-icons';
import { WindowTitleBar } from './WindowTitleBar';
import { useRouta } from '../store/RoutaStore';
import type { NavRoute } from '../types/routa';

interface NavGroupDef {
  label: string;
  items: { key: NavRoute; label: string; icon: ReactNode }[];
}

/** Flat grouped navigation (Decision #1): 常用 / 资源 / 观测, colinear active bars */
const NAV_GROUPS: NavGroupDef[] = [
  {
    label: '常用',
    items: [
      { key: 'overview', label: '概览', icon: <IconHome /> },
      { key: 'listeners', label: '代理', icon: <IconActivity /> },
      { key: 'ai-apps', label: '应用', icon: <IconBolt /> },
      { key: 'process-routing', label: '进程分流', icon: <IconBranch /> },
    ],
  },
  {
    label: '资源',
    items: [
      { key: 'subscriptions', label: '订阅', icon: <IconGlobe /> },
      { key: 'nodes', label: '节点', icon: <IconServer /> },
    ],
  },
  {
    label: '观测',
    items: [
      { key: 'connections', label: '连接', icon: <IconLink /> },
      { key: 'logs', label: '日志', icon: <IconTerminal /> },
    ],
  },
];

function ScenarioSimulatorPopover({ collapsed }: { collapsed: boolean }) {
  const {
    component,
    setComponent,
    core,
    setCoreAction,
    isAdmin,
    setIsAdmin,
    manualNodes,
    saveManualNode,
    setUpdateReadyDemo,
    resetAllDemo,
  } = useRouta();
  const [open, setOpen] = useState(false);

  const compValue = typeof component === 'object' && 'Error' in component ? 'Error' : component;
  const tsNode = manualNodes.find((n) => 'Tailscale' in n.kind);
  const tsOpts = tsNode && 'Tailscale' in tsNode.kind ? tsNode.kind.Tailscale : null;
  const tsState = tsOpts ? tsOpts.login_state : 'LoggedIn';

  return (
    <Popover
      visible={open}
      onVisibleChange={setOpen}
      trigger="click"
      position="rightBottom"
      content={
        <div style={{ width: 274, padding: 14, display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <Typography.Text strong size="small">
              交互原型场景模拟
            </Typography.Text>
            <Tag size="small" color="blue">
              预览辅助
            </Tag>
          </div>

          <div>
            <Typography.Text type="secondary" size="small" style={{ display: 'block', marginBottom: 4 }}>
              进程分流组件状态
            </Typography.Text>
            <Select
              size="small"
              style={{ width: '100%' }}
              value={compValue}
              onChange={(v) => {
                if (v === 'Error') setComponent({ Error: { message: '驱动管道连接失败（ERROR_PIPE_BUSY）' } });
                else setComponent(v as typeof component);
              }}
              optionList={[
                { value: 'Running', label: '正常（Running）' },
                { value: 'NotInstalled', label: '未安装（NotInstalled）' },
                { value: 'Stopped', label: '已停止（Stopped）' },
                { value: 'NeedsUpdate', label: '需要更新（NeedsUpdate）' },
                { value: 'Error', label: '组件异常（Error）' },
              ]}
            />
          </div>

          {tsNode && tsOpts && (
            <div>
              <Typography.Text type="secondary" size="small" style={{ display: 'block', marginBottom: 4 }}>
                Tailscale 登录状态（{tsNode.name}）
              </Typography.Text>
              <Select
                size="small"
                style={{ width: '100%' }}
                value={tsState}
                onChange={(v) => {
                  const nextState = v as 'LoggedIn' | 'NeedsLogin' | 'Failed';
                  saveManualNode(
                    {
                      ...tsNode,
                      kind: {
                        Tailscale: {
                          ...tsOpts,
                          login_state: nextState,
                          ip: nextState === 'LoggedIn' ? tsOpts.ip || '100.64.0.21' : null,
                        },
                      },
                    },
                    { silent: true },
                  );
                }}
                optionList={[
                  { value: 'LoggedIn', label: '已登录（LoggedIn）' },
                  { value: 'NeedsLogin', label: '待登录（NeedsLogin）' },
                  { value: 'Failed', label: '异常（Failed）' },
                ]}
              />
            </div>
          )}

          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <Button size="small" className="routa-btn-neutral" onClick={() => setCoreAction(core === 'Running' ? 'stop' : 'start')}>
              {core === 'Running' ? '模拟停止内核' : '启动内核'}
            </Button>
            <Button size="small" className="routa-btn-neutral" onClick={() => setIsAdmin(!isAdmin)}>
              {isAdmin ? '设为非管理员' : '设为管理员'}
            </Button>
            <Button
              size="small"
              className="routa-btn-neutral"
              onClick={() => {
                setOpen(false);
                setUpdateReadyDemo();
              }}
            >
              触发新版本提醒
            </Button>
          </div>

          <div style={{ borderTop: '1px solid #eef1f6', paddingTop: 10 }}>
            <Button
              size="small"
              className="routa-btn-neutral"
              icon={<IconRefresh />}
              block
              onClick={() => {
                setOpen(false);
                resetAllDemo();
              }}
            >
              重置全部演示数据
            </Button>
          </div>
        </div>
      }
    >
      {collapsed ? (
        <Tooltip content="演示场景模拟" position="right" spacing={4}>
          <Button
            size="small"
            theme="borderless"
            type="tertiary"
            aria-label="打开演示场景模拟"
            icon={
              <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                <path
                  d="M2.5 4.5h11M2.5 8h11M2.5 11.5h11"
                  stroke="currentColor"
                  strokeWidth="1.4"
                  strokeLinecap="round"
                />
                <circle cx="5.5" cy="4.5" r="1.6" fill="#ffffff" stroke="currentColor" strokeWidth="1.3" />
                <circle cx="10.5" cy="8" r="1.6" fill="#ffffff" stroke="currentColor" strokeWidth="1.3" />
                <circle cx="6.5" cy="11.5" r="1.6" fill="#ffffff" stroke="currentColor" strokeWidth="1.3" />
              </svg>
            }
          />
        </Tooltip>
      ) : (
        <button
          type="button"
          aria-label="打开演示场景模拟"
          style={{
            border: 'none',
            background: 'transparent',
            padding: 0,
            color: '#647082',
            fontSize: 12,
            cursor: 'pointer',
            textDecoration: 'underline',
            textDecorationStyle: 'dotted',
          }}
        >
          演示模拟
        </button>
      )}
    </Popover>
  );
}

export function AppShell({ children }: { children: ReactNode }) {
  const { route, prevRoute, setRoute, appVersion, windowMaximized } = useRouta();
  const [userCollapsed, setUserCollapsed] = useState<boolean | null>(null);
  const [isNarrow, setIsNarrow] = useState(() => typeof window !== 'undefined' && window.innerWidth < 1000);

  useEffect(() => {
    let prevNarrow = window.innerWidth < 1000;
    const onResize = () => {
      const nextNarrow = window.innerWidth < 1000;
      setIsNarrow(nextNarrow);
      if (nextNarrow !== prevNarrow) {
        setUserCollapsed(null);
        prevNarrow = nextNarrow;
      }
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  const collapsed = userCollapsed !== null ? userCollapsed : isNarrow;

  const isRouteActive = (key: NavRoute) => {
    if (route === 'diagnostics') return key === prevRoute;
    return route === key;
  };

  return (
    <div className="routa-window-host">
      <div className={`routa-window-shell ${windowMaximized ? '' : 'restored'}`}>
        <WindowTitleBar />

        <div id="routa-window-body" className="routa-window-body">
          <aside className="routa-sider" style={{ width: collapsed ? 56 : 196 }}>
            <nav
              aria-label="主导航"
              style={{
                flex: 1,
                minHeight: 0,
                padding: collapsed ? '10px 8px 8px' : '8px 10px 8px',
                display: 'flex',
                flexDirection: 'column',
                overflowY: 'auto',
              }}
            >
              {NAV_GROUPS.map((group, gIdx) => (
                <div key={group.label} style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                  {collapsed ? (
                    gIdx > 0 && <div className="routa-nav-group-divider" />
                  ) : (
                    <div className="routa-nav-group-label" style={{ paddingTop: gIdx === 0 ? 4 : 12 }}>
                      {group.label}
                    </div>
                  )}

                  {group.items.map((item) => {
                    const active = isRouteActive(item.key);
                    const btn = (
                      <button
                        key={item.key}
                        type="button"
                        aria-label={item.label}
                        aria-current={active ? 'page' : undefined}
                        className={`routa-nav-item ${collapsed ? 'collapsed' : ''} ${active ? 'active' : ''}`}
                        onClick={() => setRoute(item.key)}
                      >
                        <span style={{ display: 'inline-flex', fontSize: 16, flexShrink: 0 }}>{item.icon}</span>
                        {!collapsed && <span>{item.label}</span>}
                      </button>
                    );
                    return collapsed ? (
                      <Tooltip key={item.key} content={item.label} position="right" spacing={4}>
                        {btn}
                      </Tooltip>
                    ) : (
                      btn
                    );
                  })}
                </div>
              ))}

              <div style={{ marginTop: 'auto', paddingTop: 10 }}>
                {(() => {
                  const active = isRouteActive('settings');
                  const btn = (
                    <button
                      type="button"
                      aria-label="设置"
                      aria-current={active ? 'page' : undefined}
                      className={`routa-nav-item ${collapsed ? 'collapsed' : ''} ${active ? 'active' : ''}`}
                      onClick={() => setRoute('settings')}
                    >
                      <span style={{ display: 'inline-flex', fontSize: 16, flexShrink: 0 }}>
                        <IconSetting />
                      </span>
                      {!collapsed && <span>设置</span>}
                    </button>
                  );
                  return collapsed ? (
                    <Tooltip content="设置" position="right" spacing={4}>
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
                padding: collapsed ? '8px 6px 10px' : '10px 12px 12px 16px',
                borderTop: '1px solid #f1f4f9',
                display: 'flex',
                flexDirection: collapsed ? 'column' : 'row',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: collapsed ? 6 : 8,
              }}
            >
              {!collapsed && (
                <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                  <Typography.Text type="tertiary" size="small" className="tabular-nums">
                    v{appVersion}
                  </Typography.Text>
                  <ScenarioSimulatorPopover collapsed={false} />
                </div>
              )}

              <Tooltip content={collapsed ? '展开侧边栏' : '收起侧边栏'} position="right" spacing={4}>
                <Button
                  size="small"
                  theme="borderless"
                  type="tertiary"
                  aria-label={collapsed ? '展开侧边栏' : '收起侧边栏'}
                  icon={<IconSidebar />}
                  onClick={() => setUserCollapsed(!collapsed)}
                />
              </Tooltip>

              {collapsed && <ScenarioSimulatorPopover collapsed />}
            </div>
          </aside>

          <main
            style={{
              flex: 1,
              minWidth: 0,
              minHeight: 0,
              padding: '20px 26px',
              background: '#f4f6f9',
              display: 'flex',
              flexDirection: 'column',
              overflow: 'hidden',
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

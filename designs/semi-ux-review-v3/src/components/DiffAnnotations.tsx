import { createContext, useContext, useState, type CSSProperties, type ReactNode } from 'react';
import { Button, Popover, Switch, Tag, Typography } from '@douyinfe/semi-ui';
import { useRouta } from '../store/RoutaStore';
import type { NavRoute } from '../types/routa';

export type DiffModalDemo = 'edit-proxy' | 'new-process-rule' | null;

export interface DiffEntry {
  id: number;
  priority: 'P1' | 'P2' | 'P3';
  pageLabel: string;
  route: NavRoute;
  settingsTab?: 'general' | 'network' | 'procroute' | 'about';
  demoModal?: DiffModalDemo;
  title: string;
  before: string;
  after: string;
}

export const DIFF_ENTRIES: DiffEntry[] = [
  {
    id: 1,
    priority: 'P1',
    pageLabel: '进程分流 · 规则卡片',
    route: 'process-routing',
    title: '订阅来源改为节点胶囊下方副标，彻底消除 56px 死宽截断',
    before:
      '节点列外层定死 338px，内部硬拆 272px 给节点胶囊 + 10px 间距，右侧仅剩 56px 显示订阅来源，导致 1280×800 宽屏下仍 100% 截断为「日常高...」「AI 专属...」，且与「代理」页上下结构不一致。',
    after:
      '取消右侧 56px 窄槽，将订阅来源移至节点胶囊正下方作为 11.5px 次级副标（与「代理」页出口排版统一），完整享有 284px 宽度，订阅全称零截断。',
  },
  {
    id: 2,
    priority: 'P1',
    pageLabel: '概览 · 容器响应式与流量栏',
    route: 'overview',
    title: '升级为 <main> 容器查询 (@container) + 流量栏防粘连 + 清理冗余焦点',
    before:
      '断点绑定浏览器视口 @media (max-width: 880px)，还原窗口（1160px）或 900×620 展开侧边栏（主内容仅 704px）时不触发折行，底部 Cursor 被挤成 Cur... 乃至单字母 C，右卡出现「↑ 30.7 KB/s累计 2.3 GB」零间距粘连；速率数字与「接管入口」裸套 Tooltip 产生无效 Tab 焦点。',
    after:
      '在 <main> 启用 @container routa-main 容器查询（≤980px 收紧内边距、≤860px 自动折为双栏/单栏）；流量顶栏间距拉大至 16px 并允许安全换行；移除速率数字冗余 Tooltip，「接管入口」统一改用标准 ⓘ 按钮。',
  },
  {
    id: 3,
    priority: 'P1',
    pageLabel: '应用 · 卡片栅格与冲突态',
    route: 'ai-apps',
    title: '放宽卡片最小列宽防早断 + 冲突态隐去误导绿点（保留底部唤醒心智）',
    before:
      '网格设为 minmax(240px, 1fr)，1280×800 下强挤 4 列（单卡仅 247px），双段节点名仅露 8–9 字即截断；Cursor 处于规则冲突（未生效）时，图标右下角仍亮鲜绿圆点，易误读为已正常加速。',
    after:
      '列宽调至 minmax(268px, 1fr)（1280px 舒展排 3 列、≥1360px 排 4 列），节点全称完整可读；保持「底部按钮只管启动/切到前台」的一致心智，冲突态下隐去图标绿点，并为黄色移交胶囊增加细描边与 > 引导箭头。',
  },
  {
    id: 4,
    priority: 'P2',
    pageLabel: '定高弹窗 · 滚动与高度档位',
    route: 'listeners',
    demoModal: 'edit-proxy',
    title: '展开「高级选项」动画后平滑滚入视口 + 代理配置升至 620px 大档',
    before:
      '「添加应用」滚屏延时 180ms 早于 250ms 展开动画完成，「添加订阅 / 代理 / Tailscale」折叠区无自动滚动，展开后底部字段被横切半截；「新增/编辑代理」定在 500px 中档，策略组模式下必填项「策略成员」掉出首屏，且底栏渐隐阴影偏淡。',
    after:
      '统一在 265ms 展开动画结束后执行 scrollIntoView 平滑露出完整字段；「新增/编辑代理」升至 L (620px) 档首屏完整呈现策略成员，并加深未滚到底时的底栏上沿渐隐阴影。',
  },
  {
    id: 5,
    priority: 'P2',
    pageLabel: '设置 · 网络与内核',
    route: 'settings',
    settingsTab: 'network',
    title: '控制端口修改后同行就近保存 + 测速 URL 支持回车与空值回退',
    before:
      '「控制端口」的「保存并重启」按钮远在卡片底栏，修改后视线跨度大易忽略；「测速 URL」仅监听失焦（按回车无响应），清空失焦后输入框残留空白且无格式校验或回退。',
    after:
      '保留「无副作用项即改即存、重启内核项显式确认」的风险分级；修改控制端口后直接在输入框右侧同行显现「取消 / 保存并重启」；测速 URL 补齐回车提交、协议校验与清空自动回退默认地址。',
  },
  {
    id: 6,
    priority: 'P2',
    pageLabel: '全局侧栏 & 节点筛选',
    route: 'nodes',
    title: '侧边栏「概览」补齐内核停摆微标 + 节点自建分组增加引用图标',
    before:
      '内核状态栏仅驻留「概览」页底部，在节点/代理/日志等子页面操作时若内核停止缺乏跨页感知；「节点」页筛选栏中自建策略组与订阅来源组外观无异，不易理解“组合引用”与“实体订阅源”的区别。',
    after:
      '保持底栏仅驻留「概览」的清爽设计，仅当内核停止或故障时在左侧导航「概览」旁亮起 6px 琥珀/红圆点；节点页自建分组筛选胶囊前置轻量图层图标，直观区分引用视图与订阅原库。',
  },
  {
    id: 7,
    priority: 'P2',
    pageLabel: '全局浮层 & 图标热区',
    route: 'nodes',
    title: '纯提示 Tooltip 禁用指针拦截并调优方向 + ⓘ 透明伪元素扩至 28×28px',
    before:
      '日志页首行出口胶囊 Tooltip 向上遮挡「全部级别」下拉框并拦截点击，节点页右上角展开图标 Tooltip 遮挡「+ 新增」按钮；行内 ⓘ 实测热区 22×22px、卡片小号 ⋯ 为 24×24px，桌面点按偏小。',
    after:
      '全局 .semi-tooltip-wrapper 统一声明 pointer-events: none 绝不吞点击，节点工具栏改为向下弹出、日志出口改为向左弹出；小号 ⋯ 升至 28×28px，行内 ⓘ 通过 ::after 透明伪元素扩至 28×28px 热区且不撑高文字行距。',
  },
  {
    id: 8,
    priority: 'P3',
    pageLabel: '新建分流 & 原始日志',
    route: 'logs',
    title: '修正新建分流空校验方位词 + 原始日志 anywhere 折行 + 复合按钮防断触',
    before:
      '「新建分流规则」空进程保存报错写「从左侧运行中进程选择」，但下拉框实际位于输入框右上方；「日志」展开原始日志使用 word-break: break-all 把 Process(Claude.exe) 腰斩断行；复合按钮内层 span 偶有边缘点击层级分离。',
    after:
      '校验提示修正为「请至少添加一个进程（可从运行中进程选择，或直接输入程序名）」；原始日志改用 overflow-wrap: anywhere 优先在空格与标点处折行；按钮内层装饰容器禁用独立指针事件。',
  },
];

interface DiffContextValue {
  enabled: boolean;
  setEnabled: (v: boolean) => void;
  activeId: number | null;
  demoSignal: { kind: DiffModalDemo; seq: number };
  clearDemoSignal: () => void;
  jumpToEntry: (entry: DiffEntry) => void;
}

const DiffContext = createContext<DiffContextValue>({
  enabled: true,
  setEnabled: () => {},
  activeId: null,
  demoSignal: { kind: null, seq: 0 },
  clearDemoSignal: () => {},
  jumpToEntry: () => {},
});

export function DiffAnnotationsProvider({ children }: { children: ReactNode }) {
  const { setRoute, setSettingsTab } = useRouta();
  const [enabled, setEnabled] = useState(true);
  const [activeId, setActiveId] = useState<number | null>(null);
  const [demoSignal, setDemoSignal] = useState<{ kind: DiffModalDemo; seq: number }>({
    kind: null,
    seq: 0,
  });

  const clearDemoSignal = () => setDemoSignal((prev) => ({ kind: null, seq: prev.seq }));

  const jumpToEntry = (entry: DiffEntry) => {
    setEnabled(true);
    setRoute(entry.route);
    if (entry.settingsTab) {
      setSettingsTab(entry.settingsTab);
    }
    setDemoSignal((prev) => ({ kind: entry.demoModal ?? null, seq: prev.seq + 1 }));
    setActiveId(entry.id);
    window.setTimeout(() => {
      setActiveId((cur) => (cur === entry.id ? null : cur));
    }, 2800);
  };

  return (
    <DiffContext.Provider value={{ enabled, setEnabled, activeId, demoSignal, clearDemoSignal, jumpToEntry }}>
      {children}
    </DiffContext.Provider>
  );
}

export function useDiffAnnotations() {
  return useContext(DiffContext);
}

export function DiffBadge({
  id,
  floating = false,
  style,
  position = 'top',
}: {
  id: number;
  floating?: boolean;
  style?: CSSProperties;
  position?: 'top' | 'bottom' | 'left' | 'right' | 'bottomLeft' | 'bottomRight';
}) {
  const { enabled, activeId } = useDiffAnnotations();
  if (!enabled) return null;

  const entry = DIFF_ENTRIES.find((x) => x.id === id);
  if (!entry) return null;
  const isPulsing = activeId === id;

  return (
    <Popover
      trigger="hover"
      position={position}
      spacing={6}
      content={
        <div
          style={{ width: 356, padding: 12, display: 'flex', flexDirection: 'column', gap: 8 }}
          onClick={(e) => e.stopPropagation()}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
            <span style={{ fontSize: 13, fontWeight: 700, color: '#4c1d95' }}>
              #{entry.id} · {entry.title}
            </span>
            <Tag
              size="small"
              color={entry.priority === 'P1' ? 'red' : entry.priority === 'P2' ? 'amber' : 'violet'}
              style={{ flexShrink: 0 }}
            >
              {entry.priority}
            </Tag>
          </div>

          <div
            style={{
              padding: '7px 9px',
              borderRadius: 7,
              background: '#fef2f2',
              border: '1px solid #fecaca',
              fontSize: 12,
              lineHeight: 1.5,
              color: '#7f1d1d',
            }}
          >
            <strong style={{ color: '#b91c1c' }}>原来（4173）：</strong>
            {entry.before}
          </div>

          <div
            style={{
              padding: '7px 9px',
              borderRadius: 7,
              background: '#f0fdf4',
              border: '1px solid #bbf7d0',
              fontSize: 12,
              lineHeight: 1.5,
              color: '#14532d',
            }}
          >
            <strong style={{ color: '#15803d' }}>现在（4185）：</strong>
            {entry.after}
          </div>
        </div>
      }
    >
      <span
        role="note"
        tabIndex={0}
        aria-label={`改动 #${entry.id}：${entry.title}`}
        onClick={(e) => e.stopPropagation()}
        className={`routa-diff-badge ${floating ? 'floating' : ''} ${isPulsing ? 'pulse' : ''}`}
        style={style}
      >
        #{entry.id}
      </span>
    </Popover>
  );
}

export function TitleBarDiffControls() {
  const { enabled, setEnabled, jumpToEntry } = useDiffAnnotations();
  const [open, setOpen] = useState(false);

  return (
    <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
      <Popover
        visible={open}
        onVisibleChange={setOpen}
        trigger="click"
        position="bottomRight"
        spacing={8}
        content={
          <div style={{ width: 456, padding: 14, display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
              <div>
                <Typography.Text strong style={{ fontSize: 14, color: '#0B1B33' }}>
                  UI/UX 审查收敛改动对照（共 {DIFF_ENTRIES.length} 项）
                </Typography.Text>
                <div style={{ fontSize: 11.5, color: '#647082', marginTop: 1 }}>
                  对比原版 4173 与当前优化版 4185，悬停紫色角标或点击「定位 →」查看详情
                </div>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                <span style={{ fontSize: 12, color: '#4b5668' }}>显示标记</span>
                <Switch size="small" checked={enabled} onChange={setEnabled} />
              </div>
            </div>

            <div
              className="routa-scroll-panel"
              style={{
                maxHeight: 440,
                display: 'flex',
                flexDirection: 'column',
                gap: 8,
                paddingRight: 4,
              }}
            >
              {DIFF_ENTRIES.map((item) => (
                <div
                  key={item.id}
                  style={{
                    padding: '10px 11px',
                    borderRadius: 9,
                    background: '#f8fafc',
                    border: '1px solid #e2e8f0',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 6,
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                      <span className="routa-diff-badge" style={{ cursor: 'default' }}>
                        #{item.id}
                      </span>
                      <Tag
                        size="small"
                        color={item.priority === 'P1' ? 'red' : item.priority === 'P2' ? 'amber' : 'violet'}
                        style={{ flexShrink: 0 }}
                      >
                        {item.priority}
                      </Tag>
                      <span
                        title={item.title}
                        style={{
                          fontSize: 12.5,
                          fontWeight: 600,
                          color: '#0B1B33',
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                        }}
                      >
                        {item.title}
                      </span>
                    </div>
                    <Button
                      size="small"
                      theme="light"
                      type="primary"
                      style={{ height: 22, padding: '0 8px', fontSize: 11.5, flexShrink: 0 }}
                      onClick={() => {
                        setOpen(false);
                        jumpToEntry(item);
                      }}
                    >
                      定位 →
                    </Button>
                  </div>

                  <div style={{ fontSize: 11.5, color: '#991b1b', lineHeight: 1.48 }}>
                    <strong>原来（4173）：</strong>
                    {item.before}
                  </div>
                  <div style={{ fontSize: 11.5, color: '#166534', lineHeight: 1.48 }}>
                    <strong>现在（4185）：</strong>
                    {item.after}
                  </div>
                </div>
              ))}
            </div>
          </div>
        }
      >
        <button
          type="button"
          className={`routa-titlebar-diff-pill ${enabled ? 'on' : 'off'}`}
          onClick={(e) => {
            e.stopPropagation();
            setOpen((v) => !v);
          }}
        >
          <span className="routa-diff-dot" />
          <span>改动对照 ({DIFF_ENTRIES.length})</span>
        </button>
      </Popover>

      <button
        type="button"
        title={enabled ? '隐藏界面上的紫色 #1-#8 改动角标' : '显示界面上的紫色 #1-#8 改动角标'}
        className={`routa-titlebar-diff-toggle ${enabled ? 'on' : ''}`}
        onClick={() => setEnabled(!enabled)}
      >
        {enabled ? '隐藏标记' : '显示标记'}
      </button>
    </div>
  );
}

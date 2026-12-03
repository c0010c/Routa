import { createContext, useContext, useState, type CSSProperties, type ReactNode } from 'react';
import { Button, Popover, Switch, Tag, Typography } from '@douyinfe/semi-ui';
import { useRouta } from '../store/RoutaStore';
import type { NavRoute } from '../types/routa';

export type DiffModalDemo = 'new-proxy-direct' | 'add-app' | null;

export interface DiffEntry {
  id: number;
  priority: 'P0' | 'P1' | 'P2';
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
    priority: 'P0',
    pageLabel: '通用弹窗 · 三档定高',
    route: 'listeners',
    demoModal: 'new-proxy-direct',
    title: '弹窗高度拆分为 S/M/L 三档 + 小屏钳制与滚动阴影',
    before:
      '所有配置弹窗一刀切定高 630px，「新增代理→直连」「新建 Tailscale 第 1 步」「导入 YAML」下方出现 220–260px 纯白空洞；960×620 小窗下「新增节点→所属分组」被底栏硬切无滚动暗示；Tailscale 与手动节点切换选项仍有 2–17px 外框跳动。',
    after:
      '拆分为 S (420px) / M (500px) / L (620px) 三档严格锁死固定宽高（0px 跳动且消除短表单死白），套用 min(档位高度, calc(100vh - 64px)) 小屏保护，并为未滚到底的表单区增加底部内阴影提示。',
  },
  {
    id: 2,
    priority: 'P0',
    pageLabel: '表单体系 · 校验闭环',
    route: 'ai-apps',
    demoModal: 'add-app',
    title: '统一点击提交红字校验 + 置灰控件原因提示',
    before:
      '「新增代理」空名称点击保存静默无报错、不聚焦；「添加订阅 / 新建 Tailscale / 新建分组」直接置灰主按钮无原因说明；「添加应用 → 立即开启代理」复选框置灰无任何悬浮解释。',
    after:
      '主按钮保持可点击，缺漏时触发字段下方红字报错 + 红框高亮 + 自动聚焦首个错误项；未选出口节点时悬停「立即开启代理」明确提示「请先选择出口节点」。',
  },
  {
    id: 3,
    priority: 'P0',
    pageLabel: '全局侧栏 & 小屏适配',
    route: 'overview',
    title: '<1024px 自动收起锁宽 56px + Tooltip 防遮挡 + 应用卡片自适应列',
    before:
      '中间断点侧边栏宽度异常或展开撑破宽表导致双向溢出；点击「收起侧边栏」后 Tooltip 箭头残留拦截连续点击，收起后悬停「概览」黑气泡盖住页面主标题；窄屏「应用」强挤 4 列导致节点名截断。',
    after:
      '<1024px 自动折叠并严锁 56px 宽度，侧边栏 Tooltip 禁用指针事件并增大偏移不遮标题；「应用」网格改为 minmax(240px, 1fr) 自动折行，节点全称清晰可读。',
  },
  {
    id: 4,
    priority: 'P0',
    pageLabel: '设置 / 概览 / 连接 · 防呆',
    route: 'settings',
    settingsTab: 'procroute',
    title: '高风险操作二次确认、危险色对齐与 TUN 开启过渡态',
    before:
      '「清理残留阻断规则」会让受断网保护程序立即裸连却用普通蓝白按钮；「流量清零」蓝字紧贴数值无确认；「连接 → 全部关闭」紧贴复选框且单击即断；切换 TUN 瞬间完成缺过渡态；修改控制端口无就近提醒。',
    after:
      '「清理残留阻断规则」升级为警示/危险色并明确提示裸连风险；「流量清零」「全部关闭」补轻量气泡确认并拉开间距，「停止内核」动态提示受阻断影响数；TUN 增加「开启中…」过渡态；修改控制端口按需提示重启影响。',
  },
  {
    id: 5,
    priority: 'P1',
    pageLabel: '应用 · 卡片按钮与状态',
    route: 'ai-apps',
    title: '卡片底部按钮降权去黑块 + 运行状态文案消除歧义',
    before:
      'Windsurf 卡片底部使用纯黑实心「▶ 启动应用」，视觉重量压过页面右上角主按钮「+ 添加应用」；未运行应用副标题写「3 个进程」，易被误认为已有 3 个进程在运行却仍提示启动。',
    after:
      '「启动应用」降级为品牌浅蓝柔和次级按钮，全页唯一实心高权重留给右上角「+ 添加应用」；状态文案明确区分「运行中 → 切到前台」与「未运行 · 关联 N 项 → 启动应用 / 直连启动」。',
  },
  {
    id: 6,
    priority: 'P1',
    pageLabel: '节点 · 分组标题对齐',
    route: 'nodes',
    title: '保留「全部」跨组展示 + 统一右侧槽位对齐「↻ 测本组」',
    before:
      '自建分组标题行右侧有「↻ 测本组 + ⋯」，订阅/手动分组无菜单且占位宽度不一致，导致整列「↻ 测本组」按钮纵向上左右错位。',
    after:
      '按确认保留「全部」视图现有跨组展示机制；将分组标题右侧额外操作槽位统一固定为 28px 等宽容器，确保全页「↻ 测本组」严格垂直对齐。',
  },
  {
    id: 7,
    priority: 'P1',
    pageLabel: '概览 · 底部内核状态栏',
    route: 'overview',
    title: '概览底栏固定常驻不掉出首屏 + 模式切换轻提示收敛',
    before:
      '内核状态栏与「2 项提醒」混在概览滚动流末尾，960×620 小窗口下完全跌出首屏导致漏看全局告警；切换系统代理/TUN 弹出的带 × Toast 居中驻留久，切页时双层遮挡顶部搜索框。',
    after:
      '按确认内核状态栏仅驻留「概览」页，提升为 PageFrame 固定常驻底栏并配合紧凑视口弹性压缩波形图，一屏完整呈现；切换提示精简为 1.5s 无关闭按钮轻提示且不遮挡控件。',
  },
  {
    id: 8,
    priority: 'P1',
    pageLabel: '概览 · 应用摘要卡',
    route: 'overview',
    title: '明确「2/4 已生效」计数口径 + 冲突开关降色 + 右列对齐',
    before:
      '标题写「应用 2/4」但下方 3 个开关全亮同款蓝色（Cursor 冲突未生效仍亮蓝），视觉上像算错数；每行右侧混排 128 ms、进程冲突胶囊与空值，与右侧代理速率列对比杂乱。',
    after:
      '标题明确标注「2/4 已生效」，冲突未生效项的开关降级为琥珀色待处理态；「进程冲突」胶囊移至应用名旁，右侧列统一对齐展示延迟或状态。',
  },
  {
    id: 9,
    priority: 'P1',
    pageLabel: '故障诊断 · 状态锚点',
    route: 'diagnostics',
    title: '收敛 680px 阅读宽度 + 红绿灯状态圆点与就近修复',
    before:
      '诊断列表在 820px 宽容器内两端拉散，右侧结果全为无差别的常规灰字（运行中、未发现、运行正常），难以横向扫视，无法 1 秒判断健康度。',
    after:
      '最大宽度收敛至 680px，右侧结果补齐绿/琥珀/红/灰语义圆点与胶囊，内核停止或组件异常时同行直接提供「启动内核 / 立即修复」按钮。',
  },
  {
    id: 10,
    priority: 'P2',
    pageLabel: '连接 & 日志 · 排障效率',
    route: 'logs',
    title: '连接表支持上下行速率排序与大热区 + 日志合并恢复按钮与一键复制',
    before:
      '「连接」上传/下载列不可排序，单行 × 断连热区偏小；「日志」暂停时同行左右并列两个恢复控件（蓝色新日志胶囊 + 继续更新按钮），展开末行原始日志下半截被裁切且无复制入口。',
    after:
      '「连接」表头支持点击按上传/下载速率排序，× 断连按钮扩至 28×28px 热区；「日志」合并为高亮「继续更新 (+N)」，展开原始日志自动滚入可视区并附右上角「复制」按钮。',
  },
  {
    id: 11,
    priority: 'P2',
    pageLabel: '进程分流 & 添加应用',
    route: 'process-routing',
    title: '放宽进程胶囊宽度防早截断 + 精简输入框 Placeholder',
    before:
      '「进程分流」卡片中部留白充裕但左侧胶囊限宽偏窄，git-remote-http...、PotPlayerMin... 被截断；「添加应用 → 启动程序」placeholder 塞入说明句被截断为「...留空则不显示启...」。',
    after:
      '进程标签最大宽度放宽至 240px 完整显示常见进程名；placeholder 仅保留纯路径/链接示例，辅助说明统一收纳至标题旁 ⓘ。',
  },
  {
    id: 12,
    priority: 'P2',
    pageLabel: '跨页一致性 & 标题栏',
    route: 'subscriptions',
    title: '卡片菜单统一、折叠摘要推广、空态重置统一与标题栏降噪',
    before:
      '「进程分流」多出独立「编辑」按钮；仅「添加应用」有高级选项摘要；各页搜索空态清空按钮缺失或文案不一；「订阅」异常卡上下重复写“直连拉取失败”；顶部升级胶囊常驻强蓝底，左下「演示模拟」与正式版本号混排。',
    after:
      '卡片操作统一收纳至右上角 ⋯；高级选项摘要推广至新增代理/订阅/Tailscale；全站搜索空态统一提供「清空筛选条件」；去除订阅重复文案；升级胶囊查看后降级为轻量圆点，「原型模拟」改为独立虚线徽章。',
  },
  {
    id: 13,
    priority: 'P2',
    pageLabel: '全局无障碍 & 控制台',
    route: 'settings',
    settingsTab: 'general',
    title: 'ⓘ 改为键盘可达 <button> + 补齐 <h3> 语义 + 清零 findDOMNode 告警',
    before:
      '多处 ⓘ 说明图标直接裸放 SVG，键盘 Tab 无法聚焦触发气泡；「进程分流」主标题用普通 <span> 缺 <h3> 语义；浮层直接包裹类组件导致控制台常驻 findDOMNode 废弃警告。',
    after:
      '所有 ⓘ 统一升级为可 Tab 聚焦的 <InfoButton>；补齐「进程分流」<h3> 标题语义；为所有 Tooltip/Popover/Dropdown 子节点提供原生 DOM 引用，控制台零告警。',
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
          style={{ width: 348, padding: 12, display: 'flex', flexDirection: 'column', gap: 8 }}
          onClick={(e) => e.stopPropagation()}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
            <span style={{ fontSize: 13, fontWeight: 700, color: '#4c1d95' }}>
              #{entry.id} · {entry.title}
            </span>
            <Tag
              size="small"
              color={entry.priority === 'P0' ? 'red' : entry.priority === 'P1' ? 'amber' : 'violet'}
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
            <strong style={{ color: '#15803d' }}>现在（4184）：</strong>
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
          <div style={{ width: 448, padding: 14, display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
              <div>
                <Typography.Text strong style={{ fontSize: 14, color: '#0B1B33' }}>
                  双轮审查改动对照清单（共 {DIFF_ENTRIES.length} 项）
                </Typography.Text>
                <div style={{ fontSize: 11.5, color: '#647082', marginTop: 1 }}>
                  对比原版 4173 与当前优化稿 4184，点击右侧按钮可定位至对应页面/弹窗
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
                        color={item.priority === 'P0' ? 'red' : item.priority === 'P1' ? 'amber' : 'violet'}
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
                    <strong>现在（4184）：</strong>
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
        title={enabled ? '隐藏界面上的紫色 #1-#13 改动角标' : '显示界面上的紫色 #1-#13 改动角标'}
        className={`routa-titlebar-diff-toggle ${enabled ? 'on' : ''}`}
        onClick={() => setEnabled(!enabled)}
      >
        {enabled ? '隐藏标记' : '显示标记'}
      </button>
    </div>
  );
}

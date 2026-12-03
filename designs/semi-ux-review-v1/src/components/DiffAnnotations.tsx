import { createContext, useContext, useState, type CSSProperties, type ReactNode } from 'react';
import { Button, Popover, Switch, Tag, Typography } from '@douyinfe/semi-ui';
import { useRouta } from '../store/RoutaStore';
import type { NavRoute } from '../types/routa';

export interface DiffEntry {
  id: number;
  pageLabel: string;
  route: NavRoute;
  openRuleModal?: boolean;
  collapseSidebarDemo?: boolean;
  title: string;
  before: string;
  after: string;
}

export const DIFF_ENTRIES: DiffEntry[] = [
  {
    id: 1,
    pageLabel: '概览 · 首卡左下',
    route: 'overview',
    title: '接管入口与切换节点因果关联',
    before: '写着「默认入口」，右侧「切换节点」未说明作用范围，用户不清楚改的是全局唯一节点还是该入口绑定的节点。',
    after: '明确为「接管入口」并附悬浮解释；右侧「切换节点」悬浮直接点明「切换『日常混合』的出口节点」，主从链路清晰。',
  },
  {
    id: 2,
    pageLabel: '概览 · 首卡右上',
    route: 'overview',
    title: '实时流量双曲线颜色自解释',
    before: '上下行箭头 ↓ / ↑ 均为极小浅灰字，与下方蓝色实线、绿色虚线无视觉对应；窄一点还会把「累计 1.7 GB 清零」挤到第二行。',
    after: '↓ 染为加粗品牌蓝（对应实线）、↑ 染为加粗翠绿（对应虚线），无需多余图例文字即可自解释；速率与累计清零保持单行等宽对齐。',
  },
  {
    id: 3,
    pageLabel: '概览 · 应用摘要卡',
    route: 'overview',
    title: '应用生效状态联动与延迟格式统一',
    before: '仅按开关统计显示「3/4」；Cursor 存在跨页冲突时仍显示绿点与 86ms，停止内核或分流驱动异常时依然常亮绿点，造成虚假加速假象；且延迟缺少空格（128ms）。',
    after: '接入真实状态推导：默认准确标出「2/4」+「1 需处理」与 Cursor「进程冲突」胶囊；模拟停止内核或驱动异常时同步降级为「0/4」与「内核未运行 / 组件未就绪」一键修复胶囊；延迟统一为「128 ms」。',
  },
  {
    id: 4,
    pageLabel: '概览 · 代理卡与小屏',
    route: 'overview',
    title: '协议术语规范与 < 880px 响应式栅格',
    before: '标题写「本地代理」（与侧栏「代理」不一致），协议混写 Socks / Http，开发终端名称易截断；768×600 小窗下强行三等分导致严重挤压与速率单位断行（744.2\\nKB/s）。',
    after: '统一命名为「代理」，协议规范为 Mixed / SOCKS5 / HTTP，微调列宽完整展示名称；< 880px 小窗自动转为首卡上下双层 + 中部「2 + 1」栅格，全程不拆词不挤压。',
  },
  {
    id: 5,
    pageLabel: '概览 · 底部状态栏',
    route: 'overview',
    title: '停止内核防误触确认 & 移除重复日志入口',
    before: '醒目红色「■ 停止」紧贴「↻ 重启」，单击即刻断流无确认保护；右侧「日志」文字按钮与左侧导航栏常驻的「日志」在同一屏重复。',
    after: '「停止」改为次级灰态（悬停转红），点击弹出轻量二次确认气泡；底部右侧移除重复的「日志」按钮，聚焦保留「提醒」与「故障诊断」。',
  },
  {
    id: 6,
    pageLabel: '进程分流 · 页头',
    route: 'process-routing',
    title: 'ⓘ 分流说明图标归位至主标题旁',
    before: 'ⓘ 说明按钮孤立飘在右侧工具栏「全部测速」按钮左侧，违反邻近性原则，容易被误认为是测速说明。',
    after: '紧邻左侧页面主标题「进程分流」排布，弹窗朝右下展开，语义归属直观自然。',
  },
  {
    id: 7,
    pageLabel: '新建分流规则弹窗',
    route: 'process-routing',
    openRuleModal: true,
    title: '进程列表输入框扩宽 78%（保持 600×630 定高）',
    before: '「从运行中进程选择…（205px）+ 文本输入 + 添加」强行单行三列并排，输入框仅剩约 243px，连默认占位符都被裁断，长路径难以核对。',
    after: '将「+ 从运行中进程选择…」移至「进程列表」标题行右侧，下方整行留给输入框（宽 434px），完整显示占位符与 .exe 路径，且弹窗严格保持 600×630 px 零跳动。',
  },
  {
    id: 8,
    pageLabel: '订阅 · 订阅卡片',
    route: 'subscriptions',
    title: '移除卡片右上角重复的刷新按钮',
    before: '每张订阅卡片右上角有一个刷新图标按钮，右下角胶囊内又有一个「更新 / 重试」按钮，同一卡片两个重复触发器分散焦点。',
    after: '移除右上角重复的刷新图标（仅保留 ⓘ 详情与 ⋯ 更多菜单），统一由底部胶囊承载「更新 / 重试」主操作。',
  },
  {
    id: 9,
    pageLabel: '节点 & 全局测速',
    route: 'nodes',
    title: '延迟色阶细化为高区分度三档',
    before: '≤ 300 ms 全部渲染为同款绿色（142 ms、156 ms 与 38 ms 颜色完全一样），直到 > 600 ms 才变红，选节点扫视区分度低。',
    after: '细化为 ≤ 120 ms 翠绿、121–300 ms 琥珀黄、> 300 ms 红色三档，一眼区分优质低延迟（42 ms）与中高延迟（142 ms / 342 ms）。',
  },
  {
    id: 10,
    pageLabel: '日志 · 单行列表',
    route: 'logs',
    title: '行尾提取独立「→ 命中出口」标签防截断',
    before: '整条日志做单行尾部省略（...using ...），恰好把最关键的「命中代理/出口节点」裁掉，必须逐行点开原始日志才能看到走哪个节点。',
    after: '自动提取 using / via 后的路由目标，在右侧固定渲染「→ 命中出口」标签；空间不足时仅截断中间长域名，出口节点始终一目了然。',
  },
  {
    id: 11,
    pageLabel: '应用 & 侧边栏',
    route: 'ai-apps',
    title: '节点全称悬浮提示、下载轻提示收敛与侧栏收起图标',
    before: '应用卡片节点名截断后无悬浮全称；点击未安装应用弹出的 Toast 带长串裸 URL 折行遮挡首屏且驻留久；侧边栏收起为 56px 后底部挤成「模拟」文字。',
    after: '应用节点选择器补齐完整名称悬浮 Tooltip；下载提示精简为单行 2.5s 自动消失；侧边栏收起态底部「演示模拟」改为紧凑滑块图标按钮并收紧导航 Tooltip 间距。',
  },
];

interface DiffContextValue {
  enabled: boolean;
  setEnabled: (v: boolean) => void;
  activeId: number | null;
  setActiveId: (id: number | null) => void;
  ruleModalSignal: number;
  jumpToEntry: (entry: DiffEntry) => void;
}

const DiffContext = createContext<DiffContextValue>({
  enabled: true,
  setEnabled: () => {},
  activeId: null,
  setActiveId: () => {},
  ruleModalSignal: 0,
  jumpToEntry: () => {},
});

export function DiffAnnotationsProvider({ children }: { children: ReactNode }) {
  const { setRoute } = useRouta();
  const [enabled, setEnabled] = useState(true);
  const [activeId, setActiveId] = useState<number | null>(null);
  const [ruleModalSignal, setRuleModalSignal] = useState(0);

  const jumpToEntry = (entry: DiffEntry) => {
    setEnabled(true);
    setRoute(entry.route);
    if (entry.openRuleModal) {
      setRuleModalSignal((n) => n + 1);
    }
    setActiveId(entry.id);
    window.setTimeout(() => {
      setActiveId((cur) => (cur === entry.id ? null : cur));
    }, 2600);
  };

  return (
    <DiffContext.Provider
      value={{
        enabled,
        setEnabled,
        activeId,
        setActiveId,
        ruleModalSignal,
        jumpToEntry,
      }}
    >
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
          style={{ width: 328, padding: 12, display: 'flex', flexDirection: 'column', gap: 8 }}
          onClick={(e) => e.stopPropagation()}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
            <span style={{ fontSize: 13, fontWeight: 700, color: '#4c1d95' }}>
              #{entry.id} · {entry.title}
            </span>
            <Tag size="small" color="violet" style={{ flexShrink: 0 }}>
              {entry.pageLabel}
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
            <strong style={{ color: '#15803d' }}>现在（4183）：</strong>
            {entry.after}
          </div>
        </div>
      }
    >
      <span
        role="note"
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
          <div style={{ width: 420, padding: 14, display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
              <div>
                <Typography.Text strong style={{ fontSize: 14, color: '#0B1B33' }}>
                  UI 改动对照清单（共 {DIFF_ENTRIES.length} 处）
                </Typography.Text>
                <div style={{ fontSize: 11.5, color: '#647082', marginTop: 1 }}>
                  对比原版 4173 与当前优化稿 4183，点击任一条目可直达对应位置
                </div>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                <span style={{ fontSize: 12, color: '#4b5668' }}>显示角标</span>
                <Switch size="small" checked={enabled} onChange={setEnabled} />
              </div>
            </div>

            <div
              className="routa-scroll-panel"
              style={{
                maxHeight: 430,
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
                      <span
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
                      {item.pageLabel.split(' · ')[0]} →
                    </Button>
                  </div>

                  <div style={{ fontSize: 11.5, color: '#991b1b', lineHeight: 1.45 }}>
                    <strong>原来：</strong>
                    {item.before}
                  </div>
                  <div style={{ fontSize: 11.5, color: '#166534', lineHeight: 1.45 }}>
                    <strong>现在：</strong>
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
        title={enabled ? '隐藏页面上的紫色 #1-#11 改动角标' : '显示页面上的紫色 #1-#11 改动角标'}
        className={`routa-titlebar-diff-toggle ${enabled ? 'on' : ''}`}
        onClick={() => setEnabled(!enabled)}
      >
        {enabled ? '隐藏角标' : '显示角标'}
      </button>
    </div>
  );
}

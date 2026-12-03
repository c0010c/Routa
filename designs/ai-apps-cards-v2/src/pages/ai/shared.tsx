import { Spin, Switch, Tooltip } from '@douyinfe/semi-ui';
import { IconExternalOpen, IconRefresh } from '@douyinfe/semi-icons';
import type { AiAppItem, ComponentState, CoreState, RuleStatusView } from '../../types/routa';
import { AiAppIcon } from '../../components/AiAppIcons';
import { delayText, delayTone } from '../../lib/format';

export type Tone = 'ok' | 'off' | 'warn' | 'error' | 'pending';
export type StatusActionKind = 'transfer' | 'start-core' | 'fix-component' | 'diagnose';

export interface AppStatus {
  tone: Tone;
  label: string;
  detail: string;
  actionText?: string;
  actionKind?: StatusActionKind;
}

export const TONE_COLOR: Record<Tone, string> = {
  ok: '#12A150',
  off: '#94A3B8',
  warn: '#D97706',
  error: '#DC2626',
  pending: '#64748B',
};

export const ACCENT_PRESETS = [
  { hex: '#0071E6', name: '蔚蓝' },
  { hex: '#10A37F', name: '翠绿' },
  { hex: '#D97757', name: '陶橙' },
  { hex: '#4F46E5', name: '靛紫' },
  { hex: '#0891B2', name: '青蓝' },
  { hex: '#E11D48', name: '玫红' },
  { hex: '#334155', name: '墨灰' },
] as const;

export const APP_BRAND_DEFAULT: Record<string, string> = {
  chatgpt: '#10A37F',
  claude: '#D97757',
  cursor: '#334155',
  windsurf: '#0891B2',
  perplexity: '#20808D',
  gemini: '#4F46E5',
};

export function hexToRgb(hex: string): string {
  const clean = hex.replace('#', '');
  const full = clean.length === 3 ? clean.split('').map((c) => c + c).join('') : clean;
  const n = parseInt(full, 16);
  if (Number.isNaN(n)) return '0, 113, 230';
  return `${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}`;
}

export function brandOf(app: Pick<AiAppItem, 'id' | 'accent_color'>) {
  const hex = app.accent_color || APP_BRAND_DEFAULT[app.id] || '#0071E6';
  return { hex, rgb: hexToRgb(hex) };
}

export function deriveStatus(
  app: AiAppItem,
  ruleStatus: Record<string, RuleStatusView>,
  core: CoreState,
  component: ComponentState,
): AppStatus {
  if (!app.enabled) {
    return { tone: 'off', label: '直连', detail: '代理未开启，应用流量直连' };
  }
  if (core !== 'Running') {
    return {
      tone: 'warn',
      label: '内核未运行',
      detail: 'mihomo 内核已停止，点击立即启动内核',
      actionText: '内核未运行 · 点击启动',
      actionKind: 'start-core',
    };
  }
  if (component !== 'Running') {
    return {
      tone: 'warn',
      label: '组件未就绪',
      detail: '进程分流组件未运行，点击立即修复',
      actionText: '组件未就绪 · 点击修复',
      actionKind: 'fix-component',
    };
  }
  const view = app.rule_id ? ruleStatus[app.rule_id] : undefined;
  if (view?.reason && view.action !== 'Pending') {
    return {
      tone: 'error',
      label: '规则异常',
      detail: view.reason,
      actionText: '规则异常 · 查看诊断',
      actionKind: 'diagnose',
    };
  }
  if (app.held.length > 0) {
    const h = app.held[0];
    return {
      tone: 'warn',
      label: '规则冲突',
      detail: `${h.process} 当前仍由「${h.rule_name}」管理，点击移交到当前应用`,
      actionText: '规则冲突 · 点击移交',
      actionKind: 'transfer',
    };
  }
  if (view?.action === 'Proxy') {
    return { tone: 'ok', label: '已加速', detail: '代理规则已生效' };
  }
  return { tone: 'pending', label: '生效中', detail: '正在等待分流组件确认' };
}

export interface CardProps {
  app: AiAppItem;
  status: AppStatus;
  busy: boolean;
  delayPending: boolean;
  coreRunning: boolean;
  nodeText: string;
  nodeValid: boolean;
  onToggle: (on: boolean) => void;
  onLaunch: () => void;
  onPickNode: () => void;
  onTestDelay: () => void;
  onStatusAction: (kind: StatusActionKind) => void;
  onEdit: () => void;
  onReset?: () => void;
  onRemoveOrHide: () => void;
}

export function DelayChip({
  app,
  pending,
  coreRunning,
  onClick,
}: {
  app: AiAppItem;
  pending: boolean;
  coreRunning: boolean;
  onClick: () => void;
}) {
  const canClick = !pending && coreRunning;
  const text = pending ? '测速中' : !coreRunning ? '未运行' : app.delay ? delayText(app.delay) : '测速';
  const tone =
    pending || !coreRunning || !app.delay || app.delay.stale
      ? 'muted'
      : delayTone(app.delay.ms);
  const color =
    tone === 'green' ? '#0F8A43' : tone === 'amber' ? '#B45309' : tone === 'red' ? '#C42B1C' : '#5B677A';

  return (
    <Tooltip content={canClick ? '点击重新测速' : '内核未运行'}>
      <button
        type="button"
        aria-label={`${app.name} 延迟 ${text}，点击重新测速`}
        className="v3-delay-btn tabular-nums"
        disabled={!canClick}
        style={{ color }}
        onClick={(e) => {
          e.stopPropagation();
          if (canClick) onClick();
        }}
      >
        {pending ? <Spin size="small" /> : text}
      </button>
    </Tooltip>
  );
}

export function ProxySwitch({
  app,
  busy,
  onToggle,
}: Pick<CardProps, 'app' | 'busy' | 'onToggle'>) {
  return (
    <Tooltip content={app.enabled ? '关闭代理（恢复直连）' : '开启应用代理'}>
      <span style={{ display: 'inline-flex' }} onClick={(e) => e.stopPropagation()}>
        <Switch
          size="small"
          checked={app.enabled}
          disabled={busy}
          aria-label={`${app.name} 代理开关`}
          onChange={(checked) => onToggle(checked)}
        />
      </span>
    </Tooltip>
  );
}

export function UninstalledSection({
  apps,
  onDownload,
}: {
  apps: AiAppItem[];
  onDownload: (app: AiAppItem) => void;
}) {
  if (!apps.length) return null;
  return (
    <div className="v3-uninstalled">
      <div className="v3-uninstalled-head">
        <span>未安装的预置应用</span>
        <span className="v3-uninstalled-sub">点击前往官网下载，安装后自动识别</span>
      </div>
      <div className="v3-uninstalled-row">
        {apps.map((app) => (
          <button
            key={app.id}
            type="button"
            className="v3-uninstalled-item"
            onClick={() => onDownload(app)}
          >
            <span className="v3-uninstalled-icon">
              <AiAppIcon id={app.id} name={app.name} accentColor={app.accent_color} size={24} />
            </span>
            <span className="v3-uninstalled-name">{app.name}</span>
            <IconExternalOpen size="small" className="v3-uninstalled-arrow" />
          </button>
        ))}
      </div>
    </div>
  );
}

export function HiddenSection({
  apps,
  onRestore,
}: {
  apps: AiAppItem[];
  onRestore: (id: string) => void;
}) {
  if (!apps.length) return null;
  return (
    <div className="v3-uninstalled">
      <div className="v3-uninstalled-head">
        <span>已隐藏的内置应用</span>
        <span className="v3-uninstalled-sub">点击恢复到应用列表</span>
      </div>
      <div className="v3-uninstalled-row">
        {apps.map((app) => (
          <button
            key={app.id}
            type="button"
            className="v3-uninstalled-item"
            onClick={() => onRestore(app.id)}
          >
            <span className="v3-uninstalled-icon">
              <AiAppIcon id={app.id} name={app.name} accentColor={app.accent_color} size={22} />
            </span>
            <span className="v3-uninstalled-name">{app.name}</span>
            <IconRefresh size="small" className="v3-uninstalled-arrow" />
          </button>
        ))}
      </div>
    </div>
  );
}

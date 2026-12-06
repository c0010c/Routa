import { Spin } from '@douyinfe/semi-ui';
import type { DelayResult } from '../types/routa';
import { delayText, delayTone } from '../lib/format';

const COLOR_MAP = {
  green: '#0F7B0F',
  amber: '#B45309',
  red: '#C42B1C',
  muted: '#647082',
} as const;

export function DelayBadge({
  result,
  pending = false,
  running = true,
  disabled = false,
  emptyText = '未测试',
  target,
  capsule = false,
  onClick,
}: {
  result?: DelayResult;
  pending?: boolean;
  running?: boolean;
  disabled?: boolean;
  emptyText?: string;
  testUrl?: string;
  target?: string;
  kind?: 'node' | 'proxy';
  capsule?: boolean;
  onClick?: () => void;
}) {
  const numeric = !pending && running && !disabled && !result?.stale && result?.ms != null;
  const text = pending
    ? '测量中…'
    : disabled
      ? '—'
      : !running
        ? '内核未运行'
        : result?.stale
          ? '待重测'
          : result
            ? delayText(result)
            : emptyText;
  const color =
    pending || !running || disabled || result?.stale || !result
      ? COLOR_MAP.muted
      : COLOR_MAP[delayTone(result.ms)];

  const canClick = Boolean(onClick && !pending && running && !disabled);

  return (
    <span
      onClick={
        canClick
          ? (e) => {
              e.stopPropagation();
              onClick?.();
            }
          : undefined
      }
      role={canClick ? 'button' : undefined}
      tabIndex={canClick ? 0 : undefined}
      aria-label={canClick ? `重新测量 ${target ?? ''} 延迟，当前 ${text}` : undefined}
      onKeyDown={
        canClick
          ? (e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                e.stopPropagation();
                onClick?.();
              }
            }
          : undefined
      }
      className="tabular-nums"
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 4,
        fontSize: capsule ? 12 : numeric ? 13.5 : 12,
        fontWeight: numeric ? 600 : 500,
        color,
        cursor: canClick ? 'pointer' : 'default',
        padding: capsule ? '2px 9px' : canClick ? '2px 6px' : 0,
        borderRadius: capsule ? 999 : 6,
        background: capsule
          ? numeric
            ? delayTone(result!.ms) === 'green'
              ? 'rgba(15, 123, 15, 0.08)'
              : delayTone(result!.ms) === 'amber'
                ? 'rgba(180, 83, 9, 0.09)'
                : 'rgba(196, 43, 28, 0.09)'
            : '#f1f4f9'
          : 'transparent',
        border: capsule ? '1px solid rgba(11, 27, 51, 0.07)' : 'none',
        whiteSpace: 'nowrap',
        transition: 'background-color 120ms ease',
      }}
    >
      {pending && <Spin size="small" />}
      {text}
    </span>
  );
}

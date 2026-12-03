import type { DelayResult } from '../types/routa';

const UNITS = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];

export function formatBytes(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return '0 B';
  let i = 0;
  let v = n;
  while (v >= 1024 && i < UNITS.length - 1) {
    v /= 1024;
    i++;
  }
  if (i === 0) return `${Math.round(v)} B`;
  return `${parseFloat(v.toFixed(1))} ${UNITS[i]}`;
}

export function formatRate(n: number): string {
  return `${formatBytes(n)}/s`;
}

export function formatDuration(ms: number | null): string {
  if (ms === null) return '—';
  const s = Math.floor(ms / 1000);
  if (s < 60) return `${s} 秒`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} 分 ${s % 60} 秒`;
  return `${Math.floor(m / 60)} 时 ${m % 60} 分`;
}

export function delayTone(ms: number | null): 'green' | 'amber' | 'red' {
  if (ms === null || ms > 300) return 'red';
  return ms <= 120 ? 'green' : 'amber';
}

export function delayFailureText(error: DelayResult['error']): string {
  if (error === 'Timeout') return '超时';
  if (error === 'Failed') return '连接失败';
  if (error === 'NotFound') return '未生效';
  if (error === 'NoCore') return '内核未运行';
  return '测量失败';
}

export function delayText(d?: DelayResult): string {
  if (!d) return '未测试';
  if (d.stale) return '待重测';
  if (d.ms === null) return delayFailureText(d.error);
  return `${d.ms} ms`;
}

export function formatSubTime(unix: number | null | undefined): string {
  if (unix == null) return '尚无记录';
  return new Date(unix * 1000).toLocaleString('zh-CN', {
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function subscriptionHost(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return '地址无效';
  }
}

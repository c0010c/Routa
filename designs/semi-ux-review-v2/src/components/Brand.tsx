import { useId } from 'react';

export const BRAND_COLORS = {
  tileTop: '#2BA6FF',
  tileBottom: '#0071E6',
  mark: '#FFFFFF',
  farNode: '#BFE3FF',
  symbolFarNode: '#7CC4FF',
  wordmark: '#0B1B33',
} as const;

export function BrandMark({ size = 24 }: { size?: number }) {
  const id = `routa-mark-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const small = size <= 32;
  const g = small
    ? {
        rx: 44,
        scale: 0.74,
        orx: 98,
        ory: 50,
        w: 24,
        nodes: [
          [39.2, 110.9, 33],
          [212.9, 107, 27],
          [136.5, 181.8, 42],
        ],
        far: BRAND_COLORS.mark,
      }
    : {
        rx: 58,
        scale: 0.72,
        orx: 100,
        ory: 44,
        w: 14,
        nodes: [
          [37.4, 113.4, 25],
          [214.6, 110, 19],
          [136.7, 175.8, 33],
        ],
        far: BRAND_COLORS.farNode,
      };
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 256 256"
      role="img"
      aria-label="Routa"
      style={{ display: 'block', flexShrink: 0 }}
    >
      <defs>
        <linearGradient id={id} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor={BRAND_COLORS.tileTop} />
          <stop offset="1" stopColor={BRAND_COLORS.tileBottom} />
        </linearGradient>
      </defs>
      <rect width="256" height="256" rx={g.rx} fill={`url(#${id})`} />
      <g transform={`translate(128 128) scale(${g.scale}) translate(-122 -135) rotate(-18 128 132)`}>
        <ellipse
          cx="128"
          cy="132"
          rx={g.orx}
          ry={g.ory}
          fill="none"
          stroke={BRAND_COLORS.mark}
          strokeWidth={g.w}
        />
        {g.nodes.map(([x, y, r], i) => (
          <circle key={i} cx={x} cy={y} r={r} fill={i === 1 ? g.far : BRAND_COLORS.mark} />
        ))}
      </g>
    </svg>
  );
}

const WORD_PATHS = [
  'M11 200 V70 H52 A35 35 0 0 1 52 140 H11 M46 140 L86 200',
  'M193 155 A34 34 0 1 1 125 155 A34 34 0 1 1 193 155',
  'M229 110 V160 A34 34 0 0 0 297 160 V110 M297 110 V200',
  'M346 80 V176 Q346 200 370 200 M324 110 H368',
  'M465 155 A34 34 0 1 1 397 155 A34 34 0 1 1 465 155 M465 110 V200',
];

export function BrandLockup({ height = 28 }: { height?: number }) {
  const id = `routa-lockup-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
  return (
    <svg
      height={height}
      width={(height * 713) / 206}
      viewBox="0 10 713 206"
      role="img"
      aria-label="Routa"
      style={{ display: 'block', flexShrink: 0 }}
    >
      <defs>
        <linearGradient id={id} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor={BRAND_COLORS.tileTop} />
          <stop offset="1" stopColor={BRAND_COLORS.tileBottom} />
        </linearGradient>
      </defs>
      <g transform="translate(14 -32) rotate(-18 128 132)">
        <ellipse cx="128" cy="132" rx="100" ry="44" fill="none" stroke={`url(#${id})`} strokeWidth={14} />
        <circle cx="37.4" cy="113.4" r="24" fill={BRAND_COLORS.tileBottom} />
        <circle cx="214.6" cy="110" r="18" fill={BRAND_COLORS.symbolFarNode} />
        <circle cx="136.7" cy="175.8" r="32" fill={BRAND_COLORS.tileTop} />
      </g>
      <g
        transform="translate(294 -9) scale(0.83)"
        fill="none"
        stroke={BRAND_COLORS.wordmark}
        strokeWidth={22}
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        {WORD_PATHS.map((d) => (
          <path key={d} d={d} />
        ))}
      </g>
    </svg>
  );
}

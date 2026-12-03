import React from 'react';

function extractInitials(raw: string): { text: string; isCjk: boolean } {
  const trimmed = raw.trim();
  if (!trimmed) return { text: 'A', isCjk: false };
  const firstChar = Array.from(trimmed)[0] ?? 'A';
  if (/[\u4e00-\u9fff\u3400-\u4dbf]/.test(firstChar)) {
    return { text: firstChar, isCjk: true };
  }
  const alnum = trimmed.replace(/[^a-zA-Z0-9]/g, '');
  const pick = (alnum || trimmed).slice(0, 2).toUpperCase();
  return { text: pick, isCjk: false };
}

export function AiAppIcon({
  id,
  name,
  accentColor,
  size = 48,
}: {
  id: string;
  name?: string;
  accentColor?: string | null;
  size?: number;
}) {
  const s: React.CSSProperties = {
    width: size,
    height: size,
    borderRadius: Math.round(size * 0.23),
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
    boxShadow: 'inset 0 0 0 1px rgba(11, 27, 51, 0.06)',
  };

  if (id === 'chatgpt') {
    return (
      <div style={{ ...s, background: '#10A37F' }}>
        <svg width={size * 0.58} height={size * 0.58} viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <path
            d="M12 2.5a4.5 4.5 0 0 0-4.18 2.83A4.5 4.5 0 0 0 4.5 9.75a4.5 4.5 0 0 0 1.4 4.82 4.5 4.5 0 0 0 2.1 5.43 4.5 4.5 0 0 0 6-1.33 4.5 4.5 0 0 0 6-1.33 4.5 4.5 0 0 0 1.5-5.04 4.5 4.5 0 0 0-1.4-4.82A4.5 4.5 0 0 0 16.18 5.33 4.5 4.5 0 0 0 12 2.5Z"
            stroke="#fff"
            strokeWidth="1.75"
          />
          <circle cx="12" cy="12" r="2.6" stroke="#fff" strokeWidth="1.6" />
        </svg>
      </div>
    );
  }

  if (id === 'claude') {
    return (
      <div style={{ ...s, background: '#D97757' }}>
        <svg width={size * 0.58} height={size * 0.58} viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <path
            d="M12 3v18M3 12h18M5.6 5.6l12.8 12.8M18.4 5.6 5.6 18.4M8.5 3.8l7 16.4M15.5 3.8l-7 16.4M3.8 8.5l16.4 7M3.8 15.5l16.4-7"
            stroke="#fff"
            strokeWidth="1.8"
            strokeLinecap="round"
          />
        </svg>
      </div>
    );
  }

  if (id === 'cursor') {
    return (
      <div style={{ ...s, background: '#1B2230' }}>
        <svg width={size * 0.56} height={size * 0.56} viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <polygon points="12,3 20,7.6 20,16.4 12,21 4,16.4 4,7.6" stroke="#fff" strokeWidth="1.8" strokeLinejoin="round" />
          <path d="M12 3v9l8 4.4M12 12l-8 4.4" stroke="#93C5FD" strokeWidth="1.5" />
        </svg>
      </div>
    );
  }

  if (id === 'windsurf') {
    return (
      <div style={{ ...s, background: 'linear-gradient(135deg, #09B6A2, #0077B6)' }}>
        <svg width={size * 0.58} height={size * 0.58} viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <path
            d="M4 16c4.5-6 8.5-8 14-8M4 12c3.5-4.5 7-6 11-6M7 19c4-4 7.5-5.5 13-5.5"
            stroke="#fff"
            strokeWidth="2"
            strokeLinecap="round"
          />
        </svg>
      </div>
    );
  }

  if (id === 'perplexity') {
    return (
      <div style={{ ...s, background: '#20808D' }}>
        <svg width={size * 0.54} height={size * 0.54} viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <path d="M12 3v18M5 8l7-5 7 5v8l-7 5-7-5V8Z" stroke="#fff" strokeWidth="1.7" strokeLinejoin="round" />
          <path d="M5 12h14" stroke="#fff" strokeWidth="1.7" />
        </svg>
      </div>
    );
  }

  if (id === 'gemini') {
    return (
      <div style={{ ...s, background: 'linear-gradient(135deg, #3B82F6, #6366F1)' }}>
        <svg width={size * 0.54} height={size * 0.54} viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <path
            d="M12 3c.8 4.5 4.5 8.2 9 9-4.5.8-8.2 4.5-9 9-.8-4.5-4.5-8.2-9-9 4.5-.8 8.2-4.5 9-9Z"
            fill="#fff"
          />
        </svg>
      </div>
    );
  }

  const { text, isCjk } = extractInitials(name || id);
  const bg = accentColor || '#0071E6';
  return (
    <div
      aria-hidden="true"
      style={{
        ...s,
        background: `linear-gradient(145deg, ${bg}, ${bg}dd)`,
        color: '#ffffff',
        fontWeight: 700,
        fontSize: Math.round(size * (isCjk ? 0.44 : 0.37)),
        letterSpacing: isCjk ? '0' : '-0.02em',
        userSelect: 'none',
      }}
    >
      {text}
    </div>
  );
}

import type { CSSProperties } from "react";

const CUSTOM_AVATAR_PALETTE = [
  "#0071E6",
  "#0D9488",
  "#4F46E5",
  "#0891B2",
  "#2563EB",
  "#475569",
] as const;

function pickAvatarColor(seed: string): string {
  const key = seed.trim().toLowerCase();
  if (!key) return CUSTOM_AVATAR_PALETTE[0];
  let hash = 0;
  for (let i = 0; i < key.length; i++) {
    hash = (hash * 31 + key.charCodeAt(i)) >>> 0;
  }
  return CUSTOM_AVATAR_PALETTE[hash % CUSTOM_AVATAR_PALETTE.length];
}

export function AppIcon({
  id,
  name,
  icon,
  size = 48,
}: {
  id: string;
  name?: string;
  icon?: string | null;
  size?: number;
}) {
  const radius = Math.round(size * 0.23);

  const s: CSSProperties = {
    width: size,
    height: size,
    borderRadius: radius,
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
    boxShadow: "inset 0 0 0 1px rgba(11, 27, 51, 0.06)",
  };

  if (id === "chatgpt") {
    return (
      <div style={{ ...s, background: "#10A37F" }}>
        <svg width={size * 0.58} height={size * 0.58} viewBox="0 0 24 24" fill="none">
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

  if (id === "claude") {
    return (
      <div style={{ ...s, background: "#D97757" }}>
        <svg width={size * 0.58} height={size * 0.58} viewBox="0 0 24 24" fill="none">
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

  if (id === "cursor") {
    return (
      <div style={{ ...s, background: "#1B2230" }}>
        <svg width={size * 0.56} height={size * 0.56} viewBox="0 0 24 24" fill="none">
          <polygon
            points="12,3 20,7.6 20,16.4 12,21 4,16.4 4,7.6"
            stroke="#fff"
            strokeWidth="1.8"
            strokeLinejoin="round"
          />
          <path d="M12 3v9l8 4.4M12 12l-8 4.4" stroke="#93C5FD" strokeWidth="1.5" />
        </svg>
      </div>
    );
  }

  if (id === "windsurf") {
    return (
      <div style={{ ...s, background: "linear-gradient(135deg, #09B6A2, #0077B6)" }}>
        <svg width={size * 0.58} height={size * 0.58} viewBox="0 0 24 24" fill="none">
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

  if (id === "perplexity") {
    return (
      <div style={{ ...s, background: "#20808D" }}>
        <svg width={size * 0.54} height={size * 0.54} viewBox="0 0 24 24" fill="none">
          <path
            d="M12 3v18M5 8l7-5 7 5v8l-7 5-7-5V8Z"
            stroke="#fff"
            strokeWidth="1.7"
            strokeLinejoin="round"
          />
          <path d="M5 12h14" stroke="#fff" strokeWidth="1.7" />
        </svg>
      </div>
    );
  }

  if (id === "gemini") {
    return (
      <div style={{ ...s, background: "linear-gradient(135deg, #3B82F6, #6366F1)" }}>
        <svg width={size * 0.54} height={size * 0.54} viewBox="0 0 24 24" fill="none">
          <path
            d="M12 3c.8 4.5 4.5 8.2 9 9-4.5.8-8.2 4.5-9 9-.8-4.5-4.5-8.2-9-9 4.5-.8 8.2-4.5 9-9Z"
            fill="#fff"
          />
        </svg>
      </div>
    );
  }

  // Preset apps use the finalized, consistent artwork; other apps retain their supplied icon.
  if (icon) {
    return (
      <img
        src={icon}
        alt=""
        width={size}
        height={size}
        style={{
          width: size,
          height: size,
          borderRadius: radius,
          objectFit: "cover",
          flexShrink: 0,
          display: "block",
          boxShadow: "inset 0 0 0 1px rgba(11, 27, 51, 0.06)",
        }}
      />
    );
  }

  const raw = name?.trim() || id;
  const firstChar = Array.from(raw)[0] ?? "A";
  const isCjk = /[\u4e00-\u9fff]/.test(firstChar);
  const initials = isCjk ? firstChar : raw.slice(0, 2).toUpperCase();
  const bg = pickAvatarColor(name?.trim() || "");
  return (
    <div
      style={{
        ...s,
        background: bg,
        color: "#ffffff",
        fontWeight: 700,
        fontSize: Math.round(size * (isCjk ? 0.44 : 0.38)),
        letterSpacing: "-0.02em",
        userSelect: "none",
      }}
    >
      {initials}
    </div>
  );
}

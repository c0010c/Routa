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

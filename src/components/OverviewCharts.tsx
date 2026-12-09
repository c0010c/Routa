import { useId, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import type { TrafficHistory } from "../api/trafficStore";
import { formatRate } from "../lib/format";

function smoothPath(points: [number, number][]): string {
  if (points.length === 0) return "";
  if (points.length === 1) return `M ${points[0][0]} ${points[0][1]}`;
  let d = `M ${points[0][0].toFixed(1)} ${points[0][1].toFixed(1)}`;
  for (let i = 0; i < points.length - 1; i++) {
    const [x0, y0] = points[i];
    const [x1, y1] = points[i + 1];
    const cx = ((x0 + x1) / 2).toFixed(1);
    d += ` C ${cx} ${y0.toFixed(1)}, ${cx} ${y1.toFixed(1)}, ${x1.toFixed(1)} ${y1.toFixed(1)}`;
  }
  return d;
}

export function DualSparklineChart({
  history,
  running,
  height = 138,
}: {
  history: TrafficHistory;
  running: boolean;
  height?: number;
}) {
  const { t } = useTranslation("common");
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const W = 540;
  const H = height;
  const padT = 14;
  const padB = 12;
  const padX = 6;

  const samples = useMemo(() => {
    const len = Math.max(history.down.length, history.up.length);
    if (len === 0) return [{ up: 0, down: 0 }];
    return Array.from({ length: len }, (_, i) => ({
      up: history.up[i] ?? 0,
      down: history.down[i] ?? 0,
    }));
  }, [history]);

  const { downPoints, upPoints, maxVal } = useMemo(() => {
    const peak = Math.max(
      128 * 1024,
      ...samples.map((s) => Math.max(s.down, s.up * 2.5)),
    );
    const maxV = peak * 1.15;
    const span = Math.max(1, samples.length - 1);
    const toY = (v: number) => H - padB - (Math.min(v, maxV) / maxV) * (H - padT - padB);
    const toX = (i: number) => padX + (i / span) * (W - padX * 2);

    return {
      downPoints: samples.map((s, i): [number, number] => [toX(i), toY(s.down)]),
      upPoints: samples.map((s, i): [number, number] => [toX(i), toY(s.up * 2.2)]),
      maxVal: peak,
    };
  }, [samples, H]);

  const downLine = smoothPath(downPoints);
  const upLine = smoothPath(upPoints);
  const lastDown = downPoints[downPoints.length - 1];
  const downArea =
    downPoints.length > 1
      ? `${downLine} L ${lastDown[0].toFixed(1)} ${H - padB} L ${downPoints[0][0].toFixed(1)} ${H - padB} Z`
      : "";

  const hovered = hoverIdx !== null ? samples[hoverIdx] : null;
  const hoverX = hoverIdx !== null ? downPoints[hoverIdx]?.[0] : null;

  return (
    <div style={{ position: "relative", width: "100%", height, userSelect: "none" }}>
      <svg
        viewBox={`0 0 ${W} ${H}`}
        preserveAspectRatio="none"
        style={{ width: "100%", height: "100%", display: "block", overflow: "visible" }}
        onMouseLeave={() => setHoverIdx(null)}
        onMouseMove={(e) => {
          const rect = e.currentTarget.getBoundingClientRect();
          const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
          const idx = Math.round(ratio * Math.max(0, samples.length - 1));
          setHoverIdx(idx);
        }}
      >
        <defs>
          <linearGradient id={`downFill-${uid}`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#0071E6" stopOpacity={running ? "0.20" : "0.06"} />
            <stop offset="100%" stopColor="#0071E6" stopOpacity="0.01" />
          </linearGradient>
        </defs>

        {[0.25, 0.6, 0.95].map((r) => {
          const y = padT + (H - padT - padB) * r;
          return (
            <line
              key={r}
              x1={padX}
              y1={y}
              x2={W - padX}
              y2={y}
              stroke="rgba(11, 27, 51, 0.055)"
              strokeDasharray="3 4"
            />
          );
        })}

        {downArea && <path d={downArea} fill={`url(#downFill-${uid})`} />}
        {upLine && (
          <path
            d={upLine}
            fill="none"
            stroke={running ? "#10B981" : "#CBD5E1"}
            strokeWidth="1.6"
            strokeDasharray="4 3"
            strokeLinecap="round"
          />
        )}
        {downLine && (
          <path
            d={downLine}
            fill="none"
            stroke={running ? "#0071E6" : "#94A3B8"}
            strokeWidth="2.2"
            strokeLinecap="round"
          />
        )}

        {hoverX !== null && (
          <line
            x1={hoverX}
            y1={padT - 4}
            x2={hoverX}
            y2={H - padB}
            stroke="rgba(0, 113, 230, 0.35)"
            strokeWidth="1"
          />
        )}

        {lastDown && (
          <>
            {running && (
              <circle
                cx={lastDown[0]}
                cy={lastDown[1]}
                r="6.5"
                fill="rgba(0, 113, 230, 0.18)"
              />
            )}
            <circle
              cx={lastDown[0]}
              cy={lastDown[1]}
              r="3.2"
              fill={running ? "#0071E6" : "#94A3B8"}
              stroke="#ffffff"
              strokeWidth="1.5"
            />
          </>
        )}
      </svg>

      <div
        className="tabular-nums"
        style={{
          position: "absolute",
          top: 2,
          right: 4,
          fontSize: 11,
          color: "#647082",
          background: "rgba(255,255,255,0.88)",
          padding: "1px 7px",
          borderRadius: 6,
          border: "1px solid #eef1f6",
          pointerEvents: "none",
        }}
      >
        {hovered
          ? `↓ ${formatRate(hovered.down)} · ↑ ${formatRate(hovered.up)}`
          : t("charts.peak", { rate: formatRate(maxVal) })}
      </div>
    </div>
  );
}

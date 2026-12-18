import type { CSSProperties, ReactNode } from "react";
import "@/styles/fleet.css";


export type FleetTone = "ok" | "warn" | "bad" | "mute";

export function scoreTone(score: number | null): FleetTone {
  if (score === null) return "mute";
  if (score >= 80) return "ok";
  if (score >= 50) return "warn";
  return "bad";
}

export function ScoreDial({ score, label = "Fleet score" }: { score: number | null; label?: string }) {
  const r = 46;
  const c = 2 * Math.PI * r;
  const sweep = c * 0.75;
  const value = score === null ? 0 : Math.max(0, Math.min(100, score));
  const tone = scoreTone(score);
  return (
    <div className={`fl-dial fl-tone--${tone}`} role="img" aria-label={score === null ? `${label}: not available` : `${label}: ${score} out of 100`}>
      <svg viewBox="0 0 120 120" aria-hidden="true">
        <circle className="fl-dial__track" cx="60" cy="60" r={r} strokeDasharray={`${sweep} ${c}`} transform="rotate(135 60 60)" />
        {score !== null && (
          <circle
            className="fl-dial__value"
            cx="60" cy="60" r={r}
            strokeDasharray={`${(sweep * value) / 100} ${c}`}
            transform="rotate(135 60 60)"
          />
        )}
        {[0, 50, 80, 100].map((t) => {
          const a = ((135 + 2.7 * t) * Math.PI) / 180;
          return <line key={t} className="fl-dial__tick" x1={60 + 54 * Math.cos(a)} y1={60 + 54 * Math.sin(a)} x2={60 + 58 * Math.cos(a)} y2={60 + 58 * Math.sin(a)} />;
        })}
      </svg>
      <div className="fl-dial__v">
        <span className="pv-stat fl-dial__n">{score === null ? "—" : score}</span>
        <span className="fl-dial__d">/ 100</span>
      </div>
    </div>
  );
}

export function StatTile({
  icon,
  label,
  value,
  testId,
  tone,
  color,
}: {
  icon?: ReactNode;
  label: string;
  value: ReactNode;
  testId?: string;
  tone?: FleetTone;
  color?: string;
}) {
  const style: CSSProperties | undefined = color ? { color } : undefined;
  return (
    <div className="fl-tile">
      <p className="fl-tile__k">{icon}<span className="zo-t">{label}</span></p>
      <p className={`pv-stat fl-tile__v${tone ? ` fl-c-${tone}` : ""}`} style={style} data-testid={testId}>{value}</p>
    </div>
  );
}

export function FleetLoading({ label, testId }: { label: string; testId?: string }) {
  return (
    <div className="fl-loading" role="status" data-testid={testId}>
      <span className="fl-loading__bar" aria-hidden="true"><span /></span>
      <span className="pv-mono-caps">{label}</span>
    </div>
  );
}

export function SplitBar({ parts, label }: { parts: { label: string; value: number; tone: FleetTone }[]; label: string }) {
  const sum = parts.reduce((s, p) => s + p.value, 0);
  return (
    <figure className="fl-split" aria-label={label}>
      <div className="fl-split__bar" aria-hidden="true">
        {sum === 0 ? <span className="fl-split__empty" /> : parts.filter((p) => p.value > 0).map((p) => (
          <span key={p.label} className={`fl-split__seg fl-bg-${p.tone}`} style={{ flexGrow: p.value }} />
        ))}
      </div>
      <figcaption className="fl-split__legend">
        {parts.map((p) => (
          <span key={p.label}><i className={`fl-bg-${p.tone}`} aria-hidden="true" />{p.label} <b>{p.value}</b></span>
        ))}
      </figcaption>
    </figure>
  );
}

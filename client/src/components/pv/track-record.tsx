import { GRADES, MAX_RECORD_SCORE } from "@shared/track-record";
export { GRADES };

export function RecordMeter({ score, compact = false, className }: { score: number; compact?: boolean; className?: string }) {
  const s = Math.min(MAX_RECORD_SCORE, Math.max(0, score || 0));
  const W = MAX_RECORD_SCORE, gap = 2, seg = (W - gap * 3) / 4;
  return (
    <svg
      viewBox={`0 0 ${W} 6`}
      preserveAspectRatio="none"
      className={`pv-tmeter${compact ? " pv-tmeter--compact" : ""}${className ? ` ${className}` : ""}`}
      role="img"
      aria-label={`Track Record ${s} points`}
    >
      {GRADES.map((lv, i) => {
        const x = i * (seg + gap);
        const k = Math.max(0, Math.min(1, (s - lv.from) / (lv.to - lv.from)));
        return (
          <g key={lv.name}>
            <rect x={x} y="0" width={seg} height="6" className="pv-tmeter__bg" />
            {k > 0 && <rect x={x} y="0" width={seg * k} height="6" style={{ fill: lv.color }} />}
          </g>
        );
      })}
    </svg>
  );
}

export function GradeLadder() {
  const steps = GRADES.map((lv, i) => ({ ...lv, x: 24 + i * 82, y: 160 - (i + 1) * 34 }));
  return (
    <div className="pv-ladder" data-testid="panel-track-record-ladder">
      <div className="pv-ladder__head">
        <span className="zo-t">§ Track Record grades</span>
        <span className="pv-tag"><span className="zo-t">pts</span></span>
      </div>
      <svg viewBox="0 0 380 188" className="pv-ladder__svg" role="img"
        aria-label="Track Record grades at 0, 25, 50 and 75 points">
        <path className="pv-ladder__base" d="M14 160H366" />
        <path
          className="pv-ladder__stair"
          d={`M24 160${steps.map((s) => `V${s.y}H${s.x + 82}`).join("")}V160`}
        />
        {steps.map((s, i) => (
          <g key={s.name}>
            {i === 3 && <rect x={s.x + 2} y={s.y + 2} width="79" height="17" style={{ fill: s.color }} />}
            <text style={{ fill: i === 3 ? "var(--pv-paper)" : s.color }} x={s.x + 8} y={s.y + 15} className={`pv-ladder__n${i === 3 ? " is-ok" : ""}`}>{s.name}</text>
            <text x={s.x + 8} y={s.y + 28} className="pv-ladder__v">{s.from}+ pts</text>
            {i > 0 && <path className="pv-ladder__tick" d={`M${s.x} ${s.y - 6}v12`} />}
          </g>
        ))}
        <g className="pv-ladder__climber">
          <rect x="-7" y="-7" width="14" height="14" className="pv-ladder__agent" />
        </g>
        <text x="366" y="180" textAnchor="end" className="pv-ladder__v">score out of 100</text>
      </svg>
      <ul className="pv-ladder__facts">
        <li><span className="pv-ladder__b" aria-hidden="true">+</span>Eligible final records contribute through volume, active weeks, recent activity and tenure. Timely links and endorsements also count.</li>
        <li><span className="pv-ladder__b pv-ladder__b--bad" aria-hidden="true">−</span>Confirmed incidents and mismatches deduct points.</li>
        <li><span className="pv-ladder__b pv-ladder__b--ok" aria-hidden="true">✓</span>Alignment and mismatch rates count after five linked pairs.</li>
      </ul>
    </div>
  );
}

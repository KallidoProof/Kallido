import { PvIcon } from "@/components/pv/icons";

export function TrackRecordBadge({ level }: { level: string }) {
  const cls = level === "Exemplary" ? "pv-tag pv-tag--fill" : level === "Proven" ? "pv-tag pv-tag--ok" : level === "Established" ? "pv-tag pv-tag--accent" : "pv-tag";
  return (
    <span data-testid={`badge-track-record-${level.toLowerCase()}`} className={cls}>
      <span className="zo-t">{level === "Exemplary" ? "✓ " : ""}{level}</span>
    </span>
  );
}

const CALIBRATION_LABELS: Record<string, { cls: string; label: string }> = {
  calibrated: { cls: "pv-tag pv-tag--ok", label: "Calibrated" },
  overconfident: { cls: "pv-tag pv-tag--warn", label: "Overconfident" },
  underconfident: { cls: "pv-tag pv-tag--q", label: "Underconfident" },
};

export function CalibrationBadge({ label }: { label: "calibrated" | "overconfident" | "underconfident" }) {
  const style = CALIBRATION_LABELS[label];
  return (
    <span className={style.cls}>
      <span className="zo-t">{style.label}</span>
    </span>
  );
}

export function EndorsementBadge({ count }: { count: number }) {
  if (count === 0) return null;
  return (
    <span className="pv-tag pv-tag--ok">
      <PvIcon name="record" className="ag-tag-ic" />
      <span className="zo-t">{count}</span>
    </span>
  );
}

export function ActiveWeekCells({ weeks }: { weeks: number }) {
  const n = Math.min(12, weeks);
  return (
    <span className="ag-streak" aria-label={`${weeks} active weeks in the last 12`}>
      <svg viewBox="0 0 71 8" className="ag-streak__svg" aria-hidden="true">
        {Array.from({ length: 12 }, (_, i) => (
          <rect key={i} x={i * 6} y="0" width="5" height="8" className={i < n ? "on" : ""} />
        ))}
      </svg>
      <span className="ag-streak__n">{weeks}w</span>
    </span>
  );
}

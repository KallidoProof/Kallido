import { SeriesChart } from "./series-chart";

export interface CalibrationPoint {
  record_id: string;
  confidence_gap: number;
  submitted_at: string;
  outcome_score: number;
  anchored_confidence: number;
}

export function CalibrationSeries({ points, average = false, compact = false, color }: {
  points: CalibrationPoint[]; average?: boolean; compact?: boolean; color?: string;
}) {
  if (average && points.length < 3) return null;
  if (!points.length || (!compact && points.length < 2)) return <p>The trend needs two reported outcomes.</p>;
  const samples = points.map((point, index) => {
    const window = points.slice(Math.max(0, index - 4), index + 1);
    const value = average ? window.reduce((total, entry) => total + entry.confidence_gap, 0) / window.length : point.confidence_gap;
    return {
      date: point.submitted_at, value,
      color: value > 0.1 ? "var(--pv-warn)" : value < -0.1 ? "var(--pv-accent)" : "var(--pv-ok)",
      detail: average ? `5-pt avg gap: ${value.toFixed(4)}` : <>
        Gap: {value.toFixed(4)} · Confidence: {point.anchored_confidence.toFixed(3)} · Outcome: {point.outcome_score.toFixed(3)}
        {" · "}<a className="underline" href={`/record/${encodeURIComponent(point.record_id)}`}>Open record</a>
      </>,
    };
  });
  return <SeriesChart label={average ? "Rolling average confidence gap" : "Confidence gap by outcome"}
    guides={[-0.2, -0.1, 0, 0.1, 0.2]} samples={samples} height={compact || average ? 150 : 220} stroke={color} />;
}

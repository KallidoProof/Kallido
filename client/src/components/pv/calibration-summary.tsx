import { Minus, TrendingDown, TrendingUp } from "lucide-react";
import type { CalibrationData } from "@/lib/calibration";
type Summary = NonNullable<CalibrationData["calibration"]>;

export function signed(value: number, precision = 3) {
  return (value > 0 ? "+" : "") + value.toFixed(precision);
}

export function CalibrationTrend({ trend }: { trend: CalibrationData["calibration_trend"] }) {
  if (!trend) return null;
  const [Icon, label, tone] = {
    improving: [TrendingUp, "Improving", "ok"], worsening: [TrendingDown, "Worsening", "bad"], stable: [Minus, "Stable", "q"],
  }[trend.direction] as [typeof Minus, string, string];
  return <div className="flex flex-wrap items-center gap-2 border p-3 text-xs">
    <span className={`pv-tag pv-tag--${tone}`}><Icon size={14} /><span className="zo-t">{label}</span></span>
    <span>30-day trend</span><span className="ml-auto tabular-nums">{signed(trend.recent_mean_gap)} vs {signed(trend.previous_mean_gap)}</span>
  </div>;
}

export function BiasMeter({ value, label, thresholds = false }: { value: number; label: string; thresholds?: boolean }) {
  const size = Math.min(50, Math.abs(value) * 100);
  const color = value > 0.1 ? "var(--pv-warn)" : value < -0.1 ? "var(--pv-accent)" : "var(--pv-ok)";
  return <div className="space-y-2 text-xs">
    <div className="flex items-center justify-between"><span>Underconfident{thresholds && " (< −0.10)"}</span><strong>{label}</strong><span>Overconfident{thresholds && " (> +0.10)"}</span></div>
    <div className="relative h-2 bg-muted" role="img" aria-label={`Mean confidence gap ${signed(value)}`}>
      <span className="absolute h-full" style={{ backgroundColor: color, width: `${size}%`, left: `${value < 0 ? 50 - size : 50}%` }} />
      <span className="absolute left-1/2 h-full border-l" />
    </div>
  </div>;
}

export function CalibrationMetrics({ summary, count }: { summary: Summary; count: number }) {
  const { bias_label: bias, mean_gap: gap, variance } = summary;
  const fields = [
    { label: "Mean confidence gap", id: "cal-average-gap", value: signed(gap), note: "anchored − actual outcome" },
    { label: "Variance", value: variance.toFixed(4), note: "spread of confidence gaps" },
    { label: "Bias label", value: bias[0].toUpperCase() + bias.slice(1), id: "cal-bias", note: `${count} outcome${count === 1 ? "" : "s"} · threshold ±0.10` },
  ];
  return <dl className="grid gap-4 sm:grid-cols-3">{fields.map((field, index) =>
    <div className="pv-folio-card space-y-3 p-5" key={field.label} data-testid={index === 0 ? "cal-gap-summary" : undefined}>
      <dt className="pv-folio-label">{field.label}</dt>
      <dd className={index === 2 ? `ledger-tag ledger-tag--${bias}` : "zo-num text-3xl"} data-testid={field.id}>{field.value}</dd>
      <dd className="text-xs">{field.note}</dd>
    </div>)}</dl>;
}

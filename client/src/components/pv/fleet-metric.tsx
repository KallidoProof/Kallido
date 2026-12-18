

export function SummaryMetric({ label, value, tone }: { label: string; value: number; tone?: string }) {
  return (
    <div className="fl-metric">
      <p className="fl-metric__k"><span className="zo-t">{label}</span></p>
      <p className="pv-stat fl-metric__v" style={tone ? { color: tone } : undefined}>{value}</p>
    </div>
  );
}

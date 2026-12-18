import { useState, type ReactNode } from "react";

export type SeriesSample = {
  date: string;
  value: number;
  detail: ReactNode;
  color?: string;
  milestone?: boolean;
};

type ChartProps = {
  label: string;
  samples: SeriesSample[];
  guides: number[];
  height?: number;
  stroke?: string;
  domain?: [number, number];
  testId?: string;
  detailId?: string;
};

function layoutSeries(samples: SeriesSample[], guides: number[], domain?: [number, number]) {
  const values = [...guides, ...samples.map(sample => sample.value)];
  const low = domain?.[0] ?? Math.min(...values);
  const high = domain?.[1] ?? Math.max(...values);
  const y = (value: number) => 144 - (value - low) / (high - low || 1) * 126;
  const step = 548 / Math.max(1, samples.length - 1);
  const points = samples.map((sample, index) => ({ ...sample, x: 38 + index * step, y: y(sample.value) }));
  return { points, step, guides: guides.filter(v => v >= low && v <= high).map(value => ({ value, y: y(value) })) };
}

export function SeriesChart({ label, samples, guides, domain, height = 180, stroke = "var(--pv-ok)", testId, detailId }: ChartProps) {
  const [active, select] = useState<number | null>(null);
  if (!samples.length) return null;
  const plot = layoutSeries(samples, guides, domain);
  const selected = active === null ? undefined : plot.points[active];
  const labelStep = Math.max(1, Math.ceil(samples.length / 5));
  return (
    <figure className="relative m-0" onMouseLeave={() => select(null)} aria-label={label}>
      <svg viewBox="0 0 612 168" width="100%" style={{ height }} role="img" aria-label={label} data-testid={testId}>
        {plot.guides.map(guide => <g key={guide.value}>
          <line x1="38" x2="586" y1={guide.y} y2={guide.y} stroke="var(--pv-ink-faint)" strokeDasharray="3 3" />
          <text x="32" y={guide.y + 3} textAnchor="end" fontSize="9" fill="currentColor">{guide.value}</text>
        </g>)}
        <polyline points={plot.points.map(point => `${point.x},${point.y}`).join(" ")} fill="none" stroke={stroke} strokeWidth="2" />
        {plot.points.map((point, index) => (
          <g key={index}>
            {(point.milestone || index === active) && <line x1={point.x} x2={point.x} y1="12" y2="144" stroke="var(--pv-warn)" strokeDasharray="2 3" />}
            <circle cx={point.x} cy={point.y} r={point.milestone || index === active ? 4 : 2} fill={point.color ?? stroke} />
            {(index % labelStep === 0 || index === samples.length - 1) && <text x={point.x} y="160" fill="currentColor" textAnchor="middle" fontSize="9">{point.date.slice(5, 10)}</text>}
            <rect x={point.x - plot.step / 2} y="12" width={plot.step} height="132" fill="transparent"
              tabIndex={0} aria-label={`${point.date}: ${point.value}`}
              onFocus={() => select(index)} onMouseEnter={() => select(index)} />
          </g>
        ))}
      </svg>
      {selected && <figcaption className="border bg-card px-3 py-2 text-xs" data-testid={detailId}>
        <strong>{selected.date.slice(0, 10)}</strong> · {selected.detail}
      </figcaption>}
    </figure>
  );
}

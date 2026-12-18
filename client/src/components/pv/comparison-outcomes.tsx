import { type ReactNode } from "react";
import { CalibrationSeries } from "./calibration-series";
import type { CalibrationData } from "@/lib/calibration";

type Column = { wallet: string; name: string | null; color: string; data?: CalibrationData };

function compareOutcomes(columns: Column[]) {
  const gaps = columns.flatMap(({ data }) => data?.calibration ? [Math.abs(data.calibration.mean_gap)] : []);
  const minimum = Math.min(...gaps);
  const highlight = minimum < Math.max(...gaps);
  return columns.map(({ wallet, name, color, data }) => {
    const gap = data?.calibration?.mean_gap;
    const bias = data?.calibration?.bias_label;
    const trend = data?.calibration_trend?.direction;
    const values: ReactNode[] = [
      data?.outcome_count.toLocaleString() ?? "—",
      gap === undefined ? "—" : <span className={highlight && Math.abs(gap) === minimum ? "font-semibold text-[var(--pv-ok)]" : undefined}>{gap >= 0 ? "+" : ""}{gap.toFixed(4)}</span>,
      bias ? <span className={`ledger-tag ledger-tag--${bias}`}>{bias}</span> : "No data",
      trend ? <span className={`pv-tag ${trend === "improving" ? "pv-tag--ok" : trend === "worsening" ? "pv-tag--bad" : ""}`}><span className="zo-t">{trend[0].toUpperCase() + trend.slice(1)}</span></span> : "No data",
    ];
    return { wallet, name: data?.agent_name || name || wallet.slice(0, 10) + "…", color, points: [...(data?.time_series ?? [])].reverse(), values };
  });
}

export function ComparisonOutcomes({ columns }: { columns: Column[] }) {
  const agents = compareOutcomes(columns);
  return <>
    <div className="overflow-x-auto"><table className="w-full text-sm"><thead><tr>
      <th scope="col" className="p-3 text-left">Metric</th>
      {agents.map(agent => <th scope="col" key={agent.wallet} className="p-3 text-left" style={{ color: agent.color }}>{agent.name}</th>)}
    </tr></thead><tbody>
      {["Outcomes", "Mean Gap", "Bias", "30-day trend"].map((label, index) => <tr key={label} className="border-t">
        <th scope="row" className="p-3 text-left">{label}</th>
        {agents.map(agent => <td key={agent.wallet} className="p-3"><span className="inline-flex items-center">{agent.values[index]}</span></td>)}
      </tr>)}
    </tbody></table></div>
    <div className="grid gap-4 sm:grid-cols-2">{agents.map(agent => <section key={agent.wallet} className="border p-4">
      <h3 className="text-xs">Confidence Gap Trend · {agent.name}</h3>
      {agent.points.length ? <CalibrationSeries points={agent.points} color={agent.color} compact /> : <p>No outcome data yet</p>}
    </section>)}</div>
  </>;
}

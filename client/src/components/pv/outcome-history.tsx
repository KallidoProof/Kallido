import { formatDistanceToNow } from "date-fns";
import { signed } from "./calibration-summary";
import type { CalibrationPoint } from "./calibration-series";

export function OutcomeHistory({ points }: { points: CalibrationPoint[] }) {
  if (points.length < 2) return null;
  return <section className="pv-folio-card overflow-x-auto p-4">
    <h2 className="flex items-center justify-between font-semibold">Outcome history <small>{points.length} records</small></h2>
    <table className="mt-3 w-full text-xs"><thead><tr>{["Date", "Anchored conf.", "Actual outcome", "Gap", "Record"].map(label =>
      <th scope="col" key={label} className="p-2 text-left">{label}</th>)}</tr></thead><tbody>
      {points.map((point, index) => <tr key={point.record_id} className="border-t">
        <td className="p-2"><time dateTime={point.submitted_at}>{point.submitted_at.slice(0, 10)} · {formatDistanceToNow(new Date(point.submitted_at), { addSuffix: true })}</time></td>
        {[point.anchored_confidence.toFixed(3), point.outcome_score.toFixed(3), signed(point.confidence_gap, 4)].map((value, column) =>
          <td key={column} className="p-2"><span className="inline-flex items-center tabular-nums">{value}</span></td>)}
        <td className="p-2"><a className="pv-lk" href={`/record/${point.record_id}`} data-testid={`link-record-${index}`}>{point.record_id.slice(0, 8)}…</a></td>
      </tr>)}
    </tbody></table>
  </section>;
}

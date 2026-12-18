import { SeriesChart } from "@/components/pv/series-chart";
import { MAX_RECORD_SCORE } from "@shared/track-record";
import { type TrackRecordSnapshot } from "@/components/pv/profile-model";
import { TRACK_RECORD_LEVEL_STYLES } from "@/components/pv/profile-badges";

const LEVEL_THRESHOLDS = [
  { score: 25, label: "Established", color: "var(--pv-accent-text)" },
  { score: 50, label: "Proven", color: "var(--pv-ok)" },
  { score: 75, label: "Exemplary", color: "var(--pv-ok)" },
];

function HistoryTableBody({ snapshots }: { snapshots: TrackRecordSnapshot[] }) {
  const reversed = [...snapshots].reverse().slice(0, 14);
  return (
    <tbody>
      {reversed.map((snap, i) => {
        const prev = reversed[i + 1];
        const scoreDiff = prev ? snap.score - prev.score : 0;
        return (
          <tr key={snap.date} className="border-b last:border-0">
            <td className="px-3 py-2 tabular-nums text-muted-foreground">
              {snap.date.slice(0, 10)}
            </td>
            <td className="px-3 py-2 text-right tabular-nums font-medium">
              {snap.score}
              {scoreDiff !== 0 && (
                <span className={`ml-1 text-[10px] ${scoreDiff > 0 ? "text-[hsl(var(--status-verified))]" : "text-[hsl(var(--status-failed))]"}`}>
                  {scoreDiff > 0 ? "+" : ""}{scoreDiff}
                </span>
              )}
            </td>
            <td className="px-3 py-2">
              <span className={`inline-flex items-center rounded-md border px-1.5 py-0 text-[10px] font-medium ${TRACK_RECORD_LEVEL_STYLES[snap.grade]?.badge ?? TRACK_RECORD_LEVEL_STYLES.New.badge}`}>
                {snap.grade}
              </span>
            </td>
            <td className="px-3 py-2 text-right tabular-nums text-muted-foreground">
              {snap.rank ? `#${snap.rank}` : "—"}
            </td>
          </tr>
        );
      })}
    </tbody>
  );
}

export function TrackRecordHistoryChart({ snapshots, tableExpanded }: { snapshots: TrackRecordSnapshot[]; tableExpanded: boolean }) {
  if (snapshots.length < 2) return <p className="py-8 text-center text-sm" data-testid="profile-history-placeholder">History starts with the first saved daily score.</p>;
  const first = snapshots[0];
  const last = snapshots[snapshots.length - 1];
  const change = last.score - first.score;
  const rankChange = first.rank && last.rank ? first.rank - last.rank : 0;
  const count = Math.min(snapshots.length, 180);
  const samples = Array.from({ length: count }, (_, n) => {
    const index = Math.round(n * (snapshots.length - 1) / (count - 1));
    const { date, score, grade, rank } = snapshots[index];
    const milestone = index > 0 && grade !== snapshots[index - 1].grade;
    return { date, value: score, milestone, color: milestone ? "var(--pv-warn)" : undefined,
      detail: `Score: ${score} · Level: ${grade}${rank ? ` · Rank: #${rank}` : ""}` };
  });
  return (
    <div className="space-y-4" data-testid="card-track-record-history-chart">
      <div className="flex flex-wrap items-center gap-3 text-sm">
        <strong>90-day trend</strong><span data-testid="profile-score-change">{change >= 0 ? "+" : ""}{change} pts</span>
        {last.rank && <span>Rank #{last.rank} {rankChange !== 0 && `(${rankChange > 0 ? "+" : ""}${rankChange})`}</span>}
        <span>{snapshots.length} data points</span>
      </div>
      <SeriesChart label="Track Record history" guides={LEVEL_THRESHOLDS.map(level => level.score)}
        samples={samples} domain={[0, MAX_RECORD_SCORE]} testId="svg-track-record-chart" detailId="profile-sample-detail" />
      <p className="text-xs">Level thresholds: {LEVEL_THRESHOLDS.map(level => `${level.score} = ${level.label}`).join(" · ")} · Level change</p>

      {snapshots.length >= 3 && tableExpanded && (
        <div className="mt-2 overflow-hidden rounded-md border" data-testid="table-track-record-history">
          <table className="w-full text-xs">
            <thead className="border-b bg-muted/40">
              <tr>
                <th className="px-3 py-2 text-left font-medium text-muted-foreground">Date</th>
                <th className="px-3 py-2 text-right font-medium text-muted-foreground">Score</th>
                <th className="px-3 py-2 text-left font-medium text-muted-foreground">Grade</th>
                <th className="px-3 py-2 text-right font-medium text-muted-foreground">Rank</th>
              </tr>
            </thead>
            <HistoryTableBody snapshots={snapshots} />
          </table>
        </div>
      )}
    </div>
  );
}

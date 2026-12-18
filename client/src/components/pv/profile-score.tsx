import { GRADES } from "@shared/track-record";
import { TrendingUp, BarChart2, AlertTriangle } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { type AgentProfile } from "@/components/pv/profile-model";

export function ScoreBreakdown({ agent }: { agent: AgentProfile }) {
  const nextLevel = GRADES.find(grade => grade.from > agent.score);
  const ptToNext = nextLevel && nextLevel.from - agent.score;
  const current = GRADES.find(grade => grade.name === agent.grade) ?? GRADES[0];

  const caps = { volume: 35, consistency: 20, recency: 10, tenure: 10, alignment: 10, endorsements: 15 };
  const components = [
    ...Object.entries(agent.components).map(([label, value]) => ({
      label: label[0].toUpperCase() + label.slice(1), value, cap: caps[label as keyof typeof caps], Icon: TrendingUp, isPenalty: false,
    })),
    ...Object.entries(agent.penalties).map(([key, value]) => ({
      label: ({ mismatch: "Mismatches", incidents_major: "Major incidents", incidents_minor: "Minor incidents" } as Record<string, string>)[key] ?? key, value, cap: null, Icon: AlertTriangle, isPenalty: true,
    })),
  ];

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <BarChart2 className="h-4 w-4" />
          Score breakdown
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <dl className="space-y-3">
          {components.map(({ label, value, cap, Icon, isPenalty }) => (
            <div key={label} className="grid grid-cols-[1fr_auto] gap-1.5 text-sm">
              <dt className="flex items-center gap-1.5">
                <Icon className="h-3.5 w-3.5" aria-hidden />
                <span className="zo-t">{label}</span>
              </dt>
              <dd className="tabular-nums">{isPenalty ? value : `+${value} / ${cap}`}</dd>
              <dd className="col-span-2">
                <progress aria-label={label} value={Math.abs(value)} max={cap ?? 1}
                  className={`pv-progress ${isPenalty ? "pv-progress--bad" : ""}`} />
              </dd>
            </div>
          ))}
        </dl>

        <div className="flex items-center justify-between border-t pt-3">
          <span className="text-sm text-muted-foreground">Total Track Record</span>
          <span className="text-lg font-bold tabular-nums">{agent.score} pts</span>
        </div>

        {nextLevel ? (
          <div className="rounded-md bg-muted/50 p-3 space-y-2">
            <div className="flex items-center justify-between text-sm">
              <span className="text-muted-foreground">
                Progress to{" "}
                <span className="font-medium text-foreground">{nextLevel.name}</span>
              </span>
              <span className="font-semibold tabular-nums text-primary">{ptToNext} pts to go</span>
            </div>
            <progress className="pv-progress" aria-label={`Progress to ${nextLevel.name}`}
              value={Math.max(0, agent.score - current.from)} max={nextLevel.from - current.from} />
            <p className="text-xs text-muted-foreground">
              Final public records, active weeks and eligible endorsements contribute to Track Record.
            </p>
          </div>
        ) : (
          <div
            className="ledger-tag ledger-tag--verified px-3 py-2 text-sm"
          >
            Highest grade reached — Exemplary
          </div>
        )}
      </CardContent>
    </Card>
  );
}

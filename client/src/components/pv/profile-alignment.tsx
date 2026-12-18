import { CheckCircle2, Clock, AlertTriangle, Target, ChevronDown, ChevronUp } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { StatusIndicator } from "@/components/status-indicator";
import { Button } from "@/components/ui/button";
import { formatDistanceToNow } from "date-fns";
import { useState } from "react";
import { type AlignmentCheckEntry, type AlignmentData } from "@/components/pv/profile-model";
import { StatusIcon } from "@/components/pv/profile-badges";

const ALIGNMENT_STATUS_STYLES = {
  linked:    { status: "verified", label: "Linked" },
  pending:   { status: "pending", label: "Pending" },
  mismatch: { status: "failed", label: "Mismatches" },
} as const;

function AlignmentStatusBadge({ status }: { status: AlignmentCheckEntry["status"] }) {
  const style = ALIGNMENT_STATUS_STYLES[status];
  return (
    <StatusIndicator status={style.status} className="inline-flex items-center gap-1 rounded-md border border-current/30 bg-current/10 px-2 py-0.5 text-xs font-medium">
      {status === "linked" && <CheckCircle2 className="h-3 w-3" />}
      {status === "pending" && <Clock className="h-3 w-3" />}
      {status === "mismatch" && <AlertTriangle className="h-3 w-3" />}
      {style.label}
    </StatusIndicator>
  );
}

export function AlignmentCard({ data }: { data: AlignmentData }) {
  const [expanded, setExpanded] = useState(false);
  const { aggregate, checks } = data;
  const visible = expanded ? checks : checks.slice(0, 5);

  return (
    <Card data-testid="card-alignment">
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <Target className="h-4 w-4" />
          Alignment
          <span className="ml-auto">
            {aggregate.alignment_rate !== null ? (
              <Badge
                className={
                  aggregate.alignment_rate >= 70
                    ? "ledger-tag ledger-tag--calibrated"
                    : aggregate.alignment_rate >= 40
                    ? "bg-yellow-500/15 text-yellow-700 dark:text-yellow-400"
                    : "bg-destructive/15 text-destructive"
                }
                data-testid="badge-alignment-rate"
              >
                {aggregate.alignment_rate}% stable
              </Badge>
            ) : (
              <Badge variant="secondary" data-testid="badge-alignment-rate">
                No mature anchors yet
              </Badge>
            )}
          </span>
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <div className="rounded-md bg-muted/30 p-3 text-center">
            <p className="text-2xl font-bold tabular-nums" data-testid="text-alignment-anchors">
              {aggregate.total_anchors}
            </p>
            <p className="mt-1 text-xs text-muted-foreground">Intent records</p>
          </div>
          <div className="rounded-md bg-muted/30 p-3 text-center">
            <p className="text-2xl font-bold tabular-nums text-[hsl(var(--status-verified))]" data-testid="text-alignment-linked">
              {aggregate.linked_count}
            </p>
            <p className="mt-1 text-xs text-muted-foreground">Linked outcomes</p>
          </div>
          <div className="rounded-md bg-muted/30 p-3 text-center">
            <p className={`text-2xl font-bold tabular-nums ${aggregate.mismatch_count > 0 ? "text-destructive" : ""}`} data-testid="text-alignment-mismatch">
              {aggregate.mismatch_count}
            </p>
            <p className="mt-1 text-xs text-muted-foreground">Mismatches</p>
          </div>
          <div className="rounded-md bg-muted/30 p-3 text-center">
            <p className="text-2xl font-bold tabular-nums" data-testid="text-alignment-avg-score">
              {aggregate.avg_alignment_score !== null ? aggregate.avg_alignment_score : "—"}
            </p>
            <p className="mt-1 text-xs text-muted-foreground">Avg score / 100</p>
          </div>
        </div>

        <div className="space-y-3" data-testid="list-alignment-timeline">
          {visible.map((check) => (
            <div key={check.id} className="rounded-md border bg-muted/30 p-3" data-testid={`row-alignment-${check.id}`}>
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0 flex-1 space-y-1.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="rounded bg-blue-500/10 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-blue-700 dark:text-blue-400">Intent</span>
                    <a
                      href={`/record/${check.intent_record_id}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="truncate text-sm font-medium hover:underline"
                      data-testid={`link-alignment-why-${check.id}`}
                    >
                      {check.intent_statement || check.intent_name || check.intent_record_id.slice(0, 12)}
                    </a>
                    <StatusIcon status={check.intent_status} />
                  </div>
                  {check.intent_decision && (
                    <p className="truncate pl-1 text-xs text-muted-foreground">
                      Decision: {check.intent_decision}
                    </p>
                  )}
                  <div className="flex flex-wrap items-center gap-2 pl-1">
                    <span className="text-muted-foreground">→</span>
                    <span className="ledger-tag ledger-tag--calibrated px-1.5 py-0.5 font-mono text-[10px]">Outcome</span>
                    {check.linked_anchor_id ? (
                      <>
                        <a
                          href={`/record/${check.linked_anchor_id}`}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="truncate text-sm hover:underline"
                          data-testid={`link-alignment-what-${check.id}`}
                        >
                          {check.outcome_name || check.linked_anchor_id.slice(0, 12)}
                        </a>
                        <StatusIcon status={check.outcome_status} />
                        {check.linked_within_1h === false && (
                          <span className="text-[10px] text-muted-foreground">(linked after 1h window)</span>
                        )}
                      </>
                    ) : (
                      <span className="text-sm text-muted-foreground">
                        {check.status === "pending" ? "awaiting result…" : "no result anchored"}
                      </span>
                    )}
                  </div>
                </div>
                <div className="flex shrink-0 flex-col items-end gap-1.5">
                  <AlignmentStatusBadge status={check.status} />
                  {check.alignment_score !== null && (
                    <span className="text-xs font-semibold tabular-nums" data-testid={`text-alignment-score-${check.id}`}>
                      {check.alignment_score}/100
                    </span>
                  )}
                  <span className="text-[10px] text-muted-foreground">
                    {formatDistanceToNow(new Date(check.created_at), { addSuffix: true })}
                  </span>
                </div>
              </div>
            </div>
          ))}
        </div>

        {checks.length > 5 && (
          <Button size="sm" variant="ghost" aria-expanded={expanded} className="w-full" onClick={() => setExpanded(!expanded)}
            data-testid="button-alignment-expand"
          >
            {expanded ? (
              <>
                <ChevronUp className="mr-1 h-3.5 w-3.5" /> Show less
              </>
            ) : (
              <>
                <ChevronDown className="mr-1 h-3.5 w-3.5" /> Show all {checks.length}
              </>
            )}
          </Button>
        )}

        <p className="text-xs text-muted-foreground">
          Alignment measures how often a mature intent has a linked outcome within one hour. A mismatch flags an intent still missing its outcome after the configured window.
        </p>
      </CardContent>
    </Card>
  );
}

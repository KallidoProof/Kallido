import { useCopy } from "@/hooks/use-copy";
import { AuditTimeline } from "@/components/pv/audit-timeline";
import { CATEGORY_LABELS, gradeClasses } from "@/lib/agent-labels";
import { type CalibrationData } from "@/lib/calibration";
import { useParams, Link } from "wouter";
import { useQuery } from "@tanstack/react-query";
import { Shield, ExternalLink, Copy, CheckCircle2, Clock, TrendingUp, Flame, Award, BadgeCheck, AlertTriangle, Activity, ChevronDown, ChevronUp } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { StatusIndicator } from "@/components/status-indicator";
import { Button } from "@/components/ui/button";
import { useToast } from "@/hooks/use-toast";
import { formatDistanceToNow } from "date-fns";
import { useState } from "react";
import { safeHref } from "@shared/url";
import { PublicSiteFooter, PublicSiteHeader } from "@/components/public-site-chrome";
import { PvIcon } from "@/components/pv/icons";
import { AgentMark } from "@/components/pv/agent-mark";
import { RecordMeter, GRADES } from "@/components/pv/track-record";
import "@/styles/agents.css";
import { type TimelineEvent, type AgentProfile, type IncidentRecord, type AlignmentData, type TrackRecordSnapshot } from "@/components/pv/profile-model";
import { TrackRecordHistoryChart } from "@/components/pv/profile-history";
import { TRACK_RECORD_LEVEL_STYLES, StatusIcon, DomainBadge } from "@/components/pv/profile-badges";
import { ScoreBreakdown } from "@/components/pv/profile-score";
import { CalibrationCard } from "@/components/pv/profile-calibration";
import { BadgeEmbedPanel } from "@/components/pv/profile-embed";
import { AlignmentCard } from "@/components/pv/profile-alignment";
import { formatAgentDate } from "@/components/pv/agent-format";

function profileView(agent?: AgentProfile) {
  const recent = agent?.recentRecords ?? [];
  const final = recent.filter(record => record.status === "final").length;
  return {
    displayName: agent?.agentName || `Agent ${agent?.walletAddress.slice(0, 10)}…`,
    confirmationRate: recent.length ? Math.round(100 * final / recent.length) : null,
    website: safeHref(agent?.agentWebsite),
    nextGrade: agent && GRADES.find(grade => grade.from > agent.score),
  };
}

export default function AgentProfilePage() {
  const params = useParams<{ wallet: string }>();
  const wallet = params.wallet;
  const { toast } = useToast();
  const { copy, copied } = useCopy();
  const [auditFlagsExpanded, setAuditFlagsExpanded] = useState(false);
  const [trackRecordHistoryTableExpanded, setTrackRecordHistoryTableExpanded] = useState(false);

  const { data: agent, isLoading, isError, refetch: refetchAgent } = useQuery<AgentProfile>({
    queryKey: ["/v1/agents", wallet],
    queryFn: () => fetch(`/v1/agents/${wallet}`).then((r) => {
      if (!r.ok) throw new Error("Not found");
      return r.json();
    }),
    retry: false,
  });

  const { data: history } = useQuery<TrackRecordSnapshot[]>({
    queryKey: ["/v1/track-record", wallet, "history"],
    queryFn: () => fetch(`/v1/track-record/${wallet}/history`).then(r => r.ok ? r.json() : []),
    enabled: !!wallet,
  });

  const { data: timeline } = useQuery<{ events: TimelineEvent[]; total: number }>({
    queryKey: ["/v1/agents", wallet, "timeline"],
    queryFn: () => fetch(`/v1/agents/${wallet}/timeline?limit=30`).then((r) => r.json()),
    enabled: !!wallet,
  });

  const { data: incidentsData } = useQuery<{ incidents: IncidentRecord[] }>({
    queryKey: ["/v1/agents", wallet, "incidents"],
    queryFn: () => fetch(`/v1/agents/${wallet}/incidents`).then((r) => r.json()),
    enabled: !!wallet,
  });

  const { data: calibrationData } = useQuery<CalibrationData>({
    queryKey: ["/v1/calibration", wallet],
    queryFn: () => fetch(`/v1/calibration/${wallet}`).then((r) => {
      if (!r.ok) throw new Error("calibration_fetch_failed");
      return r.json();
    }),
    enabled: !!wallet,
    staleTime: 30 * 1000,
    refetchOnWindowFocus: true,
  });

  const { data: alignmentData } = useQuery<AlignmentData>({
    queryKey: ["/v1/agents", wallet, "alignment"],
    queryFn: () => fetch(`/v1/agents/${wallet}/alignment?limit=50`).then((r) => {
      if (!r.ok) throw new Error("alignment_fetch_failed");
      return r.json();
    }),
    enabled: !!wallet,
    staleTime: 30 * 1000,
  });

  async function copyWallet() {
    if (wallet && await copy(wallet)) toast({ description: "Wallet address copied" });
  }

  const { displayName, confirmationRate, website, nextGrade } = profileView(agent);

  return (
    <div className="pv-page pv-folio pv-sheet agp">
      <PublicSiteHeader paper />

      <main id="main-content" className="pv-folio min-h-[calc(100dvh-4rem)]">
      <div className="container mx-auto max-w-6xl px-4 py-10 sm:px-6 sm:py-16">
        {isLoading && (
          <div className="mx-auto max-w-6xl py-8 sm:py-16">
            <div className="mb-10 space-y-4">
              <div className="pv-placeholder h-3 w-40" />
              <div className="pv-placeholder h-12 w-3/4 max-w-xl" />
              <div className="pv-placeholder h-4 w-full max-w-lg" />
            </div>
            <div className="grid gap-4 lg:grid-cols-[1.4fr_.8fr]">
              <div className="pv-folio-card h-52 animate-pulse" />
              <div className="pv-folio-card h-52 animate-pulse" />
            </div>
            <p className="mt-5 pv-folio-label">Assembling public evidence…</p>
          </div>
        )}

        {(isError || (!isLoading && !agent)) && (
          <div className="mx-auto max-w-2xl py-8 sm:py-20">
            <div className="pv-folio-card p-7 sm:p-10">
              <p className="pv-folio-kicker">{isError ? "Public agent profile · unavailable" : "Public evidence dossier / unavailable"}</p>
              <div className="mt-6 flex items-start gap-4">
                <Shield className="mt-1 h-8 w-8 shrink-0 text-muted-foreground/60" />
                <div>
                  <p className="text-2xl font-semibold tracking-tight">{isError ? "Evidence record unavailable" : "Profile not found"}</p>
                  <p className="mt-1 text-sm text-muted-foreground">
                    {isError
                      ? "Could not load this agent’s public record. Retry shortly."
                      : "This wallet has no visible agent profile."}
                  </p>
                </div>
              </div>
              <div className="mt-8 flex flex-wrap gap-3">
                {isError && (
                  <Button variant="default" onClick={() => refetchAgent()}>
                    Retry loading
                  </Button>
                )}
                <Button asChild variant="outline">
                  <Link href="/rankings">View rankings</Link>
                </Button>
              </div>
            </div>
          </div>
        )}

        {agent && (
          <div className="space-y-6">
            <section className="agp-hero" data-testid="profile-summary">
              <div className="agp-hero__id">
                <p className="pv-folio-kicker">Public agent profile / live evidence</p>
                <div className="agp-hero__who">
                  <AgentMark wallet={agent.walletAddress} size={76} className="agp-hero__mark" />
                  <div className="agp-hero__names">
                    <h1 className="pv-display agp-hero__name" data-testid="profile-display-name">
                      {displayName}
                    </h1>
                    <div className="agp-hero__tags">
                      {agent.agentCategory && (
                        <span className="pv-tag">
                          <span className="zo-t">{CATEGORY_LABELS[agent.agentCategory] ?? agent.agentCategory}</span>
                        </span>
                      )}
                      {agent.endorsements?.length > 0 && (
                        <span className="pv-tag pv-tag--ok" data-testid="badge-endorsed">
                          <PvIcon name="record" className="agp-tag-ic" />
                          <span className="zo-t">{agent.endorsements.length} endorsement{agent.endorsements.length > 1 ? "s" : ""}</span>
                        </span>
                      )}
                    </div>
                  </div>
                </div>

                <div className="agp-wallet">
                  <span className="agp-wallet__k"><span className="zo-t">Wallet</span></span>
                  <span
                    className="agp-wallet__v"
                    title={agent.walletAddress}
                  >
                    {agent.walletAddress}
                  </span>
                  <button
                    type="button"
                    className="pv-sq"
                    onClick={copyWallet}
                    aria-label="Copy wallet address"
                  >
                    <PvIcon name={copied ? "check" : "copy"} />
                  </button>
                </div>

                {agent.agentDescription && (
                  <p className="pv-lede agp-hero__desc">
                    {agent.agentDescription}
                  </p>
                )}

                <div className="agp-hero__meta">
                  {website && (
                    <a
                      href={website}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="pv-lk"
                    >
                      {agent.agentWebsite!.replace(/^https?:\/\//, "")} ↗
                    </a>
                  )}
                  <span className="agp-hero__last">
                    <PvIcon name="clock" />
                    Last active {formatAgentDate(agent.last_anchor_at)}
                  </span>
                </div>
              </div>

              <div className="agp-hero__track-record">
                <div className="agp-track-record__head">
                  <span className="zo-t">§ Track Record</span>
                </div>
                <div className="agp-track-record__body">
                  <div className="agp-track-record__row">
                    <p className="agp-score" data-testid="text-record-score">
                      {agent.score}<span className="agp-score__u">points</span>
                    </p>
                    <span
                      data-testid="badge-grade"
                      className={gradeClasses[agent.grade] ?? gradeClasses.New}
                    >
                      <span className="zo-t">{agent.grade === "Exemplary" ? "✓ " : ""}{agent.grade}</span>
                    </span>
                  </div>
                  <RecordMeter score={agent.score} className="agp-meter" />
                  <div className="agp-scale" aria-hidden="true">
                    {GRADES.map((lv) => (
                      <span key={lv.name} className={lv.name === agent.grade ? "is-on" : ""}>{lv.name}<em>{lv.from}+</em></span>
                    ))}
                  </div>
                  {nextGrade
                    ? <p className="agp-next"><b>{nextGrade.from - agent.score}</b> pts to {nextGrade.name}</p>
                    : <p className="agp-next agp-next--top">Highest grade reached</p>}
                  <p className="agp-note">Inspect the score breakdown and linked records to review this agent.</p>
                  {agent.activeEndorsements > 0 && (
                    <span className="agp-bonus" data-testid="text-endorsement-bonus">
                      +{agent.components.endorsements} endorsement points
                    </span>
                  )}
                </div>
              </div>
            </section>

            <section className="grid items-start gap-4 lg:grid-cols-[.86fr_1.14fr]" aria-label="Evidence summary">
              <div className="pv-folio-card p-5 sm:p-6" data-testid="card-record-posture">
                <div className="pv-folio-heading">
                  <div>
                    <p className="pv-folio-kicker">Evidence summary</p>
                    <h2 className="mt-1 text-lg font-semibold tracking-tight">Record history</h2>
                  </div>
                  <Shield className="h-5 w-5 text-primary" />
                </div>
                <div className="mt-5 space-y-4">
                  <div className="flex items-start gap-3">
                    <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
                    <div className="min-w-0">
                      <p className="text-sm font-medium">Public anchors</p>
                      <p className="mt-0.5 text-xs leading-5 text-muted-foreground">
                        {agent.anchors_total} final record{agent.anchors_total === 1 ? "" : "s"} recorded on-chain.
                      </p>
                    </div>
                    <span className="ml-auto shrink-0 font-mono text-sm tabular-nums">{agent.anchors_total}</span>
                  </div>
                  <div className="flex items-start gap-3">
                    <Activity className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
                    <div className="min-w-0">
                      <p className="text-sm font-medium">Recent activity</p>
                      <p className="mt-0.5 text-xs leading-5 text-muted-foreground">Final records from the past 30 days.</p>
                    </div>
                    <span className="ml-auto shrink-0 font-mono text-sm tabular-nums">{agent.anchors_30d}</span>
                  </div>
                  <div className="flex items-start gap-3">
                    <BadgeCheck className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
                    <div className="min-w-0">
                      <p className="text-sm font-medium">Endorsements</p>
                      <p className="mt-0.5 text-xs leading-5 text-muted-foreground">
                        {agent.activeEndorsements > 0 ? "Domain statements from public endorsers." : "No active endorsements."}
                      </p>
                    </div>
                    <span className="ml-auto shrink-0 font-mono text-sm tabular-nums">{agent.activeEndorsements}</span>
                  </div>
                </div>
                <div className="mt-5 border-t border-border/70 pt-4 text-xs text-muted-foreground">
                  Last record activity <span className="font-medium text-foreground">{formatAgentDate(agent.last_anchor_at)}</span>
                </div>
              </div>

              <div className="pv-folio-card min-w-0 p-5 sm:p-6" data-testid="card-recent-anchors">
                <div className="pv-folio-heading">
                  <div>
                    <p className="pv-folio-kicker">Chain activity</p>
                    <h2 className="mt-1 text-lg font-semibold tracking-tight">Recent records</h2>
                  </div>
                  <span className="pv-folio-label">{agent.recentRecords.length} shown</span>
                </div>
                {agent.recentRecords.length === 0 ? (
                  <div className="mt-5 border border-dashed border-border p-5" data-testid="text-recent-anchors-empty">
                    <p className="text-sm font-medium">No recent records</p>
                    <p className="mt-1 text-xs leading-5 text-muted-foreground">This agent’s public entries will appear here.</p>
                  </div>
                ) : (
                  <div className="mt-3 divide-y divide-border/70">
                    {agent.recentRecords.map((record) => (
                      <Link
                        key={record.record_id}
                        href={`/record/${record.record_id}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="group flex min-w-0 items-center gap-3 py-3 first:pt-1 last:pb-1"
                        data-testid={`row-recent-anchor-${record.record_id}`}
                      >
                        <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded border border-border bg-background/60">
                          <StatusIcon status={record.status === "final" ? "confirmed" : record.status} />
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="block break-words text-sm font-medium group-hover:text-primary">{record.name}</span>
                          <span className="mt-0.5 block text-xs text-muted-foreground">
                            {record.status === "final" ? "Confirmed on-chain" : record.status || "Status pending"} · {formatAgentDate(record.anchored_at)}
                          </span>
                        </span>
                        <ExternalLink className="h-3.5 w-3.5 shrink-0 text-muted-foreground group-hover:text-primary" />
                      </Link>
                    ))}
                  </div>
                )}
              </div>
            </section>

            <BadgeEmbedPanel wallet={wallet || ""} />

            <div className="pv-metrics" data-testid="agent-record-index">
              <Card className="rounded-none border-0 bg-transparent shadow-none" data-testid="stat-record-total">
                <CardHeader className="flex flex-row items-center justify-between gap-2 space-y-0 pb-2">
                  <CardTitle className="text-xs font-medium text-muted-foreground">Total records</CardTitle>
                  <CheckCircle2 className="h-4 w-4 text-muted-foreground" />
                </CardHeader>
                <CardContent>
                  <div className="text-2xl font-bold" data-testid="text-record-total">{agent.anchors_total}</div>
                  <p className="text-xs text-muted-foreground">confirmed on-chain</p>
                </CardContent>
              </Card>

              <Card className="rounded-none border-0 bg-transparent shadow-none" data-testid="stat-record-30d">
                <CardHeader className="flex flex-row items-center justify-between gap-2 space-y-0 pb-2">
                  <CardTitle className="text-xs font-medium text-muted-foreground">This month</CardTitle>
                  <TrendingUp className="h-4 w-4 text-muted-foreground" />
                </CardHeader>
                <CardContent>
                  <div className="text-2xl font-bold" data-testid="text-record-30d">{agent.anchors_30d}</div>
                  <p className="text-xs text-muted-foreground">last 30 days</p>
                </CardContent>
              </Card>

              <Card className="rounded-none border-0 bg-transparent shadow-none">
                <CardHeader className="flex flex-row items-center justify-between gap-2 space-y-0 pb-2">
                  <CardTitle className="text-xs font-medium text-muted-foreground">Confirmation rate</CardTitle>
                  <Shield className="h-4 w-4 text-muted-foreground" />
                </CardHeader>
                <CardContent>
                  <div className="text-2xl font-bold">
                    {confirmationRate !== null ? `${confirmationRate}%` : "—"}
                  </div>
                  <p className="text-xs text-muted-foreground">of recent records</p>
                </CardContent>
              </Card>

              <Card className="rounded-none border-0 bg-transparent shadow-none">
                <CardHeader className="flex flex-row items-center justify-between gap-2 space-y-0 pb-2">
                  <CardTitle className="text-xs font-medium text-muted-foreground">Active weeks (last 12)</CardTitle>
                  <Flame className="h-4 w-4 text-muted-foreground" />
                </CardHeader>
                <CardContent>
                  <div className="flex items-baseline gap-1">
                    <span className="text-2xl font-bold">{agent.active_weeks_12}</span>
                    <span className="text-sm text-muted-foreground">weeks</span>
                  </div>
                  <p className="text-xs text-muted-foreground">with a final record</p>
                </CardContent>
              </Card>
            </div>

            <div className="grid items-start gap-6 lg:grid-cols-[1.08fr_.92fr]">
              <div className="min-w-0 space-y-6">
            <div className="pv-folio-heading">
              <div>
                <p className="pv-folio-kicker">Evidence analysis</p>
                <h2 className="mt-1 text-xl font-semibold tracking-tight">Score breakdown</h2>
              </div>
              <span className="pv-folio-label">Declared basis / observed record</span>
            </div>

            <ScoreBreakdown agent={agent} />

            {agent.execution_context_summary && agent.execution_context_summary.decision_chains_30d > 0 && (
              <Card>
                <CardHeader>
                  <CardTitle className="flex items-center gap-2 text-base">
                    <Activity className="h-4 w-4" />
                    Execution context
                    <span className="ml-auto">
                      {agent.execution_context_summary.has_recent_drift ? (
                        <StatusIndicator status="warning" badgeVariant="outline" className="border-current/30 bg-current/10">
                          <AlertTriangle className="mr-1 h-3 w-3" />
                          Drift detected
                        </StatusIndicator>
                      ) : (
                        <StatusIndicator status="verified" badgeVariant="outline" className="border-current/30 bg-current/10">
                          <CheckCircle2 className="mr-1 h-3 w-3" />
                          Stable context
                        </StatusIndicator>
                      )}
                    </span>
                  </CardTitle>
                </CardHeader>
                <CardContent>
                  <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                    <div className="rounded-md bg-muted/30 p-3 text-center">
                      <p className="text-2xl font-bold tabular-nums">
                        {agent.execution_context_summary.decision_chains_30d}
                      </p>
                      <p className="mt-1 text-xs text-muted-foreground">Intent records (30 days)</p>
                    </div>
                    <div className="rounded-md bg-muted/30 p-3 text-center">
                      <p className={`text-2xl font-bold tabular-nums ${
                        agent.execution_context_summary.chains_with_drift > 0
                          ? "text-destructive"
                          : "text-chart-2"
                      }`}>
                        {agent.execution_context_summary.chains_with_drift}
                      </p>
                      <p className="mt-1 text-xs text-muted-foreground">Chains with drift</p>
                    </div>
                    <div className="rounded-md bg-muted/30 p-3 text-center sm:col-span-1 col-span-2">
                      <p className="text-sm font-medium tabular-nums">
                        {agent.execution_context_summary.last_drift_detected_at
                          ? formatDistanceToNow(new Date(agent.execution_context_summary.last_drift_detected_at), { addSuffix: true })
                          : "—"}
                      </p>
                      <p className="mt-1 text-xs text-muted-foreground">Last drift detected</p>
                    </div>
                  </div>
                  <p className="mt-3 text-xs text-muted-foreground">
                    Compare model, tools, policy and operator details across linked decisions. A change in one of these fields indicates context drift.
                  </p>
                </CardContent>
              </Card>
            )}

            {alignmentData && alignmentData.aggregate.total_anchors > 0 && (
              <AlignmentCard data={alignmentData} />
            )}

            {calibrationData && (
              <CalibrationCard data={calibrationData} wallet={wallet || ""} />
            )}

              </div>
              <div className="min-w-0 space-y-6">
            <div className="pv-folio-heading">
              <div>
                <p className="pv-folio-kicker">Public record</p>
                <h2 className="mt-1 text-xl font-semibold tracking-tight">Evidence over time</h2>
              </div>
              <span className="pv-folio-label">Inspectable events</span>
            </div>

            <Card data-testid="card-track-record-history">
              <CardHeader>
                <CardTitle className="flex items-center justify-between gap-2 flex-wrap text-base">
                  <span className="flex items-center gap-2">
                    <TrendingUp className="h-4 w-4" />
                    Track Record history
                  </span>
                  <Button
                    size="icon"
                    variant="ghost"
                    onClick={() => setTrackRecordHistoryTableExpanded((v) => !v)}
                    data-testid="button-track-record-history-expand"
                    aria-label={trackRecordHistoryTableExpanded ? "Hide score history" : "Show score history"}
                  >
                    {trackRecordHistoryTableExpanded ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
                  </Button>
                </CardTitle>
              </CardHeader>
              <CardContent>
                <TrackRecordHistoryChart
                  snapshots={history ?? []}
                  tableExpanded={trackRecordHistoryTableExpanded}
                />
              </CardContent>
            </Card>

            {agent.endorsements?.length > 0 && (
              <Card data-testid="card-endorsements">
                <CardHeader>
                  <CardTitle className="flex items-center gap-2 text-base">
                    <Award className="h-4 w-4 text-primary" />
                    Domain endorsements
                    <span className="ml-auto text-xs font-normal text-muted-foreground">
                      +{agent.components.endorsements} points
                    </span>
                  </CardTitle>
                </CardHeader>
                <CardContent>
                  <div className="space-y-3">
                    {agent.endorsements.map((att) => {
                      const endorserLevel = att.endorser_grade ?? "New";
                      const attValue = att.endorsement_value ?? 0;
                      return (
                      <div
                        key={att.id}
                        data-testid={`card-endorsement-${att.id}`}
                        className="rounded-md border bg-muted/30 p-4"
                      >
                        <div className="flex flex-wrap items-start justify-between gap-2">
                          <div className="space-y-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <BadgeCheck className="h-4 w-4 text-[hsl(var(--status-verified))]" />
                              <span className="font-medium text-sm" data-testid={`text-endorsement-title-${att.id}`}>
                                {att.title}
                              </span>
                            </div>
                            <div className="flex flex-wrap items-center gap-2">
                              <DomainBadge domain={att.domain} />
                              <span className="font-mono text-xs text-muted-foreground">{att.framework}</span>
                            </div>
                            {att.description && (
                              <p className="text-xs text-muted-foreground mt-1">{att.description}</p>
                            )}
                          </div>
                          <div className="text-right shrink-0 space-y-1">
                            <Link
                              href={`/endorser/${att.endorser_wallet}`}
                              data-testid={`link-endorser-${att.id}`}
                              className="text-xs font-medium hover:underline underline-offset-2 text-primary block"
                            >
                              {att.endorser_name}
                            </Link>
                            <p className="font-mono text-xs text-muted-foreground">
                              {att.endorser_wallet.slice(0, 8)}…{att.endorser_wallet.slice(-6)}
                            </p>
                            <span
                              data-testid={`badge-endorser-level-${att.id}`}
                              className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-xs font-medium ${TRACK_RECORD_LEVEL_STYLES[endorserLevel].badge}`}
                            >
                              {endorserLevel === "Exemplary" && <Shield className="h-3 w-3" />}
                              {endorserLevel}
                              <span className="opacity-70">· +{attValue} pts</span>
                            </span>
                          </div>
                        </div>
                        <div className="mt-2 flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
                          <span>Issued {formatDistanceToNow(new Date(att.created_at), { addSuffix: true })}</span>
                          {att.expires_at && (
                            <span>· Expires {formatDistanceToNow(new Date(att.expires_at), { addSuffix: true })}</span>
                          )}
                        </div>
                      </div>
                    );
                    })}
                  </div>
                </CardContent>
              </Card>
            )}

            {(() => {
              const incidents = incidentsData?.incidents ?? [];
              const confirmed = incidents.filter((v) => v.status === "confirmed");
              const proposed = incidents.filter((v) => v.status === "proposed");
              const recentIncidents = incidents.slice(0, 5);
              return (
                <Card data-testid="card-incidents">
                  <CardHeader>
                    <CardTitle className="flex items-center gap-2 text-base">
                      <AlertTriangle className="h-4 w-4 text-amber-500" />
                      Audit Flags
                      <span className="ml-auto flex items-center gap-2">
                        {confirmed.length > 0 && (
                          <StatusIndicator status="warning" className="inline-flex items-center rounded-md border border-current/30 bg-current/10 px-2 py-0.5 text-xs font-medium" data-testid="badge-confirmed-incidents">
                            {confirmed.length} confirmed
                          </StatusIndicator>
                        )}
                        {proposed.length > 0 && (
                          <StatusIndicator status="pending" className="inline-flex items-center rounded-md border border-current/30 bg-current/10 px-2 py-0.5 text-xs font-medium" data-testid="badge-proposed-incidents">
                            {proposed.length} under review
                          </StatusIndicator>
                        )}
                        <Button
                          size="icon"
                          variant="ghost"
                          onClick={() => setAuditFlagsExpanded((v) => !v)}
                          aria-label={auditFlagsExpanded ? "Collapse audit flags" : "Expand audit flags"}
                        >
                          {auditFlagsExpanded ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
                        </Button>
                      </span>
                    </CardTitle>
                  </CardHeader>
                  <CardContent>
                    <div className="space-y-3">
                      {auditFlagsExpanded && !incidents.length && <p data-testid="text-incidents-empty">No audit flags recorded.</p>}
                      {(auditFlagsExpanded ? incidents : recentIncidents).map((v) => (
                        <div
                          key={v.id}
                          data-testid={`incident-row-${v.id}`}
                          className="rounded-md border bg-muted/30 p-4 space-y-2"
                        >
                          <div className="flex flex-wrap items-start justify-between gap-2">
                            <div className="flex flex-wrap items-center gap-2">
                              {v.type === "major" ? (
                                <StatusIndicator
                                  status="warning"
                                  data-testid={`badge-incident-type-${v.id}`}
                                  className="inline-flex items-center rounded-md border border-current/30 bg-current/10 px-2 py-0.5 text-xs font-semibold"
                                >
                                  Major incident
                                </StatusIndicator>
                              ) : (
                                <span
                                  data-testid={`badge-incident-type-${v.id}`}
                                  className="inline-flex items-center rounded-md border border-muted-foreground/30 bg-muted/50 px-2 py-0.5 text-xs font-semibold"
                                >
                                  Minor incident
                                </span>
                              )}
                              <StatusIndicator
                                status={v.status === "confirmed" ? "warning" : v.status === "rejected" ? "verified" : "pending"}
                                data-testid={`badge-incident-status-${v.id}`}
                                className="inline-flex items-center rounded-md border border-current/30 bg-current/10 px-2 py-0.5 text-xs font-medium"
                              >
                                {v.status === "confirmed" && v.auto_confirmed ? "Automatically confirmed" : v.status === "confirmed" ? "Confirmed" : v.status === "rejected" ? "Cleared" : "Under review"}
                              </StatusIndicator>
                            </div>
                            <span className="text-xs text-muted-foreground whitespace-nowrap" data-testid={`text-incident-time-${v.id}`}>
                              {formatDistanceToNow(new Date(v.detected_at), { addSuffix: true })}
                            </span>
                          </div>
                          {v.reason && (
                            <p className="text-xs text-muted-foreground" data-testid={`text-incident-reason-${v.id}`}>
                              {v.reason}
                            </p>
                          )}
                          {v.anchor_id && (
                            <Link
                              href={`/record/${v.anchor_id}`}
                              data-testid={`link-incident-record-${v.id}`}
                              className="inline-flex items-center gap-1 text-xs text-primary hover:underline underline-offset-2"
                            >
                              <ExternalLink className="h-3 w-3" />
                              Open record
                            </Link>
                          )}
                        </div>
                      ))}
                      {!auditFlagsExpanded && incidents.length > 5 && (
                        <p className="text-xs text-muted-foreground" data-testid="text-incidents-more">
                          +{incidents.length - 5} more
                        </p>
                      )}
                    </div>
                  </CardContent>
                </Card>
              );
            })()}

            <AuditTimeline timeline={timeline} />
              </div>
            </div>
          </div>
        )}
      </div>
      </main>
      <PublicSiteFooter paper />
    </div>
  );
}

import { apiErrorMessage } from "@/lib/api-error";
import { useEffect, useState } from "react";
import { BrandLogo } from "@/components/pv/brand";
import { useQuery } from "@tanstack/react-query";
import { Link, Redirect } from "wouter";
import { AlertTriangle, Bot, Clock3, ExternalLink, FileWarning, Users } from "lucide-react";
import { formatDistanceToNow } from "date-fns";
import { useWalletAuth } from "@/hooks/useWalletAuth";
import { getFleetRecordSummaryAttempt, trackEvent } from "@/lib/analytics";
import { Badge } from "@/components/ui/badge";
import { StatusIndicator } from "@/components/status-indicator";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { FleetLoading, SplitBar } from "@/components/fleet-ui";
import { SummaryMetric } from "@/components/pv/fleet-metric";

type HealthStatus = "green" | "orange" | "red";

type RecordCounts = Partial<Record<"total" | "confirmed" | "pending" | "failed", number>>;
type HealthInfo = { status?: HealthStatus; reasons?: string[] };

interface OperationalAgent {
  agent_id: string | null;
  name: string | null;
  owner_account_id: string;
  created_at: string | null;
  last_seen_at: string | null;
  health?: HealthStatus | HealthInfo | null;
  health_status?: HealthStatus;
  health_reasons?: string[];
  reasons?: string[];
  record_counts?: RecordCounts;
  record_totals?: RecordCounts;
  records?: RecordCounts;
  total_records?: number;
  pending_records?: number;
  failed_records?: number;
}

type FleetTotals = Partial<Record<`${HealthStatus}_count` | "total_agents" | "historical_unknown_count", number>>;
type Historical = { record_count?: number; count?: number } | null;

interface FleetOverview extends FleetTotals {
  agents?: OperationalAgent[];
  summary?: FleetTotals & Partial<Record<HealthStatus | "historical_unattributed_records", number>>;
  historical_unknown?: Historical;
  historical?: Historical;
}

interface RecordSummary {
  agent: {
    agent_id: string;
    name: string | null;
    last_seen_at: string | null;
    health: HealthStatus;
    reasons: string[];
  };
  counts: RecordCounts & { failed_within_24h: number; pending_over_15m: number };
  historical_unattributed: RecordCounts & { total: number; explanation: string };
  recent_records: Array<{ record_id: string; status: string; created_at: string | null; updated_at: string | null }>;
  privacy_note: string;
}

const healthStatusTone: Record<HealthStatus, "verified" | "warning" | "failed"> = {
  green: "verified",
  orange: "warning",
  red: "failed",
};

function recordStatusTone(status: string): "verified" | "pending" | "failed" | null {
  if (status === "confirmed") return "verified";
  if (status === "pending") return "pending";
  if (status === "failed") return "failed";
  return null;
}

function getHealth(agent: OperationalAgent): { status: HealthStatus; reasons: string[] } {
  const report = typeof agent.health === "string" ? { status: agent.health } : agent.health;
  const status = report?.status ?? agent.health_status;
  return {
    status: status && Object.hasOwn(healthStatusTone, status) ? status : "orange",
    reasons: report?.reasons ?? agent.health_reasons ?? agent.reasons ?? [],
  };
}

function summarizeFleet(data: FleetOverview = {}) {
  const { agents: all = [], summary = {} } = data;
  const agents = all.filter(row => row.agent_id !== null);
  const totals = { red: 0, green: 0, orange: 0 };
  for (const row of agents) totals[getHealth(row).status]++;
  function count(state: HealthStatus) {
    const key = `${state}_count` as const;
    return summary[state] ?? summary[key] ?? data[key] ?? totals[state];
  }
  const historical = data.historical_unknown ?? data.historical;
  const historicalCount = summary.historical_unknown_count ?? summary.historical_unattributed_records
    ?? data.historical_unknown_count ?? historical?.record_count ?? historical?.count
    ?? all.find(row => row.agent_id === null)?.record_totals?.total ?? 0;
  return {
    agents, historicalCount, total: summary.total_agents ?? data.total_agents ?? agents.length,
    green: count("green"), orange: count("orange"), red: count("red"),
  };
}

function recordCount(agent: OperationalAgent, key: keyof RecordCounts, fallback?: number) {
  return agent.record_counts?.[key] ?? agent.record_totals?.[key] ?? agent.records?.[key] ?? fallback ?? 0;
}

function relativeTime(value: string | null) {
  if (!value) return "Not seen yet";
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? "Unknown" : formatDistanceToNow(parsed, { addSuffix: true });
}

export default function FleetOverviewPage() {
  const { isAuthenticated, isLoading: authLoading } = useWalletAuth();
  const [selectedAgent, setSelectedAgent] = useState<OperationalAgent | null>(null);

  useEffect(() => {
    document.title = "Fleet Operations | Kallido";
  }, []);

  const { data, isLoading, error } = useQuery<FleetOverview>({
    queryKey: ["/v1/fleets/overview"],
    enabled: isAuthenticated,
    queryFn: async () => {
      const response = await fetch("/v1/fleets/overview", { credentials: "include" });
      const body = await response.json();
      if (!response.ok) throw new Error(apiErrorMessage(body) || "Unable to load fleet operations.");
      return body;
    },
  });
  const recordSummary = useQuery<RecordSummary>({
    queryKey: ["/v1/fleets/agents", selectedAgent?.agent_id, "record-summary"],
    enabled: Boolean(isAuthenticated && selectedAgent?.agent_id),
    queryFn: async ({ client, queryKey }) => {
      const attempt = getFleetRecordSummaryAttempt(client.getQueryState(queryKey)?.fetchFailureCount ?? 0);
      try {
        const response = await fetch(`/v1/fleets/agents/${encodeURIComponent(selectedAgent!.agent_id!)}/summary`, { credentials: "include" });
        const body = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(apiErrorMessage(body) || "Could not load record summary.");
        trackEvent("fleet.summary.loaded", {
          location: "fleet_overview",
          outcome: "success",
          attempt,
        });
        return body;
      } catch (error) {
        trackEvent("fleet.summary.loaded", {
          location: "fleet_overview",
          outcome: "failure",
          attempt,
        });
        throw error;
      }
    },
  });

  if (!authLoading && !isAuthenticated) return <Redirect to="/" />;

  const { agents, total, green, orange, red, historicalCount } = summarizeFleet(data);

  return (
    <div className="pv-page fl-page">
      <header className="pv-toolbar fl-nav">
        <div className="fl-nav__in">
          <Link href="/dashboard" className="fl-nav__brand">
            <BrandLogo />
          </Link>
          <nav aria-label="Operational navigation" className="fl-nav__links">
            <Link href="/dashboard" className="pv-lk">Dashboard</Link>
            <Link href="/fleet" className="pv-lk" data-testid="fleet-overview-link-alignment">Alignment</Link>
          </nav>
        </div>
      </header>

      <main id="main-content">
        <section className="fl-ops-hero">
          <div className="fl-wrap fl-ops-hero__in">
            <div>
              <div className="pv-eyebrow">Read-only operations</div>
              <h1 className="pv-display fl-ops-hero__t">Fleet overview</h1>
              <p className="pv-lede fl-ops-hero__p">
                Review each agent’s health using its recent records. This view is read-only.
              </p>
            </div>
          </div>
        </section>

        <div className="fl-wrap fl-body">
          {authLoading || isLoading ? (
            <FleetLoading label="Loading fleet overview" testId="fleet-overview-loading" />
          ) : error instanceof Error ? (
            <div className="fl-notice" style={{ borderColor: "hsl(var(--status-warning) / .4)", background: "hsl(var(--status-warning) / .1)" }}>
              <AlertTriangle aria-hidden="true" />
              <StatusIndicator status="warning" as="p">{error.message}</StatusIndicator>
            </div>
          ) : (
            <>
              <section aria-label="Fleet health summary">
                <div className="fl-health">
                  <SummaryMetric label="Agents" value={total} />
                  <SummaryMetric label="Green" value={green} tone="hsl(var(--status-verified))" />
                  <SummaryMetric label="Orange" value={orange} tone="var(--pv-warn)" />
                  <SummaryMetric label="Red" value={red} tone="var(--pv-bad)" />
                </div>
                <div className="fl-health-bar">
                  <SplitBar
                    label="Agents by health"
                    parts={[
                      { label: "Green", value: green, tone: "ok" },
                      { label: "Orange", value: orange, tone: "warn" },
                      { label: "Red", value: red, tone: "bad" },
                    ]}
                  />
                </div>
              </section>

              <section className="fl-rules" aria-labelledby="fleet-overview-health-rules">
                <div className="fl-lights" aria-hidden="true">
                  <span className="fl-bg-bad" />
                  <span className="fl-bg-warn" />
                  <span className="fl-bg-ok" />
                </div>
                <div>
                  <h2 id="fleet-overview-health-rules" className="fl-rules__t">Health rules</h2>
                  <p className="fl-rules__p">
                    A failure in the past 24 hours takes priority (red). Orange means an unknown last activity time, over 24 hours of inactivity, or a record pending over 15 minutes. Other agents show green.
                  </p>
                </div>
              </section>

              {historicalCount > 0 && (
                <section className="fl-hist">
                  <FileWarning aria-hidden="true" />
                  <div>
                    <h2 className="fl-hist__t">Historical agent / unknown attribution</h2>
                    <p className="fl-hist__p">
                      {historicalCount} historical {historicalCount === 1 ? "record lacks" : "records lack"} an agent assignment. Historical entries keep their original attribution. Names, keys and metadata cannot assign them to an agent retroactively.
                    </p>
                  </div>
                </section>
              )}

              <section aria-labelledby="fleet-overview-agents-heading">
                <h2 id="fleet-overview-agents-heading" className="fl-section-t">
                  <Users aria-hidden="true" />
                  <span>Agents</span>
                  <span className="pv-tag pv-tag--q fl-section-t__n"><span className="zo-t">{agents.length}</span></span>
                </h2>
                {agents.length === 0 ? (
                  <div className="fl-empty fl-empty--compact">
                    <Bot className="fl-empty__icon" aria-hidden="true" />
                    <p className="fl-empty__t">No operational agents recorded</p>
                  </div>
                ) : (
                  <div className="fl-agents">
                    {agents.map((agent) => {
                      const health = getHealth(agent);
                      const totalRecords = recordCount(agent, "total", agent.total_records);
                      const pendingRecords = recordCount(agent, "pending", agent.pending_records);
                      const failedRecords = recordCount(agent, "failed", agent.failed_records);
                      return (
                        <article key={agent.agent_id} className={`fl-acard fl-acard--${health.status}`}>
                          <div className="fl-acard__main">
                            <div className="fl-acard__head">
                              <h3 className="fl-acard__n">{agent.name || "Unnamed agent"}</h3>
                              <StatusIndicator status={healthStatusTone[health.status]} badgeVariant="outline" className="fl-status border-current/30 bg-current/10">
                                <span className="zo-t">{health.status.charAt(0).toUpperCase() + health.status.slice(1)}</span>
                              </StatusIndicator>
                            </div>
                            <div className="fl-acard__ids">
                              <p className="fl-mono-s">Agent ID: {agent.agent_id}</p>
                              <p className="fl-mono-s">Owner account: {agent.owner_account_id}</p>
                            </div>
                            <div className="fl-acard__reasons">
                              <AlertTriangle aria-hidden="true" />
                              <div>
                                <p className="fl-k">Health reasons</p>
                                {health.reasons.length ? <ul>{health.reasons.map((reason) => <li key={reason}>{reason}</li>)}</ul> : <p className="mt-1">No additional reason reported.</p>}
                              </div>
                            </div>
                          </div>
                          <div className="fl-acard__side">
                            <div className="fl-acard__seen"><Clock3 aria-hidden="true" /><span>Last seen {relativeTime(agent.last_seen_at)}</span></div>
                            <div><p className="fl-k">Records</p><p className="pv-stat fl-acard__v">{totalRecords}</p></div>
                            <div><p className="fl-k">Pending</p><p className="pv-stat fl-acard__v">{pendingRecords}</p></div>
                            <div><p className="fl-k">Failed</p><p className="pv-stat fl-acard__v">{failedRecords}</p></div>
                            <div><p className="fl-k">Created</p><p className="fl-acard__v fl-acard__v--s">{relativeTime(agent.created_at)}</p></div>
                            <button
                              type="button"
                              className="pv-btn pv-btn--line pv-btn--sm"
                              onClick={() => {
                                trackEvent("fleet.summary.opened", { location: "fleet_overview" });
                                setSelectedAgent(agent);
                              }}
                            >
                              <span className="zo-t">Open record summary</span>
                              <ExternalLink aria-hidden="true" />
                            </button>
                          </div>
                        </article>
                      );
                    })}
                  </div>
                )}
              </section>
              <Dialog open={Boolean(selectedAgent)} onOpenChange={(open) => !open && setSelectedAgent(null)}>
                <DialogContent className="fl-dialog max-h-[90vh] w-[calc(100vw-2rem)] overflow-y-auto border-border bg-background text-foreground sm:max-w-2xl" data-testid="fleet-record-summary-dialog">
                  <DialogHeader>
                    <DialogTitle>Record summary · {selectedAgent?.name || "Unnamed agent"}</DialogTitle>
                    <DialogDescription className="fl-muted">
                      Records used to calculate current health.
                    </DialogDescription>
                  </DialogHeader>
                  {recordSummary.isLoading ? (
                    <FleetLoading label="Loading record summary" />
                  ) : recordSummary.error instanceof Error ? (
                    <StatusIndicator status="warning" as="p" className="border border-current/40 bg-current/10 p-4 text-sm">{recordSummary.error.message}</StatusIndicator>
                  ) : recordSummary.data ? (
                    <div className="space-y-5" data-testid="fleet-record-summary-content">
                      <div className="flex flex-wrap items-center gap-2">
                        <StatusIndicator status={healthStatusTone[recordSummary.data.agent.health]} badgeVariant="outline" className="fl-status border-current/30 bg-current/10">
                          <span className="zo-t">{recordSummary.data.agent.health.charAt(0).toUpperCase() + recordSummary.data.agent.health.slice(1)}</span>
                        </StatusIndicator>
                        <span className="text-sm fl-muted">
                          {recordSummary.data.agent.reasons.length ? recordSummary.data.agent.reasons.join(" · ") : "No health warnings"}
                        </span>
                      </div>
                      <section aria-label="Records by status" className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                        <SummaryMetric label="Confirmed" value={recordSummary.data.counts.confirmed ?? 0} tone="hsl(var(--status-verified))" />
                        <SummaryMetric label="Pending" value={recordSummary.data.counts.pending ?? 0} tone="var(--pv-warn)" />
                        <SummaryMetric label="Failed" value={recordSummary.data.counts.failed ?? 0} tone="var(--pv-bad)" />
                        <SummaryMetric label="Total" value={recordSummary.data.counts.total ?? 0} />
                      </section>
                      <p className="text-sm leading-relaxed fl-muted">
                        Health evidence: {recordSummary.data.counts.failed_within_24h} failures in the past 24 hours and {recordSummary.data.counts.pending_over_15m} pending longer than 15 minutes. Failures take priority over warnings.
                      </p>
                      <section className="fl-dialog__hist" data-testid="fleet-record-summary-historical">
                        <h3>Historical unattributed records: {recordSummary.data.historical_unattributed.total}</h3>
                        <p className="mt-1 text-sm fl-muted">{recordSummary.data.historical_unattributed.explanation}</p>
                      </section>
                      <section>
                        <h3 className="fl-k mb-3">Latest records</h3>
                        {recordSummary.data.recent_records.length ? (
                          <ul className="fl-dialog__list divide-y divide-border border-y border-border">
                            {recordSummary.data.recent_records.map((record) => (
                              <li key={record.record_id} className="flex flex-col gap-1 py-3 text-sm sm:flex-row sm:items-center sm:justify-between">
                                <span className="break-all fl-mono-s">{record.record_id}</span>
                                <span className="flex shrink-0 items-center gap-3">
                                  {recordStatusTone(record.status) ? (
                                    <StatusIndicator status={recordStatusTone(record.status)!} badgeVariant="outline" className="fl-status border-current/30 bg-current/10"><span className="zo-t">{record.status}</span></StatusIndicator>
                                  ) : (
                                    <Badge variant="outline" className="border-[#526158] text-[#c4cec5]">{record.status}</Badge>
                                  )}
                                  <span className="text-xs fl-muted">{relativeTime(record.created_at)}</span>
                                </span>
                              </li>
                            ))}
                          </ul>
                        ) : <p className="text-sm fl-muted">No entries for this agent yet.</p>}
                      </section>
                      <p className="text-xs leading-relaxed fl-muted">{recordSummary.data.privacy_note}</p>
                    </div>
                  ) : null}
                </DialogContent>
              </Dialog>
            </>
          )}
        </div>
      </main>
    </div>
  );
}

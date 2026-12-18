import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useWalletAuth } from "@/hooks/useWalletAuth";
import { StatusIndicator } from "@/components/status-indicator";
import { AdminSection, Badge, Button, Card, CardContent, CardHeader, CardTitle, Meter, MetricTile } from "@/components/admin/ledger";
import { PvMark } from "@/components/pv/icons";
import {
  Shield, FileCheck, Clock, Activity, Webhook, ArrowLeft, RefreshCw, TrendingUp, TrendingDown, Minus,
  AlertTriangle, CheckCircle2, XCircle, Loader2, Bot, User, Zap, Globe, Target, ChevronDown, ChevronRight,
  Gauge, Filter, ShieldAlert, ShieldCheck, ShieldX, Trash2,
} from "lucide-react";
import type {
  ActivationReviewSegment, ActivationReviewDrop, CampaignActivationReview, RateLimitStatRow, RateLimitStats,
  TrafficSources, UtmStats, FunnelWindow, PublicStats, ConversionFunnelData, ProposedIncidentsData,
  ExhaustedRecordCallbacksData, AdminStats, HealthData,
} from "@shared/admin-stats";
import { apiRequest } from "@/lib/queryClient";
import { Link } from "wouter";

const ACTIVATION_STAGE_LABELS: Record<string, string> = {
  scenario_selected: "Scenario",
  primary_cta_clicked: "Primary CTA",
  registered: "Registered",
  first_record: "First record",
  second_record: "Second record",
};

function formatResetsIn(isoDate: string) {
  const seconds = Math.ceil((Date.parse(isoDate) - Date.now()) / 1000);
  if (seconds <= 0) return "expired";
  const minutes = Math.floor(seconds / 60);
  return [minutes && minutes + "m", seconds % 60 && seconds % 60 + "s"].filter(Boolean).join(" ");
}

function duration(seconds: number) {
  const minutes = Math.max(0, Math.floor(seconds / 60));
  return { days: Math.floor(minutes / 1440), hours: Math.floor(minutes / 60) % 24, minutes: minutes % 60 };
}
function formatUptime(seconds: number) {
  const { days, hours, minutes } = duration(seconds);
  if (days) return days + "d " + hours + "h";
  return hours ? hours + "h " + String(minutes).padStart(2, "0") + "m" : minutes + "m";
}
function formatTimeAgo(isoDate: string) {
  const { days, hours, minutes } = duration((Date.now() - Date.parse(isoDate)) / 1000);
  if (days) return days + "d ago";
  if (hours) return hours + "h " + minutes + "m ago";
  return minutes ? minutes + "m ago" : "just now";
}

const statuses = {
  ok: ["verified", CheckCircle2, "OK"], healthy: ["verified", CheckCircle2, "Healthy"],
  down: ["failed", XCircle, "Down"], degraded: ["warning", AlertTriangle, "Degraded"],
} as const;
function HealthStatusIndicator({ status }: { status: string }) {
  if (!Object.hasOwn(statuses, status)) return <Badge variant="secondary">{status}</Badge>;
  const [tone, Icon, label] = statuses[status as keyof typeof statuses];
  return <StatusIndicator status={tone} badgeVariant={tone === "warning" ? "secondary" : "outline"}>
    <Icon className="h-3 w-3 mr-1" /><span className="zo-t">{label}</span>
  </StatusIndicator>;
}

function PanelToggle({ title, icon: Icon, expanded, toggle, count, unit, detail, showZero, highlight }: {
  title: string; icon: typeof Gauge; expanded: boolean; toggle: () => void; count: number;
  unit: string; detail?: string; showZero?: boolean; highlight?: boolean;
}) {
  const Arrow = expanded ? ChevronDown : ChevronRight;
  return <h3><button type="button" className="adm-card__head adm-disclosure flex items-center justify-between gap-2"
    aria-expanded={expanded} onClick={toggle}>
    <span className="flex items-center gap-2">
      <Arrow className="h-4 w-4 adm-secondary" /><span className="adm-card__title">{title}</span>
      {(count > 0 || showZero) && <span className={"adm-tag adm-tag--" + (count && highlight ? "destructive" : "secondary")}>
        {count} {unit}
      </span>}
    </span>
    <span className="flex items-center gap-2 adm-secondary">
      {detail && <span className="text-xs">{detail}</span>}<Icon className="h-4 w-4" />
    </span>
  </button></h3>;
}

type Tile = { title: string; value: string | number; subtitle?: string; icon: typeof Bot };
function StatCard({ title, value, subtitle, icon: Icon }: Tile) {
  const formatted = typeof value === "number" ? value.toLocaleString("en-US") : value;
  return <MetricTile label={title} value={formatted} icon={<Icon />} note={subtitle} />;
}

function StageCells({ stages }: { stages: ActivationReviewSegment["stages"] }) {
  const values = new Map<string, number>(stages.map(row => [row.stage, row.visitors]));
  return <>{Object.keys(ACTIVATION_STAGE_LABELS).map(key =>
    <td key={key} className="py-2 px-2 text-right tabular-nums">{values.get(key) ?? 0}</td>)}</>;
}
function stagePair(drop: ActivationReviewDrop) {
  const label = (key: string) => ACTIVATION_STAGE_LABELS[key] ?? key;
  return label(drop.from_stage) + " → " + label(drop.to_stage);
}
function campaignResult(row: CampaignActivationReview, review: ConversionFunnelData["activation_review"]) {
  const min = review.campaign_attribution.minimum_entry_visitors;
  if (!row.recommendation_eligible) {
    if (row.entry_visitors < min) return `Insufficient entry sample (${row.entry_visitors} / ${min})`;
    const n = row.low_confidence_drop_off?.from_visitors ?? row.recommendation_sample_size;
    return `Low confidence transition (${n} / ${review.minimum_transition_visitors} starting visitors)`;
  }
  const d = row.largest_drop_off;
  return d ? `${stagePair(d)} (${d.converted_visitors}/${d.from_visitors} converted in order, ${d.drop_off_rate ?? 0}% drop)` : "—";
}

function TrendIndicator({ current, previous }: { current: number; previous: number }) {
  const delta = current - previous;
  const stable = previous ? Math.abs(delta) < previous / 100 : !current;
  const Icon = stable ? Minus : delta > 0 ? TrendingUp : TrendingDown;
  const label = !previous ? current ? "New activity" : "No change" : stable ? "Stable" : (delta > 0 ? "+" : "") + delta + " prev 7d";
  return <span className={!previous && current ? "adm-trend text-chart-2" : "adm-trend"}><Icon className="h-3 w-3" /> {label}</span>;
}

function RateLimitActivityCard({ data, isError }: { data: RateLimitStats | undefined; isError: boolean }) {
  const [expanded, setExpanded] = useState(true);

  const allRows: RateLimitStatRow[] = data
    ? Object.values(data.namespaces).flat()
    : [];

  const totalHits = allRows.reduce((sum, r) => sum + r.count, 0);

  return (
    <Card>
      <PanelToggle title="Rate Limit Activity" icon={Gauge} expanded={expanded} toggle={() => setExpanded(!expanded)}
        count={allRows.length} unit="active" detail={totalHits ? totalHits.toLocaleString("en-US") + " hits" : undefined} />

      {expanded && (
        <CardContent className="pt-0">
          {isError && (
            <div className="flex items-center gap-2 py-4 text-sm text-destructive">
              <AlertTriangle className="h-4 w-4" />
              Could not fetch limits. Sign in with an administrator wallet and retry.
            </div>
          )}
          {!isError && !data && (
            <div className="flex items-center gap-2 py-4 text-sm adm-secondary">
              <Loader2 className="h-4 w-4 animate-spin" />
              Loading rate limit data…
            </div>
          )}
          {data && allRows.length === 0 && (
            <p className="py-4 text-sm adm-secondary">
              No active limit buckets. All namespaces are within their limits.
            </p>
          )}
          {data && allRows.length > 0 && (
            <>
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b text-left">
                      <th className="pb-2 pr-4 font-medium adm-secondary">Namespace</th>
                      <th className="pb-2 pr-4 font-medium adm-secondary">Key prefix</th>
                      <th className="pb-2 pr-4 font-medium adm-secondary text-right">Count</th>
                      <th className="pb-2 font-medium adm-secondary text-right">Resets in</th>
                    </tr>
                  </thead>
                  <tbody>
                    {Object.entries(data.namespaces).map(([ns, rows]) =>
                      rows.map((row, i) => (
                        <tr
                          key={`${ns}-${row.key_hash}-${i}`}
                          className="border-b last:border-0"
                        >
                          <td className="py-2 pr-4 font-mono text-xs">{row.namespace}</td>
                          <td className="py-2 pr-4 font-mono text-xs adm-secondary">{row.key_hash}</td>
                          <td className="py-2 pr-4 text-right tabular-nums">{row.count.toLocaleString("en-US")}</td>
                          <td className="py-2 text-right tabular-nums adm-secondary">{formatResetsIn(row.reset_at)}</td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
              <p className="mt-3 text-xs adm-secondary">
                Showing top {data.top_n_per_namespace} per namespace · as of {new Date(data.generated_at).toLocaleTimeString()}
              </p>
            </>
          )}
        </CardContent>
      )}
    </Card>
  );
}

function TrafficSourcesCard({ data }: { data: TrafficSources | undefined }) {
  const [expanded, setExpanded] = useState(true);
  const rows = data?.rows || [];

  return (
    <Card>
      <PanelToggle title="Traffic Sources" icon={Globe} expanded={expanded} toggle={() => setExpanded(!expanded)}
        count={rows.length} unit="referrers" />

      {expanded && (
        <CardContent className="pt-0">
          {!data && (
            <div className="flex items-center gap-2 py-4 text-sm adm-secondary">
              <Loader2 className="h-4 w-4 animate-spin" />
              Loading traffic sources…
            </div>
          )}
          {data && rows.length === 0 && (
            <p className="py-4 text-sm adm-secondary">
              No referred visits recorded yet.
            </p>
          )}
          {data && rows.length > 0 && (
            <>
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b text-left">
                      <th className="pb-2 pr-4 font-medium adm-secondary">Source</th>
                      <th className="pb-2 pr-4 font-medium adm-secondary">Referrer</th>
                      <th className="pb-2 pr-4 font-medium adm-secondary text-right">Visits</th>
                      <th className="pb-2 font-medium adm-secondary text-right">Unique IPs</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((row) => (
                      <tr
                        key={row.referrer_host}
                        className="border-b last:border-0"
                      >
                        <td className="py-2 pr-4">{row.source_label}</td>
                        <td className="py-2 pr-4 font-mono text-xs adm-secondary">{row.referrer_host}</td>
                        <td className="py-2 pr-4 text-right tabular-nums">{row.visits.toLocaleString("en-US")}</td>
                        <td className="py-2 text-right tabular-nums">{row.unique_ips.toLocaleString("en-US")}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <p className="mt-3 text-xs adm-secondary">
                Top {rows.length} referrers · last {data.window_days} days · as of {new Date(data.generated_at).toLocaleTimeString()}
              </p>
            </>
          )}
        </CardContent>
      )}
    </Card>
  );
}

function UtmCampaignCard({ data }: { data: UtmStats | undefined }) {
  const [expanded, setExpanded] = useState(true);
  const rows = data?.rows || [];

  return (
    <Card>
      <PanelToggle title="UTM Campaign Traffic" icon={Target} expanded={expanded} toggle={() => setExpanded(!expanded)}
        count={rows.length} unit="campaigns" />

      {expanded && (
        <CardContent className="pt-0">
          {!data && (
            <div className="flex items-center gap-2 py-4 text-sm adm-secondary">
              <Loader2 className="h-4 w-4 animate-spin" />
              Loading UTM campaign data…
            </div>
          )}
          {data && rows.length === 0 && (
            <p className="py-4 text-sm adm-secondary">
              No UTM-tagged campaign visits recorded yet.
            </p>
          )}
          {data && rows.length > 0 && (
            <>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mb-4">
                <div>
                  <p className="text-xs adm-secondary">Total UTM visits</p>
                  <p className="text-lg font-semibold tabular-nums">{data.summary.total_utm_visits.toLocaleString("en-US")}</p>
                </div>
                <div>
                  <p className="text-xs adm-secondary">Unique IPs</p>
                  <p className="text-lg font-semibold tabular-nums">{data.summary.total_utm_unique_ips.toLocaleString("en-US")}</p>
                </div>
                <div>
                  <p className="text-xs adm-secondary">Conversions</p>
                  <p className="text-lg font-semibold tabular-nums">{data.summary.total_conversions.toLocaleString("en-US")}</p>
                </div>
                <div>
                  <p className="text-xs adm-secondary">Direct (no UTM)</p>
                  <p className="text-lg font-semibold tabular-nums">{data.summary.direct_visits.toLocaleString("en-US")}</p>
                </div>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b text-left">
                      <th className="pb-2 pr-4 font-medium adm-secondary">Campaign (utm_source)</th>
                      <th className="pb-2 pr-4 font-medium adm-secondary text-right">Visits</th>
                      <th className="pb-2 pr-4 font-medium adm-secondary text-right">Unique IPs</th>
                      <th className="pb-2 font-medium adm-secondary text-right">Conversions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((row) => (
                      <tr
                        key={row.utm_source}
                        className="border-b last:border-0"
                      >
                        <td className="py-2 pr-4 font-mono text-xs">{row.utm_source}</td>
                        <td className="py-2 pr-4 text-right tabular-nums">{row.visits.toLocaleString("en-US")}</td>
                        <td className="py-2 pr-4 text-right tabular-nums">{row.unique_ips.toLocaleString("en-US")}</td>
                        <td className="py-2 text-right tabular-nums">{row.conversions.toLocaleString("en-US")}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <p className="mt-3 text-xs adm-secondary">
                Top {rows.length} campaigns · as of {new Date(data.generated_at).toLocaleTimeString()}
              </p>
            </>
          )}
        </CardContent>
      )}
    </Card>
  );
}

const windowLabels = { all: "All time", "7d": "Last 7d", "30d": "Last 30d" };

function OnboardingFunnelCard({ data }: { data: PublicStats["periods"] }) {
  const [activeWindow, setActiveWindow] = useState<FunnelWindow>("30d");
  const period = data?.find(item => item.key === activeWindow);
  if (!period) return null;
  const current = period.funnel;
  const rate = current.conversion_rate;
  const dropOff = current.registrations - current.converted;
  const prevWindow = period.previous;
  const prevRate = prevWindow?.conversion_rate ?? null;

  return (
    <Card>
      <CardHeader className="flex flex-row items-center justify-between gap-2 space-y-0 pb-2">
        <div className="flex items-center gap-2">
          <CardTitle className="text-sm font-medium">Onboarding Funnel</CardTitle>
          <Badge variant="secondary">
            {rate !== null ? `${rate}% converted` : "No data"}
          </Badge>
          {prevRate !== null && rate !== null && (
            <TrendIndicator current={rate} previous={prevRate} />
          )}
        </div>
        <div className="flex items-center gap-1">
          <Filter className="h-4 w-4 adm-secondary" />
          {(["7d", "30d", "all"] as FunnelWindow[]).map((w) => (
            <Button
              key={w}
              size="sm"
              variant={activeWindow === w ? "default" : "ghost"}
              onClick={() => setActiveWindow(w)}
            >
              {windowLabels[w]}
            </Button>
          ))}
        </div>
      </CardHeader>
      <CardContent>
        <p className="text-xs adm-secondary mb-4">
          Agents who called <code className="font-mono">start_trial</code> and visitors who anchored a file
        </p>
        <div className="space-y-4">
          {[
            { label: "Registered", count: current.registrations, Icon: Bot, color: "bg-primary", width: 100 },
            { label: "Anchored a file", count: current.converted, Icon: CheckCircle2, color: "bg-chart-2",
              width: current.registrations ? current.converted * 100 / current.registrations : 0 },
          ].map(({ label, count, Icon, color, width }) => (
            <div key={label}>
              <div className="flex items-center justify-between mb-1">
                <span className="text-sm adm-secondary flex items-center gap-2"><Icon className="h-3 w-3" /> {label}</span>
                <span className="font-medium tabular-nums">{count.toLocaleString("en-US")}</span>
              </div>
              <div className="w-full bg-muted rounded-full h-2">
                <div className={color + " h-2 rounded-full"} style={{ width: width + "%" }} />
              </div>
            </div>
          ))}
          <div className="flex items-center justify-between pt-2 border-t">
            <span className="text-sm adm-secondary flex items-center gap-2">
              <XCircle className="h-3 w-3 adm-secondary" /> Dropped off
            </span>
            <span className="font-medium tabular-nums adm-secondary">
              {dropOff.toLocaleString("en-US")}
            </span>
          </div>

          <div className="flex items-center justify-between">
            <span className="text-sm font-medium">Conversion rate</span>
            <Badge variant={rate == null ? "secondary" : rate >= 50 ? "default" : rate >= 20 ? "secondary" : "destructive"}>
              {rate !== null ? `${rate}%` : "—"}
            </Badge>
          </div>
        </div>
      </CardContent>
    </Card>
  );
}

function ConversionFunnelCard({ data }: { data: ConversionFunnelData | undefined }) {
  if (!data) {
    return (
      <Card>
        <CardHeader>
          <CardTitle className="text-sm font-medium">First record funnel</CardTitle>
        </CardHeader>
        <CardContent>
          <p className="text-sm adm-secondary">Loading privacy-safe conversion events…</p>
        </CardContent>
      </Card>
    );
  }

  const daily = new Map<string, { views: number; clicks: number; registrations: number; records: number; failures: number }>();
  for (const row of data.rows) {
    const day = daily.get(row.date) ?? { views: 0, clicks: 0, registrations: 0, records: 0, failures: 0 };
    if (row.stage === "cta" && row.outcome === "seen") day.views += row.visitors;
    if (row.stage === "cta" && row.outcome === "clicked") day.clicks += row.visitors;
    if (row.stage === "registration" && row.outcome === "success" && row.http_class === "2xx") day.registrations += row.visitors;
    if (row.stage === "record" && row.outcome === "success" && row.http_class === "2xx") day.records += row.visitors;
    if ((row.stage === "registration" || row.stage === "record") && row.outcome === "failure") day.failures += row.events;
    daily.set(row.date, day);
  }
  const lastSevenDays = [...daily.entries()].slice(0, 7);

  const maxVolume = Math.max(
    1,
    ...lastSevenDays.map(([, day]) => Math.max(day.views, day.clicks, day.registrations, day.records)),
  );
  const review = data.activation_review;
  const largestDropOff = review.largest_segment_drop_off?.largest_drop_off;
  const unlinkedApiSuccesses = (stage: "registration" | "record") =>
    data.rows.reduce((sum, row) =>
      sum + (row.traffic_segment === "api_client" && row.stage === stage && row.outcome === "success"
        ? row.unlinked_events : 0), 0);

  return (
    <Card>
      <CardHeader className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <CardTitle className="text-sm font-medium">First record funnel</CardTitle>
            <Badge variant="secondary">last {data.window_days}d</Badge>
          </div>
            <div className="flex flex-wrap items-center justify-end gap-2 text-xs">
              <Badge variant={data.collection.confirmed ? "default" : "outline"}>
                {data.collection.confirmed ? "Collection confirmed" : "Awaiting published traffic"}
              </Badge>
               <span className="adm-secondary">No raw IP or credentials retained</span>
            </div>
        </div>
        {data.alerts.length > 0 && (
          <div className="space-y-1">
            {data.alerts.map((alert) => (
              <StatusIndicator as="div" status="warning" key={alert.condition} className="flex items-center gap-2 text-xs">
                <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                {alert.message}
              </StatusIndicator>
            ))}
          </div>
        )}
      </CardHeader>
      <CardContent className="space-y-5">
        <p className="text-xs adm-secondary">
          The funnel identifies a browser with a signed identifier that lasts 30 days.
          {" "}{data.totals.unlinked_events} event(s), including {data.totals.unlinked_api_events} API events, lack a browser ID. They count toward event totals only. Older events identified by IP also stay outside visitor journeys.
          {" "}Unlinked API activity includes {unlinkedApiSuccesses("registration")} successful registration event(s)
          and {unlinkedApiSuccesses("record")} successful record events. One visitor can generate several events.
        </p>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
          {[
            ["CTA seen", data.totals.cta_views],
            ["Scenario selected", data.totals.scenario_engagements],
            ["Primary CTA clicked", data.totals.primary_cta_clicks],
            ["Registered", data.totals.registrations],
            ["First record", data.totals.first_record_visitors],
            ["Second record", data.totals.repeat_record_visitors],
          ].map(([label, value]) => (
            <div key={label as string} className="rounded-md border p-3">
              <p className="text-xs adm-secondary">{label}</p>
              <p className="mt-1 text-lg font-semibold tabular-nums">{(value as number).toLocaleString("en-US")}</p>
            </div>
          ))}
        </div>

        <div className="rounded-md border bg-muted/20 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <p className="text-sm font-medium">Activation review</p>
              <p className="text-xs adm-secondary">
                {data.collection.confirmed
                  ? `Largest qualifying relative drop across the ${review.window_days}-day window`
                  : "The published app needs traffic before a recommendation is available."}
              </p>
            </div>
            <Badge variant={review.recommendation.status === "ready" ? "secondary" : "outline"}>
              {review.recommendation.status === "ready"
                ? "Review ready"
                : review.recommendation.status === "low_confidence" ? "Low confidence" : "Awaiting traffic"}
            </Badge>
          </div>
          <p className="mt-3 text-sm adm-secondary">{review.recommendation.message}</p>
          <p className="mt-1 text-xs adm-secondary">
             Each stage counts identified browsers separately. A transition requires both events from the same browser in order, within{" "}
             {review.counting_model.sequence_window_days} days. Repeat transitions count once and belong to the segment of the earlier event.
          </p>
          <p className="mt-1 text-xs adm-secondary">
            {largestDropOff ? "Recommended" : "Largest observed"} transition:{" "}
            {review.recommendation.sample_size} starting visitors (minimum{" "}
            {review.recommendation.minimum_sample_size}).
          </p>
          {largestDropOff && review.largest_segment_drop_off && (
            <div className="mt-3 rounded border bg-background p-3 text-sm">
              <span className="font-medium">Largest segment drop-off: </span>
              <span>
                {review.largest_segment_drop_off.traffic_segment} —{" "}
                {ACTIVATION_STAGE_LABELS[largestDropOff.from_stage] ?? largestDropOff.from_stage} →{" "}
                {ACTIVATION_STAGE_LABELS[largestDropOff.to_stage] ?? largestDropOff.to_stage}
              </span>
              <span className="ml-2 adm-secondary">
                ({largestDropOff.converted_visitors} converted in order / {largestDropOff.from_visitors} starting;
                {" "}{largestDropOff.lost_visitors} not observed in order, {largestDropOff.drop_off_rate ?? 0}% drop)
              </span>
            </div>
          )}
          {review.recommendation.hypothesis && (
            <p className="mt-3 text-xs adm-secondary">
              Next experiment: {review.recommendation.hypothesis}
            </p>
          )}
          {review.by_traffic_segment.length > 0 && (
            <div className="mt-4 overflow-x-auto">
              <table className="w-full min-w-[680px] text-xs">
                  <caption className="pb-2 text-left adm-secondary">Browser counts show stage reach. Drop-off uses ordered transitions.</caption>
                <thead>
                  <tr className="border-b text-left adm-secondary">
                    <th className="pb-2 pr-3 font-medium">Traffic segment</th>
                    <th className="pb-2 px-2 font-medium text-right">Scenario</th>
                    <th className="pb-2 px-2 font-medium text-right">Primary CTA</th>
                    <th className="pb-2 px-2 font-medium text-right">Registered</th>
                    <th className="pb-2 px-2 font-medium text-right">First record</th>
                    <th className="pb-2 px-2 font-medium text-right">Second record</th>
                    <th className="pb-2 pl-2 font-medium">Largest drop</th>
                  </tr>
                </thead>
                <tbody>
                  {review.by_traffic_segment.map((segment) => {
                    const drop = segment.largest_drop_off;
                    return (
                      <tr key={segment.traffic_segment} className="border-b last:border-0">
                        <td className="py-2 pr-3 font-medium">{segment.traffic_segment}</td>
                        <StageCells stages={segment.stages} />
                        <td className="py-2 pl-2">
                          {drop
                            ? `${ACTIVATION_STAGE_LABELS[drop.from_stage] ?? drop.from_stage} → ${ACTIVATION_STAGE_LABELS[drop.to_stage] ?? drop.to_stage} (${drop.converted_visitors}/${drop.from_visitors} converted in order, ${drop.drop_off_rate ?? 0}% drop)`
                            : segment.low_confidence_drop_off
                              ? `Low confidence (${segment.low_confidence_drop_off.from_visitors ?? 0} / ${review.minimum_transition_visitors} starting visitors)`
                              : "—"}
                          {segment.low_confidence_drop_off && drop && (
                            <p className="adm-secondary">
                              Excluded {segment.low_confidence_drop_off.drop_off_rate}% drop from{" "}
                              {segment.low_confidence_drop_off.from_visitors} visitors (low confidence)
                            </p>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
          <div className="adm-review mt-4 border-t pt-4" data-testid="admin-campaign-activation-review">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div>
                <p className="text-sm font-medium">Campaign source comparison</p>
                <p className="text-xs adm-secondary">
                  First known UTM source in this {review.window_days}-day window; missing values are{" "}
                  <span className="font-medium">{review.campaign_attribution.missing_source_label}</span>. Labels are length-limited. Unknown or invalid labels count as direct / unknown. Case and surrounding spaces do not split a source.
                </p>
              </div>
              <Badge variant="outline">
                min. {review.campaign_attribution.minimum_entry_visitors} entry visitors
              </Badge>
            </div>
            {review.largest_campaign_drop_off?.largest_drop_off ? (
              <p className="mt-3 text-sm" data-testid="admin-largest-campaign-dropoff">
                <span className="font-medium">Largest qualifying campaign drop: </span>
                {review.largest_campaign_drop_off.campaign_source} —{" "}
                {stagePair(review.largest_campaign_drop_off.largest_drop_off)}{" "}
                ({review.largest_campaign_drop_off.largest_drop_off.converted_visitors} converted in order /{" "}
                {review.largest_campaign_drop_off.largest_drop_off.from_visitors} starting,{" "}
                {review.largest_campaign_drop_off.largest_drop_off.drop_off_rate ?? 0}% drop)
              </p>
            ) : (
              <p className="mt-3 text-xs adm-secondary">
                More campaign visits and transitions are needed for a recommendation.
              </p>
            )}
            {review.by_utm_source.length > 0 && (
              <div className="mt-3 overflow-x-auto">
                <table className="w-full min-w-[720px] text-xs">
                  <caption className="pb-2 text-left adm-secondary">Browser counts show campaign reach. Drop-off uses ordered transitions.</caption>
                  <thead>
                    <tr className="border-b text-left adm-secondary">
                      <th className="pb-2 pr-3 font-medium">UTM source</th>
                      <th className="pb-2 px-2 font-medium text-right">Scenario</th>
                      <th className="pb-2 px-2 font-medium text-right">Primary CTA</th>
                      <th className="pb-2 px-2 font-medium text-right">Registered</th>
                      <th className="pb-2 px-2 font-medium text-right">First record</th>
                      <th className="pb-2 px-2 font-medium text-right">Second record</th>
                      <th className="pb-2 pl-2 font-medium">Largest drop</th>
                    </tr>
                  </thead>
                  <tbody>
                    {review.by_utm_source.map((campaign) => {
                      return (
                        <tr key={campaign.campaign_source} className="border-b last:border-0">
                          <td className="py-2 pr-3 font-medium">
                            {campaign.campaign_source}
                            {campaign.original_sources?.length > 0 && (
                              <details className="mt-1 font-normal adm-secondary">
                                <summary className="cursor-pointer">Original UTM values</summary>
                                <ul className="mt-1 list-inside list-disc">
                                  {campaign.original_sources.map((source) => <li key={source} className="break-all">{source}</li>)}
                                </ul>
                              </details>
                            )}
                          </td>
                          <StageCells stages={campaign.stages} />
                          <td className="py-2 pl-2">
                            {campaignResult(campaign, review)}
                            {campaign.low_confidence_drop_off && campaign.recommendation_eligible && (
                              <p className="adm-secondary">
                                Excluded {campaign.low_confidence_drop_off.drop_off_rate}% drop from{" "}
                                {campaign.low_confidence_drop_off.from_visitors} visitors (low confidence)
                              </p>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>

        {lastSevenDays.length === 0 ? (
          <p className="text-sm adm-secondary">No conversion events recorded yet.</p>
        ) : (
          <div className="space-y-3">
            {lastSevenDays.map(([date, day]) => (
              <div key={date} className="grid grid-cols-[5.5rem_1fr_auto] items-center gap-3 text-xs">
                <span className="adm-secondary">{date}</span>
                <div className="space-y-1">
                  {[
                    ["Seen", day.views, "bg-muted-foreground/50"],
                    ["Clicked", day.clicks, "bg-primary"],
                    ["Registered", day.registrations, "bg-chart-4"],
                    ["Proved", day.records, "bg-chart-2"],
                  ].map(([label, value, color]) => (
                    <div key={label as string} className="flex items-center gap-2">
                      <span className="w-14 adm-secondary">{label}</span>
                      <div className="h-1.5 flex-1 rounded-full bg-muted">
                        <div className={`h-1.5 rounded-full ${color as string}`} style={{ width: `${Math.max(0, ((value as number) / maxVolume) * 100)}%` }} />
                      </div>
                      <span className="w-6 text-right tabular-nums">{value as number}</span>
                    </div>
                  ))}
                </div>
                <span className={day.failures > 0 ? "text-destructive tabular-nums" : "adm-secondary tabular-nums"}>
                  {day.failures > 0 ? `${day.failures} failed` : "—"}
                </span>
              </div>
            ))}
          </div>
        )}
        <p className="text-xs adm-secondary">
          Responses include success, client errors, throttling and server errors. One HTTP 201 qualifies a visitor for the first record stage. Two qualify for the second. An event from the published app confirms collection.
        </p>
      </CardContent>
    </Card>
  );
}

function ProposedIncidentsCard({ data, isAdmin }: { data: ProposedIncidentsData | undefined; isAdmin: boolean }) {
  const queryClient = useQueryClient();
  const [expanded, setExpanded] = useState(true);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [actionNotes, setActionNotes] = useState("");

  const incidents = data?.incidents ?? [];

  const confirmMutation = useMutation({
    mutationFn: async ({ id, notes }: { id: string; notes?: string }) => {
      return apiRequest("POST", `/api/admin/incidents/${id}/confirm`, { notes: notes || null });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/incidents/proposed"] });
    },
  });

  const rejectMutation = useMutation({
    mutationFn: async ({ id, notes }: { id: string; notes?: string }) => {
      return apiRequest("POST", `/api/admin/incidents/${id}/reject`, { notes: notes || null });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/incidents/proposed"] });
    },
  });

  const bulkRejectMutation = useMutation({
    mutationFn: async ({ ids, notes }: { ids: string[]; notes?: string }) => {
      return apiRequest("POST", "/api/admin/incidents/bulk-reject", { ids, notes: notes || null });
    },
    onSuccess: () => {
      setSelected(new Set());
      setActionNotes("");
      queryClient.invalidateQueries({ queryKey: ["/api/admin/incidents/proposed"] });
    },
  });

  const toggleSelect = (id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleSelectAll = () => {
    if (selected.size === incidents.length) {
      setSelected(new Set());
    } else {
      setSelected(new Set(incidents.map((v) => v.id)));
    }
  };

  const isBusy = confirmMutation.isPending || rejectMutation.isPending || bulkRejectMutation.isPending;

  return (
    <Card>
      <PanelToggle title="Proposed incidents" icon={ShieldAlert} expanded={expanded} toggle={() => setExpanded(!expanded)}
        count={incidents.length} unit="pending" showZero highlight />

      {expanded && (
        <CardContent className="pt-0">
          {!data && (
            <div className="flex items-center gap-2 py-4 text-sm adm-secondary">
              <Loader2 className="h-4 w-4 animate-spin" />
              Loading proposed incidents…
            </div>
          )}
          {data && incidents.length === 0 && (
            <p className="py-4 text-sm adm-secondary">
              No proposed incidents to review.
            </p>
          )}
          {data && incidents.length > 0 && (
            <>
              {selected.size > 0 && (
                <div className="flex flex-wrap items-center gap-2 mb-3 p-3 bg-muted/50 rounded-md">
                  <span className="text-sm adm-secondary">{selected.size} selected</span>
                  <input
                    className="flex-1 min-w-[180px] text-sm border rounded px-2 py-1 bg-background"
                    placeholder="Optional notes for bulk rejection…"
                    value={actionNotes}
                    onChange={(e) => setActionNotes(e.target.value)}

                  />
                  <Button
                    size="sm"
                    variant="destructive"
                    disabled={isBusy}
                    onClick={() => bulkRejectMutation.mutate({ ids: [...selected], notes: actionNotes })}

                  >
                    {bulkRejectMutation.isPending ? (
                      <Loader2 className="h-3 w-3 mr-1 animate-spin" />
                    ) : (
                      <Trash2 className="h-3 w-3 mr-1" />
                    )}
                    Reject {selected.size}
                  </Button>
                </div>
              )}

              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b text-left">
                      <th className="pb-2 pr-2">
                        <input
                          type="checkbox"
                          checked={selected.size === incidents.length}
                          onChange={toggleSelectAll}
                          aria-label="Select all"

                        />
                      </th>
                      <th className="pb-2 pr-4 font-medium adm-secondary">Wallet</th>
                      <th className="pb-2 pr-4 font-medium adm-secondary">Type</th>
                      <th className="pb-2 pr-4 font-medium adm-secondary">Reason</th>
                      <th className="pb-2 pr-4 font-medium adm-secondary">Detected</th>
                      <th className="pb-2 font-medium adm-secondary text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {incidents.map((v) => (
                      <tr
                        key={v.id}
                        className="border-b last:border-0 align-top"

                      >
                        <td className="py-2 pr-2 align-middle">
                          <input
                            type="checkbox"
                            checked={selected.has(v.id)}
                            onChange={() => toggleSelect(v.id)}
                            aria-label={`Select incident ${v.id}`}
                          />
                        </td>
                        <td className="py-2 pr-4 font-mono text-xs max-w-[120px] truncate" title={v.wallet_address}>
                          {v.wallet_address.slice(0, 8)}…{v.wallet_address.slice(-6)}
                        </td>
                        <td className="py-2 pr-4">
                          <Badge
                            variant={v.type === "minor" ? "destructive" : "secondary"}
                            className="text-xs"
                          >
                            {v.type}
                          </Badge>
                        </td>
                        <td className="py-2 pr-4 text-xs adm-secondary max-w-[280px]" title={v.reason ?? undefined}>
                          {v.reason ?? "—"}
                        </td>
                        <td className="py-2 pr-4 text-xs adm-secondary whitespace-nowrap">
                          {formatTimeAgo(v.detected_at)}
                        </td>
                        <td className="py-2 text-right">
                          <div className="flex items-center justify-end gap-1">
                            {[
                              { action: confirmMutation, Icon: ShieldCheck, title: "Confirm and apply deduction", tone: "text-destructive" },
                              { action: rejectMutation, Icon: ShieldX, title: "Reject — false positive, no penalty", tone: "adm-secondary" },
                            ].map(({ action, Icon, title, tone }) => (
                              <Button key={title} size="sm" variant="outline" title={title} aria-label={title}
                                disabled={isBusy} onClick={() => action.mutate({ id: v.id })}>
                                {action.isPending ? <Loader2 className="h-3 w-3 animate-spin" /> : <Icon className={"h-3 w-3 " + tone} />}
                              </Button>
                            ))}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <p className="mt-3 text-xs adm-secondary">
                Oldest first · confirmation applies the deduction · rejection dismisses the proposal
              </p>
            </>
          )}
        </CardContent>
      )}
    </Card>
  );
}

function FailedRecordCallbacksCard() {
  const queryClient = useQueryClient();
  const { data, isLoading, isError } = useQuery<ExhaustedRecordCallbacksData>({
    queryKey: ["/api/admin/record-callbacks/exhausted"],
    retry: false,
    refetchInterval: 30_000,
  });
  const retryable = useQuery<{ callbacks: Array<{ recordId: string }> }>({
    queryKey: ["/api/admin/record-callbacks/failed"],
    retry: false,
    refetchInterval: 30_000,
  });

  const retryMutation = useMutation({
    mutationFn: async (anchorId: string) => apiRequest(
      "POST",
      `/api/admin/record-callbacks/${encodeURIComponent(anchorId)}/retry`,
    ),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/record-callbacks/exhausted"] });
      queryClient.invalidateQueries({ queryKey: ["/api/admin/record-callbacks/failed"] });
      queryClient.invalidateQueries({ queryKey: ["/v1/stats"] });
    },
  });

  const callbacks = data?.callbacks ?? [];
  const retryableIds = new Set(retryable.data?.callbacks.map((callback) => callback.recordId) ?? []);

  return (
    <Card>
      <CardHeader className="flex flex-row items-center justify-between gap-2 space-y-0">
        <div>
          <CardTitle className="text-sm font-medium">Exhausted record callbacks</CardTitle>
          <p className="mt-1 text-xs adm-secondary">
            Latest {data?.limit ?? 25} failed deliveries. Only destination origins are displayed. To retry, the record must be confirmed and its callback credentials available.
          </p>
        </div>
        <Webhook className="h-4 w-4 adm-secondary" />
      </CardHeader>
      <CardContent>
        {isLoading ? (
          <p className="text-sm adm-secondary">Loading exhausted callbacks...</p>
        ) : isError ? (
          <p className="text-sm text-destructive">Exhausted callbacks could not be loaded.</p>
        ) : callbacks.length === 0 ? (
          <p className="text-sm adm-secondary">No exhausted callbacks with recorded attempts.</p>
        ) : (
          <div className="space-y-3">
            {callbacks.map((callback) => (
              <div
                key={callback.recordId}
                className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-border p-3"
              >
                <div className="min-w-0 space-y-1">
                  <p className="break-all text-sm font-medium">
                    Record {callback.recordId}
                  </p>
                  <p className="break-all text-xs adm-secondary">
                    Destination: {callback.destination}
                  </p>
                  <p className="text-xs adm-secondary">
                    {callback.attempts} failed attempts
                    {callback.lastAttempt
                      ? ` · Last attempt ${new Date(callback.lastAttempt).toLocaleString()}`
                      : ""}
                  </p>
                </div>
                {retryableIds.has(callback.recordId) && <Button
                  size="sm"
                  variant="outline"
                  onClick={() => retryMutation.mutate(callback.recordId)}
                  disabled={retryMutation.isPending}
                >
                  {retryMutation.isPending ? (
                    <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                  ) : (
                    <RefreshCw className="mr-2 h-4 w-4" />
                  )}
                  Queue retry
                </Button>}
              </div>
            ))}
          </div>
        )}
        {retryable.isError && (
          <p className="mt-3 text-xs adm-secondary">Could not check retry availability. Delivery details appear above.</p>
        )}
        {retryMutation.isError && (
          <p className="mt-3 text-sm text-destructive">
            {retryMutation.error.message || "Could not queue the callback. Retry shortly."}
          </p>
        )}
      </CardContent>
    </Card>
  );
}

function Audience({ traffic, agents }: Pick<PublicStats, "traffic" | "agents">) {
  const tiles: Tile[] = [];
  if (traffic) tiles.push(
    { title: "Total Visits", value: traffic.total_visits, subtitle: "All page views", icon: Globe },
    { title: "Unique Visitors", value: traffic.human_visitors, subtitle: "Distinct human IPs", icon: Globe },
    { title: "Agent Visits", value: traffic.agent_visitors, subtitle: "Distinct bot IPs", icon: Bot },
  );
  if (agents) tiles.push(
    { title: "Active Agents", value: agents.unique_active, subtitle: agents.total_api_keys + " API keys", icon: Bot },
    { title: "Trial Agents", value: agents.trial_agents, subtitle: agents.trial_records_used + " records used", icon: Bot },
  );
  return tiles.length ? <div className="adm-strip">{tiles.map(tile => <StatCard key={tile.title} {...tile} />)}</div> : null;
}

function Latency({ chain, health }: { chain: PublicStats["blockchain"]; health?: HealthData }) {
  const ms = chain.avg_latency_ms ?? chain.last_known_latency_ms;
  const components = Object.entries(health?.components ?? {});
  let detail = "No transactions recorded yet";
  if (chain.avg_latency_ms !== null) detail = `${chain.total_success} success / ${chain.total_failed} failed`;
  else if (chain.last_known_latency_at) detail = "Last measured " + formatTimeAgo(chain.last_known_latency_at);
  else if (chain.last_success_at) detail = "Last tx " + formatTimeAgo(chain.last_success_at);
  return <>
    <div className="adm-latency">
      <div className="pv-stat adm-latency__v">{ms == null ? "No data" : ms + "ms"}</div>
      <p className="text-xs adm-secondary">{detail}</p>
    </div>
    {!!components.length && <div className="adm-components">
      {components.map(([key, { status, latency_ms }]) =>
        <div key={key}><HealthStatusIndicator status={status} />
          <span>{key.replaceAll("_", " ")}</span>
          {latency_ms !== undefined && <span>({latency_ms}ms)</span>}
        </div>)}
    </div>}
  </>;
}

function DeliverySummary({ delivered, failed, pending, success_rate: rate }: PublicStats["webhooks"]) {
  return <div className="adm-rows">
    {[
      ["Delivered", delivered, "text-chart-2"], ["Failed", failed, "text-destructive"], ["Pending", pending, ""],
    ].map(([label, value, tone]) =>
      <div key={label}><span>{label}</span><span className={"adm-rows__v " + tone}>{value}</span></div>)}
    {rate !== null && <div className="adm-rows__total">
      <span>Success Rate</span>
      <Badge variant={rate >= 95 ? "default" : rate >= 80 ? "secondary" : "destructive"}>{rate}%</Badge>
    </div>}
  </div>;
}

function DailyActivity({ days }: { days: PublicStats["records"]["daily"] }) {
  if (!days.length) return <p className="text-sm adm-secondary">No records in the past week</p>;
  const peak = Math.max(1, ...days.map(day => day.count));
  const description = days.map(day => day.date + ": " + day.count).join(", ");
  return <div className="adm-chart" style={{ ["--n" as string]: days.length }} role="img" aria-label={description}>
    {days.map(({ date, count }) => {
      const height = Math.max(2, count * 100 / peak) + "%";
      return <div key={date} className={count ? "adm-chart__col" : "adm-chart__col is-zero"}>
        <span className="adm-chart__v">{count}</span>
        <span className="adm-chart__bar" style={{ height }} />
        <span className="adm-chart__d">{date.slice(5)}</span>
      </div>;
    })}
  </div>;
}

function DashboardHeading({ updated, uptime }: { updated?: string; uptime: string | null }) {
  const facts = [["Last updated", updated && new Date(updated).toLocaleTimeString()], ["Server uptime", uptime]];
  return <div className="adm-hero">
    <div className="adm-wrap adm-hero__in">
      <div>
        <div className="pv-eyebrow">Operations · live</div>
        <h1 className="pv-display adm-hero__t">Platform Statistics</h1>
        <p className="pv-lede adm-hero__p">Real-time metrics for kallido.xyz</p>
      </div>
      {updated && <dl className="adm-hero__facts">
        {facts.map(([key, value]) => value && <div key={key}><dt>{key}</dt><dd className="pv-stat">{value}</dd></div>)}
      </dl>}
    </div>
  </div>;
}

function useOperatorQuery<T>(endpoint: string, enabled: boolean) {
  return useQuery<T>({ queryKey: [endpoint], enabled, retry: false });
}

export default function AdminDashboard() {
  const { isAuthenticated } = useWalletAuth();

  const { data: stats, isLoading: statsLoading } = useQuery<PublicStats>({
    queryKey: ["/v1/stats"],
  });

  const { data: health, isLoading: healthLoading } = useQuery<HealthData>({
    queryKey: ["/v1/health"],
  });

  const { data: authData } = useQuery<{ isAdmin?: boolean }>({
    queryKey: ["/api/auth/me"],
    enabled: isAuthenticated,
  });

  const isAdmin = isAuthenticated && !!authData?.isAdmin;

  const { data: trafficSources } = useOperatorQuery<TrafficSources>("/api/admin/traffic-sources", isAdmin);

  const { data: utmStats } = useOperatorQuery<UtmStats>("/api/admin/utm-stats", isAdmin);

  const { data: adminStats } = useOperatorQuery<AdminStats>("/api/admin/stats", isAdmin);

  const { data: conversionFunnel } = useOperatorQuery<ConversionFunnelData>("/api/admin/conversion-funnel", isAdmin);

  const { data: rateLimitStats, isError: rateLimitError } = useOperatorQuery<RateLimitStats>("/api/admin/rate-limit-stats?top=10", isAdmin);

  const { data: proposedIncidents } = useQuery<ProposedIncidentsData>({
    queryKey: ["/api/admin/incidents/proposed"],
    retry: false,
    enabled: isAdmin,
  });

  const pendingIncidentCount = proposedIncidents?.total ?? 0;

  if (statsLoading || healthLoading) {
    return (
      <div className="adm-loading">
        <PvMark className="adm-loading__mark" />
        <span className="adm-loading__bar" aria-hidden="true"><span /></span>
        <p className="pv-mono-caps">Loading platform statistics...</p>
      </div>
    );
  }

  const agentRecords = stats ? (stats.records.by_source.api || 0) + (stats.records.by_source.trial || 0) : 0;
  const uptime = health ? formatUptime(health.uptime_seconds) : null;

  return (
    <div className="adm">
      <header className="adm-top">
        <div className="adm-wrap adm-top__in">
          <div className="adm-top__brand">
            <Link href="/" className="adm-top__back" aria-label="Back to home">
              <ArrowLeft />
            </Link>
            <PvMark className="adm-top__mark" />
            <nav aria-label="Breadcrumb" className="adm-top__crumbs">
              <b>Kallido</b><span aria-hidden="true">/</span><span aria-current="page">Operations</span>
            </nav>
          </div>
          <div className="adm-top__side">
            {health && <HealthStatusIndicator status={health.status} />}
            {isAdmin && pendingIncidentCount > 0 && (
              <div className="adm-alert">
                <ShieldAlert />
                <span className="zo-t">
                  {pendingIncidentCount} incident{pendingIncidentCount !== 1 ? "s" : ""} need review
                </span>
              </div>
            )}
          </div>
        </div>
      </header>

      <main id="main-content" tabIndex={-1}>
        <DashboardHeading updated={stats?.generated_at} uptime={uptime} />

        {stats && (
          <div className="adm-wrap adm-body">
            <AdminSection num="01" title="Records" label="Platform summary" note={`${stats.records.month.toLocaleString("en-US")} in last 30 days`}>
              <div className="adm-strip">
                <StatCard
                  title="Total records"
                  value={stats.records.total}
                  subtitle={`${stats.records.last_24h} in last 24h`}
                  icon={FileCheck}
                />
                <MetricTile

                  label="Last 7 Days"
                  value={stats.records.week.toLocaleString("en-US")}
                  icon={<TrendingUp />}
                  note={<TrendIndicator current={stats.records.week} previous={stats.records.previous_week} />}
                />
                <StatCard
                  title="Agent anchors"
                  value={agentRecords}
                  subtitle={stats.records.total > 0 ? `${Math.round(agentRecords / stats.records.total * 100)}% of total` : "No records yet"}
                  icon={Bot}
                />
                <StatCard
                  title="Individual anchors"
                  value={stats.records.by_source.user || 0}
                  subtitle={stats.records.total > 0 ? `${Math.round((stats.records.by_source.user || 0) / stats.records.total * 100)}% of total` : "No records yet"}
                  icon={User}
                />
                <MetricTile

                  label="Live"
                  live
                  value={stats.records.last_5m.toLocaleString("en-US")}
                  icon={<Zap />}
                  note="Records in the past five minutes"
                />
              </div>
            </AdminSection>

            <AdminSection num="02" title="Audience" label="Audience summary">
              <Audience traffic={stats.traffic} agents={stats.agents} />
              <div className="adm-grid adm-grid--2">
                {stats.traffic && (
                  <Card>
                    <CardHeader className="flex flex-row items-center justify-between gap-2">
                      <CardTitle>Audience</CardTitle>
                      <User className="h-4 w-4 adm-secondary" />
                    </CardHeader>
                    <CardContent>
                      <div className="adm-meters">
                        {(["Humans", "Agents"] as const).map(label => {
                          const { human_visitors, agent_visitors } = stats.traffic!;
                          const human = label === "Humans";
                          return <Meter key={label} label={label} icon={human ? <User /> : <Bot />}
                            value={human ? human_visitors : agent_visitors} total={human_visitors + agent_visitors}
                            tone={human ? "ok" : "accent"} />;
                        })}
                      </div>
                    </CardContent>
                  </Card>
                )}

                <Card>
                  <CardHeader className="flex flex-row items-center justify-between gap-2">
                    <CardTitle>Record source</CardTitle>
                    <Target className="h-4 w-4 adm-secondary" />
                  </CardHeader>
                  <CardContent>
                    {(() => {
                      const src = adminStats?.records.by_source ?? stats.records.by_source;
                      const total = (adminStats?.records.total ?? stats.records.total) || 1;
                      return (
                        <div className="adm-meters">
                          <Meter label="API / Agent" icon={<Bot />} value={src.api || 0} total={total} tone="accent" />
                          <Meter label="Trial" icon={<Bot />} value={src.trial || 0} total={total} tone="warn" />
                          <Meter label="Humans" icon={<User />} value={src.user || 0} total={total} tone="ok" />
                        </div>
                      );
                    })()}
                  </CardContent>
                </Card>
              </div>
            </AdminSection>

            <AdminSection num="03" title="Chain & delivery" label="Blockchain and webhook delivery">
              <div className="adm-grid adm-grid--4">
                <Card>
                  <CardHeader className="flex flex-row items-center justify-between gap-2">
                    <CardTitle>Blockchain Status</CardTitle>
                    <Activity className="h-4 w-4 adm-secondary" />
                  </CardHeader>
                  <CardContent>
                    <div className="adm-rows">
                      <div className="flex items-center justify-between">
                        <span className="text-sm adm-secondary flex items-center gap-2">
                          <CheckCircle2 className="adm-ok h-3 w-3" /> Verified
                        </span>
                        <StatusIndicator status="verified" className="font-medium">{stats.records.by_status.confirmed || 0}</StatusIndicator>
                      </div>
                      <div className="flex items-center justify-between">
                        <span className="text-sm adm-secondary flex items-center gap-2">
                          <Clock className="adm-wait h-3 w-3" /> Pending
                        </span>
                        <StatusIndicator status="pending" className="font-medium">{stats.records.by_status.pending || 0}</StatusIndicator>
                      </div>
                      <div className="flex items-center justify-between">
                        <span className="text-sm adm-secondary flex items-center gap-2">
                          <XCircle className="adm-error h-3 w-3" /> Failed
                        </span>
                        <StatusIndicator status="failed" className="font-medium">{stats.records.by_status.failed || 0}</StatusIndicator>
                      </div>
                    </div>
                  </CardContent>
                </Card>

                <Card>
                  <CardHeader className="flex flex-row items-center justify-between gap-2">
                    <CardTitle>Blockchain Latency</CardTitle>
                    {health ? <HealthStatusIndicator status={health.status} /> : <Activity className="h-4 w-4 adm-secondary" />}
                  </CardHeader>
                  <CardContent>
                    <Latency chain={stats.blockchain} health={health} />
                  </CardContent>
                </Card>

                <Card>
                  <CardHeader className="flex flex-row items-center justify-between gap-2">
                    <CardTitle>Webhook Delivery</CardTitle>
                    <Webhook className="h-4 w-4 adm-secondary" />
                  </CardHeader>
                  <CardContent>
                    <DeliverySummary {...stats.webhooks} />
                  </CardContent>
                </Card>

                <Card>
                  <CardHeader className="flex flex-row items-center justify-between gap-2">
                    <CardTitle>Daily Activity (7d)</CardTitle>
                    <FileCheck className="h-4 w-4 adm-secondary" />
                  </CardHeader>
                  <CardContent>
                    <DailyActivity days={adminStats?.records.daily ?? stats.records.daily} />
                  </CardContent>
                </Card>
              </div>
            </AdminSection>

            {isAdmin && (
              <AdminSection num="04" title="Operations" label="Admin operations" note="Admin only">
                <div className="adm-stack">
                  <ProposedIncidentsCard data={proposedIncidents} isAdmin={isAdmin} />
                  <FailedRecordCallbacksCard />
                  <OnboardingFunnelCard data={stats.periods} />
                  <ConversionFunnelCard data={conversionFunnel} />
                  <TrafficSourcesCard data={trafficSources} />
                  <UtmCampaignCard data={utmStats} />
                  <RateLimitActivityCard data={rateLimitStats} isError={rateLimitError} />
                </div>
              </AdminSection>
            )}

            <div className="adm-foot">
              <p>Last updated: {new Date(stats.generated_at).toLocaleString()}</p>
            </div>
          </div>
        )}
      </main>
    </div>
  );
}

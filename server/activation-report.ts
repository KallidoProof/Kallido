import { sql } from "drizzle-orm";
import { db } from "./db";
import {
  getSharedConversionTelemetryWriteFailureStats,
  CONVERSION_TELEMETRY_FAILURE_HEALTH_WINDOW_MS,
} from "./metrics";
import { columns, counters, windowFilter } from "./traffic-reports";
import { utcIso } from "./utc";

const days = 30;
const minimum = 10;
const direct = "direct / unknown";
const recent = windowFilter(days);
const clicked = sql`stage = 'cta' AND outcome = 'clicked'`;
const stages = {
  scenario_selected: sql`${clicked} AND event_type LIKE '%:scenario_%'`,
  primary_cta_clicked: sql`${clicked} AND event_type NOT LIKE '%:scenario_%'`,
  registered: sql`stage = 'registration' AND outcome = 'success' AND http_class = '2xx'`,
  first_record: sql`event_type = 'first_record_verified'`,
  second_record: sql`event_type = 'external_agent_second_record_verified'`,
};
const order = Object.keys(stages) as (keyof typeof stages)[];
const transitions = order.slice(1).map((to, i) => ({ from: order[i], to, key: "step_" + i }));
const outcomes = {
  registrations: stages.registered,
  successful_records: sql`stage = 'record' AND outcome = 'success' AND http_status = 201`,
};
const activity = [
  { key: "events", sql: sql`count(*)::int` },
  { key: "visitors", sql: sql`count(distinct visitor_key)::int` },
  ...counters({ unlinked_events: sql`visitor_key IS NULL` }),
];
const totals = [
  ...activity,
  ...counters({ unlinked_api_events: sql`visitor_key IS NULL AND traffic_segment = 'api_client'` }),
  ...counters({
    cta_views: sql`stage = 'cta' AND outcome = 'seen'`, cta_clicks: clicked,
    primary_cta_clicks: stages.primary_cta_clicked, scenario_engagements: stages.scenario_selected,
    ...outcomes, first_record_visitors: stages.first_record, repeat_record_visitors: stages.second_record,
  }, sql`distinct visitor_key`),
];

function cohortQuery(campaign: boolean) {
  // Attribute each transition to its starting segment, even when the next event arrives elsewhere.
  const first = columns(order.map(key => ({
    key, sql: sql`min(created_at) FILTER (WHERE ${stages[key]})`,
  })));
  const last = columns(transitions.map(({ to }) => ({
    key: to, sql: sql`max(created_at) FILTER (WHERE ${stages[to]})`,
  })));
  const counts = columns([
    ...order.map(key => ({ key, sql: sql`count(f.${sql.identifier(key)})::int` })),
    ...transitions.map(({ key, from, to }) => ({
      key, sql: sql`count(*) FILTER (WHERE f.${sql.identifier(from)} < l.${sql.identifier(to)})::int`,
    })),
  ]);
  const group = sql.identifier(campaign ? "campaign_source" : "traffic_segment");
  const starts = campaign ? sql`
    WITH eligible AS (SELECT * FROM events WHERE traffic_segment IN ('human_browser', 'declared_agent')),
    touch AS (
      SELECT DISTINCT ON (visitor_key) visitor_key, utm_source AS original_source FROM eligible
      WHERE nullif(btrim(utm_source), '') IS NOT NULL ORDER BY visitor_key, created_at
    )
    SELECT coalesce(lower(btrim(original_source)), ${direct}) AS campaign_source, visitor_key,
      max(original_source) AS original_source, ${first}
    FROM eligible LEFT JOIN touch USING (visitor_key) GROUP BY 1, visitor_key
  ` : sql`
    SELECT CASE grouping(traffic_segment) WHEN 1 THEN 'all' ELSE traffic_segment END AS traffic_segment,
      visitor_key, ${first} FROM events
    GROUP BY GROUPING SETS ((traffic_segment, visitor_key), (visitor_key))
  `;
  const attribution = campaign ? sql`
    coalesce(array_agg(distinct original_source ORDER BY original_source)
      FILTER (WHERE original_source IS NOT NULL), ARRAY[]::text[]) AS original_sources,
    count(coalesce(f.scenario_selected, f.primary_cta_clicked))::int AS entry_visitors,
  ` : sql``;
  return sql`WITH events AS (
    SELECT * FROM conversion_events WHERE ${recent} AND visitor_key IS NOT NULL
  ), f AS (${starts}), l AS (SELECT visitor_key, ${last} FROM events GROUP BY visitor_key)
  SELECT ${group}, ${attribution} ${counts} FROM f JOIN l USING (visitor_key)
  GROUP BY ${group} ORDER BY ${group}`;
}

type Row = Record<string, unknown>;
type Loss = { from_visitors: number; lost_visitors: number };
const count = (row: Row, key: string) => Number(row[key] ?? 0);
const percent = (n: number, base: number) => base ? Math.round((n / base) * 1000) / 10 : null;

function compareLoss(a: Loss, b: Loss) {
  return b.lost_visitors / b.from_visitors - a.lost_visitors / a.from_visitors
    || b.lost_visitors - a.lost_visitors;
}

function worst<T extends { largest_drop_off: Loss | null }>(items: T[]) {
  return items.filter(item => item.largest_drop_off)
    .sort((a, b) => compareLoss(a.largest_drop_off!, b.largest_drop_off!))[0] ?? null;
}

function review(row: Row, traffic_segment: string) {
  const visitors = (key: string) => count(row, key);
  const comparable = !["api_client", "crawler_scanner"].includes(traffic_segment)
    && (visitors(order[0]) > 0 || visitors(order[1]) > 0);
  const steps = transitions.map(({ from, to, key }) => {
    const base = visitors(from);
    const converted = visitors(key);
    const lost = base - converted;
    return {
      from_stage: from, to_stage: to, from_visitors: base, to_visitors: visitors(to),
      converted_visitors: converted, lost_visitors: lost,
      conversion_rate: percent(converted, base), drop_off_rate: percent(lost, base),
    };
  });
  const drops = comparable ? steps.filter(step => step.from_visitors > 0).sort(compareLoss) : [];
  const top = drops.find(step => step.from_visitors >= minimum);
  return {
    traffic_segment,
    stages: order.map((stage, i) => ({
      stage, visitors: visitors(stage), from_previous: i ? visitors(order[i - 1]) : null,
    })),
    cohort_transitions: steps, largest_drop_off: top ?? null,
    low_confidence_drop_off: drops.find(step => step.from_visitors < minimum) ?? null,
    recommendation_sample_size: top?.from_visitors ?? Math.max(0, ...drops.map(d => d.from_visitors)),
  };
}

function campaignReview(row: Row) {
  const { traffic_segment, largest_drop_off, ...details } = review(row, "campaign");
  const entry_visitors = count(row, "entry_visitors");
  const eligible = entry_visitors >= minimum && !!largest_drop_off;
  return {
    campaign_source: String(row.campaign_source || direct),
    original_sources: Array.isArray(row.original_sources) ? row.original_sources : [],
    entry_visitors, recommendation_eligible: eligible, ...details,
    largest_drop_off: eligible ? largest_drop_off : null,
  };
}

function analysis(rows: Row[], sources: Row[], totalEvents: number) {
  const segments = rows.filter(r => r.traffic_segment !== "all").map(r => review(r, String(r.traffic_segment)));
  const campaigns = sources.map(campaignReview);
  const segment = worst(segments);
  const drop = segment?.largest_drop_off;
  const message = !totalEvents
    ? "No published conversion traffic is recorded in this window. Republish with analytics enabled, then review after at least 7 complete days."
    : drop ? "Review the largest qualifying transition drop before changing the product."
    : `No comparable transition has ${minimum} starting visitors yet. Wait for more traffic before changing the product.`;
  return {
    window_days: days, minimum_transition_visitors: minimum,
    counting_model: {
      stage_totals: "directional_distinct_identified_browsers",
      conversions: "same_browser_cookie_adjacent_stages_in_order", sequence_window_days: days,
      transition_attribution: "upstream_traffic_segment",
      unlinked_activity: "events_only_excluded_from_visitors_and_transitions",
    },
    stage_order: order, overall: review(rows.find(r => r.traffic_segment === "all") ?? {}, "all"),
    by_traffic_segment: segments, largest_segment_drop_off: segment,
    campaign_attribution: { model: "first_touch_30d", missing_source_label: direct, minimum_entry_visitors: minimum },
    by_utm_source: campaigns, largest_campaign_drop_off: worst(campaigns),
    recommendation: {
      status: !totalEvents ? "awaiting_traffic" : drop ? "ready" : "low_confidence",
      message, minimum_sample_size: minimum,
      sample_size: drop?.from_visitors ?? Math.max(0, ...segments.map(s => s.recommendation_sample_size)),
      hypothesis: drop ? `Test only the ${segment!.traffic_segment} ${drop.from_stage} → ${drop.to_stage} transition; keep SEO, pricing, branding, and feature scope unchanged.` : null,
    },
  };
}

export async function activationReport() {
  const [daily, summary, segments, campaigns, week] = await Promise.all([
    db.execute(sql`SELECT date(created_at AT TIME ZONE 'UTC') AS date, stage, outcome, http_class, traffic_segment,
      ${columns(activity)} FROM conversion_events WHERE ${recent}
      GROUP BY 1,2,3,4,5 ORDER BY 1 DESC,2,3,4,5`),
    db.execute(sql`SELECT ${columns(totals)}, min(created_at) AS first_event_at, max(created_at) AS last_event_at,
      count(*) FILTER (WHERE created_at >= now() - interval '24 hours')::int AS events_last_24h
      FROM conversion_events WHERE ${recent}`),
    db.execute(cohortQuery(false)), db.execute(cohortQuery(true)),
    db.execute(sql`SELECT ${columns(counters(outcomes))} FROM conversion_events
      WHERE ${windowFilter(7, sql`current_date`)} AND created_at < current_date`),
  ]);
  const { recent_failures, window_minutes, last_failure_at, storage_unavailable } =
    await getSharedConversionTelemetryWriteFailureStats(CONVERSION_TELEMETRY_FAILURE_HEALTH_WINDOW_MS);
  const lastWeek = week.rows[0];
  const alerts: { severity: "warning"; condition: string; message: string }[] = [];
  function warn(condition: string, message: string) {
    alerts.push({ severity: "warning", condition, message });
  }
  if (!count(lastWeek, "registrations"))
    warn("no_registration_7d", "No successful agent registration in the last 7 complete days.");
  if (!count(lastWeek, "successful_records"))
    warn("no_successful_record_7d", "No new record (HTTP 201) in the last 7 complete days.");
  if (storage_unavailable)
    warn("conversion_telemetry_health_unavailable", "Conversion telemetry write health could not be checked across instances. Funnel data may be incomplete.");
  if (recent_failures)
    warn("conversion_telemetry_write_failures", `Conversion telemetry failed to write ${recent_failures} time(s) in the last ${window_minutes} minutes. Funnel data may be incomplete.`);

  const row = summary.rows[0];
  const events = count(row, "events");
  return {
    timezone: "UTC", window_days: days, rows: daily.rows,
    totals: Object.fromEntries(totals.map(({ key }) => [key, count(row, key)])),
    last_7_complete_days: lastWeek,
    collection: {
      confirmed: events > 0, events_in_window: events, events_last_24h: count(row, "events_last_24h"),
      first_event_at: utcIso(row.first_event_at), last_event_at: utcIso(row.last_event_at),
      telemetry_write_health: {
        status: storage_unavailable ? "unknown" : recent_failures ? "warning" : "healthy",
        recent_failures, last_failure_at, window_minutes,
      },
    },
    activation_review: analysis(segments.rows, campaigns.rows, events),
    alerts, generated_at: new Date().toISOString(),
  };
}

import { sql } from "drizzle-orm";
import { db } from "./db";
import { getMetrics } from "./metrics";
import { traffic, columns, counters, windowFilter } from "./traffic-reports";
import { trialWindows, type FunnelWindow } from "@shared/admin-stats";
import { getAlertConfig, getRateLimitAlertConfig, getTrackRecordSnapshotWriteHealth } from "./alerts";

async function readRecordSummary() {
  const sourceBreakdown = await db.execute(sql`
    SELECT
      COUNT(*) FILTER (WHERE c.auth_method IN ('api_key', 'x402', 'commerce') AND (u.is_trial IS NOT TRUE OR u.id IS NULL)) as api_records,
      COUNT(*) FILTER (WHERE u.is_trial IS TRUE AND (c.auth_method IS NULL OR c.auth_method != 'onboarding')) as trial_records,
      COUNT(*) FILTER (WHERE (u.is_trial IS NOT TRUE OR u.id IS NULL) AND (c.auth_method IS NULL OR c.auth_method NOT IN ('api_key', 'x402', 'commerce', 'onboarding'))) as user_records
    FROM anchors c
    LEFT JOIN users u ON c.user_id = u.id
    WHERE (c.auth_method IS NULL OR c.auth_method != 'onboarding')
  `);
  const src = (sourceBreakdown.rows[0] as Record<string, string>) || {};
  const apiRecords = parseInt(src.api_records || "0");
  const trialRecords = parseInt(src.trial_records || "0");
  const userRecords = parseInt(src.user_records || "0");

  const webhookStats = await db.execute(sql`
    SELECT
      COUNT(*) FILTER (WHERE webhook_status = 'delivered') as delivered,
      COUNT(*) FILTER (WHERE webhook_status = 'failed') as failed,
      COUNT(*) FILTER (WHERE webhook_status = 'pending') as pending,
      COUNT(*) FILTER (WHERE webhook_url IS NOT NULL) as total
    FROM anchors
  `);

  const wh = (webhookStats.rows[0] as Record<string, string>) || {};
  const whTotal = parseInt(wh.total || "0");
  const whDelivered = parseInt(wh.delivered || "0");

  const statusBreakdown = await db.execute(sql`
    SELECT chain_status, COUNT(*) as count
    FROM anchors
    WHERE (auth_method IS NULL OR auth_method != 'onboarding')
    GROUP BY chain_status
  `);

  const byStatus: Record<string, number> = {};
  for (const row of statusBreakdown.rows as Array<Record<string, string>>) {
    byStatus[row.chain_status || "unknown"] = parseInt(row.count);
  }

  const dailyRecords = await db.execute(sql`
    SELECT DATE(created_at) as day, COUNT(*) as count
    FROM anchors
    WHERE created_at >= NOW() - INTERVAL '7 days'
      AND (auth_method IS NULL OR auth_method != 'onboarding')
    GROUP BY DATE(created_at)
    ORDER BY day DESC
  `);


  const bySource = { api: apiRecords, trial: trialRecords, user: userRecords };
  const daily = dailyRecords.rows.map(row => ({ date: row.day, count: Number(row.count) }));
  const webhooks = {
    total: whTotal, delivered: whDelivered, failed: Number(wh.failed), pending: Number(wh.pending),
    success_rate: whTotal ? Math.round(100 * whDelivered / whTotal) : null,
  };
  return { bySource, byStatus, daily, webhooks };
}

export async function trialPeriods(now: Date, accountIds?: string[]) {
  const end = now.toISOString();
  const periods = await Promise.all((Object.keys(trialWindows) as FunnelWindow[]).map(async key => {
    const days = trialWindows[key];
    const from = days ? new Date(now.getTime() - days * 86_400_000).toISOString() : null;
    const previousFrom = days ? new Date(now.getTime() - 2 * days * 86_400_000).toISOString() : null;
    const counts = await db.execute(sql`
      SELECT CASE WHEN ${from}::timestamp IS NULL OR u.created_at >= ${from}::timestamp
                  THEN 'current' ELSE 'previous' END AS period,
             count(*) AS registrations,
             count(*) FILTER (WHERE u.trial_used >= 1 AND EXISTS (
               SELECT 1 FROM anchors a WHERE a.user_id = u.id AND a.auth_method != 'onboarding'
             )) AS converted
      FROM users u WHERE u.is_trial
        ${accountIds ? accountIds.length ? sql`AND u.id IN (${sql.join(accountIds.map(id => sql`${id}`), sql`, `)})` : sql`AND FALSE` : sql``}
        AND u.created_at < ${end}::timestamp
        AND (${previousFrom}::timestamp IS NULL OR u.created_at >= ${previousFrom}::timestamp)
      GROUP BY 1
    `);
    function funnel(period: string) {
      const row = counts.rows.find(item => item.period === period);
      const registrations = Number(row?.registrations ?? 0);
      const converted = Number(row?.converted ?? 0);
      return { registrations, converted, conversion_rate: registrations ? Math.round(converted * 1000 / registrations) / 10 : null };
    }
    return { key, from, to: end, funnel: funnel("current"), previous: days ? funnel("previous") : null };
  }));
  return periods;
}

async function commonStats() {
  const now = new Date();
  const [series, summary, periods] = await Promise.all([
    db.execute(sql`SELECT ${columns(counters({
      total: sql`TRUE`, last_24h: sql`created_at >= now() - interval '24 hours'`,
      last_5m: sql`created_at >= now() - interval '5 minutes'`,
      week: windowFilter(trialWindows["7d"]), month: windowFilter(trialWindows["30d"]),
      previous_week: sql`${windowFilter(14)} AND NOT (${windowFilter(7)})`,
    }))} FROM anchors WHERE auth_method IS DISTINCT FROM 'onboarding'`),
    readRecordSummary(), trialPeriods(now),
  ]);
  const { avg_latency_ms, last_known_latency_at, last_known_latency_ms, total_success,
    total_failed, last_success_at } = getMetrics().transactions;
  return {
    generated_at: now.toISOString(), periods, webhooks: summary.webhooks,
    records: { ...series.rows[0], by_source: summary.bySource, by_status: summary.byStatus, daily: summary.daily },
    blockchain: { avg_latency_ms, last_known_latency_at, last_known_latency_ms, total_success, total_failed, last_success_at },
  };
}

async function publicReport() {
  const [stats, sources, accounts] = await Promise.all([
    commonStats(), traffic(0),
    db.execute(sql`SELECT count(DISTINCT k.user_id) FILTER (WHERE k.request_count > 0)::int AS unique_active,
      count(*)::int AS total_api_keys,
      (SELECT count(*)::int FROM users WHERE is_trial) AS trial_agents,
      (SELECT coalesce(sum(trial_used), 0)::int FROM users WHERE is_trial) AS trial_records_used
      FROM api_keys k JOIN users u ON k.user_id = u.id WHERE k.is_active AND u.is_trial IS NOT TRUE`),
  ]);
  const { total_visits, total_unique_ips, human_visitors, agent_visitors, ...sources_summary } = sources.summary;
  return { ...stats, agents: accounts.rows[0], traffic: {
    total_visits, unique_ips: total_unique_ips, human_visitors, agent_visitors, sources_summary,
    sources: sources.rows.map(({ first_seen, last_seen, ...row }) => row),
  } };
}

let cached: { until: number; report: ReturnType<typeof publicReport> } | undefined;
export function publicStats() {
  if (cached && cached.until > Date.now()) return cached.report;
  const report = publicReport().catch(error => {
    if (cached?.report === report) cached = undefined;
    throw error;
  });
  cached = { until: Date.now() + 60_000, report };
  return report;
}

export async function operatorStats() {
  const [stats, keys] = await Promise.all([
    commonStats(),
    db.execute(sql`SELECT count(*)::int AS total_active,
      count(*) FILTER (WHERE last_used_at >= now() - interval '24 hours')::int AS active_last_24h
      FROM api_keys WHERE is_active`),
  ]);
  const metrics = getMetrics();
  return { ...stats, api_keys: keys.rows[0], txAlerts: getAlertConfig(),
    blockchain: { ...stats.blockchain, last_failed_at: metrics.transactions.last_failed_at },
    rateLimitFailOpen: { ...metrics.rate_limit_fail_open, alert_config: getRateLimitAlertConfig() },
    trustSnapshotWrite: getTrackRecordSnapshotWriteHealth(),
  };
}

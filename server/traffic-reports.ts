import { sql, type SQL } from "drizzle-orm";
import { db } from "./db";
import { utcIso } from "./utc";

type Metric = { key: string; sql: SQL };
export function columns(metrics: Metric[]) {
  return sql.join(metrics.map(m => sql`${m.sql} AS ${sql.identifier(m.key)}`), sql`, `);
}

export function counters(filters: Record<string, SQL>, target = sql`*`): Metric[] {
  return Object.entries(filters).map(([key, condition]) => ({
    key, sql: sql`count(${target}) FILTER (WHERE ${condition})::int`,
  }));
}

export function windowFilter(days: number, end = sql`now()`, field = sql`created_at`) {
  return days ? sql`${field} >= ${end} - (interval '1 day' * ${days})` : sql`TRUE`;
}

const visitFields = [
  { key: "visits", sql: sql`count(*)` },
  { key: "unique_ips", sql: sql`count(distinct ip_hash)` },
];
const seen = [
  { key: "first_seen", sql: sql`min(v.created_at)` },
  { key: "last_seen", sql: sql`max(v.created_at)` },
];

function sourceCounts(prefix: string, filter = sql`TRUE`) {
  return visitFields.map(m => ({ key: prefix + m.key, sql: sql`${m.sql} FILTER (WHERE ${filter})` }));
}

function visitStats({ first_seen, last_seen, ...metrics }: Record<string, unknown>) {
  return { first_seen: utcIso(first_seen), last_seen: utcIso(last_seen), ...counts(metrics) };
}

const networks: Record<string, string> = {
  "bing.com": "Bing",
  "duckduckgo.com": "DuckDuckGo",
  "baidu.com": "Baidu",
  "ecosia.org": "Ecosia",
  "brave.com": "Brave Search",
  "kagi.com": "Kagi",
  "perplexity.ai": "Perplexity",
  "chatgpt.com": "ChatGPT",
  "openai.com": "ChatGPT",
  "claude.ai": "Claude",
  "anthropic.com": "Claude",
  "gemini.google.com": "Gemini",
  "twitter.com": "Twitter / X",
  "x.com": "Twitter / X",
  "t.co": "Twitter / X",
  "linkedin.com": "LinkedIn",
  "lnkd.in": "LinkedIn",
  "facebook.com": "Facebook",
  "fb.me": "Facebook",
  "instagram.com": "Instagram",
  "reddit.com": "Reddit",
  "news.ycombinator.com": "Hacker News",
  "github.com": "GitHub",
  "stackoverflow.com": "Stack Overflow",
  "medium.com": "Medium",
  "dev.to": "DEV.to",
  "substack.com": "Substack",
  "youtube.com": "YouTube",
  "youtu.be": "YouTube",
  "tiktok.com": "TikTok",
  "discord.com": "Discord",
  "t.me": "Telegram",
  "telegram.org": "Telegram",
  "slack.com": "Slack",
  "coingecko.com": "CoinGecko",
  "coinmarketcap.com": "CoinMarketCap"
};
function network(host: string) {
  const labels = host.toLowerCase().split(".");
  while (labels.length > 1) {
    const suffix = labels.join(".");
    if (Object.hasOwn(networks, suffix)) return networks[suffix];
    if (["google", "yahoo", "yandex"].includes(labels[0])) return labels[0][0].toUpperCase() + labels[0].slice(1);
    labels.shift();
  }
  return host || "Direct";
}

const counts = (row: Record<string, unknown>) => Object.fromEntries(
  Object.entries(row).map(([key, value]) => [key, Number(value ?? 0)]),
);

const attribution = sql`
  WITH first_touch AS (
    SELECT DISTINCT ON (ip_hash) ip_hash, utm_source, created_at
    FROM visits WHERE utm_source IS NOT NULL ORDER BY ip_hash, created_at
  ), signups AS (
    SELECT ft.utm_source, u.id
    FROM first_touch ft JOIN users u ON u.registration_ip_hash = ft.ip_hash
      AND u.created_at BETWEEN ft.created_at AND ft.created_at + interval '24 hours'
  )
`;

export async function campaigns() {
  const perCampaign = columns([...visitFields,
    { key: "conversions", sql: sql`coalesce(max(c.n), 0)` }, ...seen]);
  const totals = columns([
    ...sourceCounts("total_utm_", sql`utm_source IS NOT NULL`),
    { key: "total_sources", sql: sql`count(distinct utm_source)` },
    ...sourceCounts("direct_", sql`utm_source IS NULL`),
    ...sourceCounts("total_all_"),
    { key: "total_conversions", sql: sql`(SELECT count(distinct id) FROM signups)` },
  ]);
  const rows = await db.execute(sql`${attribution}
    SELECT v.utm_source, ${perCampaign} FROM visits v
    LEFT JOIN (SELECT utm_source, count(distinct id) n FROM signups GROUP BY utm_source) c
      USING (utm_source)
    WHERE v.utm_source IS NOT NULL GROUP BY v.utm_source ORDER BY visits DESC LIMIT 100`);
  const summary = await db.execute(sql`${attribution} SELECT ${totals} FROM visits`);

  return {
    generated_at: new Date().toISOString(),
    summary: counts(summary.rows[0]),
    rows: rows.rows.map(({ utm_source, ...row }) => ({ utm_source, ...visitStats(row) })),
  };
}

export async function traffic(days = 30) {
  const since = windowFilter(days);
  const byHost = columns([...visitFields,
    ...counters({ agent_visits: sql`is_agent`, human_visits: sql`NOT is_agent` }), ...seen]);
  const totals = columns([
    ...sourceCounts("referred_", sql`referrer_host IS NOT NULL`),
    { key: "unique_referrers", sql: sql`count(distinct referrer_host)` },
    ...sourceCounts("direct_", sql`referrer_host IS NULL`),
    ...counters({ agent_visitors: sql`is_agent`, human_visitors: sql`NOT is_agent` }, sql`distinct ip_hash`),
    ...sourceCounts("total_"),
  ]);
  const rows = await db.execute(sql`
    SELECT referrer_host, ${byHost} FROM visits v
    WHERE referrer_host IS NOT NULL AND ${since}
    GROUP BY referrer_host ORDER BY visits DESC LIMIT ${days ? 100 : 20}`);
  const summary = await db.execute(sql`SELECT ${totals} FROM visits WHERE ${since}`);

  return {
    window_days: days, generated_at: new Date().toISOString(), summary: counts(summary.rows[0]),
    rows: rows.rows.map(({ referrer_host, ...row }) => ({
      referrer_host, ...visitStats(row), source_label: network(String(referrer_host)),
    })),
  };
}

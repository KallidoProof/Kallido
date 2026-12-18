import { readConversionFailureTimestamps } from "./conversion-health-store";
import { readDatabaseFailures } from "./telemetry-store";
export { persistConversionTelemetryWriteFailure, claimConversionTelemetryFailureAlert,
  settleConversionTelemetryFailureAlert } from "./telemetry-store";

const started = Date.now();
const hour = 3_600_000;
const iso = (at?: number | null) => at == null ? null : new Date(at).toISOString();

class Samples<T> {
  private rows: { at: number; value: T }[] = [];
  add(value: T, at = Date.now()) {
    this.rows.push({ at, value });
    if (this.rows.length > 10_000) this.rows = this.rows.slice(-5_000);
  }
  recent(duration = hour) {
    const now = Date.now();
    this.rows = this.rows.filter(row => row.at >= now - hour);
    return this.rows.filter(row => row.at >= now - duration);
  }
}

export const CONVERSION_TELEMETRY_FAILURE_HEALTH_WINDOW_MS = 15 * 60 * 1000;
const CONVERSION_TELEMETRY_FAILURE_EVENTS_MAX_AGE_MS = 60 * 60 * 1000;
const conversionTelemetryWriteFailureEvents: number[] = [];

function retainRecent(times: number[], cutoff: number) {
  const first = times.findIndex(time => time >= cutoff);
  if (first < 0) times.length = 0;
  else if (first > 0) times.splice(0, first);
  if (times.length > 10_000) times.splice(0, times.length - 5_000);
}

function pruneConversionTelemetryWriteFailures(now: number) {
  retainRecent(conversionTelemetryWriteFailureEvents, now - CONVERSION_TELEMETRY_FAILURE_EVENTS_MAX_AGE_MS);
}

export const TRACK_RECORD_SNAPSHOT_FAILURE_WINDOW_MS = 15 * 60_000;
const trackRecordSnapshotFailureEvents: number[] = [];
let trackRecordSnapshotFailureTotal = 0;
let trackRecordSnapshotLastSuccessAt: number | null = null;

export function recordTrackRecordSnapshotWriteFailure(): void {
  const now = Date.now();
  trackRecordSnapshotFailureTotal++;
  trackRecordSnapshotFailureEvents.push(now);
  const cutoff = now - TRACK_RECORD_SNAPSHOT_FAILURE_WINDOW_MS;
  retainRecent(trackRecordSnapshotFailureEvents, cutoff);
}

export function recordTrackRecordSnapshotWriteSuccess(): void {
  trackRecordSnapshotLastSuccessAt = Date.now();
}

export function getTrackRecordSnapshotWriteStats() {
  const cutoff = Date.now() - TRACK_RECORD_SNAPSHOT_FAILURE_WINDOW_MS;
  const recentFailures = trackRecordSnapshotFailureEvents.filter(time => time >= cutoff).length;
  const lastFailure = trackRecordSnapshotFailureEvents.at(-1);
  return {
    recent_failures: recentFailures,
    total_failures: trackRecordSnapshotFailureTotal,
    last_failure_at: lastFailure === undefined ? null : new Date(lastFailure).toISOString(),
    last_success_at: trackRecordSnapshotLastSuccessAt === null ? null : new Date(trackRecordSnapshotLastSuccessAt).toISOString(),
    window_minutes: TRACK_RECORD_SNAPSHOT_FAILURE_WINDOW_MS / 60_000,
  };
}

const cleanup = { consecutive_failures: 0, last_failure_at: null as string | null, last_success_at: null as string | null };
export const getConversionTelemetryPurgeStats = () => ({ ...cleanup });
export function recordConversionTelemetryPurgeSuccess() {
  cleanup.last_success_at = iso(Date.now());
  cleanup.consecutive_failures = 0;
}
export function recordConversionTelemetryPurgeFailure() {
  cleanup.last_failure_at = iso(Date.now());
  cleanup.consecutive_failures++;
}

export function recordConversionTelemetryWriteFailure(now = Date.now()) {
  conversionTelemetryWriteFailureEvents.push(now);
  pruneConversionTelemetryWriteFailures(now);
}

export function getConversionTelemetryWriteFailureStats(windowMs = CONVERSION_TELEMETRY_FAILURE_HEALTH_WINDOW_MS) {
  const now = Date.now();
  pruneConversionTelemetryWriteFailures(now);
  const marks = conversionTelemetryWriteFailureEvents;
  return {
    window_minutes: Math.ceil(windowMs / 60_000),
    recent_failures: marks.filter(at => now - at <= windowMs).length,
    last_failure_at: marks.length ? iso(Math.max(...marks)) : null,
  };
}

export async function getSharedConversionTelemetryWriteFailureStats(windowMs = CONVERSION_TELEMETRY_FAILURE_HEALTH_WINDOW_MS) {
  const local = getConversionTelemetryWriteFailureStats(windowMs);
  const stores = await Promise.allSettled([readConversionFailureTimestamps(windowMs), readDatabaseFailures(windowMs)]);
  const result = { ...local, storage_unavailable: local.recent_failures > 0 };
  for (const store of stores) {
    if (store.status === "rejected") {
      result.storage_unavailable = true;
      continue;
    }
    result.recent_failures += store.value.recentFailures;
    const last = iso(store.value.lastFailureAt);
    if (last && last > (result.last_failure_at ?? "")) result.last_failure_at = last;
  }
  return result;
}

const emptyCounts = () => ({ check: 0, increment: 0, decrement: 0, resetKey: 0 });
type Operation = keyof ReturnType<typeof emptyCounts>;
const operations = new Samples<Operation>();
const failures = { by_op: emptyCounts(), total: 0, last_fail_open_at: null as string | null };
export function recordRateLimitFailOpen(op: Operation) {
  operations.add(op);
  failures.by_op[op]++;
  failures.total++;
  failures.last_fail_open_at = iso(Date.now());
}
export function getRateLimitFailOpenStats() {
  return { ...failures, by_op: { ...failures.by_op } };
}
export function getRateLimitFailOpenEventsInWindow(windowMs: number) {
  const rows = operations.recent(windowMs);
  const by_op = emptyCounts();
  for (const { value } of rows) by_op[value]++;
  return { total: rows.length, by_op };
}

const writes = new Samples<number | null>();
const totals = { total_success: 0, total_failed: 0, total_retries: 0 };
let latest: { at: number; latency: number } | undefined;
export function recordTransaction(success: boolean, latencyMs: number, _type: "anchor" = "anchor") {
  const at = Date.now();
  writes.add(success ? latencyMs : null, at);
  if (success) latest = { at, latency: latencyMs };
  totals[success ? "total_success" : "total_failed"]++;
}
export function recordRetry() { totals.total_retries++; }
export function getUptimeSeconds() { return Math.floor((Date.now() - started) / 1000); }

function summarize(rows: ReturnType<typeof writes.recent>) {
  const values = rows.flatMap(({ value }) => value === null ? [] : [value]).sort((a, b) => a - b);
  const n = values.length;
  const rank = (fraction: number) => values[Math.ceil(n * fraction) - 1] ?? null;
  return {
    sample_size: n, window_minutes: hour / 60_000,
    min_ms: values[0] ?? null, max_ms: values.at(-1) ?? null,
    avg_ms: n ? Math.round(values.reduce((sum, ms) => sum + ms, 0) / n) : null,
    p50_ms: rank(.5), p95_ms: rank(.95), p99_ms: rank(.99),
  };
}
export const getLatencyPercentiles = () => summarize(writes.recent());
export function getMetrics() {
  const rows = writes.recent();
  const latency = summarize(rows);
  const last = (ok: boolean) => iso(rows.filter(row => (row.value !== null) === ok).at(-1)?.at);
  return {
    start_time: iso(started)!, uptime_seconds: getUptimeSeconds(),
    conversion_telemetry: { ...getConversionTelemetryWriteFailureStats(), retention_cleanup: getConversionTelemetryPurgeStats() },
    rate_limit_fail_open: getRateLimitFailOpenStats(),
    transactions: {
      ...totals, total_recorded: rows.length,
      last_success_at: last(true), last_failed_at: last(false),
      last_known_latency_at: iso(latest?.at), last_known_latency_ms: latest?.latency ?? null,
      latency_percentiles: latency, avg_latency_ms: latency.avg_ms,
    },
  };
}

type StoredLatency = { blockchainLatencyMs: number | null; createdAt: Date | null };
export function bootstrapMetricsFromDb(recentRecords: StoredLatency[], latestEver: StoredLatency | null = null) {
  const samples = recentRecords.flatMap(({ blockchainLatencyMs, createdAt }) =>
    blockchainLatencyMs == null || !createdAt ? [] : [{ at: createdAt.getTime(), latency: blockchainLatencyMs }]);
  samples.sort((a, b) => a.at - b.at);
  const cutoff = Date.now() - hour;
  for (const { at, latency } of samples) if (at >= cutoff) writes.add(latency, at);
  latest ??= latestEver?.createdAt && latestEver.blockchainLatencyMs != null
    ? { at: latestEver.createdAt.getTime(), latency: latestEver.blockchainLatencyMs } : samples.at(-1);
}

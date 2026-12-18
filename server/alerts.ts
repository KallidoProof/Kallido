import { ALERT_COOLDOWN_MS } from "./limits";
import { logger } from "./logger";
import { db, pool } from "./db";
import { sql } from "drizzle-orm";
import { checkAndAlert as checkAndAlertRateLimitImpl } from "./rateLimitAlerts";
import { alertRequest } from "./webhookHeaders";
import { getTrackRecordSnapshotWriteStats, recordTrackRecordSnapshotWriteFailure, recordTrackRecordSnapshotWriteSuccess } from "./metrics";

export { getRateLimitAlertConfig } from "./rateLimitAlerts";
export const checkAndAlertRateLimit = checkAndAlertRateLimitImpl;

async function sendAlertWebhook(
  webhookUrl: string,
  alertType: string,
  payload: unknown,
  deliveryId?: string,
): Promise<boolean> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 10000);
  try {
    const response = await fetch(webhookUrl, {
      method: "POST",
      ...alertRequest(payload, deliveryId),
      signal: controller.signal,
    });
    clearTimeout(timeout);
    if (!response.ok) {
      logger.error("Alert webhook delivery failed", {
        component: "alerts",
        alertType,
        status: response.status,
      });
    }
    return response.ok;
  } catch (err: any) {
    clearTimeout(timeout);
    logger.error("Alert webhook network error", {
      component: "alerts",
      alertType,
      error: err instanceof Error ? err.name : "unknown",
    });
    return false;
  }
}

function safeSnapshotDbError(error: unknown): string {
  const labels: Record<string, string> = {
    "42P01": "snapshot table missing",
    "42703": "column missing",
    "23505": "unique constraint incident",
    "53300": "database connection limit",
    "57P01": "database shutting down",
    "08006": "database connection failure",
  };
  let current: unknown = error;
  for (let depth = 0; depth < 4 && current && typeof current === "object"; depth++) {
    const code = (current as { code?: unknown }).code;
    if (typeof code === "string" && /^[0-9A-Z]{5}$/.test(code)) {
      return `PostgreSQL ${code}: ${labels[code] ?? "database operation failed"}`;
    }
    current = (current as { cause?: unknown }).cause;
  }
  return "Database operation failed (SQLSTATE unavailable)";
}

const TRACK_RECORD_SNAPSHOT_FAILURE_THRESHOLD = 3;
let trackRecordSnapshotLastError: string | null = null;
let trackRecordSnapshotLastAlertAt = 0;
let trackRecordSnapshotAlertInFlight = false;

export function getTrackRecordSnapshotWriteHealth() {
  const stats = getTrackRecordSnapshotWriteStats();
  return {
    status: stats.recent_failures >= TRACK_RECORD_SNAPSHOT_FAILURE_THRESHOLD ? "degraded" : "ok",
    ...stats,
    threshold: TRACK_RECORD_SNAPSHOT_FAILURE_THRESHOLD,
    last_database_error: stats.recent_failures ? trackRecordSnapshotLastError : null,
  };
}

export function recordTrackRecordReadThroughSnapshotSuccess(): void {
  recordTrackRecordSnapshotWriteSuccess();
}

export function recordTrackRecordReadThroughSnapshotFailure(error: unknown): void {
  recordTrackRecordSnapshotWriteFailure();
  trackRecordSnapshotLastError = safeSnapshotDbError(error);
  const health = getTrackRecordSnapshotWriteHealth();
  if (health.status !== "degraded") return;
  const now = Date.now();
  if (trackRecordSnapshotAlertInFlight || now - trackRecordSnapshotLastAlertAt < ALERT_COOLDOWN_MS) return;
  trackRecordSnapshotLastAlertAt = now;
  const payload = {
    alert: "trust_read_through_snapshot_write_failures",
    severity: "warning",
    timestamp: new Date(now).toISOString(),
    ...health,
  };
  logger.warn("Track record read-through snapshot writes repeatedly failed", { component: "alerts", ...payload });
  const webhookUrl = process.env.TRUST_SNAPSHOT_ALERT_WEBHOOK_URL || process.env.TX_ALERT_WEBHOOK_URL;
  if (!webhookUrl) return;
  trackRecordSnapshotAlertInFlight = true;
  void sendAlertWebhook(webhookUrl, payload.alert, payload).finally(() => {
    trackRecordSnapshotAlertInFlight = false;
  });
}

const LEADERBOARD_REFRESH_FAILURE_THRESHOLD = 3;
let leaderboardConsecutiveFailures = 0;
let leaderboardLastError: string | null = null;
let rankingsSnapshotAt: number | null = null;
let leaderboardLastAlertAt = 0;

export function recordRankingsSnapshot(computedAt: number): void {
  if (Number.isFinite(computedAt)) {
    rankingsSnapshotAt = Math.max(rankingsSnapshotAt ?? 0, computedAt);
  }
}

export function recordLeaderboardRefreshSuccess(computedAt: number): void {
  recordRankingsSnapshot(computedAt);
  leaderboardConsecutiveFailures = 0;
  leaderboardLastError = null;
  leaderboardLastAlertAt = 0;
}

export function getLeaderboardRefreshHealth(now = Date.now()) {
  return {
    status: leaderboardConsecutiveFailures >= LEADERBOARD_REFRESH_FAILURE_THRESHOLD ? "degraded" : "ok",
    consecutive_failures: leaderboardConsecutiveFailures,
    threshold: LEADERBOARD_REFRESH_FAILURE_THRESHOLD,
    last_database_error: leaderboardLastError,
    snapshot_at: rankingsSnapshotAt === null ? null : new Date(rankingsSnapshotAt).toISOString(),
    snapshot_age_seconds: rankingsSnapshotAt === null ? null : Math.max(0, Math.floor((now - rankingsSnapshotAt) / 1000)),
  };
}

export async function recordLeaderboardRefreshFailure(error: unknown): Promise<void> {
  leaderboardConsecutiveFailures++;
  leaderboardLastError = safeSnapshotDbError(error);
  const health = getLeaderboardRefreshHealth();
  if (health.status !== "degraded") return;

  const now = Date.now();
  if (now - leaderboardLastAlertAt < ALERT_COOLDOWN_MS) return;
  const payload = {
    alert: "leaderboard_refresh_failures",
    severity: "warning",
    timestamp: new Date(now).toISOString(),
    ...health,
  };
  logger.warn("Rankings refresh repeatedly failed", { component: "alerts", ...payload });
  const webhookUrl = process.env.LEADERBOARD_ALERT_WEBHOOK_URL || process.env.TX_ALERT_WEBHOOK_URL;
  if (webhookUrl && await sendAlertWebhook(webhookUrl, payload.alert, payload)) {
    leaderboardLastAlertAt = now;
  }
}

interface WebhookDeliveryExhaustedPayload {
  alert: "record_webhook_delivery_exhausted";
  severity: "critical";
  timestamp: string;
  record_id: string;
  destination: string;
  attempts: number;
  delivery_id: string;
}

function redactWebhookDestination(url: string): string {
  try {
    return `${new URL(url).origin}/[redacted]`;
  } catch {
    return "[invalid-url]";
  }
}

export async function alertWebhookDeliveryExhausted(
  anchorId: string,
  webhookUrl: string,
  attempts: number,
  deliveryId: string,
): Promise<boolean> {
  const payload: WebhookDeliveryExhaustedPayload = {
    alert: "record_webhook_delivery_exhausted",
    severity: "critical",
    timestamp: new Date().toISOString(),
    record_id: anchorId,
    destination: redactWebhookDestination(webhookUrl),
    attempts,
    delivery_id: deliveryId,
  };

  const alertWebhookUrl = process.env.TX_ALERT_WEBHOOK_URL;
  if (!alertWebhookUrl) return false;
  return sendAlertWebhook(alertWebhookUrl, payload.alert, payload, deliveryId);
}


const txAlertConfig = {
  failureThreshold: parseInt(process.env.TX_ALERT_THRESHOLD || "5", 10),
  cooldownMinutes: parseInt(process.env.TX_ALERT_COOLDOWN_MINUTES || "30", 10),
  windowMinutes: parseInt(process.env.TX_ALERT_WINDOW_MINUTES || "15", 10),
  webhookUrl: process.env.TX_ALERT_WEBHOOK_URL || null,
};

let txLastAlertSentAt: number = 0;

export function getAlertConfig(): {
  threshold: number; cooldownMinutes: number; windowMinutes: number; configured: boolean; lastAlertAt: string | null;
} {
  return {
    threshold: txAlertConfig.failureThreshold,
    cooldownMinutes: txAlertConfig.cooldownMinutes,
    windowMinutes: txAlertConfig.windowMinutes,
    configured: !!txAlertConfig.webhookUrl,
    lastAlertAt: txLastAlertSentAt > 0 ? new Date(txLastAlertSentAt).toISOString() : null,
  };
}


interface IncidentQueueAlertPayload {
  alert: "incident_queue_backlog";
  severity: "warning" | "critical";
  timestamp: string;
  stale_hours: number;
  proposed_count: number;
  threshold: number;
  review_url: string;
}

const incidentQueueAlertConfig = {
  threshold: parseInt(process.env.INCIDENT_QUEUE_THRESHOLD || "10", 10),
  staleHours: parseInt(process.env.INCIDENT_QUEUE_STALE_HOURS || "24", 10),
  cooldownHours: parseInt(process.env.INCIDENT_QUEUE_COOLDOWN_HOURS || "24", 10),
  webhookUrl: process.env.INCIDENT_QUEUE_ALERT_WEBHOOK_URL || process.env.TX_ALERT_WEBHOOK_URL || null,
};

let incidentQueueLastAlertSentAt: number = 0;

export async function checkAndAlertIncidentQueue(baseUrl: string): Promise<void> {
  if (!incidentQueueAlertConfig.webhookUrl) return;

  const now = Date.now();
  if (now - incidentQueueLastAlertSentAt < incidentQueueAlertConfig.cooldownHours * 60 * 60 * 1000) return;

  try {
    const cutoff = new Date(now - incidentQueueAlertConfig.staleHours * 60 * 60 * 1000);
    const result = await db.execute(
      sql`SELECT COUNT(*)::int AS cnt
          FROM agent_incidents
          WHERE status = 'proposed'
            AND detected_at < ${cutoff}`,
    );
    const staleCount = Number((result.rows[0] as any)?.cnt ?? 0);

    if (staleCount < incidentQueueAlertConfig.threshold) return;

    const severity: "warning" | "critical" =
      staleCount >= incidentQueueAlertConfig.threshold * 3 ? "critical" : "warning";

    const payload: IncidentQueueAlertPayload = {
      alert: "incident_queue_backlog",
      severity,
      timestamp: new Date().toISOString(),
      stale_hours: incidentQueueAlertConfig.staleHours,
      proposed_count: staleCount,
      threshold: incidentQueueAlertConfig.threshold,
      review_url: `${baseUrl}/admin`,
    };

    await sendAlertWebhook(
      incidentQueueAlertConfig.webhookUrl,
      "incident_queue_backlog",
      payload,
    );
    incidentQueueLastAlertSentAt = now;
    logger.warn("Incident queue backlog alert sent", {
      component: "alerts",
      severity,
      staleCount,
      staleHours: incidentQueueAlertConfig.staleHours,
      threshold: incidentQueueAlertConfig.threshold,
    });
  } catch (err: any) {
    logger.error("Failed to check/send incident queue alert", {
      component: "alerts",
      error: err.message,
    });
  }
}

export function getIncidentQueueAlertConfig(): {
  threshold: number; staleHours: number; cooldownHours: number; configured: boolean; lastAlertAt: string | null;
} {
  return {
    threshold: incidentQueueAlertConfig.threshold,
    staleHours: incidentQueueAlertConfig.staleHours,
    cooldownHours: incidentQueueAlertConfig.cooldownHours,
    configured: !!incidentQueueAlertConfig.webhookUrl,
    lastAlertAt: incidentQueueLastAlertSentAt > 0
      ? new Date(incidentQueueLastAlertSentAt).toISOString()
      : null,
  };
}

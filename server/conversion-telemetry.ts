import { attachVisitor, classifyTrafficSegment, visitorKey } from "./conversion-visitor";
export { classifyTrafficSegment, type TrafficSegment } from "./conversion-visitor";
import type { NextFunction, Request, Response } from "express";
import { z } from "zod";
import { db, pool } from "./db";
import crypto from "node:crypto";
import { conversionEventDedupKeys, conversionEvents } from "@shared/schema";
import { logger } from "./logger";
import { safeConversionSource } from "./conversion-source";
import { CTA_EVENT_NAMES, CTA_NAMES, CTA_PAGES } from "@shared/conversion-events";
import { alertRequest } from "./webhookHeaders";
import type { getConversionTelemetryPurgeStats } from "./metrics";

const ctaSchema = z.object({
  event: z.enum(CTA_EVENT_NAMES), page: z.enum(CTA_PAGES), cta: z.enum(CTA_NAMES),
}).strict();

export function acceptCta(req: Request) {
  const input = ctaSchema.safeParse(req.body);
  if (!input.success) return false;
  const { event, page, cta } = input.data;
  recordConversionEvent(req, {
    eventType: page + ":" + cta, stage: "cta", outcome: event === "cta_seen" ? "seen" : "clicked",
  });
  return true;
}

type ConversionStage = "cta" | "registration" | "record" | "purchase";
type ConversionOutcome = "seen" | "clicked" | "started" | "success" | "failure";
export type RecordVerificationOrdinal = 1 | 2;

export function httpClass(status: number | null): "0xx" | "2xx" | "3xx" | "4xx" | "5xx" {
  if (!status) return "0xx";
  return `${Math.floor(status / 100)}xx` as "2xx" | "3xx" | "4xx" | "5xx";
}

const endpointStages: Record<string, ConversionStage> = {
  "/v1/agents": "registration", "/v1/records": "record",
  "/api/credits/stripe/checkout": "purchase", "/api/checkout": "purchase",
  "/api/credits/purchase": "purchase", "/api/credits/confirm": "purchase",
};

export function conversionVisitorMiddleware(req: Request, res: Response, next: NextFunction) {
  const tracked = req.method === "POST"
    ? req.path === "/api/conversion-events" || Object.hasOwn(endpointStages, req.path)
    : req.method === "GET" && (req.path === "/api/conversion-visitor" || /^\/v1\/records\/[^/]+$/.test(req.path));
  if (tracked && req.get("sec-fetch-site") === "same-origin") {
    attachVisitor(req, res);
  }
  next();
}

type Conversion = { eventType: string; stage: ConversionStage; outcome: ConversionOutcome; httpStatus?: number | null };
function eventRow(req: Request, event: Conversion) {
  const httpStatus = event.httpStatus ?? null;
  return {
    ...event, eventType: event.eventType.slice(0, 96), httpStatus, httpClass: httpClass(httpStatus),
    visitorKey: visitorKey(req), trafficSegment: classifyTrafficSegment(req), utmSource: safeConversionSource(req.query.utm_source),
  };
}

export function recordConversionEvent(req: Request, event: Conversion) {
  db.insert(conversionEvents).values(eventRow(req, event)).catch(reportConversionTelemetryWriteFailure);
}

function logFailure(message: string, error: unknown) {
  const issue = error as { cause?: { code?: unknown }; code?: unknown } | null;
  const code = issue?.cause?.code ?? issue?.code;
  logger.warn(message, { component: "conversion-telemetry",
    errorCode: typeof code === "string" && /^[0-9A-Z]{5}$/.test(code) ? code : "unknown" });
}

async function reportConversionTelemetryWriteFailure(error: unknown) {
  const at = new Date();
  logFailure("Conversion telemetry write failed", error);
  try {
    await persistConversionTelemetryWriteFailure(at);
  } catch (storageError) {
    const metrics = await import("./metrics");
    metrics.recordConversionTelemetryWriteFailure(at.getTime());
    logFailure("Conversion telemetry health storage unavailable", storageError);
  }
  await checkAndAlertConversionTelemetry();
}

export async function recordRecordVerificationMilestone(
  req: Request,
  recordId: string,
  ordinal: RecordVerificationOrdinal,
): Promise<boolean> {
  const dedupKey = "record-verification:" + recordId;
  const row = eventRow(req, {
    eventType: ordinal === 1 ? "first_record_verified" : "external_agent_second_record_verified",
    outcome: "success", stage: "record", httpStatus: 200,
  });
  try {
    return await db.transaction(async tx => {
      const key = conversionEventDedupKeys.dedupKey;
      const [claim] = await tx.insert(conversionEventDedupKeys).values({ recordId, dedupKey })
        .onConflictDoNothing({ target: key }).returning({ dedupKey: key });
      if (!claim) return false;
      await tx.insert(conversionEvents).values({ ...row, dedupKey });
      return true;
    });
  } catch (error) {
    void reportConversionTelemetryWriteFailure(error);
    return false;
  }
}

export function conversionOutcomeMiddleware(req: Request, res: Response, next: NextFunction) {
  const stage = req.method === "POST" ? endpointStages[req.path] : null;
  if (!stage) return next();
  const eventType = stage === "purchase"
    ? `${req.path.split("/").filter(Boolean).slice(-2).join("_")}_request`
    : `${stage}_request`;

  const request = { eventType, stage };
  recordConversionEvent(req, { ...request, outcome: "started" });
  res.once("finish", () => {
    const httpStatus = res.statusCode;
    const outcome = httpClass(httpStatus) === "2xx" ? "success" : "failure";
    recordConversionEvent(req, { ...request, outcome, httpStatus });
  });
  next();
}

const RETENTION_MS = 60 * 60_000;

export async function saveConversionFailureTimestamp(occurredAt: Date): Promise<void> {
  if (!Number.isFinite(occurredAt.getTime())) throw new Error("Invalid conversion failure timestamp");
  await pool.query("INSERT INTO conversion_failure_marks (occurred_at) VALUES ($1)", [occurredAt]);
}

export async function readConversionFailureTimestamps(windowMs: number, now = Date.now()) {
  const cutoff = new Date(now - RETENTION_MS);
  const { rows } = await pool.query<{ failures: number; latest: Date | null }>(
    `WITH expired AS (DELETE FROM conversion_failure_marks WHERE occurred_at < $1)
     SELECT (COUNT(*) FILTER (WHERE occurred_at >= $2))::int AS failures, MAX(occurred_at) AS latest
     FROM conversion_failure_marks WHERE occurred_at BETWEEN $1 AND $3`,
    [cutoff, new Date(now - windowMs), new Date(now)],
  );
  return { recentFailures: rows[0].failures, lastFailureAt: rows[0].latest?.getTime() ?? null };
}

export async function purgeOldConversionFailureTimestamps(now = Date.now()): Promise<void> {
  await pool.query("DELETE FROM conversion_failure_marks WHERE occurred_at < $1", [new Date(now - RETENTION_MS)]);
}

export async function persistConversionTelemetryWriteFailure(occurredAt: Date): Promise<void> {
  try {
    await saveConversionFailureTimestamp(occurredAt);
  } catch {
    await pool.query(
      `INSERT INTO conversion_telemetry_write_failures (occurred_at) VALUES ($1)`,
      [occurredAt],
    );
  }
}

export async function readDatabaseFailures(windowMs: number) {
  const { rows } = await pool.query<{ recent_failures: string; last_failure_at: Date | null }>(`
    SELECT count(*) FILTER (WHERE occurred_at >= now() - $1 * interval '1 millisecond') AS recent_failures,
           max(occurred_at) AS last_failure_at
    FROM conversion_telemetry_write_failures
    WHERE occurred_at >= now() - interval '1 hour'`, [windowMs]);
  const row = rows[0];
  return { recentFailures: Number(row?.recent_failures ?? 0),
    lastFailureAt: row?.last_failure_at ? new Date(row.last_failure_at).getTime() : null };
}

const alertKey = "conversion_telemetry_write_failures";
const leaseDuration = 30_000;

export async function claimConversionTelemetryFailureAlert(): Promise<string | null> {
  const token = crypto.randomUUID();
  const { rows } = await pool.query<{ lease_token: string }>(`
    INSERT INTO conversion_telemetry_alert_state AS state (alert_key, lease_token, lease_until)
    VALUES ($1, $2, now() + interval '1 millisecond' * $3::double precision)
    ON CONFLICT (alert_key) DO UPDATE SET
      (lease_token, lease_until) = (excluded.lease_token, excluded.lease_until)
    WHERE (state.lease_until IS NULL OR state.lease_until <= now())
      AND (state.next_attempt_at IS NULL OR state.next_attempt_at <= now())
    RETURNING lease_token`, [alertKey, token, leaseDuration]);
  return rows[0]?.lease_token === token ? token : null;
}

// A late delivery must never release a newer worker's lease.
export async function settleConversionTelemetryFailureAlert(token: string, delivered: boolean, waitMs: number) {
  const { rowCount } = await pool.query(`
    UPDATE conversion_telemetry_alert_state SET
      next_attempt_at = now() + interval '1 millisecond' * $4::double precision,
      last_sent_at = CASE WHEN $3::boolean THEN now() ELSE last_sent_at END,
      lease_until = NULL, lease_token = NULL
    WHERE lease_token = $2 AND alert_key = $1`, [alertKey, token, delivered, waitMs]);
  if (rowCount !== 1) throw new Error("Conversion telemetry alert lease was lost before completion");
}

async function sendAlertWebhook(url: string, payload: ConversionTelemetryAlertPayload | ConversionTelemetryPurgeAlertPayload) {
  try {
    const response = await fetch(url, { method: "POST", ...alertRequest(payload), signal: AbortSignal.timeout(10_000) });
    if (response.ok) return true;
    logger.error("Telemetry notification rejected", { status: response.status, alert: payload.alert });
  } catch (error) {
    logger.error("Telemetry notification failed", { alert: payload.alert, error: error instanceof Error ? error.name : "unknown" });
  }
  return false;
}

type AlertBase = { timestamp: string; threshold: number };
type ConversionTelemetryAlertPayload = AlertBase & {
  alert: "conversion_telemetry_write_failures";
  failed_writes: number; window_minutes: number; severity: "warning" | "critical";
};
type ConversionTelemetryPurgeAlertPayload = AlertBase & ReturnType<typeof getConversionTelemetryPurgeStats> & {
  alert: "conversion_telemetry_retention_cleanup";
  status: "firing" | "resolved"; severity: "critical" | "info";
};

function setting(name: string, fallback: number) {
  const n = Number(process.env["CONVERSION_TELEMETRY_" + name]);
  return Number.isSafeInteger(n) && n > 0 ? n : fallback;
}
const limits = {
  threshold: setting("ALERT_THRESHOLD", 5),
  cooldownMinutes: setting("ALERT_COOLDOWN_MINUTES", 30),
  windowMinutes: setting("ALERT_WINDOW_MINUTES", 5),
  purgeFailureThreshold: setting("PURGE_ALERT_THRESHOLD", 2),
};
const url = process.env.CONVERSION_TELEMETRY_ALERT_WEBHOOK_URL || process.env.TX_ALERT_WEBHOOK_URL;
const state = { lastAlertAt: null as string | null, earliest: 0, purgeAlertActive: false };
const component = "conversion-telemetry-alerts";

async function reserve() {
  try {
    return await claimConversionTelemetryFailureAlert();
  } catch (error) {
    logger.error("Conversion telemetry alert coordination unavailable; using local fallback", {
      component, error: error instanceof Error ? error.message : String(error),
    });
    return undefined;
  }
}

async function checkAndAlertConversionTelemetryImpl() {
  if (!url || Date.now() < state.earliest) return;
  const { threshold, windowMinutes, cooldownMinutes } = limits;
  const { getSharedConversionTelemetryWriteFailureStats } = await import("./metrics");
  const { recent_failures: count } = await getSharedConversionTelemetryWriteFailureStats(windowMinutes * 60_000);
  if (count < threshold) return;
  const claim = await reserve();
  if (claim === null) return;
  const delivered = await sendAlertWebhook(url, {
    alert: "conversion_telemetry_write_failures", timestamp: new Date().toISOString(),
    threshold, failed_writes: count, window_minutes: windowMinutes, severity: count >= threshold * 3 ? "critical" : "warning",
  });
  const delay = delivered ? cooldownMinutes * 60_000 : 60_000;
  state.earliest = Date.now() + delay;
  if (delivered) state.lastAlertAt = new Date().toISOString();
  if (claim) await settleConversionTelemetryFailureAlert(claim, delivered, delay).catch(error => {
    logger.error("Cannot settle telemetry alert lease", { component, error: String(error) });
  });
  logger[delivered ? "warn" : "error"]("Telemetry alert delivery", { component, delivered, count, coordinated: !!claim });
}

function singleFlight(check: () => Promise<void>) {
  let active: Promise<void> | undefined;
  return () => active ??= check().catch(error => {
    logger.error("Telemetry health check failed", { error: String(error) });
  }).finally(() => { active = undefined; });
}

export const checkAndAlertConversionTelemetry = singleFlight(checkAndAlertConversionTelemetryImpl);
export const checkAndAlertConversionTelemetryPurge = singleFlight(async () => {
  const stats = (await import("./metrics")).getConversionTelemetryPurgeStats();
  const threshold = limits.purgeFailureThreshold;
  const firing = stats.consecutive_failures >= threshold;
  if (firing === state.purgeAlertActive || (!firing && stats.consecutive_failures !== 0)) return;
  const payload: ConversionTelemetryPurgeAlertPayload = {
    ...stats, threshold, alert: "conversion_telemetry_retention_cleanup", timestamp: new Date().toISOString(),
    status: firing ? "firing" : "resolved", severity: firing ? "critical" : "info",
  };
  if (url && !await sendAlertWebhook(url, payload)) return;
  state.purgeAlertActive = firing;
  logger[firing ? "error" : "info"]("Retention cleanup health changed", payload);
});

export function getConversionTelemetryAlertConfig() {
  return { ...limits, configured: Boolean(url), lastAlertAt: state.lastAlertAt, purgeAlertActive: state.purgeAlertActive };
}

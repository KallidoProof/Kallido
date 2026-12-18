import { MAX_WEBHOOK_ATTEMPTS, WEBHOOK_TIMEOUT_MS, WEBHOOK_DELIVERY_LEASE_MS, webhookRetryDelayMs } from "./limits";
import { toRecordDetail, type RecordDetailRow } from "./routes/record-shape";
import crypto from "crypto";
import { isValidWebhookUrl, safeWebhookFetch } from "./webhook-transport";
export { isValidWebhookUrl, safeWebhookFetch, type SafeWebhookFetchInit, type SafeWebhookFetchResult } from "./webhook-transport";
import { db } from "./db";
import { anchors } from "@shared/schema";
import { and, eq, gt, isNotNull, isNull, lte, or } from "drizzle-orm";
import { logger } from "./logger";
import { recordWebhookHeaders } from "./webhookHeaders";
import { publicRecordStatus } from "./finality";
import { CANONICAL_PUBLIC_ORIGIN } from "./publicOrigin";
import { markRecordCallbackExhausted } from "./recordCallbackAlerts";


const activeDeliveries = new Set<string>();
const queuedDuringDelivery = new Set<string>();

export function redactWebhookUrl(url: string): string {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return "[invalid-url]";
    return parsed.origin;
  } catch {
    return "[invalid-url]";
  }
}

function isRetryableFailedDelivery(record: {
  chainStatus: string | null;
  txHash: string | null;
  finalizedAt: Date | null;
  webhookStatus: string | null;
  webhookUrl: string | null;
  webhookSigningSecret: string | null;
}): boolean {
  return record.webhookStatus === "failed" &&
    publicRecordStatus(record) === "final" &&
    Boolean(record.webhookUrl && isValidWebhookUrl(record.webhookUrl)) &&
    Boolean(record.webhookSigningSecret);
}

export interface RetryableFailedWebhook {
  recordId: string;
  fileName: string | null;
  attempts: number;
  lastAttempt: Date | null;
  destination: string;
}

export async function listRetryableFailedWebhookDeliveries(): Promise<RetryableFailedWebhook[]> {
  const failed = await db.select({
    id: anchors.id,
    name: anchors.name,
    chainStatus: anchors.chainStatus,
    txHash: anchors.txHash,
    finalizedAt: anchors.finalizedAt,
    webhookStatus: anchors.webhookStatus,
    webhookUrl: anchors.webhookUrl,
    webhookSigningSecret: anchors.webhookSigningSecret,
    webhookAttempts: anchors.webhookAttempts,
    webhookLastAttempt: anchors.webhookLastAttempt,
  }).from(anchors)
    .where(eq(anchors.webhookStatus, "failed"));
  return failed
    .filter(isRetryableFailedDelivery)
    .map(record => ({
      recordId: record.id,
      fileName: record.name,
      attempts: record.webhookAttempts || 0,
      lastAttempt: record.webhookLastAttempt,
      destination: redactWebhookUrl(record.webhookUrl!),
    }));
}

export async function retryFailedWebhookDelivery(
  anchorId: string,
): Promise<{ retried: true; previousAttempts: number } | { retried: false }> {
  const [record] = await db.select().from(anchors)
    .where(eq(anchors.id, anchorId));
  if (!record || !isRetryableFailedDelivery(record)) return { retried: false };

  const previousAttempts = record.webhookAttempts || 0;
  const [requeued] = await db.update(anchors).set({
    webhookStatus: "pending",
    webhookAttempts: 0,
    webhookLastAttempt: null,
    webhookLeaseToken: null,
    webhookLeaseExpiresAt: null,
    updatedAt: new Date(),
  }).where(and(
    eq(anchors.id, anchorId),
    eq(anchors.webhookStatus, "failed"),
    eq(anchors.chainStatus, "confirmed"),
    eq(anchors.webhookUrl, record.webhookUrl!),
    eq(anchors.webhookSigningSecret, record.webhookSigningSecret!),
  )).returning({ id: anchors.id });

  if (!requeued) return { retried: false };

  queueWebhookDelivery({
    id: record.id,
    webhookUrl: record.webhookUrl,
    webhookSigningSecret: record.webhookSigningSecret,
    webhookBaseUrl: record.webhookBaseUrl,
  });
  return { retried: true, previousAttempts };
}

function safeWebhookErrorCode(error: unknown): string {
  const code = error && typeof error === "object" && "code" in error
    ? String((error as { code?: unknown }).code || "")
    : "";
  return /^[A-Z][A-Z0-9_]{0,39}$/.test(code) ? code : "unknown";
}

export function buildWebhookPayload(row: RecordDetailRow) {
  const instant = row.finalizedAt ?? row.createdAt ?? new Date();
  return { type: "record.final" as const, timestamp: instant.toISOString(), data: toRecordDetail(row) };
}

export { verifyWebhookSignature } from "./webhookHeaders";

export async function deliverWebhook(
  anchorId: string,
  webhookUrl: string,
  baseUrl: string,
  signingSecret?: string
): Promise<boolean> {
  try {
    const [record] = await db
      .select()
      .from(anchors)
      .where(eq(anchors.id, anchorId));

    if (!record) {
      logger.error("Record not found", { component: "webhook", recordId: anchorId });
      return false;
    }
    if (publicRecordStatus(record) !== "final") return false;

    const payload = buildWebhookPayload(record);

    const payloadStr = JSON.stringify(payload);
    const webhookSecret = signingSecret ?? record.webhookSigningSecret;
    if (!webhookSecret) {
      logger.error("Webhook signing secret not configured — skipping webhook delivery", { recordId: anchorId });
      return false;
    }
    const headers = recordWebhookHeaders(anchorId, payloadStr, webhookSecret);

    await db
      .update(anchors)
      .set({
        webhookStatus: "pending",
        webhookAttempts: (record.webhookAttempts || 0) + 1,
        webhookLastAttempt: new Date(),
      })
      .where(eq(anchors.id, anchorId));

    try {
      const result = await safeWebhookFetch(webhookUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...headers,
          "User-Agent": "Kallido-Webhook/1.0",
        },
        body: payloadStr,
        timeoutMs: WEBHOOK_TIMEOUT_MS,
      });

      if (result.ok) {
        await db
          .update(anchors)
          .set({ webhookStatus: "delivered" })
          .where(eq(anchors.id, anchorId));

        logger.info("Webhook delivered", { component: "webhook", webhookUrl: redactWebhookUrl(webhookUrl), recordId: anchorId, status: result.status });
        return true;
      } else {
        logger.warn("Webhook delivery failed", { component: "webhook", webhookUrl: redactWebhookUrl(webhookUrl), status: result.status });
        await markWebhookFailed(anchorId, webhookUrl);
        return false;
      }
    } catch (fetchError: any) {
      const reason = safeWebhookErrorCode(fetchError);
      logger.warn("Webhook network error", { component: "webhook", webhookUrl: redactWebhookUrl(webhookUrl), error: reason });
      await markWebhookFailed(anchorId, webhookUrl);
      return false;
    }
  } catch (error) {
    logger.error("Webhook delivery error", { component: "webhook", recordId: anchorId });
    return false;
  }
}

async function markWebhookFailed(anchorId: string, webhookUrl: string) {
  const [record] = await db
    .select()
    .from(anchors)
    .where(eq(anchors.id, anchorId));

  if (!record) return;

  const status = (record.webhookAttempts || 0) >= MAX_WEBHOOK_ATTEMPTS ? "failed" : "pending";
  if (status === "failed") {
    await markWebhookExhausted(anchorId, webhookUrl);
    return;
  }
  await db
    .update(anchors)
    .set({ webhookStatus: status })
    .where(eq(anchors.id, anchorId));
}

async function markWebhookExhausted(anchorId: string, webhookUrl: string): Promise<void> {
  await markRecordCallbackExhausted(anchorId, webhookUrl, MAX_WEBHOOK_ATTEMPTS);
}

type PendingWebhook = {
  id: string;
  webhookUrl: string | null;
  webhookSigningSecret: string | null;
  webhookBaseUrl: string | null;
};

async function claimWebhookDelivery(anchorId: string): Promise<string | null> {
  const now = new Date();
  const leaseToken = crypto.randomUUID();
  const [claimed] = await db.update(anchors).set({
    webhookLeaseToken: leaseToken,
    webhookLeaseExpiresAt: new Date(now.getTime() + WEBHOOK_DELIVERY_LEASE_MS),
  }).where(and(
    eq(anchors.id, anchorId),
    eq(anchors.webhookStatus, "pending"),
    or(
      isNull(anchors.webhookLeaseExpiresAt),
      lte(anchors.webhookLeaseExpiresAt, now),
    ),
  )).returning({ id: anchors.id });
  return claimed ? leaseToken : null;
}

async function renewWebhookDeliveryLease(anchorId: string, leaseToken: string, sleepMs = 0): Promise<boolean> {
  const now = new Date();
  const [renewed] = await db.update(anchors).set({
    webhookLeaseToken: leaseToken,
    webhookLeaseExpiresAt: new Date(now.getTime() + WEBHOOK_DELIVERY_LEASE_MS + sleepMs),
  }).where(and(
    eq(anchors.id, anchorId),
    eq(anchors.webhookLeaseToken, leaseToken),
    gt(anchors.webhookLeaseExpiresAt, now),
  )).returning({ id: anchors.id });
  return Boolean(renewed);
}

async function releaseWebhookDeliveryLease(anchorId: string, leaseToken: string): Promise<void> {
  await db.update(anchors).set({
    webhookLeaseToken: null,
    webhookLeaseExpiresAt: null,
  }).where(and(
    eq(anchors.id, anchorId),
    eq(anchors.webhookLeaseToken, leaseToken),
  ));
}

function queueWebhookDelivery(delivery: PendingWebhook, rescheduleWhenActive = true) {
  const { id, webhookUrl } = delivery;
  if (!webhookUrl) return;
  if (!activeDeliveries.has(id)) {
    activeDeliveries.add(id);
    void runDelivery(delivery, webhookUrl);
  } else if (rescheduleWhenActive) queuedDuringDelivery.add(id);
}

async function runDelivery({ id, webhookBaseUrl, webhookSigningSecret }: PendingWebhook, url: string) {
  const onError = (error: unknown) => logger.error("Webhook scheduling failed", {
    component: "webhook", recordId: id, error: safeWebhookErrorCode(error),
  });
  try {
    const lease = await claimWebhookDelivery(id);
    if (lease) await deliverWebhookWithRetries(id, url, webhookBaseUrl || CANONICAL_PUBLIC_ORIGIN, lease, webhookSigningSecret || undefined);
  } catch (error) {
    onError(error);
  } finally {
    activeDeliveries.delete(id);
    if (queuedDuringDelivery.delete(id)) void schedulePersistedWebhookDelivery(id).catch(onError);
  }
}

async function deliverWebhookWithRetries(
  anchorId: string,
  webhookUrl: string,
  baseUrl: string,
  leaseToken: string,
  signingSecret?: string,
): Promise<void> {
  try {
    let [record] = await db.select().from(anchors).where(eq(anchors.id, anchorId));
    if (!record || record.webhookStatus !== "pending") return;
    if (record.chainStatus === "failed") {
      await db.update(anchors).set({ webhookStatus: "failed" }).where(eq(anchors.id, anchorId));
      return;
    }
    if (publicRecordStatus(record) !== "final") return;

    let nextAttemptNumber = record.webhookAttempts || 0;
    if (nextAttemptNumber >= MAX_WEBHOOK_ATTEMPTS) {
      await markWebhookExhausted(anchorId, webhookUrl);
      return;
    }

    let attemptsRemaining = MAX_WEBHOOK_ATTEMPTS - nextAttemptNumber;
    while (attemptsRemaining > 0) {
      if (nextAttemptNumber > 0) {
        const due = (record.webhookLastAttempt?.getTime() ?? Date.now()) + webhookRetryDelayMs(nextAttemptNumber);
        const delay = Math.max(0, due - Date.now());
        if (!await renewWebhookDeliveryLease(anchorId, leaseToken, delay)) return;
        await new Promise(resolve => setTimeout(resolve, delay));
      }

      // A worker that loses the lease must stop before sending another callback.
      if (!await renewWebhookDeliveryLease(anchorId, leaseToken)) return;
      [record] = await db.select().from(anchors).where(eq(anchors.id, anchorId));
      if (!record || record.webhookStatus === "delivered" || record.webhookStatus === "failed") return;
      if (record.chainStatus === "failed") {
        await db.update(anchors).set({ webhookStatus: "failed" }).where(eq(anchors.id, anchorId));
        return;
      }
      if (publicRecordStatus(record) !== "final") return;
      if ((record.webhookAttempts || 0) >= MAX_WEBHOOK_ATTEMPTS) {
        await markWebhookExhausted(anchorId, webhookUrl);
        return;
      }

      const attemptsBeforeDelivery = record.webhookAttempts || 0;
      attemptsRemaining--;
      if (await deliverWebhook(anchorId, webhookUrl, baseUrl, signingSecret)) return;
      [record] = await db.select().from(anchors).where(eq(anchors.id, anchorId));
      if (!record || record.webhookStatus === "delivered" || record.webhookStatus === "failed") return;
      nextAttemptNumber = Math.max(attemptsBeforeDelivery + 1, record.webhookAttempts || 0);
    }

    await markWebhookExhausted(anchorId, webhookUrl);
  } finally {
    await releaseWebhookDeliveryLease(anchorId, leaseToken);
  }
}

export function scheduleWebhookDelivery(
  anchorId: string,
  webhookUrl: string,
  baseUrl: string,
  signingSecret?: string,
): void {
  queueWebhookDelivery({
    id: anchorId,
    webhookUrl,
    webhookBaseUrl: baseUrl,
    webhookSigningSecret: signingSecret || null,
  });
}

export async function schedulePersistedWebhookDelivery(anchorId: string): Promise<void> {
  const [record] = await db.select({
    id: anchors.id,
    webhookUrl: anchors.webhookUrl,
    webhookSigningSecret: anchors.webhookSigningSecret,
    webhookBaseUrl: anchors.webhookBaseUrl,
  }).from(anchors).where(eq(anchors.id, anchorId));
  if (record) queueWebhookDelivery(record);
}

export async function recoverPendingWebhookDeliveries(): Promise<void> {
  const pending = await db.select({
    id: anchors.id,
    webhookUrl: anchors.webhookUrl,
    webhookSigningSecret: anchors.webhookSigningSecret,
    webhookBaseUrl: anchors.webhookBaseUrl,
  }).from(anchors).where(and(
    eq(anchors.webhookStatus, "pending"),
    isNotNull(anchors.webhookUrl),
  ));
  for (const delivery of pending) queueWebhookDelivery(delivery, false);
}

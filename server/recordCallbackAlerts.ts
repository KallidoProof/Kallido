import crypto from "crypto";
import { pool } from "./db";
import { logger } from "./logger";
import { alertWebhookDeliveryExhausted } from "./alerts";

const ALERT_LEASE_MS = 60_000;
const ALERT_RETRY_BASE_MS = 30_000;
const ALERT_RETRY_MAX_MS = 60 * 60_000;

function redactDestination(url: string): string {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" ? `${parsed.origin}/[redacted]` : "[invalid-url]";
  } catch {
    return "[invalid-url]";
  }
}

function safeError(error: unknown): string {
  return error instanceof Error ? error.name : "unknown";
}

export async function markRecordCallbackExhausted(
  anchorId: string,
  callbackUrl: string,
  attempts: number,
): Promise<void> {
  const destination = redactDestination(callbackUrl);
  const result = await pool.query<{ id: string }>(`
    WITH transitioned AS (
      UPDATE anchors
      SET webhook_status = 'failed'
      WHERE id = $1 AND webhook_status = 'pending'
      RETURNING id
    )
    INSERT INTO record_callback_outbox (anchor_id, destination, callback_attempts)
    SELECT id, $2, $3 FROM transitioned
    RETURNING id
  `, [anchorId, destination, attempts]);
  const alertId = result.rows[0]?.id;
  if (!alertId) return;

  logger.error("Record callback delivery retries exhausted", {
    component: "webhook-delivery-alerts",
    alert: "record_webhook_delivery_exhausted",
    severity: "critical",
    record_id: anchorId,
    destination,
    attempts,
  });

  await deliverPendingRecordCallbackAlert(alertId);
}

type ClaimedAlert = {
  id: string;
  anchor_id: string;
  destination: string;
  callback_attempts: number;
  delivery_attempts: number;
};

export async function deliverPendingRecordCallbackAlert(alertId: string): Promise<void> {
  if (!process.env.TX_ALERT_WEBHOOK_URL) return;
  const token = crypto.randomUUID();
  try {
    const claimed = await pool.query<ClaimedAlert>(`
      UPDATE record_callback_outbox
      SET lease_token = $2, lease_expires_at = NOW() + $3::integer * INTERVAL '1 millisecond'
      WHERE id = $1 AND status = 'pending'
        AND next_attempt_at <= NOW()
        AND (lease_expires_at IS NULL OR lease_expires_at <= NOW())
      RETURNING id, anchor_id, destination, callback_attempts, delivery_attempts
    `, [alertId, token, ALERT_LEASE_MS]);
    const alert = claimed.rows[0];
    if (!alert) return;

    const sent = await alertWebhookDeliveryExhausted(
      alert.anchor_id,
      alert.destination,
      alert.callback_attempts,
      alert.id,
    );
    const attempt = alert.delivery_attempts + 1;
    const delayMs = Math.min(
      ALERT_RETRY_MAX_MS,
      ALERT_RETRY_BASE_MS * 2 ** Math.min(attempt - 1, 16),
    );
    await pool.query(`
      UPDATE record_callback_outbox
      SET status = CASE WHEN $3::boolean THEN 'delivered' ELSE 'pending' END,
          delivery_attempts = delivery_attempts + 1,
          next_attempt_at = CASE WHEN $3::boolean THEN next_attempt_at ELSE NOW() + $4::integer * INTERVAL '1 millisecond' END,
          delivered_at = CASE WHEN $3::boolean THEN NOW() ELSE delivered_at END,
          lease_token = NULL, lease_expires_at = NULL
      WHERE id = $1 AND lease_token = $2 AND status = 'pending'
    `, [alertId, token, sent, delayMs]);
  } catch (error) {
    logger.error("Record callback operator alert attempt failed", {
      component: "webhook-delivery-alerts",
      alertId,
      error: safeError(error),
    });
  }
}

export async function recoverPendingRecordCallbackAlerts(): Promise<void> {
  if (!process.env.TX_ALERT_WEBHOOK_URL) return;
  const due = await pool.query<{ id: string }>(`
    SELECT id FROM record_callback_outbox
    WHERE status = 'pending' AND next_attempt_at <= NOW()
      AND (lease_expires_at IS NULL OR lease_expires_at <= NOW())
    ORDER BY next_attempt_at, id LIMIT 50
  `);
  for (let i = 0; i < due.rows.length; i += 10) {
    await Promise.all(due.rows.slice(i, i + 10).map(row => deliverPendingRecordCallbackAlert(row.id)));
  }
}
export const BATCH_RECORD_LIMIT = 40;
export const MAX_WEBHOOK_ATTEMPTS = 5;
export const WEBHOOK_TIMEOUT_MS = 8_000;
export const WEBHOOK_DELIVERY_LEASE_MS = 3 * 60_000;
export const ALERT_COOLDOWN_MS = 45 * 60_000;
export const CALIBRATION_CACHE_TTL_MS = 20_000;
export const INCIDENT_GAP_THRESHOLD_MS = 3 * 60 * 60_000;
export const CLIENT_TIMEOUT_SECONDS = 3;

export function webhookRetryDelayMs(previousAttempts: number): number {
  return 10_000 * 4 ** (previousAttempts - 1);
}

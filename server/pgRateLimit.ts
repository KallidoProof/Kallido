import crypto from "crypto";
import { pool } from "./db";
import { logger } from "./logger";
import { recordRateLimitFailOpen } from "./metrics";
import { checkAndAlert as checkAndAlertRateLimit } from "./rateLimitAlerts";

function logRateLimitFailOpen(
  op: "check" | "increment" | "decrement" | "resetKey",
  message: string,
  fields: { namespace: string; key?: string; error: unknown },
): void {
  logger.warn(message, {
    component: "pgRateLimit",
    op,
    namespace: fields.namespace,
    ...(fields.key !== undefined
      ? { key_hash: crypto.createHash("sha256").update(fields.key).digest("hex").slice(0, 8) }
      : {}),
    error: String(fields.error),
  });
  recordRateLimitFailOpen(op);
  checkAndAlertRateLimit().catch(() => {});
}

export async function ensureRateLimitTable(): Promise<void> {
  try {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS rate_limit_counters (
        bucket   TEXT PRIMARY KEY,
        count    INTEGER NOT NULL DEFAULT 0,
        reset_at TIMESTAMPTZ NOT NULL
      )
    `);
    await pool.query(`
      CREATE INDEX IF NOT EXISTS rate_limit_counters_reset_at_idx
        ON rate_limit_counters (reset_at)
    `);
    logger.info("rate_limit_counters table ready", { component: "migration" });
    const timer = setInterval(async () => {
      try {
        await pool.query(`DELETE FROM rate_limit_counters WHERE reset_at <= NOW()`);
      } catch {
      }
    }, 5 * 60 * 1000);
    if (typeof timer.unref === "function") timer.unref();
  } catch (err) {
    logger.error("Failed to create rate_limit_counters table", {
      component: "pgRateLimit",
      error: String(err),
    });
  }
}

export async function purgeExpiredRateLimitRows(): Promise<number> {
  const result = await pool.query(
    `DELETE FROM rate_limit_counters WHERE reset_at <= NOW()`,
  );
  return result.rowCount ?? 0;
}

async function pgIncrement(
  namespace: string,
  key: string,
  windowMs: number,
  units: number,
): Promise<{ count: number; resetAt: Date }> {
  const now = Date.now();
  const windowStart = Math.floor(now / windowMs) * windowMs;
  const resetAt = new Date(windowStart + windowMs);
  const bucket = `${namespace}:${key}:${windowStart}`;

  const result = await pool.query<{ count: number; reset_at: Date }>(
    `INSERT INTO rate_limit_counters (bucket, count, reset_at)
     VALUES ($1, $3, $2)
     ON CONFLICT (bucket) DO UPDATE
       SET count = rate_limit_counters.count + EXCLUDED.count
     RETURNING count, reset_at`,
    [bucket, resetAt, units],
  );
  return { count: result.rows[0].count, resetAt: result.rows[0].reset_at };
}

export async function pgCheckRateLimit(
  namespace: string,
  key: string,
  limit: number,
  windowMs: number,
): Promise<{ allowed: boolean; remaining: number; resetAt: number }> {
  return consumeRateLimitUnits(key, 1, namespace, limit, windowMs);
}

export async function consumeRateLimitUnits(
  key: string, units: number, namespace: string, limit: number, windowMs: number,
): Promise<{ allowed: boolean; remaining: number; resetAt: number }> {
  if (!Number.isSafeInteger(units) || units < 0) throw new RangeError("Invalid unit count");
  const resetAt = (Math.floor(Date.now() / windowMs) + 1) * windowMs;
  if (units > 0) {
    try {
      const window = await pgIncrement(namespace, key, windowMs, units);
      const remaining = limit - window.count;
      return { allowed: remaining >= 0, remaining: Math.max(0, remaining), resetAt: window.resetAt.getTime() };
    } catch (error) {
      logRateLimitFailOpen("check", "Rate counter unavailable", { namespace, error });
    }
  }
  return { allowed: true, remaining: limit, resetAt };
}

export interface RateLimitStat {
  namespace: string;
  key_hash: string;
  count: number;
  reset_at: string;
}

export async function getRateLimitStats(topN = 10): Promise<RateLimitStat[]> {
  const result = await pool.query<{
    namespace: string;
    raw_key: string;
    count: string;
    reset_at: Date;
  }>(
    `SELECT namespace, raw_key, count, reset_at
     FROM (
       SELECT
         SPLIT_PART(bucket, ':', 1)   AS namespace,
         SPLIT_PART(bucket, ':', 2)   AS raw_key,
         count,
         reset_at,
         ROW_NUMBER() OVER (
           PARTITION BY SPLIT_PART(bucket, ':', 1)
           ORDER BY count DESC
         ) AS rn
       FROM rate_limit_counters
       WHERE reset_at > NOW()
     ) sub
     WHERE rn <= $1
     ORDER BY namespace, count DESC`,
    [topN],
  );
  return result.rows.map((r) => ({
    namespace: r.namespace,
    key_hash: crypto.createHash("sha256").update(r.raw_key).digest("hex").slice(0, 8),
    count: Number(r.count),
    reset_at: r.reset_at instanceof Date ? r.reset_at.toISOString() : String(r.reset_at),
  }));
}

export class PgRateLimitStore {
  private namespace: string;
  private windowMs: number;

  localKeys = false;

  constructor(namespace: string, windowMs = 60_000) {
    this.namespace = namespace;
    this.windowMs = windowMs;
  }

  init(options: { windowMs: number; [k: string]: unknown }): void {
    this.windowMs = options.windowMs;
  }

  async increment(key: string): Promise<{ totalHits: number; resetTime: Date }> {
    try {
      const { count, resetAt } = await pgIncrement(this.namespace, key, this.windowMs, 1);
      return { totalHits: count, resetTime: resetAt };
    } catch (err) {
      logRateLimitFailOpen("increment", "PgRateLimitStore.increment: DB error, failing open", {
        namespace: this.namespace,
        error: err,
      });
      return { totalHits: 0, resetTime: new Date(Date.now() + this.windowMs) };
    }
  }

  async decrement(key: string): Promise<void> {
    try {
      const windowStart = Math.floor(Date.now() / this.windowMs) * this.windowMs;
      const bucket = `${this.namespace}:${key}:${windowStart}`;
      await pool.query(
        `UPDATE rate_limit_counters SET count = GREATEST(0, count - 1) WHERE bucket = $1`,
        [bucket],
      );
    } catch (err) {
      logRateLimitFailOpen("decrement", "PgRateLimitStore.decrement: DB error, refund lost", {
        namespace: this.namespace,
        key,
        error: err,
      });
    }
  }

  async resetKey(key: string): Promise<void> {
    try {
      await pool.query(
        `DELETE FROM rate_limit_counters WHERE bucket LIKE $1`,
        [`${this.namespace}:${key}:%`],
      );
    } catch (err) {
      logRateLimitFailOpen("resetKey", "PgRateLimitStore.resetKey: DB error, reset lost", {
        namespace: this.namespace,
        key,
        error: err,
      });
    }
  }
}

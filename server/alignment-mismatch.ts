import { db } from "./db";
import { sql } from "drizzle-orm";
import { agentIncidents } from "@shared/schema";
import { logger } from "./logger";

export function mismatchWindowHours(): number {
  const raw = Number(process.env.ALIGNMENT_MISMATCH_TTL_HOURS);
  return Number.isFinite(raw) && raw > 0 ? raw : 2;
}

export const ALIGNMENT_MISMATCH_REASON_PREFIX = "Alignment anchor mismatched";

const MISMATCH_SCAN_INTERVAL_MS = 15 * 60 * 1000;
const MISMATCH_SCAN_BATCH = 200;
const MISMATCH_STARTUP_JITTER_MS = 30_000;

let _mismatchScanRunning = false;

export async function runAlignmentMismatchScan(): Promise<{ flagged: number; incidents: number }> {
  if (_mismatchScanRunning) {
    logger.debug("Alignment scan already running, skipping", { component: "alignment-mismatch" });
    return { flagged: 0, incidents: 0 };
  }
  _mismatchScanRunning = true;
  const cycleStart = Date.now();
  const hours = mismatchWindowHours();
  let flagged = 0;
  let incidents = 0;
  try {
    const result = await db.execute(sql`
      WITH stale AS (
        SELECT cc.id
        FROM alignment_checks cc
        WHERE cc.linked_anchor_id IS NULL
          AND cc.mismatch_at IS NULL
          AND cc.created_at <= NOW() - make_interval(hours => ${hours})
        ORDER BY cc.created_at ASC
        LIMIT ${MISMATCH_SCAN_BATCH}
        FOR UPDATE SKIP LOCKED
      )
      UPDATE alignment_checks cc
      SET mismatch_at = NOW()
      FROM stale
      JOIN alignment_checks src ON src.id = stale.id
      JOIN users u ON u.id = src.user_id
      WHERE cc.id = stale.id
      RETURNING cc.id, cc.anchor_id, u.wallet_address
    `);

    const rows = result.rows as { id: string; anchor_id: string; wallet_address: string }[];
    flagged = rows.length;

    const reason = `${ALIGNMENT_MISMATCH_REASON_PREFIX} — intent anchored but no outcome record linked within ${hours}h`;
    for (const row of rows) {
      if (row.wallet_address.startsWith("trial_")) continue;
      try {
        const existing = await db.execute(sql`
          SELECT id FROM agent_incidents
          WHERE wallet_address = ${row.wallet_address}
            AND anchor_id = ${row.anchor_id}
            AND type = 'minor'
            AND reason = ${reason}
          LIMIT 1
        `);
        if (existing.rows.length > 0) continue;

        const priorMinor = await db.execute(sql`
          SELECT id FROM agent_incidents
          WHERE wallet_address = ${row.wallet_address}
            AND type = 'minor'
            AND status IN ('proposed', 'confirmed')
            AND reason LIKE ${ALIGNMENT_MISMATCH_REASON_PREFIX + "%"}
          LIMIT 1
        `);
        const isRepeatOffender = priorMinor.rows.length > 0;

        await db.insert(agentIncidents).values({
          walletAddress: row.wallet_address,
          anchorId: row.anchor_id,
          type: "minor",
          status: isRepeatOffender ? "confirmed" : "proposed",
          reason,
          autoConfirmed: isRepeatOffender,
          ...(isRepeatOffender ? { confirmedAt: new Date() } : {}),
        });
        incidents++;
      } catch (vErr) {
        // Unique-index race with a concurrent detector is fine; anything else is logged.
        logger.warn("Mismatch incident insert failed", {
          component: "alignment-mismatch",
          recordId: row.anchor_id,
          error: String(vErr),
        });
      }
    }

    if (flagged > 0) {
      logger.info("Alignment scan complete", {
        component: "alignment-mismatch",
        flagged,
        incidents: incidents,
        ttlHours: hours,
        durationMs: Date.now() - cycleStart,
      });
    }
  } catch (err: any) {
    logger.error("Alignment scan error", {
      component: "alignment-mismatch",
      error: err?.message ?? String(err),
      durationMs: Date.now() - cycleStart,
    });
  } finally {
    _mismatchScanRunning = false;
  }
  return { flagged, incidents: incidents };
}

export function startAlignmentMismatchScheduler(): void {
  const jitter = Math.floor(Math.random() * MISMATCH_STARTUP_JITTER_MS);
  logger.info("Alignment mismatch scheduler starting", {
    component: "alignment-mismatch",
    ttlHours: mismatchWindowHours(),
    intervalMs: MISMATCH_SCAN_INTERVAL_MS,
    jitterMs: jitter,
  });
  setTimeout(() => {
    runAlignmentMismatchScan();
    setInterval(runAlignmentMismatchScan, MISMATCH_SCAN_INTERVAL_MS);
  }, jitter);
}

import { pool, db } from "./db";
import { users } from "@shared/schema";
import { eq } from "drizzle-orm";
import { refreshTrackRecordAfterAnchor } from "./trackRecord";
import { purgeExpiredRateLimitRows } from "./pgRateLimit";
import { checkAndAlertIncidentQueue } from "./alerts";
import { logger } from "./logger";
import {
  recordConversionTelemetryPurgeFailure,
  recordConversionTelemetryPurgeSuccess,
} from "./metrics";
import { checkAndAlertConversionTelemetryPurge } from "./conversionTelemetryAlerts";
import { purgeOldConversionFailureTimestamps } from "./conversion-health-store";

export async function purgeExpiredConversionEvents(): Promise<number> {
  const result = await pool.query(
    `DELETE FROM conversion_events WHERE created_at < NOW() - INTERVAL '90 days'`
  );
  await pool.query(`
    DELETE FROM conversion_telemetry_write_failures
    WHERE occurred_at < NOW() - INTERVAL '1 hour'
  `);
  try {
    await purgeOldConversionFailureTimestamps();
  } catch {
    logger.warn("Conversion failure health cleanup unavailable", { component: "maintenance" });
  }
  return result.rowCount || 0;
}

export async function runDailyMaintenance() {
  try {
    const publicAgents = await db
      .select({ id: users.id, walletAddress: users.walletAddress })
      .from(users)
      .where(eq(users.isPublicProfile, true));
    let snapshots = 0;
    for (const agent of publicAgents) {
      try {
        await refreshTrackRecordAfterAnchor(agent.walletAddress, "confirmed");
        snapshots++;
      } catch (error) {
        logger.warn("Daily Track Record snapshot failed", { wallet: agent.walletAddress, error: String(error) });
      }
    }

    const expiring = await pool.query(
      `SELECT id, subject_wallet, domain, framework, expires_at
       FROM endorsements
       WHERE status = 'active'
         AND expires_at IS NOT NULL
         AND expires_at BETWEEN NOW() AND NOW() + INTERVAL '30 days'
         AND expiry_notified_at IS NULL`
    );
    for (const att of expiring.rows) {
      logger.warn("Endorsement expiring soon", {
        component: "maintenance",
        endorsementId: att.id,
        domain: att.domain,
        expiresAt: att.expires_at,
      });
      await pool.query(
        `UPDATE endorsements SET expiry_notified_at = NOW() WHERE id = $1`,
        [att.id]
      );
    }

    let purgedRateLimitRows = 0;
    try {
      purgedRateLimitRows = await purgeExpiredRateLimitRows();
    } catch (purgeErr: any) {
      logger.debug("Rate limit purge skipped during maintenance", {
        component: "maintenance",
        error: purgeErr?.message ?? String(purgeErr),
      });
    }

    let purgedConversionEvents = 0;
    try {
      purgedConversionEvents = await purgeExpiredConversionEvents();
      recordConversionTelemetryPurgeSuccess();
      await checkAndAlertConversionTelemetryPurge();
    } catch (purgeErr: any) {
      recordConversionTelemetryPurgeFailure();
      logger.debug("Conversion telemetry purge skipped during maintenance", {
        component: "maintenance",
        error: purgeErr?.message ?? String(purgeErr),
      });
      await checkAndAlertConversionTelemetryPurge();
    }

    const baseUrl = process.env.APP_BASE_URL || "https://kallido.xyz";
    await checkAndAlertIncidentQueue(baseUrl).catch((err: any) => {
      logger.debug("Incident queue alert check skipped", {
        component: "maintenance",
        error: err?.message ?? String(err),
      });
    });

    if (snapshots > 0 || expiring.rows.length > 0 || purgedRateLimitRows > 0 || purgedConversionEvents > 0) {
      logger.info("Daily maintenance complete", {
        component: "maintenance",
        snapshots,
        expiryNotifications: expiring.rows.length,
        purgedRateLimitRows,
        purgedConversionEvents,
      });
    }
  } catch (err: any) {
    logger.error("Daily maintenance error", { component: "maintenance", error: err.message });
  }
}

export async function sweepExpiredAcpReservations() {
  await pool.query("UPDATE commerce_checkouts SET status = 'expired' WHERE status = 'pending' AND expires_at <= NOW()");
}

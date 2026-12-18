import { isAddressText } from "@shared/chain-format";
import { sendError } from "../http-error";
import { type Express } from "express";
import crypto from "crypto";
import { db, pool } from "../db";
import { getRateLimitStats } from "../pgRateLimit";
import { logger } from "../logger";
import { anchors, users, apiKeys, visits, agentIncidents, FINALITY_SNAPSHOT_VERSION } from "@shared/schema";
import { eq, desc, sql, and, gte, gt, count, ne, isNotNull } from "drizzle-orm";
import { isWalletAuthenticated } from "../walletAuth";
import { refreshTrackRecordAfterAnchor, computeTrackRecordByWallet, runLeaderboardRefreshCycle, runTrackRecordRefreshCycle } from "../trackRecord";
import { getIncidentQueueAlertConfig } from "../alerts";
import { activationReport } from "../activation-report";
import { publicStats, operatorStats } from "../platform-stats";
import { traffic, campaigns } from "../traffic-reports";
import { transferTrial } from "../transfer-trial";
import type { RequestHandler } from "express";
import { requireAdmin, EXCLUDED_IP_HASHES, getClientIp, safeErrMsg } from "./helpers";
import { reconstructAuditTrail } from "../decisionTrace";
import { publicStatsRateLimiter } from "../reliability";
import {
  listRetryableFailedWebhookDeliveries,
  redactWebhookUrl,
  retryFailedWebhookDelivery,
} from "../webhook";
import { utcRows } from "../utc";

function report(load: () => Promise<unknown>): RequestHandler {
  return async (req, res) => {
    try {
      res.json(await load());
    } catch (error) {
      logger.withRequest(req).error("Report generation failed", { report: load.name, error: safeErrMsg(error) });
      sendError(res, 500, { message: "Failed to generate report" });
    }
  };
}

export function registerAdminRoutes(app: Express) {
  app.get("/v1/stats", publicStatsRateLimiter, report(publicStats));
  const reports = {
    stats: operatorStats, "conversion-funnel": activationReport, "utm-stats": campaigns, "traffic-sources": traffic,
  };
  for (const [endpoint, load] of Object.entries(reports)) {
    app.get("/api/admin/" + endpoint, isWalletAuthenticated, requireAdmin, report(load));
  }

  app.get("/api/admin/my-ip-hash", isWalletAuthenticated, requireAdmin, async (req: any, res) => {
    const ip = getClientIp(req);
    const ipHash = crypto.createHash("sha256").update(ip).digest("hex");
    const excluded = EXCLUDED_IP_HASHES.has(ipHash);
    const [visitCount] = await db.select({ count: sql<number>`COUNT(*)` }).from(visits).where(eq(visits.ipHash, ipHash));
    res.json({ ip_hash: ipHash, excluded, visit_count: visitCount?.count || 0 });
  });

  app.delete("/api/admin/visits/:ipHash", isWalletAuthenticated, requireAdmin, async (req: any, res) => {
    const { ipHash } = req.params;
    if (!/^[a-f0-9]{64}$/.test(ipHash)) {
      return sendError(res, 400, { message: "Invalid IP hash format" });
    }
    const result = await db.delete(visits).where(eq(visits.ipHash, ipHash));
    res.json({ deleted: true, ip_hash: ipHash });
  });

  app.get("/api/admin/trial/orphans", isWalletAuthenticated, requireAdmin, async (req: any, res) => {
    try {
      const result = await db.execute(sql`
        SELECT u.id as user_id, u.wallet_address, u.company_name as agent_name,
               u.trial_quota, u.trial_used, u.created_at,
               COUNT(DISTINCT c.id)::int as record_count,
               COUNT(DISTINCT ak.id)::int as key_count,
               MAX(c.created_at) as last_record_at,
               ARRAY_AGG(DISTINCT c.name) FILTER (WHERE c.name IS NOT NULL) as names
        FROM users u
        LEFT JOIN anchors c ON c.user_id = u.id
        LEFT JOIN api_keys ak ON ak.user_id = u.id
        WHERE u.wallet_address LIKE 'trial_%'
        GROUP BY u.id
        HAVING COUNT(c.id) > 0 OR COUNT(ak.id) > 0
        ORDER BY record_count DESC
      `);
      const orphans = result.rows;
      res.json({
        orphans,
        total: result.rows.length,
        total_records: result.rows.reduce((s: number, r: any) => s + r.record_count, 0),
        total_keys: result.rows.reduce((s: number, r: any) => s + r.key_count, 0),
      });
    } catch (err: any) {
      sendError(res, 500, { message: safeErrMsg(err) });
    }
  });

  app.post("/api/admin/trial/migrate", isWalletAuthenticated, requireAdmin, async (req: any, res) => {
    try {
      const trial_user_id = typeof req.body?.trial_user_id === "string" ? req.body.trial_user_id.trim() : "";
      const target_wallet = typeof req.body?.target_wallet === "string" ? req.body.target_wallet.trim() : "";

      if (!trial_user_id || !target_wallet) {
        return sendError(res, 400, { message: "trial_user_id and target_wallet are required" });
      }
      if (!isAddressText(target_wallet)) {
        return sendError(res, 400, { message: "target_wallet must be a valid Solana address" });
      }

      const [trialUser] = await db.select().from(users).where(eq(users.id, trial_user_id));
      if (!trialUser || !trialUser.walletAddress?.startsWith("trial_")) {
        return sendError(res, 404, { message: "Trial user not found or not a trial account" });
      }

      const [targetUser] = await db.select().from(users).where(eq(users.walletAddress, target_wallet));
      if (!targetUser) {
        return sendError(res, 404, { message: "Target wallet user not found" });
      }
      const transferred = await transferTrial(trialUser.id, targetUser.id);

      let updatedScore: any = null;
      try {
        await refreshTrackRecordAfterAnchor(target_wallet, "confirmed");
        const trackRecord = await computeTrackRecordByWallet(target_wallet);
        if (trackRecord) {
          updatedScore = { score: trackRecord.score, grade: trackRecord.grade };
        }
      } catch {}

      logger.withRequest(req).info("Admin trial migration", {
        trialUserId: trialUser.id,
        targetWallet: target_wallet,
        records: transferred.records,
        keys: transferred.keys,
      });

      res.json({
        success: true,
        transferred: { records: transferred.records, api_keys: transferred.keys },
        target_wallet,
        track_record_score: updatedScore,
      });
    } catch (err: any) {
      sendError(res, 500, { message: safeErrMsg(err) });
    }
  });

  const rateReports = new Map<number, { body: object; cachedAt: number }>();
  const RL_STATS_CACHE_TTL_MS = 30 * 1000;
  const rlStatsWindowMs = 60 * 1000;
  const rlStatsMax = 10;
  const rlStatsHits = new Map<string, { count: number; windowStart: number }>();

  function checkAdminRlStatsLimit(key: string): boolean {
    const now = Date.now();
    const entry = rlStatsHits.get(key);
    if (!entry || now - entry.windowStart >= rlStatsWindowMs) {
      rlStatsHits.set(key, { count: 1, windowStart: now });
      return true;
    }
    entry.count += 1;
    return entry.count <= rlStatsMax;
  }

  app.get("/api/admin/rate-limit-stats", isWalletAuthenticated, requireAdmin, async (req: any, res) => {
    const callerKey = req.walletAddress || getClientIp(req);
    if (!checkAdminRlStatsLimit(callerKey)) {
      return sendError(res, 429, { code: "rate_limited", message: "Slow down — max 10 req/min for this endpoint" });
    }

    try {
      const parsed = parseInt((req.query.top as string) || "10", 10);
      const topN = Math.min(50, Math.max(1, Number.isNaN(parsed) ? 10 : parsed));
      const snapshot = rateReports.get(topN);
      if (snapshot && Date.now() - snapshot.cachedAt < RL_STATS_CACHE_TTL_MS) return res.json(snapshot.body);
      const stats = await getRateLimitStats(topN);

      const byNamespace = stats.reduce<Record<string, typeof stats>>((groups, row) => {
        (groups[row.namespace] ??= []).push(row);
        return groups;
      }, Object.create(null));

      const body = {
        generated_at: new Date().toISOString(),
        top_n_per_namespace: topN,
        namespaces: byNamespace,
      };

      rateReports.set(topN, { body, cachedAt: Date.now() });
      return res.json(body);
    } catch (err: any) {
      logger.error("Failed to fetch rate-limit stats", { component: "admin", error: err.message });
      return sendError(res, 500, { code: "internal_error", message: "Failed to fetch rate-limit stats" });
    }
  });

  app.get("/api/admin/incident-queue/alert-config", isWalletAuthenticated, requireAdmin, (req: any, res) => {
    res.json(getIncidentQueueAlertConfig());
  });

  app.get("/api/admin/trial/funnel", isWalletAuthenticated, requireAdmin, async (req: any, res) => {
    try {
      const result = await db.execute(sql`
        SELECT
          u.id, u.created_at, u.trial_quota, u.trial_used,
          COALESCE(NULLIF(u.agent_name, ''), u.company_name) AS agent_name,
          u.webhook_url IS NOT NULL AS has_webhook,
          COALESCE(ak.requests, 0)::int AS total_key_requests,
          ak.last_used_at AS key_last_used_at,
          COUNT(c.id)::int AS record_count,
          COUNT(c.id) FILTER (WHERE c.chain_status = 'confirmed' AND c.finalized_at IS NOT NULL)::int AS confirmed_count,
          MIN(c.created_at) AS first_record_at,
          MAX(c.created_at) AS last_record_at
        FROM users u
        LEFT JOIN (
          SELECT user_id, sum(request_count) AS requests, max(last_used_at) AS last_used_at
          FROM api_keys WHERE is_active GROUP BY user_id
        ) ak ON ak.user_id = u.id
        LEFT JOIN anchors c ON c.user_id = u.id
        WHERE u.wallet_address LIKE 'trial_%'
        GROUP BY u.id, u.agent_name, u.company_name, u.created_at,
                 u.trial_quota, u.trial_used, u.webhook_url, ak.requests, ak.last_used_at
        ORDER BY u.created_at DESC
      `);

      const now = Date.now();

      const agents = (result.rows as any[]).map((r) => {
        const keyRequests = Number(r.total_key_requests) || 0;
        const recordCount = Number(r.record_count) || 0;
        const confirmedCount = Number(r.confirmed_count) || 0;
        const trialUsed = Number(r.trial_used) || 0;
        const trialQuota = Number(r.trial_quota) || 10;

        let stage: string;
        if (trialUsed >= trialQuota && trialUsed > 0) {
          stage = "quota_exhausted";
        } else if (confirmedCount > 0) {
          stage = "record_confirmed";
        } else if (recordCount > 0) {
          stage = "record_attempted";
        } else if (keyRequests > 0) {
          stage = "key_used";
        } else {
          stage = "zombie";
        }

        const createdAt = r.created_at ? new Date(r.created_at).getTime() : now;
        const lastActivity = Math.max(createdAt, ...[r.last_record_at, r.key_last_used_at]
          .filter(Boolean).map(value => new Date(value).getTime()));
        const daysSince = (time: number) => Math.floor((now - time) / 86_400_000);
        const key = { total_requests: keyRequests, last_used_at: r.key_last_used_at ?? null };
        return {
          agent_name: r.agent_name, registered_at: r.created_at, stage, key,
          days_since_registration: daysSince(createdAt), days_since_last_activity: daysSince(lastActivity),
          has_webhook: r.has_webhook === true || r.has_webhook === "true",
          records: {
            attempted: recordCount,
            confirmed: confirmedCount,
            first_at: r.first_record_at ?? null,
            last_at: r.last_record_at ?? null,
          },
          trial: {
            used: trialUsed,
            quota: trialQuota,
            remaining: Math.max(0, trialQuota - trialUsed),
          },
        };
      });

      const stageCounts = agents.reduce(
        (acc, a) => { acc[a.stage] = (acc[a.stage] || 0) + 1; return acc; },
        {} as Record<string, number>,
      );

      const STAGES = ["zombie", "key_used", "record_attempted", "record_confirmed", "quota_exhausted"];

      return res.json({
        generated_at: new Date().toISOString(),
        total: agents.length,
        funnel: STAGES.map((s) => ({ stage: s, count: stageCounts[s] || 0 })),
        agents,
      });
    } catch (err: any) {
      logger.error("Failed to fetch trial funnel", { component: "admin", error: err.message });
      return sendError(res, 500, { code: "internal_error", message: safeErrMsg(err) });
    }
  });

  app.post("/api/admin/track-record/refresh", isWalletAuthenticated, requireAdmin, async (req, res) => {
    try {
      await runLeaderboardRefreshCycle();
      await runTrackRecordRefreshCycle();
      res.json({ success: true, message: "Track Record and rankings refresh cycles completed" });
    } catch (err: any) {
      sendError(res, 500, { message: safeErrMsg(err) });
    }
  });

  app.get("/api/admin/record-callbacks/exhausted", isWalletAuthenticated, requireAdmin, async (req: any, res) => {
    try {
      const limit = 25;
      const rows = await db.select({
        id: anchors.id,
        webhookAttempts: anchors.webhookAttempts,
        webhookLastAttempt: anchors.webhookLastAttempt,
        webhookUrl: anchors.webhookUrl,
      }).from(anchors).where(and(
        eq(anchors.webhookStatus, "failed"),
        gt(anchors.webhookAttempts, 0),
        isNotNull(anchors.webhookLastAttempt),
        isNotNull(anchors.webhookUrl),
      )).orderBy(desc(anchors.webhookLastAttempt), desc(anchors.id)).limit(limit);

      res.json({
        callbacks: rows.map((row) => ({
          recordId: row.id,
          attempts: row.webhookAttempts,
          lastAttempt: row.webhookLastAttempt,
          destination: redactWebhookUrl(row.webhookUrl!),
        })),
        limit,
      });
    } catch {
      logger.withRequest(req).error("Failed to list exhausted record callbacks");
      sendError(res, 500, { code: "internal_error", message: "Failed to list exhausted record callbacks." });
    }
  });

  app.get("/api/admin/record-callbacks/failed", isWalletAuthenticated, requireAdmin, async (req: any, res) => {
    try {
      const callbacks = await listRetryableFailedWebhookDeliveries();
      res.json({ callbacks, total: callbacks.length });
    } catch {
      logger.withRequest(req).error("Failed to list retryable record callbacks");
      sendError(res, 500, { code: "internal_error", message: "Failed to list retryable record callbacks." });
    }
  });

  app.post(
    "/api/admin/record-callbacks/:recordId/retry",
    isWalletAuthenticated,
    requireAdmin,
    async (req: any, res) => {
      const anchorId = typeof req.params.recordId === "string"
        ? req.params.recordId
        : "";
      try {
        const result = await retryFailedWebhookDelivery(anchorId);
        if (!result.retried) {
          return sendError(res, 409, {
            code: "callback_not_retryable",
            message: "This record callback is not eligible for manual retry.",
          });
        }

        logger.withRequest(req).info("Admin retried failed record callback", {
          action: "record_webhook_retry",
          operator_wallet: req.session.walletAddress,
          record_id: anchorId,
          previous_attempts: result.previousAttempts,
        });
        return res.status(202).json({
          success: true,
          record_id: anchorId,
          status: "pending",
        });
      } catch {
        logger.withRequest(req).error("Failed to queue record callback retry", {
          action: "record_webhook_retry",
          record_id: anchorId,
        });
        return sendError(res, 500, {
          code: "internal_error",
          message: "Failed to queue record callback retry.",
        });
      }
    },
  );


  app.get("/api/admin/incidents/proposed", isWalletAuthenticated, requireAdmin, async (req: any, res) => {
    try {
      const result = await db.execute(sql`
        SELECT id, wallet_address, anchor_id, type, reason, detected_at, auto_confirmed, notes
        FROM agent_incidents
        WHERE status = 'proposed'
        ORDER BY detected_at ASC
      `);
      res.json({
        incidents: utcRows(result.rows as Record<string, unknown>[], ["detected_at"]),
        total: result.rows.length,
      });
    } catch (err: any) {
      logger.withRequest(req).error("Proposed incidents fetch error");
      sendError(res, 500, { message: safeErrMsg(err) });
    }
  });

  app.post("/api/admin/incidents/bulk-reject", isWalletAuthenticated, requireAdmin, async (req: any, res) => {
    try {
      const { ids, notes } = req.body || {};
      if (!Array.isArray(ids) || ids.length === 0) {
        return sendError(res, 400, { message: "ids must be a non-empty array of incident IDs" });
      }
      if (!ids.every((id: unknown) => typeof id === "string")) {
        return sendError(res, 400, { message: "All IDs must be strings" });
      }
      const selected = Array.from(new Set<string>(ids));
      const adminNotes = typeof notes === "string" ? notes : null;
      const result = await db.execute(sql`
        UPDATE agent_incidents
        SET status = 'rejected', notes = ${adminNotes}
        WHERE id IN (${sql.join(selected.map(id => sql`${id}`), sql`, `)})
          AND status = 'proposed'
        RETURNING id
      `);
      const rejectedIds = result.rows.map(row => row.id);
      res.json({ success: true, rejected: rejectedIds.length, ids: rejectedIds });
    } catch (err: any) {
      logger.withRequest(req).error("Bulk-reject incidents error");
      sendError(res, 500, { message: safeErrMsg(err) });
    }
  });

  const MISSING_INTENT_REASON =
    "outcome anchored without any intent — action executed without prior intent declaration (potential deliberate omission)";

  app.post("/api/admin/repair/void-false-why-incidents", isWalletAuthenticated, requireAdmin, async (req, res) => {
    try {
      const open = await db.execute(sql`
        SELECT id, wallet_address, anchor_id
        FROM agent_incidents
        WHERE type    = 'major'
          AND reason  = ${MISSING_INTENT_REASON}
          AND status != 'rejected'
          AND anchor_id IS NOT NULL
        ORDER BY detected_at ASC
      `);

      let voided = 0;
      const affectedWallets = new Set<string>();

      for (const row of open.rows as Array<{ id: string; wallet_address: string; anchor_id: string }>) {
        try {
          const result = await reconstructAuditTrail(row.wallet_address, row.anchor_id);
          if (result.verification?.intent_anchored) {
            await db.execute(sql`
              UPDATE agent_incidents
              SET status = 'rejected',
                  notes  = 'Voided by admin repair: intent record found via session seal fallback'
              WHERE id = ${row.id}
            `);
            voided++;
            affectedWallets.add(row.wallet_address);
          }
        } catch {
        }
      }

      if (affectedWallets.size > 0) {
        for (const wallet of affectedWallets) {
          await db.execute(sql`
            DELETE FROM track_record_snapshots WHERE wallet_address = ${wallet}
          `);
        }
        await runLeaderboardRefreshCycle();
        await runTrackRecordRefreshCycle();
      }

      const details = { checked: open.rows.length, voided, affected_wallets: affectedWallets.size };
      logger.info("Admin intent incident repair completed", details);
      res.json({ ...details, success: true, affected_wallet_list: Array.from(affectedWallets) });
    } catch (err: any) {
      logger.error("Admin intent incident repair error", { error: err.message });
      sendError(res, 500, { message: safeErrMsg(err) });
    }
  });
}

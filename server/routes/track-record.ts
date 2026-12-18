import { sendError } from "../http-error";
import { publicRecordStatus } from "../finality";
import { type Express } from "express";
import { z } from "zod";
import { db, pool } from "../db";
import { logger } from "../logger";
import { anchors, users, endorsements, agentIncidents } from "@shared/schema";
import { eq, desc, sql, and, gte, count } from "drizzle-orm";
import { isWalletAuthenticated } from "../walletAuth";
import { publicReadRateLimiter, publicSearchRateLimiter, publicCompareRateLimiter, incidentReevaluationRateLimiter } from "../reliability";
import { endorsementPoints, getGrade } from "@shared/track-record";
import { readEndorsementSignals, computeTrackRecord, computeTrackRecordByWallet, getLeaderboard, generateTrackRecordBadgeSvg, getCalibrationSummaryByWallet } from "../trackRecord";
import { reconstructAuditTrail } from "../decisionTrace";
import { safeHttpUrlSchema } from "@shared/url";
import { isAdminWallet, computeDrift } from "./helpers";

export function registerTrackRecordRoutes(app: Express) {

  app.get("/v1/rankings", publicSearchRateLimiter, async (req, res) => {
    try {
      res.setHeader("Cache-Control", "private, no-store");
      const VALID_CAL_FILTERS = ["calibrated", "overconfident", "underconfident"] as const;
      type CalFilter = typeof VALID_CAL_FILTERS[number];
      const rawCalibration = req.query.calibration as string | undefined;
      const filters = {
        page: req.query.page ? parseInt(req.query.page as string, 10) : undefined,
        limit: req.query.limit ? parseInt(req.query.limit as string, 10) : undefined,
        category: (req.query.category as string) || undefined,
        search: (req.query.search as string) || undefined,
        endorsedOnly: req.query.endorsed === "true",
        calibratedOnly: req.query.calibrated === "true",
        calibrationFilter: (VALID_CAL_FILTERS as readonly string[]).includes(rawCalibration ?? "") ? rawCalibration as CalFilter : undefined,
        sortBy: (req.query.sort as "score" | "records" | "streak" | "endorsements" | "calibration") || undefined,
      };
      const result = await getLeaderboard(filters);
      res.json(result);
    } catch (err: any) {
      sendError(res, 500, { message: err.message });
    }
  });

  app.get("/v1/track-record/preview", isWalletAuthenticated, async (req: any, res) => {
    try {
      const walletAddress = req.walletAddress;
      const [user] = await db.select().from(users).where(eq(users.walletAddress, walletAddress));
      if (!user) return sendError(res, 404, { message: "User not found" });
      const trackRecord = await computeTrackRecord(user.id);
      const rankResult = await getLeaderboard({ limit: 100 });
      const allEntries = rankResult.entries;
      const hypotheticalRank = allEntries.filter((e: any) => e.score > trackRecord.score).length + 1;
      res.json({
        ...trackRecord,
        walletAddress,
        isPublicProfile: user.isPublicProfile,
        hypotheticalRank,
        totalPublicAgents: rankResult.total,
        agentName: user.agentName,
        agentCategory: user.agentCategory,
      });
    } catch (err: any) {
      sendError(res, 500, { message: err.message });
    }
  });

  app.get("/v1/agents/compare", publicCompareRateLimiter, async (req, res) => {
    try {
      res.setHeader("Cache-Control", "private, no-store");
      const walletsParam = req.query.wallets as string;
      if (!walletsParam) return sendError(res, 400, { message: "wallets query param required (comma-separated)" });
      const wallets = walletsParam.split(",").map((w) => w.trim()).filter(Boolean).slice(0, 5);
      if (wallets.length < 2) return sendError(res, 400, { message: "At least 2 wallet addresses required" });

      const agents = await Promise.all(
        wallets.map(async (wallet) => {
          const [user] = await db.select().from(users).where(eq(users.walletAddress, wallet));
          if (!user || !user.isPublicProfile) return null;
          const trackRecord = await computeTrackRecordByWallet(wallet);
          if (!trackRecord) return null;
          return {
            walletAddress: wallet,
            agentName: user.agentName,
            agentCategory: user.agentCategory,
            agentDescription: user.agentDescription,
            agentWebsite: user.agentWebsite,
            ...trackRecord,
          };
        }),
      );

      const valid = agents.filter(Boolean);
      if (valid.length < 2) return sendError(res, 404, { message: "Need at least 2 public agents to compare" });
      res.json({ agents: valid });
    } catch (err: any) {
      sendError(res, 500, { message: err.message });
    }
  });

  app.get("/v1/agents/search", publicSearchRateLimiter, async (req, res) => {
    try {
      res.setHeader("Cache-Control", "private, no-store");
      const domain = req.query.domain as string | undefined;
      const standard = req.query.standard as string | undefined;

      if (!domain && !standard) {
        return sendError(res, 400, { message: "At least one of domain or standard query param is required" });
      }

      let whereClause = `a.status = 'active' AND (a.expires_at IS NULL OR a.expires_at > NOW()) AND u.is_public_profile = true AND endorser_u.is_public_profile = true`;
      const params: any[] = [];

      if (domain) {
        params.push(domain);
        whereClause += ` AND a.domain = $${params.length}`;
      }
      if (standard) {
        params.push(`%${standard}%`);
        whereClause += ` AND a.framework ILIKE $${params.length}`;
      }

      const { pool: pgPool } = await import("../db");
      const result = await pgPool.query(
        `SELECT DISTINCT u.wallet_address, u.agent_name, u.agent_category, u.agent_description, u.agent_website,
          a.domain, a.framework, a.endorser_name, a.created_at AS endorsed_at
         FROM users u
         JOIN endorsements a ON a.subject_wallet = u.wallet_address
         LEFT JOIN users endorser_u ON endorser_u.wallet_address = a.endorser_wallet
         WHERE ${whereClause}
         ORDER BY u.agent_name ASC LIMIT 50`,
        params
      );
      res.json(result.rows);
    } catch (err: any) {
      sendError(res, 500, { message: err.message });
    }
  });

  app.get("/v1/agents/:wallet/timeline", publicReadRateLimiter, async (req, res) => {
    try {
      res.setHeader("Cache-Control", "private, no-store");
      const { wallet } = req.params;
      let limit: number;
      if (req.query.limit !== undefined && req.query.limit !== "") {
        const parsed = Number(req.query.limit);
        if (!Number.isInteger(parsed) || parsed < 1) {
          return sendError(res, 400, { code: "invalid_request", message: "limit must be a positive integer" });
        }
        limit = Math.min(100, parsed);
      } else {
        limit = 50;
      }
      const MAX_TIMELINE_OFFSET = 10_000;
      const requestedOffset = Math.max(0, Number(req.query.offset) || 0);
      if (requestedOffset > MAX_TIMELINE_OFFSET) {
        return sendError(res, 400, {
          message: `offset must be <= ${MAX_TIMELINE_OFFSET}`,
        });
      }
      const offset = requestedOffset;

      const [user] = await db
        .select({ id: users.id, isPublicProfile: users.isPublicProfile })
        .from(users)
        .where(eq(users.walletAddress, wallet));

      if (!user || !user.isPublicProfile) {
        return sendError(res, 404, { message: "Agent profile not found or not public" });
      }

      const [countResult, events] = await Promise.all([
        db.execute(sql`
          SELECT COUNT(*) AS total
          FROM anchors
          WHERE user_id = ${user.id} AND chain_status = 'confirmed' AND finalized_at IS NOT NULL AND is_public = true
        `),
        db.execute(sql`
          SELECT
            id,
            name,
            hash,
            chain_status,
            tx_hash,
            metadata,
            created_at,
            CASE
              WHEN metadata IS NOT NULL AND metadata->>'agent_id' IS NOT NULL THEN 'audit'
              WHEN metadata IS NOT NULL AND (metadata->>'model_hash' IS NOT NULL OR metadata->>'strategy_hash' IS NOT NULL OR metadata->>'version_number' IS NOT NULL) THEN 'metadata_record'
              ELSE 'record'
            END AS event_type,
            CASE
              WHEN metadata IS NOT NULL AND metadata->>'agent_id' IS NOT NULL THEN metadata->>'action_description'
              ELSE NULL
            END AS action_description,
            CASE
              WHEN metadata IS NOT NULL THEN metadata->>'model_hash'
              ELSE NULL
            END AS model_hash,
            CASE
              WHEN metadata IS NOT NULL THEN metadata->>'strategy_hash'
              ELSE NULL
            END AS strategy_hash,
            CASE
              WHEN metadata IS NOT NULL THEN metadata->>'version_number'
              ELSE NULL
            END AS version_number
          FROM anchors
          WHERE user_id = ${user.id} AND chain_status = 'confirmed' AND finalized_at IS NOT NULL AND is_public = true
          ORDER BY created_at DESC
          LIMIT ${limit} OFFSET ${offset}
        `),
      ]);

      const total = Number((countResult.rows[0] as any)?.total || 0);
      res.json({
        walletAddress: wallet,
        events: events.rows,
        total,
        limit,
        offset,
      });
    } catch (err: any) {
      sendError(res, 500, { message: err.message });
    }
  });

  app.get(
    "/v1/agents/:wallet/trace",
    publicReadRateLimiter,
    incidentReevaluationRateLimiter,
    async (req: any, res) => {
    try {
      const { wallet } = req.params;
      const recordId = req.query.record_id as string;

      if (!recordId || typeof recordId !== "string") {
        return sendError(res, 400, { message: "record_id query parameter is required" });
      }

      const sessionWallet: string | undefined = req.session?.walletAddress;
      const recordIncidents =
        typeof sessionWallet === "string" &&
        sessionWallet.length > 0 &&
        (isAdminWallet(sessionWallet) || sessionWallet === wallet);

      const result = await reconstructAuditTrail(wallet, recordId, { recordIncidents });
      res.json(result);
    } catch (err: any) {
      if (err.status && err.error) {
        return sendError(res, err.status, { message: err.error });
      }
      logger.error("Incident report error", { error: err.message });
      sendError(res, 500, { message: err.message });
    }
    },
  );

  const MISSING_INTENT_REASON =
    "outcome anchored without any intent — action executed without prior intent declaration (potential deliberate omission)";

  app.post(
    "/api/trace/:wallet/:recordId/re-evaluate",
    publicReadRateLimiter,
    incidentReevaluationRateLimiter,
    isWalletAuthenticated,
    async (req: any, res) => {
    try {
      const { wallet, recordId } = req.params;
      const sessionWallet = req.walletAddress as string | undefined;

      if (
        !sessionWallet ||
        (!isAdminWallet(sessionWallet) && sessionWallet !== wallet)
      ) {
        return sendError(res, 403, { message: "Owner or admin access required" });
      }

      const result = await reconstructAuditTrail(wallet, recordId);

      let incidentsVoided = 0;

      if (result.verification?.intent_anchored) {
        const existing = await db.execute(sql`
          SELECT id FROM agent_incidents
          WHERE wallet_address = ${wallet}
            AND anchor_id = ${recordId}
            AND type = 'major'
            AND reason = ${MISSING_INTENT_REASON}
            AND status != 'rejected'
        `);
        if (existing.rows.length > 0) {
          await db.execute(sql`
            UPDATE agent_incidents
            SET status    = 'rejected',
                notes     = 'Voided by re-evaluation: intent record found via session seal fallback'
            WHERE wallet_address = ${wallet}
              AND anchor_id      = ${recordId}
              AND type          = 'major'
              AND reason        = ${MISSING_INTENT_REASON}
              AND status       != 'rejected'
          `);
          incidentsVoided = existing.rows.length;
          await db.execute(sql`
            DELETE FROM track_record_snapshots WHERE wallet_address = ${wallet}
          `);
        }
      }

      return res.json({ ...result, incidents_voided: incidentsVoided });
    } catch (err: any) {
      if (err.status && err.error) {
        return sendError(res, err.status, { message: err.error });
      }
      logger.error("Re-evaluate error", { error: err.message });
      sendError(res, 500, { message: err.message });
    }
    },
  );

  app.get("/v1/agents/:wallet/incidents", publicReadRateLimiter, async (req, res) => {
    try {
      res.setHeader("Cache-Control", "private, no-store");
      const { wallet } = req.params;

      const [userCheck] = await db
        .select({ isPublicProfile: users.isPublicProfile })
        .from(users)
        .where(eq(users.walletAddress, wallet));
      if (!userCheck || !userCheck.isPublicProfile) {
        return sendError(res, 404, { message: "Agent profile not found or not public" });
      }

      const rows = await db.execute(sql`
        SELECT id, wallet_address, anchor_id, type, status, reason, auto_confirmed, detected_at, confirmed_at
        FROM agent_incidents
        WHERE wallet_address = ${wallet}
        ORDER BY detected_at DESC
      `);
      res.json({ incidents: rows.rows });
    } catch (err: any) {
      logger.error("Incidents fetch error", { error: err.message });
      sendError(res, 500, { message: err.message });
    }
  });

  app.post("/api/admin/incidents/:id/confirm", isWalletAuthenticated, async (req: any, res) => {
    try {
      const walletAddress = req.walletAddress;
      if (!walletAddress || !isAdminWallet(walletAddress)) {
        return sendError(res, 403, { message: "Admin access required" });
      }
      const { id } = req.params;
      const notes = req.body?.notes || null;
      const result = await db.execute(sql`
        UPDATE agent_incidents
        SET status = 'confirmed', confirmed_at = NOW(), notes = ${notes}
        WHERE id = ${id} AND status = 'proposed'
        RETURNING *
      `);
      if (result.rows.length === 0) {
        return sendError(res, 404, { message: "Incident not found or already confirmed" });
      }
      res.json({ success: true, incident: result.rows[0] });
    } catch (err: any) {
      logger.error("Incident confirm error", { error: err.message });
      sendError(res, 500, { message: err.message });
    }
  });

  app.post("/api/admin/incidents/:id/reject", isWalletAuthenticated, async (req: any, res) => {
    try {
      const walletAddress = req.walletAddress;
      if (!walletAddress || !isAdminWallet(walletAddress)) {
        return sendError(res, 403, { message: "Admin access required" });
      }
      const { id } = req.params;
      const notes = req.body?.notes || null;
      const result = await db.execute(sql`
        UPDATE agent_incidents
        SET status = 'rejected', notes = ${notes}
        WHERE id = ${id} AND status = 'proposed'
        RETURNING *
      `);
      if (result.rows.length === 0) {
        return sendError(res, 404, { message: "Incident not found or not in proposed state" });
      }
      res.json({ success: true, incident: result.rows[0] });
    } catch (err: any) {
      logger.error("Incident reject error", { error: err.message });
      sendError(res, 500, { message: err.message });
    }
  });

  app.get("/v1/agents/:wallet", publicReadRateLimiter, async (req, res) => {
    try {
      res.setHeader("Cache-Control", "private, no-store");
      const { wallet } = req.params;
      const [user] = await db
        .select()
        .from(users)
        .where(eq(users.walletAddress, wallet));

      if (!user || !user.isPublicProfile) {
        return sendError(res, 404, { message: "Agent profile not found or not public" });
      }

      const trackRecord = await computeTrackRecordByWallet(wallet);
      if (!trackRecord) {
        return sendError(res, 404, { message: "Agent profile not found or not public" });
      }

      const now = new Date();
      const thirtyDaysAgo = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);

      const MAX_PROFILE_ENDORSEMENTS = 100;
      const MAX_PROFILE_DECISION_RECORDS = 500;
      const [recentRecords, agentEndorsements, recentDecisionRecords] = await Promise.all([
        db
          .select({
            id: anchors.id,
            name: anchors.name,
            txHash: anchors.txHash,
            finalizedAt: anchors.finalizedAt,
            chainStatus: anchors.chainStatus,
            anchored_at: anchors.createdAt,
          })
          .from(anchors)
          .where(and(eq(anchors.userId, user.id), eq(anchors.isPublic, true), eq(anchors.chainStatus, "confirmed"), sql`${anchors.finalizedAt} IS NOT NULL`))
          .orderBy(desc(anchors.createdAt))
          .limit(20),
        db.execute(sql`
          SELECT a.id, a.endorser_wallet, a.endorser_name, a.domain, a.framework, a.title, a.description, a.expires_at, a.status, a.created_at
          FROM endorsements a JOIN users u ON u.wallet_address = a.endorser_wallet AND u.is_public_profile
          WHERE a.subject_wallet = ${wallet} AND a.status = 'active' AND (a.expires_at IS NULL OR a.expires_at > ${now})
          ORDER BY a.created_at DESC LIMIT ${MAX_PROFILE_ENDORSEMENTS}
        `),
        db
          .select({
            id: anchors.id,
            metadata: anchors.metadata,
            createdAt: anchors.createdAt,
          })
          .from(anchors)
          .where(and(
            eq(anchors.userId, user.id),
            eq(anchors.isPublic, true),
            gte(anchors.createdAt, thirtyDaysAgo),
            sql`${anchors.metadata}->>'decision_id' IS NOT NULL`
          ))
          .orderBy(desc(anchors.createdAt))
          .limit(MAX_PROFILE_DECISION_RECORDS)
          .then(rows => rows.reverse()),
      ]);

      const eligible = await readEndorsementSignals([wallet], now);
      const signals = new Map(eligible.map(edge => [edge.id, edge]));
      const counted = new Set(eligible.sort((a, b) => b.score - a.score).slice(0, 3).map(edge => edge.id));
      const chainMap = new Map<string, { meta: Record<string, any>; createdAt: Date }[]>();
      for (const record of recentDecisionRecords) {
        const meta = (record.metadata || {}) as Record<string, any>;
        const did = meta.decision_id as string | undefined;
        if (!did) continue;
        if (!chainMap.has(did)) chainMap.set(did, []);
        chainMap.get(did)!.push({ meta, createdAt: record.createdAt as Date });
      }

      let chainsWithDrift = 0;
      let lastDriftAt: Date | null = null;
      const multiAnchorChains = [...chainMap.values()].filter(v => v.length >= 2);

      for (const chain of multiAnchorChains) {
        const sorted = chain.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
        const drift = computeDrift(sorted.map(c => c.meta));
        if (!drift.context_coherent) {
          chainsWithDrift++;
          const latestInChain = sorted[sorted.length - 1].createdAt;
          if (!lastDriftAt || latestInChain > lastDriftAt) lastDriftAt = latestInChain;
        }
      }

      const executionContextSummary = {
        decision_chains_30d: multiAnchorChains.length,
        chains_with_drift: chainsWithDrift,
        has_recent_drift: chainsWithDrift > 0,
        last_drift_detected_at: lastDriftAt ?? null,
      };

      res.json({
        walletAddress: user.walletAddress,
        agentName: user.agentName,
        agentCategory: user.agentCategory,
        agentDescription: user.agentDescription,
        agentWebsite: user.agentWebsite,
        ...trackRecord,
        execution_context_summary: executionContextSummary,
        recentRecords: recentRecords.map(row => ({ record_id: row.id, name: row.name, status: publicRecordStatus(row), anchored_at: row.anchored_at })),
        endorsements: agentEndorsements.rows.map(row => {
          const edge = signals.get(String(row.id));
          return { ...row, endorser_grade: getGrade(edge?.score ?? 0), endorsement_value: edge && counted.has(edge.id) ? Number(endorsementPoints(edge).toFixed(2)) : 0 };
        }),
      });
    } catch (err: any) {
      sendError(res, 500, { message: err.message });
    }
  });

  app.patch("/api/user/agent-profile", isWalletAuthenticated, async (req: any, res) => {
    try {
      const walletAddress = req.walletAddress;
      const schema = z.object({
        agentName: z.string().max(80).optional().nullable(),
        agentDescription: z.string().max(300).optional().nullable(),
        agentWebsite: safeHttpUrlSchema.optional().nullable().or(z.literal("")),
        agentCategory: z.enum(["trading", "data", "content", "code", "research", "assistant", "healthcare", "finance", "legal", "security", "other"]).optional().nullable(),
        isPublicProfile: z.boolean().optional(),
      });

      const data = schema.parse(req.body);

      await db
        .update(users)
        .set({
          ...(data.agentName !== undefined ? { agentName: data.agentName } : {}),
          ...(data.agentDescription !== undefined ? { agentDescription: data.agentDescription } : {}),
          ...(data.agentWebsite !== undefined ? { agentWebsite: data.agentWebsite || null } : {}),
          ...(data.agentCategory !== undefined ? { agentCategory: data.agentCategory } : {}),
          ...(data.isPublicProfile !== undefined ? { isPublicProfile: data.isPublicProfile } : {}),
          updatedAt: new Date(),
        })
        .where(eq(users.walletAddress, walletAddress));

      const [updated] = await db.select().from(users).where(eq(users.walletAddress, walletAddress));
      res.json(updated);
    } catch (err: any) {
      if (err.name === "ZodError") {
        return sendError(res, 400, { message: "Validation error", errors: err.errors });
      }
      sendError(res, 500, { message: err.message });
    }
  });

  app.get("/v1/track-record/:wallet", publicReadRateLimiter, async (req, res) => {
    try {
      res.setHeader("Cache-Control", "private, no-store");
      const { wallet } = req.params;

      const [userCheck] = await db
        .select({ isPublicProfile: users.isPublicProfile })
        .from(users)
        .where(eq(users.walletAddress, wallet));
      if (!userCheck || !userCheck.isPublicProfile) {
        return sendError(res, 404, { message: "Agent profile not found or not public" });
      }

      const trackRecord = await computeTrackRecordByWallet(wallet);
      if (!trackRecord) {
        return sendError(res, 404, { message: "Wallet not found" });
      }
      const { activeEndorsements, incidents, ...record } = trackRecord;
      res.json(record);
    } catch (err: any) {
      sendError(res, 500, { message: err.message });
    }
  });

  app.get("/badge/agent/:wallet.svg", publicReadRateLimiter, async (req, res) => {
    try {
      const wallet = req.params.wallet;

      const [userCheck] = await db
        .select({ isPublicProfile: users.isPublicProfile })
        .from(users)
        .where(eq(users.walletAddress, wallet));
      const privateFallback = `<svg xmlns="http://www.w3.org/2000/svg" width="130" height="24" role="img"><rect width="130" height="24" rx="5" fill="#1E1E1E"/><rect width="130" height="24" rx="5" fill="none" stroke="rgba(255,255,255,0.08)" stroke-width="1"/><text x="65" y="16" fill="rgba(255,255,255,0.7)" text-anchor="middle" font-family="'Segoe UI','Helvetica Neue',Arial,sans-serif" font-weight="600" font-size="11">kallido: Unknown</text></svg>`;
      if (!userCheck || !userCheck.isPublicProfile) {
        res.setHeader("Content-Type", "image/svg+xml");
        res.setHeader("Cache-Control", "private, no-store");
        return res.send(privateFallback);
      }

      const [trackRecord, calibration] = await Promise.all([
        computeTrackRecordByWallet(wallet),
        getCalibrationSummaryByWallet(wallet),
      ]);

      if (!trackRecord) {
        res.setHeader("Content-Type", "image/svg+xml");
        res.setHeader("Cache-Control", "private, no-store");
        return res.send(privateFallback);
      }

      const vCount = (trackRecord.incidents?.minor || 0) + (trackRecord.incidents?.major || 0);
      const svg = generateTrackRecordBadgeSvg(trackRecord.grade, trackRecord.score, trackRecord.activeEndorsements ?? 0, vCount, calibration?.biasLabel ?? null);
      res.setHeader("Content-Type", "image/svg+xml");
      res.setHeader("Cache-Control", "private, no-store");
      res.send(svg);
    } catch (error) {
      logger.withRequest(req).error("Failed to generate trust badge");
      sendError(res, 500, { message: "Failed to render badge" });
    }
  });

  app.get("/badge/agent/:wallet.md", publicReadRateLimiter, async (req, res) => {
    try {
      const wallet = req.params.wallet;

      const [userCheck] = await db
        .select({ isPublicProfile: users.isPublicProfile })
        .from(users)
        .where(eq(users.walletAddress, wallet));
      if (!userCheck || !userCheck.isPublicProfile) {
        return sendError(res, 404, { message: "Agent profile not found or not public" });
      }

      const baseUrl = `https://${req.get("host")}`;
      const badgeUrl = `${baseUrl}/badge/agent/${wallet}.svg`;
      const linkUrl = `${baseUrl}/agent/${wallet}`;
      const markdown = `[![Kallido Trust](${badgeUrl})](${linkUrl})`;
      res.setHeader("Cache-Control", "private, no-store");
      res.json({ markdown, badgeUrl, linkUrl });
    } catch (error) {
      sendError(res, 500, { message: "Failed to generate markdown" });
    }
  });

}

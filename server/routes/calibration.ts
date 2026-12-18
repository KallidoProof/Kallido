import { sendError } from "../http-error";
import { type Express, type Request, type Response, type NextFunction } from "express";
import { db, pool } from "../db";
import { logger } from "../logger";
import { anchors, users, agentOutcomes, apiKeys } from "@shared/schema";
import { eq, or, and, gte } from "drizzle-orm";
import { z } from "zod";
import crypto from "crypto";
import { validateApiKey, getClientIp } from "./helpers";
import { publicCalibrationRateLimiter, outcomeSubmitRateLimiter, calibrationCsvExportRateLimiter, csvAnonStore, CSV_OWNER_RL_NAMESPACE, CSV_OWNER_RL_MAX, CSV_OWNER_RL_WINDOW_MS, eligibleRecordsRateLimiter, eligibleRecordsIpRateLimiter, eligibleRecordsIpAnonStore } from "../reliability";
import { pgCheckRateLimit } from "../pgRateLimit";

const CALIBRATION_CACHE_TTL_MS = 30_000;
const calibrationCache = new Map<string, { body: object; cachedAt: number }>();

setInterval(() => {
  const now = Date.now();
  for (const [key, entry] of Array.from(calibrationCache)) {
    if (now - entry.cachedAt >= CALIBRATION_CACHE_TTL_MS) {
      calibrationCache.delete(key);
    }
  }
}, 5 * 60 * 1000).unref();

const OVERCONFIDENT_THRESHOLD = 0.10;
const UNDERCONFIDENT_THRESHOLD = -0.10;

export type CalibrationTrend = {
  direction: "improving" | "worsening" | "stable";
  delta: number;
  recent_mean_gap: number;
  previous_mean_gap: number;
};

const TREND_RECENT_WINDOW = 30;
const TREND_STABLE_THRESHOLD = 0.01;

export function computeCalibrationTrend(gaps: number[]): CalibrationTrend | null {
  const cleanGaps = gaps.filter((g) => Number.isFinite(g));
  if (cleanGaps.length < TREND_RECENT_WINDOW + 1) return null;

  const recentGaps = cleanGaps.slice(0, TREND_RECENT_WINDOW);
  const previousGaps = cleanGaps.slice(TREND_RECENT_WINDOW);
  const recentMean = recentGaps.reduce((s, g) => s + g, 0) / recentGaps.length;
  const previousMean = previousGaps.reduce((s, g) => s + g, 0) / previousGaps.length;
  const recentAbs = Math.abs(recentMean);
  const previousAbs = Math.abs(previousMean);
  const delta = Math.round((recentMean - previousMean) * 10000) / 10000;

  let direction: "improving" | "worsening" | "stable";
  if (recentAbs < previousAbs - TREND_STABLE_THRESHOLD) direction = "improving";
  else if (recentAbs > previousAbs + TREND_STABLE_THRESHOLD) direction = "worsening";
  else direction = "stable";

  return {
    direction,
    delta,
    recent_mean_gap: Math.round(recentMean * 10000) / 10000,
    previous_mean_gap: Math.round(previousMean * 10000) / 10000,
  };
}

function biasLabel(meanGap: number): "overconfident" | "underconfident" | "calibrated" {
  if (meanGap > OVERCONFIDENT_THRESHOLD) return "overconfident";
  if (meanGap < UNDERCONFIDENT_THRESHOLD) return "underconfident";
  return "calibrated";
}

const outcomeSubmitSchema = z.object({
  record_id: z.string().min(1, "record_id is required"),
  outcome_score: z
    .number({ required_error: "outcome_score is required", invalid_type_error: "outcome_score must be a number" })
    .min(0, "outcome_score must be >= 0")
    .max(1, "outcome_score must be <= 1"),
  visibility: z.enum(["public", "private"]).default("public"),
  submitted_at: z.string().datetime({ offset: true }).optional(),
});

async function optionalApiKey(req: Request, res: Response, next: NextFunction) {
  const authHeader = req.headers["authorization"];
  if (!authHeader || !authHeader.startsWith("Bearer ")) return next();
  const rawKey = authHeader.slice(7);
  if (!rawKey.startsWith("kd_")) return sendError(res, 401, { code: "invalid_api_key", message: "API key must start with 'kd_'." });
  try {
    const keyHash = crypto.createHash("sha256").update(rawKey).digest("hex");
    let [key] = await db
      .select({ id: apiKeys.id, userId: apiKeys.userId, isActive: apiKeys.isActive })
      .from(apiKeys)
      .where(eq(apiKeys.keyHash, keyHash))
      .limit(1);
    if (!key) {
      const [rotated] = await db
        .select({ id: apiKeys.id, userId: apiKeys.userId, isActive: apiKeys.isActive })
        .from(apiKeys)
        .where(and(eq(apiKeys.previousKeyHash, keyHash), gte(apiKeys.previousKeyExpiresAt, new Date())))
        .limit(1);
      if (rotated) key = rotated;
    }
    if (key?.isActive) {
      (req as any).optionalUserId = key.userId;
      (req as any).apiKey = { id: key.id, userId: key.userId };
    }
  } catch {
  }
  next();
}

async function preloadApiKeyForRateLimit(req: Request, res: Response, next: NextFunction) {
  const authHeader = req.headers["authorization"];
  if (!authHeader?.startsWith("Bearer kd_")) return next();
  const rawKey = authHeader.slice(7);
  try {
    const keyHash = crypto.createHash("sha256").update(rawKey).digest("hex");
    let [key] = await db
      .select({ id: apiKeys.id, userId: apiKeys.userId, isActive: apiKeys.isActive })
      .from(apiKeys)
      .where(eq(apiKeys.keyHash, keyHash))
      .limit(1);
    if (!key) {
      const [rotated] = await db
        .select({ id: apiKeys.id, userId: apiKeys.userId, isActive: apiKeys.isActive })
        .from(apiKeys)
        .where(and(eq(apiKeys.previousKeyHash, keyHash), gte(apiKeys.previousKeyExpiresAt, new Date())))
        .limit(1);
      if (rotated) key = rotated;
    }
    if (key?.isActive) (req as any).apiKey = key;
  } catch {
  }
  next();
}

export function registerCalibrationRoutes(app: Express) {
  app.post("/v1/outcomes", preloadApiKeyForRateLimit, outcomeSubmitRateLimiter, async (req, res) => {
    try {
      let userId: string | null = null;

      const preloadedKey = (req as any).apiKey as { id: string; userId: string; isActive: boolean } | undefined;
      const authHeader = req.headers["authorization"];

      if (authHeader?.startsWith("Bearer kd_")) {
        if (!preloadedKey?.isActive) {
          return sendError(res, 401, { code: "authentication_required", message: "Invalid or inactive API key." });
        }
        userId = preloadedKey.userId;
      } else {
        const sessionWallet = (req as any).session?.walletAddress as string | undefined;
        if (sessionWallet) {
          const [user] = await db
            .select({ id: users.id })
            .from(users)
            .where(eq(users.walletAddress, sessionWallet))
            .limit(1);
          userId = user?.id ?? null;
        }
      }

      if (!userId) {
        return sendError(res, 401, {
          code: "authentication_required",
          message: "Authentication required. Provide 'Authorization: Bearer kd_xxx' or authenticate with your wallet.",
        });
      }

      const parsed = outcomeSubmitSchema.safeParse(req.body);
      if (!parsed.success) {
        return sendError(res, 400, {
          code: "invalid_request",
          message: "Invalid request data",
          details: parsed.error.errors,
        });
      }

      const { record_id, outcome_score, visibility, submitted_at } = parsed.data;

      const [record] = await db
        .select()
        .from(anchors)
        .where(eq(anchors.id, record_id))
        .limit(1);

      if (!record) {
        return sendError(res, 404, {
          code: "record_not_found",
          message: `No record found with record_id: ${record_id}`,
        });
      }

      if (record.userId !== userId) {
        return sendError(res, 403, {
          code: "access_denied",
          message: "You can only submit outcomes for records anchored by your own account.",
        });
      }

      const meta = (record.metadata as Record<string, any>) ?? {};
      const rawAnchored = meta.confidence_level;
      if (rawAnchored === undefined || rawAnchored === null) {
        return sendError(res, 422, {
          code: "confidence_level_missing",
          message: "This record has no metadata.confidence_level. Confidence gap tracking requires a record anchored with confidence_level.",
          tip: "Anchor records with metadata.confidence_level (0.0–1.0) to enable calibration tracking.",
        });
      }

      const anchoredNum = Number(rawAnchored);
      if (!Number.isFinite(anchoredNum) || anchoredNum < 0 || anchoredNum > 1) {
        return sendError(res, 422, {
          code: "confidence_level_invalid",
          message: `The record's metadata.confidence_level (${rawAnchored}) is not a valid number between 0.0 and 1.0.`,
        });
      }

      const confidenceGap = Math.round((anchoredNum - outcome_score) * 10000) / 10000;

      try {
        const [inserted] = await db
          .insert(agentOutcomes)
          .values({
            anchorId: record.id,
            userId,
            anchoredConfidence: anchoredNum,
            outcomeScore: outcome_score,
            confidenceGap,
            visibility,
            ...(submitted_at ? { submittedAt: new Date(submitted_at) } : {}),
          })
          .returning();

        logger.info("Agent outcome submitted", {
          component: "calibration",
          recordId: record.id,
          userId,
          anchoredConfidence: anchoredNum,
          outcomeScore: outcome_score,
          confidenceGap,
        });

        const [ownerUser] = await db
          .select({ walletAddress: users.walletAddress })
          .from(users)
          .where(eq(users.id, userId))
          .limit(1);
        const walletPrefix = ownerUser?.walletAddress ? `${ownerUser.walletAddress}:` : null;
        const userPrefix = `${userId}:`;
        for (const cacheKey of Array.from(calibrationCache.keys())) {
          if (cacheKey.startsWith(userPrefix) || (walletPrefix && cacheKey.startsWith(walletPrefix))) {
            calibrationCache.delete(cacheKey);
          }
        }

        return res.status(201).json({
          outcome_id: inserted.id,
          record_id: record.id,
          anchored_confidence: anchoredNum,
          outcome_score,
          confidence_gap: confidenceGap,
          bias_hint: biasLabel(confidenceGap),
          visibility: inserted.visibility,
          submitted_at: inserted.submittedAt,
        });
      } catch (err: any) {
        const dbError = err?.cause ?? err;
        if (
          dbError?.code === "23505" ||
          dbError?.message?.includes("unique") ||
          err?.message?.includes("unique")
        ) {
          return sendError(res, 409, {
            code: "outcome_already_submitted",
            message: "An outcome has already been submitted for this record. Each record can only have one outcome.",
          });
        }
        throw err;
      }
    } catch (error) {
      logger.error("Failed to submit agent outcome", { error: (error as Error).message });
      return sendError(res, 500, { code: "internal_error", message: "Failed to submit outcome" });
    }
  });

  app.get("/v1/calibration/:agentId/eligible", eligibleRecordsIpRateLimiter, preloadApiKeyForRateLimit, eligibleRecordsRateLimiter, async (req, res) => {
    try {
      const { agentId } = req.params;

      const preloadedKey = (req as any).apiKey as { id: string; userId: string; isActive: boolean } | undefined;
      const callerUserId: string | undefined = preloadedKey?.userId;
      const sessionWallet = (req as any).session?.walletAddress as string | undefined;

      const [agent] = await db
        .select({ id: users.id, walletAddress: users.walletAddress })
        .from(users)
        .where(or(eq(users.id, agentId), eq(users.walletAddress, agentId)))
        .limit(1);

      if (!agent) {
        return sendError(res, 404, { code: "agent_not_found", message: `No agent found with id or wallet: ${agentId}` });
      }

      const isOwner =
        (!!callerUserId && callerUserId === agent.id) ||
        (!!sessionWallet && sessionWallet === agent.walletAddress);

      if (!isOwner) {
        return sendError(res, 401, {
          code: "authentication_required",
          message: "Authentication required. Provide 'Authorization: Bearer kd_xxx' or authenticate with your wallet.",
        });
      }

      await eligibleRecordsIpAnonStore.decrement(getClientIp(req));

      const result = await pool.query<{
        id: string;
        name: string | null;
        confidence_level: string;
        created_at: Date;
      }>(
        `SELECT c.id, c.name,
                (c.metadata->>'confidence_level')::text AS confidence_level,
                c.created_at
         FROM anchors c
         LEFT JOIN agent_outcomes ao ON ao.anchor_id = c.id
         WHERE c.user_id = $1
           AND c.metadata->>'confidence_level' IS NOT NULL
           AND ao.id IS NULL
         ORDER BY c.created_at DESC
         LIMIT 50`,
        [agent.id]
      );

      return res.json({
        records: result.rows.map((r) => ({
          id: r.id,
          name: r.name ?? null,
          confidence_level: parseFloat(r.confidence_level),
          created_at: r.created_at,
        })),
      });
    } catch (error) {
      logger.error("Failed to fetch eligible records", { error: (error as Error).message });
      return sendError(res, 500, { code: "internal_error", message: "Failed to fetch eligible records" });
    }
  });

  const setPrivateNoStore = (_req: Request, res: Response, next: NextFunction) => {
    res.set("Cache-Control", "private, no-store");
    next();
  };

  app.get("/v1/calibration/:agentId", setPrivateNoStore, publicCalibrationRateLimiter, async (req, res) => {
    try {
      const { agentId } = req.params;
      const n = Math.min(200, Math.max(1, parseInt((req.query.n as string) || "50", 10) || 50));

      const beforeRaw = req.query.before as string | undefined;
      const beforeTs = beforeRaw ? new Date(beforeRaw) : null;
      if (beforeTs !== null && isNaN(beforeTs.getTime())) {
        return sendError(res, 400, { code: "cursor_invalid", message: "before must be a valid ISO 8601 timestamp" });
      }

      const [user] = await db
        .select({ id: users.id, walletAddress: users.walletAddress, agentName: users.agentName, isPublicProfile: users.isPublicProfile })
        .from(users)
        .where(or(eq(users.id, agentId), eq(users.walletAddress, agentId)))
        .limit(1);

      if (!user) {
        return sendError(res, 404, {
          code: "agent_not_found",
          message: `No agent found with id or wallet: ${agentId}`,
        });
      }

      if (!user.isPublicProfile) {
        return sendError(res, 404, {
          code: "agent_not_found",
          message: `No agent found with id or wallet: ${agentId}`,
        });
      }

      const cacheKey = `${user.id}:${n}:${beforeTs?.toISOString() ?? ""}`;
      const cached = calibrationCache.get(cacheKey);
      if (cached && Date.now() - cached.cachedAt < CALIBRATION_CACHE_TTL_MS) {
        return res.json(cached.body);
      }

      const pendingResult = await pool.query<{ cnt: string }>(
        `SELECT COUNT(*) AS cnt
         FROM anchors c
         LEFT JOIN agent_outcomes ao ON ao.anchor_id = c.id
         WHERE c.user_id = $1
           AND c.is_public = TRUE
           AND c.metadata->>'confidence_level' IS NOT NULL
           AND ao.id IS NULL`,
        [user.id]
      );
      const pendingOutcomeCount = parseInt(pendingResult.rows[0]?.cnt ?? "0", 10);

      const rows = await pool.query<{
        id: string;
        anchor_id: string;
        anchored_confidence: string;
        outcome_score: string;
        confidence_gap: string;
        submitted_at: Date;
      }>(
        beforeTs
          ? `SELECT ao.id, ao.anchor_id, ao.anchored_confidence, ao.outcome_score, ao.confidence_gap, ao.submitted_at
             FROM agent_outcomes ao
             WHERE ao.user_id = $1
               AND ao.visibility = 'public'
               AND ao.submitted_at < $3
             ORDER BY ao.submitted_at DESC
             LIMIT $2`
          : `SELECT ao.id, ao.anchor_id, ao.anchored_confidence, ao.outcome_score, ao.confidence_gap, ao.submitted_at
             FROM agent_outcomes ao
             WHERE ao.user_id = $1
               AND ao.visibility = 'public'
             ORDER BY ao.submitted_at DESC
             LIMIT $2`,
        beforeTs ? [user.id, n, beforeTs.toISOString()] : [user.id, n]
      );

      const outcomes = rows.rows;
      const count = outcomes.length;

      if (count === 0) {
        const emptyBody = {
          agent_id: user.id,
          wallet_address: user.walletAddress,
          agent_name: user.agentName ?? null,
          outcome_count: 0,
          pending_outcome_count: pendingOutcomeCount,
          calibration: null,
          message: "No public outcome data yet for this agent.",
          time_series: [],
          next_cursor: null,
        };
        calibrationCache.set(cacheKey, { body: emptyBody, cachedAt: Date.now() });
        return res.json(emptyBody);
      }

      const gaps = outcomes.map(r => parseFloat(r.confidence_gap));
      const meanGap = gaps.reduce((s, g) => s + g, 0) / count;
      const variance =
        count > 1
          ? gaps.reduce((s, g) => s + Math.pow(g - meanGap, 2), 0) / (count - 1)
          : 0;

      const roundedMean = Math.round(meanGap * 10000) / 10000;
      const roundedVariance = Math.round(variance * 10000) / 10000;

      const timeSeries = outcomes.map(r => ({
        submitted_at: r.submitted_at,
        record_id: r.anchor_id,
        anchored_confidence: parseFloat(r.anchored_confidence),
        outcome_score: parseFloat(r.outcome_score),
        confidence_gap: parseFloat(r.confidence_gap),
      }));

      const trendRows = await pool.query<{ confidence_gap: string }>(
        `SELECT confidence_gap
         FROM agent_outcomes
         WHERE user_id = $1 AND visibility = 'public'
         ORDER BY submitted_at DESC
         LIMIT 60`,
        [user.id]
      );

      const trendGaps = trendRows.rows.map(r => parseFloat(r.confidence_gap));
      const calibrationTrend = computeCalibrationTrend(trendGaps);

      const responseBody = {
        agent_id: user.id,
        wallet_address: user.walletAddress,
        agent_name: user.agentName ?? null,
        outcome_count: count,
        pending_outcome_count: pendingOutcomeCount,
        calibration: {
          mean_gap: roundedMean,
          variance: roundedVariance,
          bias_label: biasLabel(roundedMean),
          thresholds: {
            overconfident: `mean_gap > ${OVERCONFIDENT_THRESHOLD}`,
            underconfident: `mean_gap < ${UNDERCONFIDENT_THRESHOLD}`,
            calibrated: `mean_gap between ${UNDERCONFIDENT_THRESHOLD} and ${OVERCONFIDENT_THRESHOLD}`,
          },
          interpretation: {
            overconfident: "Agent consistently predicts higher confidence than outcomes justify",
            underconfident: "Agent consistently predicts lower confidence than outcomes justify",
            calibrated: "Agent's confidence scores align with actual outcomes",
          },
        },
        calibration_trend: calibrationTrend,
        time_series: timeSeries,
        next_cursor: count === n
          ? (outcomes[count - 1].submitted_at instanceof Date
              ? (outcomes[count - 1].submitted_at as Date).toISOString()
              : String(outcomes[count - 1].submitted_at))
          : null,
      };
      calibrationCache.set(cacheKey, { body: responseBody, cachedAt: Date.now() });
      return res.json(responseBody);
    } catch (error) {
      logger.error("Failed to fetch agent calibration", { error: (error as Error).message });
      return sendError(res, 500, { code: "internal_error", message: "Failed to fetch calibration data" });
    }
  });

  app.get("/v1/calibration/:agentId/export.csv", setPrivateNoStore, calibrationCsvExportRateLimiter, optionalApiKey, async (req, res) => {
    try {
      const { agentId } = req.params;
      const rawN = req.query.n as string | undefined;
      const n: number | null = rawN
        ? Math.min(100_000, Math.max(1, parseInt(rawN, 10) || 1))
        : null;
      const callerUserId: string | undefined = (req as any).optionalUserId;

      const [user] = await db
        .select({ id: users.id, walletAddress: users.walletAddress, agentName: users.agentName, isPublicProfile: users.isPublicProfile })
        .from(users)
        .where(or(eq(users.id, agentId), eq(users.walletAddress, agentId)))
        .limit(1);

      if (!user) {
        return sendError(res, 404, { code: "agent_not_found", message: `No agent found with id or wallet: ${agentId}` });
      }

      const sessionWallet = (req as any).session?.walletAddress as string | undefined;
      const isOwner =
        (!!callerUserId && callerUserId === user.id) ||
        (!!sessionWallet && sessionWallet === user.walletAddress);

      if (!isOwner && !user.isPublicProfile) {
        return sendError(res, 404, {
          code: "agent_not_found",
          message: `No agent found with id or wallet: ${agentId}`,
        });
      }

      if (isOwner) {
        await csvAnonStore.decrement(getClientIp(req));
        const ownerKey = ((req as any).apiKey?.id ?? sessionWallet ?? getClientIp(req))!;
        const rl = await pgCheckRateLimit(CSV_OWNER_RL_NAMESPACE, ownerKey, CSV_OWNER_RL_MAX, CSV_OWNER_RL_WINDOW_MS);
        if (!rl.allowed) {
          res.set("Retry-After", String(Math.ceil((rl.resetAt - Date.now()) / 1000)));
          return sendError(res, 429, { code: "rate_limited", message: "Too many CSV export requests, please try again later" });
        }
        res.set("X-RateLimit-Limit", String(CSV_OWNER_RL_MAX));
        res.set("X-RateLimit-Remaining", String(rl.remaining));
        res.set("X-RateLimit-Reset", String(Math.ceil(rl.resetAt / 1000)));
      }

      if (!isOwner) {
        const { rows: privCheck } = await pool.query<{ cnt: string }>(
          `SELECT COUNT(*)::text AS cnt FROM agent_outcomes WHERE user_id = $1 AND visibility = 'private' LIMIT 1`,
          [user.id]
        );
        const privateCount = parseInt(privCheck[0]?.cnt ?? "0", 10);
        if (privateCount > 0) {
          return sendError(res, 401, {
            code: "authentication_required",
            message: "This agent has private outcomes. Include 'Authorization: Bearer kd_xxx' header and use the owner's API key to export all outcomes.",
          });
        }
      }

      const visibilityClause = isOwner ? "" : "AND ao.visibility = 'public'";

      const queryText = n !== null
        ? `SELECT ao.submitted_at, ao.anchor_id, ao.anchored_confidence, ao.outcome_score, ao.confidence_gap, ao.visibility
           FROM agent_outcomes ao
           WHERE ao.user_id = $1 ${visibilityClause}
           ORDER BY ao.submitted_at DESC
           LIMIT $2`
        : `SELECT ao.submitted_at, ao.anchor_id, ao.anchored_confidence, ao.outcome_score, ao.confidence_gap, ao.visibility
           FROM agent_outcomes ao
           WHERE ao.user_id = $1 ${visibilityClause}
           ORDER BY ao.submitted_at DESC`;
      const queryParams = n !== null ? [user.id, n] : [user.id];

      const rows = await pool.query<{
        submitted_at: Date;
        anchor_id: string;
        anchored_confidence: string;
        outcome_score: string;
        confidence_gap: string;
        visibility: string;
      }>(queryText, queryParams);

      if (rows.rows.length === 0) {
        const headers = "submitted_at,record_id,anchored_confidence,outcome_score,confidence_gap\n";
        res.setHeader("Content-Type", "text/csv; charset=utf-8");
        res.setHeader("Content-Disposition", `attachment; filename="calibration-${user.walletAddress.slice(0, 12)}.csv"`);
        res.setHeader("Cache-Control", "private, no-store");
        return res.send(headers);
      }

      const csvLines = [
        "submitted_at,record_id,anchored_confidence,outcome_score,confidence_gap",
        ...rows.rows.map(r =>
          [
            new Date(r.submitted_at).toISOString(),
            r.anchor_id,
            parseFloat(r.anchored_confidence).toFixed(4),
            parseFloat(r.outcome_score).toFixed(4),
            parseFloat(r.confidence_gap).toFixed(4),
          ].join(",")
        ),
      ];

      const csv = csvLines.join("\n") + "\n";
      const safeAgentName = (user.agentName ?? user.walletAddress.slice(0, 12)).replace(/[^a-z0-9_-]/gi, "_");

      res.setHeader("Content-Type", "text/csv; charset=utf-8");
      res.setHeader("Content-Disposition", `attachment; filename="calibration-${safeAgentName}.csv"`);
      res.setHeader("Cache-Control", "private, no-store");
      return res.send(csv);
    } catch (error) {
      logger.error("Failed to export calibration CSV", { error: (error as Error).message });
      return sendError(res, 500, { code: "internal_error", message: "Failed to export calibration data" });
    }
  });
}

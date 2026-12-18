import { sendError } from "../http-error";
import { type Express } from "express";
import { z } from "zod";
import { db } from "../db";
import { logger } from "../logger";
import { alignmentChecks, anchors, users, fleets, fleetMembers } from "@shared/schema";
import { eq, and, sql, isNull } from "drizzle-orm";
import { validateApiKey } from "./helpers";
import { publicReadRateLimiter } from "../reliability";
import { publicRecordStatus } from "../finality";
import { utcIso, utcRows } from "../utc";

export const ALIGNMENT_LINK_WINDOW_MS = 60 * 60 * 1000;

export function computeAlignmentScore(input: {
  actionConfirmed: boolean;
  actionReferencesIntent: boolean;
  deltaMs: number;
}): number {
  let score: number;
  if (input.deltaMs < 0) {
    score = 25;
  } else {
    score = 50;
    if (input.deltaMs <= ALIGNMENT_LINK_WINDOW_MS) score += 15;
  }
  if (input.actionReferencesIntent) score += 20;
  if (input.actionConfirmed) score += 15;
  return Math.max(0, Math.min(100, score));
}

const linkRequestSchema = z.object({
  intent_record_id: z.string().uuid("intent_record_id must be a UUID"),
  outcome_record_id: z.string().uuid("outcome_record_id must be a UUID"),
});

function linkResponse(check: typeof alignmentChecks.$inferSelect, alreadyLinked = false) {
  const score = check.alignmentScore ?? 0;
  return {
    alignment_id: check.id,
    alignment_score: score / 100,
    alignment_score_percent: score,
    linked: true,
    success: true,
    ...(alreadyLinked ? { already_linked: true } : {}),
    alignment_check: serializeCheck(check),
  };
}

export function registerAlignmentRoutes(app: Express) {
  app.post("/v1/alignment/link", validateApiKey, async (req, res) => {
    try {
      const userId: string | undefined = (req as any).apiKey?.userId;
      if (!userId) {
        return sendError(res, 401, { code: "authentication_required", message: "API key has no associated account." });
      }

      const parsed = linkRequestSchema.safeParse(req.body);
      if (!parsed.success) {
        return sendError(res, 400, { code: "invalid_request", message: parsed.error.errors[0]?.message || "Invalid request body" });
      }
      const { intent_record_id, outcome_record_id } = parsed.data;

      if (intent_record_id === outcome_record_id) {
        return sendError(res, 400, { code: "invalid_request", message: "intent_record_id and outcome_record_id must be different records" });
      }

      const [[intentRecord], [outcomeRecord]] = await Promise.all([
        db.select().from(anchors).where(and(eq(anchors.id, intent_record_id), eq(anchors.userId, userId))),
        db.select().from(anchors).where(and(eq(anchors.id, outcome_record_id), eq(anchors.userId, userId))),
      ]);
      if (!intentRecord) {
        return sendError(res, 404, { code: "intent_record_not_found", message: "intent_record_id does not exist or does not belong to this API key's account" });
      }
      if (!outcomeRecord) {
        return sendError(res, 404, { code: "outcome_record_not_found", message: "outcome_record_id does not exist or does not belong to this API key's account" });
      }

      let [checkRow] = await db.select().from(alignmentChecks).where(eq(alignmentChecks.anchorId, intent_record_id));
      if (!checkRow) {
        const intentMeta = (intentRecord.metadata || {}) as Record<string, any>;
        const isAlignmentAnchor = intentMeta.type === "alignment_check" || intentMeta.action_type === "alignment_check";
        if (!isAlignmentAnchor) {
          return sendError(res, 400, {
            code: "not_an_alignment_anchor",
            message: "intent_record_id is not an alignment anchor. Create the intent with the anchor_intent MCP tool (or anchor with metadata.type = \"alignment_check\") before linking.",
          });
        }
        try {
          [checkRow] = await db.insert(alignmentChecks).values({
            userId,
            anchorId: intentRecord.id,
            intentHash: intentRecord.hash,
            createdAt: intentRecord.createdAt ?? new Date(),
          }).onConflictDoNothing().returning();
        } catch (insertErr: any) {
          const pgCode = insertErr?.code ?? insertErr?.cause?.code;
          if (pgCode !== "23505") {
            logger.error("alignment_checks lazy backfill INSERT failed (non-conflict)", {
              error: insertErr?.message ?? String(insertErr),
              code: pgCode,
              intentRecordId: intent_record_id,
            });
            throw insertErr;
          }
        }
        if (!checkRow) {
          [checkRow] = await db.select().from(alignmentChecks).where(eq(alignmentChecks.anchorId, intent_record_id));
        }
        if (!checkRow) {
          return sendError(res, 500, { code: "internal_error", message: "Failed to create alignment check record" });
        }
      }

      if (checkRow.linkedAnchorId) {
        if (checkRow.linkedAnchorId === outcome_record_id) {
          return res.json(linkResponse(checkRow, true));
        }
        return sendError(res, 409, {
          code: "already_linked",
          message: `This intent anchor is already linked to record ${checkRow.linkedAnchorId}`,
        });
      }

      const actionMeta = (outcomeRecord.metadata || {}) as Record<string, any>;
      const anchorAt = checkRow.createdAt ? new Date(checkRow.createdAt).getTime() : Date.now();
      const actionAt = outcomeRecord.createdAt ? new Date(outcomeRecord.createdAt).getTime() : Date.now();
      const score = computeAlignmentScore({
        actionConfirmed: publicRecordStatus(outcomeRecord) === "final",
        actionReferencesIntent: actionMeta.intent_record_id === intent_record_id,
        deltaMs: actionAt - anchorAt,
      });

      const [updated] = await db.update(alignmentChecks)
        .set({ linkedAnchorId: outcome_record_id, alignmentScore: score })
        .where(and(eq(alignmentChecks.id, checkRow.id), isNull(alignmentChecks.linkedAnchorId)))
        .returning();
      if (!updated) {
        const [current] = await db.select().from(alignmentChecks).where(eq(alignmentChecks.id, checkRow.id));
        if (current?.linkedAnchorId === outcome_record_id) {
          return res.json(linkResponse(current, true));
        }
        return sendError(res, 409, {
          code: "already_linked",
          message: `This intent anchor is already linked to record ${current?.linkedAnchorId}`,
          alignment_check: current ? serializeCheck(current) : null,
        });
      }

      logger.info("Linked intent and outcome", { alignmentCheckId: updated.id, intentRecordId: intent_record_id, outcomeRecordId: outcome_record_id, score, userId });

      return res.json({
        ...linkResponse(updated),
        score_breakdown: {
          linked: true,
          action_within_1h: actionAt - anchorAt >= 0 && actionAt - anchorAt <= ALIGNMENT_LINK_WINDOW_MS,
          action_references_intent: actionMeta.intent_record_id === intent_record_id,
          action_confirmed_on_chain: publicRecordStatus(outcomeRecord) === "final",
          execution_preceded_intent: actionAt - anchorAt < 0,
        },
        message: `Linked intent and outcome. Alignment score: ${score}/100.`,
      });
    } catch (err: any) {
      logger.error("POST /v1/alignment/link error", { error: err?.message ?? String(err) });
      return sendError(res, 500, { code: "internal_error", message: "Failed to link alignment records" });
    }
  });

  app.get("/v1/fleets/alignment", publicReadRateLimiter, async (req, res) => {
    try {
      const org = String(req.query.org || "").trim();
      const fleetSlug = String(req.query.fleet || "").trim().toLowerCase();

      if (org && fleetSlug) {
        return sendError(res, 400, {
          code: "ambiguous_fleet_selector",
          message: "Provide either org (wallet prefix) or fleet (registered fleet slug), not both",
        });
      }

      let registeredFleet: { id: string; name: string; slug: string } | null = null;
      if (fleetSlug) {
        if (!/^[a-z0-9][a-z0-9-]{1,58}[a-z0-9]$/.test(fleetSlug)) {
          return sendError(res, 400, {
            code: "fleet_slug_invalid",
            message: "fleet must be a 3-60 character slug: lowercase letters, digits and hyphens",
          });
        }
        const [f] = await db
          .select({ id: fleets.id, name: fleets.name, slug: fleets.slug })
          .from(fleets)
          .where(eq(fleets.slug, fleetSlug));
        if (!f) {
          return sendError(res, 404, { code: "fleet_not_found", message: "No registered fleet with this slug" });
        }
        registeredFleet = f;
      } else {
        if (!/^[1-9A-HJ-NP-Za-km-z]{4,44}$/.test(org)) {
          return sendError(res, 400, {
            code: "org_prefix_invalid",
            message: "org must be a wallet prefix of 4-44 base58 characters (e.g. 7xKXtg2C), or pass fleet=<slug> for a registered fleet",
          });
        }
      }

      let nowExpr: () => ReturnType<typeof sql>;
      if (process.env.NODE_ENV !== "production" && typeof req.query._asOf === "string") {
        const asOf = new Date(req.query._asOf as string);
        if (isNaN(asOf.getTime())) {
          return sendError(res, 400, { code: "invalid_request", message: "_asOf must be a valid ISO timestamp" });
        }
        const asOfIso = asOf.toISOString();
        nowExpr = () => sql`${asOfIso}::timestamptz`;
      } else {
        nowExpr = () => sql`NOW()`;
      }

      const agentFilter = registeredFleet
        ? sql`u.wallet_address IN (SELECT fm.wallet_address FROM fleet_members fm WHERE fm.fleet_id = ${registeredFleet.id})`
        : sql`u.wallet_address LIKE ${org + "%"}`;

      const FLEET_MAX_AGENTS = 50;
      const [countResult, result] = await Promise.all([
        db.execute(sql`
          SELECT COUNT(*)::int AS total_count
          FROM users u
          WHERE ${agentFilter}
            AND u.is_public_profile = true
        `),
        db.execute(sql`
          SELECT
            u.wallet_address,
            u.agent_name,
            COUNT(cc.id)::int AS total_anchors,
            COUNT(cc.id) FILTER (WHERE cc.linked_anchor_id IS NOT NULL)::int AS linked_count,
            COUNT(cc.id) FILTER (WHERE cc.linked_anchor_id IS NOT NULL AND wt.created_at >= cc.created_at AND wt.created_at <= cc.created_at + INTERVAL '1 hour')::int AS linked_within_1h,
            COUNT(cc.id) FILTER (WHERE cc.linked_anchor_id IS NULL AND cc.created_at > ${nowExpr()} - INTERVAL '1 hour')::int AS pending_count,
            COUNT(cc.id) FILTER (WHERE cc.linked_anchor_id IS NULL AND cc.created_at <= ${nowExpr()} - INTERVAL '1 hour')::int AS mismatch_count,
            COUNT(cc.id) FILTER (WHERE cc.mismatch_at IS NOT NULL)::int AS flagged_mismatch_count,
            ROUND(AVG(cc.alignment_score) FILTER (WHERE cc.alignment_score IS NOT NULL))::int AS avg_score,
            MAX(cc.created_at) AS last_anchor_at
          FROM users u
          LEFT JOIN alignment_checks cc ON cc.user_id = u.id
          LEFT JOIN anchors wt ON wt.id = cc.linked_anchor_id
          WHERE ${agentFilter}
            AND u.is_public_profile = true
          GROUP BY u.wallet_address, u.agent_name
          ORDER BY COUNT(cc.id) DESC, u.wallet_address ASC
          LIMIT ${FLEET_MAX_AGENTS}
        `),
      ]);
      const totalMemberCount = Number((countResult.rows[0] as any)?.total_count ?? 0);

      const agents = (result.rows as any[]).map((r) => {
        const total = Number(r.total_anchors || 0);
        const pending = Number(r.pending_count || 0);
        const linked1h = Number(r.linked_within_1h || 0);
        const mature = total - pending;
        return {
          wallet_address: r.wallet_address as string,
          agent_name: (r.agent_name as string | null) ?? null,
          total_anchors: total,
          linked_count: Number(r.linked_count || 0),
          linked_within_1h: linked1h,
          pending_count: pending,
          mismatch_count: Number(r.mismatch_count || 0),
          flagged_mismatch_count: Number(r.flagged_mismatch_count || 0),
          alignment_rate: mature > 0 ? Math.round((linked1h / mature) * 100) : null,
          avg_alignment_score: r.avg_score !== null && r.avg_score !== undefined ? Number(r.avg_score) : null,
          last_anchor_at: utcIso(r.last_anchor_at),
        };
      });

      const fleetTotals = agents.reduce(
        (acc, a) => {
          acc.total += a.total_anchors;
          acc.linked += a.linked_count;
          acc.linked1h += a.linked_within_1h;
          acc.pending += a.pending_count;
          acc.mismatch += a.mismatch_count;
          acc.flaggedMismatch += a.flagged_mismatch_count;
          if (a.avg_alignment_score !== null) {
            acc.scoreSum += a.avg_alignment_score * a.linked_count;
            acc.scoreWeight += a.linked_count;
          }
          return acc;
        },
        { total: 0, linked: 0, linked1h: 0, pending: 0, mismatch: 0, flaggedMismatch: 0, scoreSum: 0, scoreWeight: 0 },
      );
      const fleetMature = fleetTotals.total - fleetTotals.pending;
      const fleetRate = fleetMature > 0 ? Math.round((fleetTotals.linked1h / fleetMature) * 100) : null;
      const fleetAvgScore = fleetTotals.scoreWeight > 0 ? Math.round(fleetTotals.scoreSum / fleetTotals.scoreWeight) : null;
      let fleetScore: number | null = null;
      if (fleetRate !== null && fleetAvgScore !== null) fleetScore = Math.round(0.7 * fleetRate + 0.3 * fleetAvgScore);
      else if (fleetRate !== null) fleetScore = fleetRate;

      const truncated = agents.length === FLEET_MAX_AGENTS && totalMemberCount > FLEET_MAX_AGENTS;
      return res.json({
        org_prefix: registeredFleet ? undefined : org,
        fleet_slug: registeredFleet?.slug,
        fleet_name: registeredFleet?.name,
        fleet: {
          agent_count: agents.length,
          total_member_count: totalMemberCount,
          truncated,
          total_anchors: fleetTotals.total,
          linked_count: fleetTotals.linked,
          linked_within_1h: fleetTotals.linked1h,
          pending_count: fleetTotals.pending,
          mismatch_count: fleetTotals.mismatch,
          flagged_mismatch_count: fleetTotals.flaggedMismatch,
          alignment_rate: fleetRate,
          avg_alignment_score: fleetAvgScore,
          fleet_score: fleetScore,
          score_basis: { sampled_agents: agents.length, total_agents: totalMemberCount },
          score_formula: truncated
            ? "fleet_score = round(0.7 × alignment_rate + 0.3 × avg_alignment_score) — based on sampled agents only"
            : "fleet_score = round(0.7 × alignment_rate + 0.3 × avg_alignment_score)",
        },
        agents,
        note: agents.length === 0
          ? (registeredFleet
              ? "This fleet has no members with published profiles. Agents opt in via PATCH /api/user/agent-profile with is_public_profile = true."
              : "No public agent profiles match this prefix. Agents opt in via PATCH /api/user/agent-profile with is_public_profile = true.")
          : undefined,
      });
    } catch (err: any) {
      logger.error("GET /v1/fleets/alignment error", { error: err?.message ?? String(err) });
      return sendError(res, 500, { code: "internal_error", message: "Failed to load fleet alignment" });
    }
  });

  app.get("/v1/agents/:wallet/alignment", publicReadRateLimiter, async (req, res) => {
    try {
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
      const MAX_ALIGNMENT_OFFSET = 10_000;
      const offset = Math.max(0, Number(req.query.offset) || 0);
      if (offset > MAX_ALIGNMENT_OFFSET) {
        return sendError(res, 400, { message: `offset must be <= ${MAX_ALIGNMENT_OFFSET}` });
      }

      let nowExpr: () => ReturnType<typeof sql>;
      if (process.env.NODE_ENV !== "production" && typeof req.query._asOf === "string") {
        const asOf = new Date(req.query._asOf);
        if (isNaN(asOf.getTime())) {
          return sendError(res, 400, { code: "invalid_request", message: "_asOf must be a valid ISO timestamp" });
        }
        const asOfIso = asOf.toISOString();
        nowExpr = () => sql`${asOfIso}::timestamptz`;
      } else {
        nowExpr = () => sql`NOW()`;
      }

      const [user] = await db
        .select({ id: users.id, isPublicProfile: users.isPublicProfile })
        .from(users)
        .where(eq(users.walletAddress, wallet));
      if (!user || !user.isPublicProfile) {
        return sendError(res, 404, { message: "Agent profile not found or not public" });
      }

      const [aggResult, listResult] = await Promise.all([
        db.execute(sql`
          SELECT
            COUNT(*)::int AS total_anchors,
            COUNT(*) FILTER (WHERE cc.linked_anchor_id IS NOT NULL)::int AS linked_count,
            COUNT(*) FILTER (WHERE cc.linked_anchor_id IS NOT NULL AND wt.created_at >= cc.created_at AND wt.created_at <= cc.created_at + INTERVAL '1 hour')::int AS linked_within_1h,
            COUNT(*) FILTER (WHERE cc.linked_anchor_id IS NULL AND cc.created_at > ${nowExpr()} - INTERVAL '1 hour')::int AS pending_count,
            COUNT(*) FILTER (WHERE cc.linked_anchor_id IS NULL AND cc.created_at <= ${nowExpr()} - INTERVAL '1 hour')::int AS mismatch_count,
            ROUND(AVG(cc.alignment_score) FILTER (WHERE cc.alignment_score IS NOT NULL))::int AS avg_score
          FROM alignment_checks cc
          JOIN anchors wy ON wy.id = cc.anchor_id AND wy.is_public = true
          LEFT JOIN anchors wt ON wt.id = cc.linked_anchor_id
          WHERE cc.user_id = ${user.id}
        `),
        db.execute(sql`
          SELECT
            cc.id,
            cc.anchor_id       AS intent_record_id,
            cc.linked_anchor_id,
            cc.intent_hash,
            cc.alignment_score,
            cc.created_at,
            wy.name           AS intent_name,
            wy.chain_status   AS intent_status,
            wy.tx_hash    AS intent_tx,
            wy.metadata->>'intent'   AS intent_statement,
            wy.metadata->>'decision' AS intent_decision,
            wt.name           AS outcome_name,
            wt.chain_status   AS outcome_status,
            wt.tx_hash    AS outcome_tx,
            wt.created_at          AS outcome_created_at,
            CASE
              WHEN cc.linked_anchor_id IS NOT NULL THEN 'linked'
              WHEN cc.created_at > ${nowExpr()} - INTERVAL '1 hour' THEN 'pending'
              ELSE 'mismatch'
            END AS status,
            CASE
              WHEN cc.linked_anchor_id IS NOT NULL THEN (wt.created_at >= cc.created_at AND wt.created_at <= cc.created_at + INTERVAL '1 hour')
              ELSE NULL
            END AS linked_within_1h
          FROM alignment_checks cc
          JOIN anchors wy ON wy.id = cc.anchor_id AND wy.is_public = true
          LEFT JOIN anchors wt ON wt.id = cc.linked_anchor_id
          WHERE cc.user_id = ${user.id}
          ORDER BY cc.created_at DESC
          LIMIT ${limit} OFFSET ${offset}
        `),
      ]);

      const agg = (aggResult.rows[0] as any) || {};
      const totalAnchors = Number(agg.total_anchors || 0);
      const pendingCount = Number(agg.pending_count || 0);
      const linkedWithin1h = Number(agg.linked_within_1h || 0);
      const matureAnchors = totalAnchors - pendingCount;
      const alignmentRate = matureAnchors > 0 ? Math.round((linkedWithin1h / matureAnchors) * 100) : null;

      return res.json({
        wallet_address: wallet,
        aggregate: {
          total_anchors: totalAnchors,
          linked_count: Number(agg.linked_count || 0),
          linked_within_1h: linkedWithin1h,
          pending_count: pendingCount,
          mismatch_count: Number(agg.mismatch_count || 0),
          alignment_rate: alignmentRate,
          avg_alignment_score: agg.avg_score !== null && agg.avg_score !== undefined ? Number(agg.avg_score) : null,
        },
        checks: utcRows(listResult.rows as Record<string, unknown>[], ["created_at", "outcome_created_at"]),
        total: totalAnchors,
        limit,
        offset,
      });
    } catch (err: any) {
      logger.error("GET /v1/agents/:wallet/alignment error", { error: err?.message ?? String(err) });
      return sendError(res, 500, { code: "internal_error", message: "Failed to load alignment history" });
    }
  });
}

function serializeCheck(row: typeof alignmentChecks.$inferSelect) {
  return {
    id: row.id,
    intent_record_id: row.anchorId,
    linked_record_id: row.linkedAnchorId,
    intent_hash: row.intentHash,
    alignment_score: row.alignmentScore,
    created_at: row.createdAt ? new Date(row.createdAt).toISOString() : null,
  };
}

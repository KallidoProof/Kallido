import { isAddressText } from "@shared/chain-format";
import { sendError } from "../http-error";
import { toPublicRecord, toRecordDetail } from "./record-shape";
import { type Express } from "express";
import { db } from "../db";
import { logger } from "../logger";
import { anchors, users } from "@shared/schema";
import { eq, desc, sql, and, inArray } from "drizzle-orm";
import { publicReadRateLimiter, publicPdfRateLimiter } from "../reliability";
import { generateRecordSheetPDF } from "../recordSheet";
import { computeDrift, DRIFT_MONITORED_FIELDS } from "./helpers";
import { IRREVERSIBLE_CONFIDENCE_THRESHOLD, buildTimingBreakdown } from "../recordSchema";
import { recordRecordVerificationMilestone } from "../conversion-telemetry";
import { publicRecordStatus } from "../finality";

const MAX_METADATA_LOOKUP_ROWS = 500;

const DECISION_ID_REGEX = /^[A-Za-z0-9._:\-]{1,128}$/;

export function registerRecordReadRoutes(app: Express) {
  app.get("/v1/records/by-hash/:hash", publicReadRateLimiter, async (req, res) => {
    try {
      res.setHeader("Cache-Control", "private, no-store");
      const { hash } = req.params;
      if (!hash || !/^[a-f0-9]{64}$/i.test(hash)) {
        return sendError(res, 400, { message: "Valid 64-char SHA-256 hash required" });
      }

      const [record] = await db
        .select()
        .from(anchors)
        .where(and(eq(anchors.hash, hash.toLowerCase()), eq(anchors.isPublic, true)));

      if (!record) {
        return sendError(res, 404, { message: "No record found for this hash" });
      }

      if (!record.userId) {
        return sendError(res, 404, { message: "No record found for this hash" });
      }
      const [hashOwner] = await db
        .select({ walletAddress: users.walletAddress, isPublicProfile: users.isPublicProfile, isTrial: users.isTrial })
        .from(users)
        .where(eq(users.id, record.userId));
      if (!hashOwner?.isPublicProfile && !hashOwner?.isTrial) {
        return sendError(res, 404, { message: "No record found for this hash" });
      }
      res.json(toRecordDetail(record));
    } catch (err: any) {
      logger.error("Record hash lookup error", { error: err.message });
      sendError(res, 500, { message: "Internal server error" });
    }
  });

  app.get("/v1/decisions/:decisionId/trail", publicReadRateLimiter, async (req, res) => {
    try {
      res.setHeader("Cache-Control", "private, no-store");
      const { decisionId } = req.params;
      if (!decisionId || !DECISION_ID_REGEX.test(decisionId)) {
        return sendError(res, 400, { message: "decision_id must match [A-Za-z0-9._:-]{1,128}" });
      }

      const results = await db
        .select({
          id: anchors.id,
          name: anchors.name,
          hash: anchors.hash,
          metadata: anchors.metadata,
          txHash: anchors.txHash,
          chainStatus: anchors.chainStatus,
          finalizedAt: anchors.finalizedAt,
          authorName: anchors.author,
          createdAt: anchors.createdAt,
        })
        .from(anchors)
        .where(and(
          sql`${anchors.metadata}->>'decision_id' = ${decisionId}`,
          eq(anchors.isPublic, true),
          sql`${anchors.userId} IN (SELECT id FROM users WHERE is_public_profile = true OR is_trial = true)`
        ))
        .orderBy(desc(anchors.createdAt))
        .limit(MAX_METADATA_LOOKUP_ROWS)
        .then(rows => rows.reverse());

      if (results.length === 0) {
        return sendError(res, 404, {
          code: "not_found",
          message: "No records found for this decision.",
          decision_id: decisionId,
        });
      }

      const stages = results.map((r) => {
        const meta = (r.metadata || {}) as Record<string, any>;

        const timing_breakdown = buildTimingBreakdown(meta);

        return {
          record_id: r.id,
          name: r.name,
          hash: r.hash,
          confidence_level: meta.confidence_level ?? null,
          threshold_stage: meta.threshold_stage ?? null,
          author: r.authorName,
          chain: toPublicRecord(r).chain,
          anchored_at: r.createdAt,
          timing_breakdown,
          metadata: meta,
        };
      });

      const latest = stages[stages.length - 1];

      const metadataForDrift = results.map(r => (r.metadata || {}) as Record<string, any>);
      const contextDrift = computeDrift(metadataForDrift);

      const policyIncidents = stages
        .filter((s) => {
          const meta = s.metadata as Record<string, any>;
          const rc = meta.reversibility_class as string | undefined;
          const cl = s.confidence_level as number | null;
          return rc === "irreversible" && cl !== null && cl < IRREVERSIBLE_CONFIDENCE_THRESHOLD;
        })
        .map((s) => {
          const meta = s.metadata as Record<string, any>;
          return {
            record_id: s.record_id,
            confidence_level: s.confidence_level,
            reversibility_class: meta.reversibility_class,
            threshold_stage: s.threshold_stage,
            threshold: IRREVERSIBLE_CONFIDENCE_THRESHOLD,
            rule: `irreversible actions require confidence_level >= ${IRREVERSIBLE_CONFIDENCE_THRESHOLD}`,
          };
        });

      return res.json({
        decision_id: decisionId,
        total_anchors: stages.length,
        current_confidence: latest.confidence_level,
        current_stage: latest.threshold_stage,
        is_finalized: latest.threshold_stage === "final",
        policy_compliant: policyIncidents.length === 0,
        policy_incidents: policyIncidents,
        context_drift: contextDrift,
        stages,
      });
    } catch (error: any) {
      logger.error("Confidence trail error", { error: error.message });
      return sendError(res, 500, { message: "Internal server error" });
    }
  });

  app.get("/v1/records/policy-check", publicReadRateLimiter, async (req, res) => {
    try {
      res.setHeader("Cache-Control", "private, no-store");
      const decisionId = req.query.decision_id as string | undefined;
      if (!decisionId || !DECISION_ID_REGEX.test(decisionId)) {
        return sendError(res, 400, { message: "decision_id must match [A-Za-z0-9._:-]{1,128}" });
      }

      const results = await db
        .select({
          id: anchors.id,
          metadata: anchors.metadata,
          createdAt: anchors.createdAt,
        })
        .from(anchors)
        .where(and(
          sql`${anchors.metadata}->>'decision_id' = ${decisionId}`,
          eq(anchors.isPublic, true),
          sql`${anchors.userId} IN (SELECT id FROM users WHERE is_public_profile = true OR is_trial = true)`
        ))
        .orderBy(desc(anchors.createdAt))
        .limit(MAX_METADATA_LOOKUP_ROWS)
        .then(rows => rows.reverse());

      if (results.length === 0) {
        return sendError(res, 404, {
          message: "No records found for this decision chain",
          decision_id: decisionId,
        });
      }

      const incidents = results
        .map((r) => {
          const meta = (r.metadata || {}) as Record<string, any>;
          return {
            record_id: r.id,
            confidence_level: meta.confidence_level ?? null,
            reversibility_class: meta.reversibility_class ?? null,
            threshold_stage: meta.threshold_stage ?? null,
          };
        })
        .filter((s) =>
          s.reversibility_class === "irreversible" &&
          s.confidence_level !== null &&
          (s.confidence_level as number) < IRREVERSIBLE_CONFIDENCE_THRESHOLD
        )
        .map((s) => ({
          ...s,
          threshold: IRREVERSIBLE_CONFIDENCE_THRESHOLD,
          rule: `irreversible actions require confidence_level >= ${IRREVERSIBLE_CONFIDENCE_THRESHOLD}`,
        }));

      return res.json({
        decision_id: decisionId,
        total_anchors: results.length,
        policy_compliant: incidents.length === 0,
        policy_incidents: incidents,
        checked_at: new Date().toISOString(),
      });
    } catch (error: any) {
      logger.error("Policy check error", { error: error.message });
      return sendError(res, 500, { message: "Internal server error" });
    }
  });

  app.get("/v1/decisions/:decisionId/drift", publicReadRateLimiter, async (req, res) => {
    try {
      res.setHeader("Cache-Control", "private, no-store");
      const { decisionId } = req.params;
      if (!decisionId || !DECISION_ID_REGEX.test(decisionId)) {
        return sendError(res, 400, { message: "decision_id must match [A-Za-z0-9._:-]{1,128}" });
      }

      const results = await db
        .select({
          id: anchors.id,
          metadata: anchors.metadata,
          createdAt: anchors.createdAt,
        })
        .from(anchors)
        .where(and(
          sql`${anchors.metadata}->>'decision_id' = ${decisionId}`,
          eq(anchors.isPublic, true),
          sql`${anchors.userId} IN (SELECT id FROM users WHERE is_public_profile = true OR is_trial = true)`
        ))
        .orderBy(desc(anchors.createdAt))
        .limit(MAX_METADATA_LOOKUP_ROWS)
        .then(rows => rows.reverse());

      if (results.length === 0) {
        return sendError(res, 404, {
          message: "No records found for this decision chain",
          decision_id: decisionId,
        });
      }

      const FIELDS = DRIFT_MONITORED_FIELDS as unknown as string[];
      const metadataRows = results.map(r => (r.metadata || {}) as Record<string, any>);
      const summary = computeDrift(metadataRows);

      const contexts = metadataRows.map(meta => {
        const ctx: Record<string, string | null> = {};
        for (const f of FIELDS) ctx[f] = meta[f] ?? null;
        return ctx;
      });

      const stages = results.map((r, idx) => {
        const driftedFields: string[] = [];
        if (idx > 0) {
          const prev = contexts[idx - 1];
          const curr = contexts[idx];
          for (const f of FIELDS) {
            if (curr[f] !== null && prev[f] !== null && curr[f] !== prev[f]) {
              driftedFields.push(f);
            }
          }
        }
        return {
          record_id: r.id,
          stage_index: idx,
          anchored_at: r.createdAt,
          execution_context: contexts[idx],
          context_break: driftedFields.length > 0,
          drifted_fields: driftedFields,
        };
      });

      return res.json({
        decision_id: decisionId,
        ...summary,
        total_anchors: stages.length,
        stages,
      });
    } catch (error: any) {
      logger.error("Context drift error", { error: error.message });
      return sendError(res, 500, { message: "Internal server error" });
    }
  });


  app.get("/v1/records/status", publicReadRateLimiter, async (req, res) => {
    try {
      res.setHeader("Cache-Control", "private, no-store");
      const idsParam = req.query.ids;
      if (!idsParam || typeof idsParam !== "string") {
        return sendError(res, 400, { message: "Missing required query parameter: ids (comma-separated record UUIDs)" });
      }

      const ids = idsParam.split(",").map(id => id.trim()).filter(Boolean);
      if (ids.length === 0) {
        return sendError(res, 400, { message: "No valid IDs provided" });
      }
      if (ids.length > 50) {
        return sendError(res, 400, { message: "Maximum 50 IDs per request" });
      }

      const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
      for (const id of ids) {
        if (!uuidRegex.test(id)) {
          return sendError(res, 400, { message: `Invalid UUID format: ${id}` });
        }
      }

      const results = await db
        .select()
        .from(anchors)
        .where(and(
          inArray(anchors.id, ids),
          eq(anchors.isPublic, true),
          sql`${anchors.userId} IN (SELECT id FROM users WHERE is_public_profile = true OR is_trial = true)`
        ));

      const found = new Map(results.map(row => [row.id, row]));
      const records = Array.from(new Set(ids), id => {
        const row = found.get(id);
        return row ? toRecordDetail(row) : { record_id: id, status: "not_found" };
      });
      res.json({ records });
    } catch (error) {
      logger.withRequest(req).error("Failed to fetch batch record status");
      sendError(res, 500, { message: "Failed to fetch batch record status" });
    }
  });

  const RECORD_PDF_CACHE_TTL_MS = 5 * 60 * 1000;
  const recordPdfCache = new Map<string, { buf: Buffer; generatedAt: number }>();

  setInterval(() => {
    const now = Date.now();
    for (const [key, entry] of recordPdfCache) {
      if (now - entry.generatedAt >= RECORD_PDF_CACHE_TTL_MS) {
        recordPdfCache.delete(key);
      }
    }
  }, RECORD_PDF_CACHE_TTL_MS).unref();

  app.get("/v1/records/:id/sheet.pdf", publicPdfRateLimiter, async (req, res) => {
    try {
      const recordId = req.params.id;

      const [anchor] = await db
        .select()
        .from(anchors)
        .where(eq(anchors.id, recordId));

      if (!anchor) {
        return sendError(res, 404, { message: "Record sheet not found" });
      }

      if (!anchor.isPublic) {
        recordPdfCache.delete(recordId);
        return sendError(res, 404, { message: "Record sheet not found" });
      }

      if (publicRecordStatus(anchor) !== "final") {
        return sendError(res, 402, { message: "Record sheet not yet available — blockchain finality has not been verified" });
      }

      if (!anchor.userId) {
        recordPdfCache.delete(recordId);
        return sendError(res, 404, { message: "Record sheet not found" });
      }
      const [user] = await db
        .select()
        .from(users)
        .where(eq(users.id, anchor.userId));

      if (!user || (!user.isPublicProfile && !user.isTrial)) {
        recordPdfCache.delete(recordId);
        return sendError(res, 404, { message: "Record sheet not found" });
      }

      const cached = recordPdfCache.get(recordId);
      if (cached && Date.now() - cached.generatedAt < RECORD_PDF_CACHE_TTL_MS) {
        res.setHeader("Content-Type", "application/pdf");
        res.setHeader("Content-Disposition", `attachment; filename="record-${recordId}.pdf"`);
        res.setHeader("Cache-Control", "private, no-store");
        return res.send(cached.buf);
      }

      const pdfBuffer = await generateRecordSheetPDF({
        anchor,
        accountName: user?.isPublicProfile ? (user.companyName ?? undefined) : undefined,
        signerAddress: user?.walletAddress ?? undefined,
      });

      recordPdfCache.set(recordId, { buf: pdfBuffer, generatedAt: Date.now() });

      res.setHeader("Content-Type", "application/pdf");
      res.setHeader("Content-Disposition", `attachment; filename="record-${anchor.id}.pdf"`);
      res.setHeader("Cache-Control", "private, no-store");
      res.send(pdfBuffer);
    } catch (error) {
      logger.withRequest(req).error("Failed to generate record sheet");
      sendError(res, 500, { message: "Failed to generate record sheet" });
    }
  });
  app.get("/v1/records/:id", publicReadRateLimiter, async (req, res) => {
    try {
      const { id } = req.params;

      const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
      if (!id || !UUID_REGEX.test(id)) {
        return sendError(res, 400, {
          code: "record_id_invalid",
          message: "Invalid record id — expected UUID format",
          next_action: {
            instruction: "Use record_id or record_url exactly as returned by POST /v1/records.",
          },
        });
      }

      const [anchor] = await db
        .select()
        .from(anchors)
        .where(eq(anchors.id, id));

      if (!anchor || !anchor.isPublic) {
        return sendError(res, 404, {
          code: "record_not_found",
          message: "Record not found",
          next_action: {
            instruction: "Check record_id from the record response and retry the returned record_url.",
          },
        });
      }

      if (!anchor.userId) {
        return sendError(res, 404, { message: "Record not found" });
      }
      const [owner] = await db
        .select({ walletAddress: users.walletAddress, isPublicProfile: users.isPublicProfile, isTrial: users.isTrial })
        .from(users)
        .where(eq(users.id, anchor.userId));
      if (!owner?.isPublicProfile && !owner?.isTrial) {
        return sendError(res, 404, { message: "Record not found" });
      }
      const ordinalResult = await db.execute(sql`
        SELECT record_ordinal
        FROM (
          SELECT
            id,
            ROW_NUMBER() OVER (ORDER BY created_at ASC, id ASC)::int AS record_ordinal
          FROM anchors
          WHERE user_id = ${anchor.userId}
            AND auth_method != 'onboarding'
            AND chain_status = 'confirmed'
            AND finalized_at IS NOT NULL
            AND tx_hash ~ '^[1-9A-HJ-NP-Za-km-z]{86,88}$'
        ) ranked
        WHERE id = ${anchor.id}
      `);
      const recordOrdinal = Number((ordinalResult.rows[0] as any)?.record_ordinal ?? 0);
      const status = publicRecordStatus(anchor);
      const isConfirmed = status === "final";
      if (isConfirmed && (recordOrdinal === 1 || recordOrdinal === 2)) {
        void recordRecordVerificationMilestone(req, anchor.id, recordOrdinal);
      }

      res.setHeader("Cache-Control", "private, no-store");
      if (owner.isPublicProfile && owner.walletAddress && isAddressText(owner.walletAddress)) {
        res.setHeader("Record-Owner", owner.walletAddress);
      }
      res.json(toRecordDetail(anchor));
    } catch (error) {
      logger.withRequest(req).error("Failed to fetch record");
      sendError(res, 500, { message: "Failed to fetch record" });
    }
  });

}

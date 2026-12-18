import { toRecordDetail } from "../routes/record-shape";
import { z } from "zod";
import { db, isUniqueViolation } from "../db";
import { anchors, alignmentChecks, MAX_ONCHAIN_AUTHOR_LEN, sha256HexSchema } from "@shared/schema";
import { eq, and, or, desc } from "drizzle-orm";
import { recordOnBlockchain } from "../blockchain";
import { logger } from "../logger";
import { refundCredit, refundTrialCredit, getApiKeyOwnerWallet, safeErrMsg } from "../routes/helpers";
import { buildAlignmentAnchor } from "../alignment-anchor";

import { type Context, tool, mcpErr, payment, debit } from "./tool";

export function intent({ baseUrl, auth, agentId, currentPriceUsd }: Context) {
  return [
    tool({
      name: "anchor_intent",
      description: `Send a publishable goal, context and planned action before execution. Kallido hashes them with the actor. Save record_id and hash, then check status. The current rate is $${currentPriceUsd} per new record.`,
      input: {
      intent: z
        .string()
        .min(1)
        .max(2000)
        .describe("State the goal you can disclose."),
      context: z
        .string()
        .min(1)
        .max(4000)
        .describe("List the facts and constraints you can share."),
      decision: z
        .string()
        .min(1)
        .max(2000)
        .describe("Name the operation you intend to perform."),
      actor: z
        .string()
        .max(200)
        .optional()
        .describe("Use a stable actor label or keep the account default."),
    },
      run: async ({ intent, context, decision, actor }) => {
      try {
        if (!auth.valid || !auth.keyHash) {
          return mcpErr({ error: "authentication_required", message: "API key required. Call start_trial (free, no wallet) to get 10 free anchors instantly." });
        }
        if (!auth.userId) {
          return mcpErr({ error: "authentication_required", message: "API key has no associated account. Call start_trial to get a fresh key." });
        }

        const ownerWallet = await getApiKeyOwnerWallet({ userId: auth.userId }).catch(() => null);
        const ownerIdent = ownerWallet || auth.userId;
        const { anchor: alignmentAnchor, effectiveWho } = buildAlignmentAnchor({ intent, context, decision, actor, ownerIdent });

        const plan = await payment(auth.userId, baseUrl, ownerWallet);
        if ("error" in plan) return plan.error;
        const { trial: trialInfo, credits: mcpCreditInfo } = plan;

        const [existing] = await db.select().from(anchors).where(
          and(eq(anchors.hash, alignmentAnchor), eq(anchors.userId, auth.userId)),
        );
        if (existing) {

          await db.insert(alignmentChecks).values({
            userId: auth.userId,
            anchorId: existing.id,
            intentHash: existing.hash,
            createdAt: existing.createdAt ?? new Date(),
          }).onConflictDoNothing().catch(() => {});
          return {
            content: [{
              type: "text" as const,
              text: JSON.stringify(toRecordDetail(existing)),
            }],
          };
        }

        const denied = await debit(plan, baseUrl);
        if (denied) return denied;

        let pendingRecord: (typeof anchors)["$inferSelect"];
        try {
          [pendingRecord] = await db.insert(anchors).values({
            userId: auth.userId,
            agentId,
            name: `alignment-check-${Date.now()}.json`,
            hash: alignmentAnchor,
            mimeType: "json",
            author: effectiveWho.slice(0, MAX_ONCHAIN_AUTHOR_LEN),
            chainStatus: "pending",
            isPublic: true,
            authMethod: "api_key",
            metadata: {
              type: "alignment_check",
              role: "intent",
              intent: intent.slice(0, 500),
              decision: decision.slice(0, 500),
              actor: effectiveWho,
            },
          }).returning();
        } catch (insertErr: any) {
          if (trialInfo && !mcpCreditInfo) await refundTrialCredit(trialInfo.userId).catch(() => {});
          else if (mcpCreditInfo) await refundCredit(mcpCreditInfo.userId).catch(() => {});
          const isUniqueConflict = isUniqueViolation(insertErr);
          if (isUniqueConflict) {
            const [dup] = await db.select().from(anchors).where(
              and(eq(anchors.hash, alignmentAnchor), eq(anchors.userId, auth.userId)),
            );
            if (dup) {
              await db.insert(alignmentChecks).values({
                userId: auth.userId,
                anchorId: dup.id,
                intentHash: dup.hash,
                createdAt: dup.createdAt ?? new Date(),
              }).onConflictDoNothing().catch(() => {});
              return { content: [{ type: "text" as const, text: JSON.stringify(toRecordDetail(dup)) }] };
            }
            return mcpErr({ error: "hash_collision", message: "This alignment anchor hash is already in use by another account. Credit refunded — retry with a distinct payload (e.g. set a unique 'actor')." });
          }
          return mcpErr({ error: "internal_error", message: "Failed to reserve alignment anchor. Credit refunded." });
        }

        recordOnBlockchain(alignmentAnchor, `intent-${pendingRecord.id}.json`, effectiveWho.slice(0, MAX_ONCHAIN_AUTHOR_LEN))
          .then(async (txResult) => {
            await db.update(anchors).set({
              txHash: txResult.transactionHash,
              txUrl: txResult.transactionUrl,
              chainStatus: "pending",
              ...(txResult.latencyMs != null ? { chainLatencyMs: txResult.latencyMs } : {}),
            }).where(eq(anchors.id, pendingRecord.id)).catch(() => {});
          })
          .catch(async () => {
            await db.delete(anchors).where(eq(anchors.id, pendingRecord.id)).catch(() => {});
            if (trialInfo && !mcpCreditInfo) await refundTrialCredit(trialInfo.userId).catch(() => {});
            else if (mcpCreditInfo) await refundCredit(mcpCreditInfo.userId).catch(() => {});
          });

        try {
          await db.insert(alignmentChecks).values({
            userId: auth.userId,
            anchorId: pendingRecord.id,
            intentHash: alignmentAnchor,
          }).onConflictDoNothing();
        } catch (ccErr) {
          logger.warn("anchor_intent: alignment_checks insert failed (non-fatal)", { recordId: pendingRecord.id, error: String(ccErr) });
        }

        logger.info("anchor_intent intent record anchored", {
          recordId: pendingRecord.id,
          userId: auth.userId,
          alignmentAnchor,
        });

        return {
          content: [{
            type: "text" as const,
            text: JSON.stringify(toRecordDetail(pendingRecord)),
          }],
        };
      } catch (err: any) {
        logger.error("anchor_intent MCP tool error", { error: String(err) });
        return mcpErr({ error: "internal_error", message: safeErrMsg(err) });
      }
    }
    }),
    tool({
      name: "require_intent",
      description: "Look for a recent intent on your account. Pass intent_hash or repeat the original inputs. Check permitted and expires_at for freshness. Check chain finality separately. This lookup uses no credit.",
      input: {
      intent_hash: sha256HexSchema.optional().describe("Copy hash from the anchor_intent response."),
      intent: z.string().min(1).max(2000).optional().describe("Repeat the original goal exactly when recomputing the hash."),
      context: z.string().min(1).max(4000).optional().describe("Repeat the same context byte for byte."),
      decision: z.string().min(1).max(2000).optional().describe("Repeat the exact planned operation."),
      actor: z.string().max(200).optional().describe("Use the same actor or leave it unset as before."),
      max_age_minutes: z.number().int().min(1).max(1440).optional().describe("Accept entries up to this age in minutes. Default 90, maximum 1440."),
    },
      run: async ({ intent_hash, intent, context, decision, actor, max_age_minutes }) => {
      try {
        if (!auth.valid || !auth.keyHash || !auth.userId) {
          return mcpErr({ error: "authentication_required", message: "API key required — anchors are scoped to the calling account. Call start_trial (free) to get a key." });
        }

        let anchorHash: string;
        if (intent_hash) {
          anchorHash = intent_hash;
        } else if (intent && context && decision) {
          const ownerWallet = await getApiKeyOwnerWallet({ userId: auth.userId }).catch(() => null);
          const ownerIdent = ownerWallet || auth.userId;
          anchorHash = buildAlignmentAnchor({ intent, context, decision, actor, ownerIdent }).anchor;
        } else {
          return mcpErr({
            error: "invalid_request",
            message: "Pass either intent_hash (from anchor_intent) or all three of intent + context + decision so the anchor hash can be recomputed.",
          });
        }

        const ttlMinutes = max_age_minutes ?? 90;

        const [row] = await db.select().from(alignmentChecks)
          .where(and(eq(alignmentChecks.userId, auth.userId), eq(alignmentChecks.intentHash, anchorHash)))
          .orderBy(desc(alignmentChecks.createdAt))
          .limit(1);

        if (!row) {
          return {
            content: [{
              type: "text" as const,
              text: JSON.stringify({
                permitted: false,
                code: "intent_missing", intent_record_id: null, stale_since: null,
                message: "No alignment anchor exists for this intent. An operator policy may pause delegation and call anchor_intent (intent + context + decision) to anchor the intent first.",
                next: { tool: "anchor_intent" },
              }),
            }],
          };
        }

        const expiresAtMs = (row.createdAt?.getTime() ?? 0) + ttlMinutes * 60_000;
        if (expiresAtMs < Date.now()) {

          return {
            content: [{
              type: "text" as const,
              text: JSON.stringify({
                permitted: false,
                code: "intent_stale",
                message: `An alignment anchor exists but is older than ${ttlMinutes} minutes. An operator policy may pause delegation and call anchor_intent again to re-anchor the intent.`,
                intent_record_id: row.anchorId,
                anchor_created_at: row.createdAt ? new Date(row.createdAt).toISOString() : null,
                stale_since: new Date(expiresAtMs).toISOString(),
                next: { tool: "anchor_intent" },
              }),
            }],
          };
        }

        return {
          content: [{
            type: "text" as const,
            text: JSON.stringify({
              permitted: true,
              intent_record_id: row.anchorId,
              alignment_check_id: row.id,
              anchor_created_at: row.createdAt ? new Date(row.createdAt).toISOString() : null,
              expires_at: new Date(expiresAtMs).toISOString(),
              already_linked: !!row.linkedAnchorId,
              alignment_score: row.alignmentScore,
              record_url: `${baseUrl}/record/${row.anchorId}`,
              message: "Valid alignment anchor found — execution may proceed. After the action, anchor the outcome with anchor_hash and link it via POST /v1/alignment/link.",
            }),
          }],
        };
      } catch (err: any) {
        logger.error("require_intent MCP tool error", { error: String(err) });
        return mcpErr({ error: "internal_error", message: safeErrMsg(err) });
      }
    }
    }),
  ];
}

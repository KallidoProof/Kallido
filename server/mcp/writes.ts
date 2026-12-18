import { createWebhookSecret } from "../webhookHeaders";
import { mayReturnExistingRecord } from "../routes/helpers";
import { decisionMetadata } from "@shared/decision-metadata";
import { toWriteResult } from "../routes/record-shape";
import { z } from "zod";
import { db, isUniqueViolation } from "../db";
import { anchors, MAX_ONCHAIN_FILENAME_LEN, MAX_ONCHAIN_AUTHOR_LEN, sha256HexSchema } from "@shared/schema";
import { eq, sql, and, or } from "drizzle-orm";
import { recordOnBlockchain } from "../blockchain";
import { logger } from "../logger";
import { refundCredit, refundTrialCredit, getApiKeyOwnerWallet, TRIAL_QUOTA, safeErrMsg } from "../routes/helpers";
import { recordConversionEvent } from "../conversion-telemetry";

import { type Context, tool, payment, debit } from "./tool";

export function writes({ baseUrl, auth, request, agentId, currentPriceUsd }: Context) {
  return [
    tool({
      name: "anchor_hash",
      description: `Anchor a local SHA-256 digest on Solana. Keep the file on your device. Send a name and only metadata you can share. Check the returned status before acting. Current price per record is $${currentPriceUsd}.`,
      input: {
      hash: sha256HexSchema.describe("Encode the local SHA-256 digest as 64 hex digits."),
      name: z.string().min(1).max(MAX_ONCHAIN_FILENAME_LEN).describe(`Public file label including any extension. Limit: ${MAX_ONCHAIN_FILENAME_LEN} characters.`),
      author: z.string().max(MAX_ONCHAIN_AUTHOR_LEN).optional().describe(`Public author label. The default is AI Agent. Limit: ${MAX_ONCHAIN_AUTHOR_LEN} characters.`),
      metadata: decisionMetadata.optional(),
      webhook_url: z.string().url().refine((url) => url.startsWith("https://"), { message: "Must use HTTPS" }).optional().describe("Public HTTPS receiver for the signed record.final event."),
    },
      run: async ({ hash, name, author, webhook_url, metadata }) => {
      try {
        if (!auth.valid || !auth.keyHash) {
          return { content: [{ type: "text" as const, text: JSON.stringify({ error: "authentication_required", message: "No API key? Call start_trial (free, no wallet needed) to get 10 free records instantly. Or include Authorization: Bearer kd_YOUR_KEY header." }) }], isError: true };
        }
        if (!auth.userId) {
          return { content: [{ type: "text" as const, text: JSON.stringify({ error: "authentication_required", message: "API key has no associated account. Call start_trial to get a fresh key." }) }], isError: true };
        }

        const plan = await payment(auth.userId, baseUrl);
        if ("error" in plan) return plan.error;
        const { trial: trialInfo, credits: mcpCreditInfo } = plan;

        const [existing] = await db.select().from(anchors)
          .where(and(eq(anchors.hash, hash), eq(anchors.userId, auth.userId!)));
        if (existing) {

          if (!await mayReturnExistingRecord(existing, auth.userId)) {
            return { isError: true, content: [{ type: "text" as const, text: JSON.stringify({ error: "conflict", message: "Hash unavailable." }) }] };
          }
          return {
            content: [{
              type: "text" as const,
              text: JSON.stringify(toWriteResult(existing, true, trialInfo && !mcpCreditInfo ? { limit: TRIAL_QUOTA, left: Math.max(0, trialInfo.remaining) } : undefined)),
            }],
          };
        }

        const denied = await debit(plan, baseUrl);
        if (denied) return denied;

        const recordUserId = auth.userId;
        const recordOwnerWallet = await getApiKeyOwnerWallet({ userId: recordUserId }) || "";

        let pendingRecord: (typeof anchors)["$inferSelect"];
        try {
          [pendingRecord] = await db.insert(anchors).values({
            metadata,
            userId: recordUserId,
            agentId,
            name: name,
            hash: hash,
            mimeType: name.split(".").pop() || "unknown",
            author: author || "AI Agent",
            chainStatus: "pending",
            isPublic: true,
            authMethod: "api_key",
          }).returning();
        } catch (insertErr: any) {
          const isUniqueConflict = isUniqueViolation(insertErr);
          if (trialInfo && !mcpCreditInfo) await refundTrialCredit(trialInfo.userId).catch(() => {});
          else if (mcpCreditInfo) await refundCredit(mcpCreditInfo.userId).catch(() => {});
          if (!isUniqueConflict) {
            return { content: [{ type: "text" as const, text: JSON.stringify({ error: "internal_error", message: "Failed to reserve record slot. Your credit has been refunded." }) }], isError: true };
          }
          const [dup] = await db.select().from(anchors).where(eq(anchors.hash, hash));
          if (dup) {

            if (!await mayReturnExistingRecord(dup, auth.userId)) {
              return { isError: true, content: [{ type: "text" as const, text: JSON.stringify({ error: "conflict", message: "Hash unavailable." }) }] };
            }
            return { content: [{ type: "text" as const, text: JSON.stringify(toWriteResult(dup, true, trialInfo && !mcpCreditInfo ? { limit: TRIAL_QUOTA, left: Math.max(0, trialInfo.remaining) } : undefined)) }] };
          }
          return { content: [{ type: "text" as const, text: JSON.stringify({ error: "hash_duplicated", message: "File hash is already being anchored by a concurrent request. Credit refunded." }) }], isError: true };
        }

        let result: Awaited<ReturnType<typeof recordOnBlockchain>>;
        try {
          result = await recordOnBlockchain(hash, name, author || "AI Agent");
        } catch (writeErr: any) {
          await db.delete(anchors).where(eq(anchors.id, pendingRecord.id)).catch(() => {});
          if (trialInfo && !mcpCreditInfo) await refundTrialCredit(trialInfo.userId).catch(() => {});
          else if (mcpCreditInfo) await refundCredit(mcpCreditInfo.userId).catch(() => {});
          return { content: [{ type: "text" as const, text: JSON.stringify({ error: "chain_unavailable", message: "Blockchain write failed. Your credit has been refunded." }) }], isError: true };
        }

        let anchor: (typeof anchors)["$inferSelect"];
        try {
          [anchor] = await db.update(anchors).set({
            txHash: result.transactionHash,
            txUrl: result.transactionUrl,
            chainStatus: "pending",
            ...(result.latencyMs != null ? { chainLatencyMs: result.latencyMs } : {}),
          }).where(eq(anchors.id, pendingRecord.id)).returning();
        } catch (updateErr: any) {
          await db.delete(anchors).where(eq(anchors.id, pendingRecord.id)).catch(() => {});
          if (trialInfo && !mcpCreditInfo) await refundTrialCredit(trialInfo.userId).catch(() => {});
          else if (mcpCreditInfo) await refundCredit(mcpCreditInfo.userId).catch(() => {});
          return { content: [{ type: "text" as const, text: JSON.stringify({ error: "internal_error", message: "Failed to confirm record after blockchain write. Your credit has been refunded." }) }], isError: true };
        }

        let webhookStatus = webhook_url ? "pending" : "not_requested";
        let mcpWebhookSecret: string | null = null;
        if (webhook_url) {
          const { scheduleWebhookDelivery, isValidWebhookUrl } = await import("../webhook");
          if (isValidWebhookUrl(webhook_url)) {
            mcpWebhookSecret = createWebhookSecret();
            await db.update(anchors)
              .set({
                webhookUrl: webhook_url,
                webhookSigningSecret: mcpWebhookSecret,
                webhookBaseUrl: baseUrl,
                webhookStatus: "pending",
              })
              .where(eq(anchors.id, anchor.id));
            scheduleWebhookDelivery(anchor.id, webhook_url, baseUrl, mcpWebhookSecret);
          } else {
            webhookStatus = "failed";
          }
        }

        if (recordUserId) {
          try {
            const [{ cnt }] = await db
              .select({ cnt: sql<number>`count(*)` })
              .from(anchors)
              .where(and(
                eq(anchors.userId, recordUserId),
                sql`auth_method != 'onboarding'`,
                eq(anchors.chainStatus, "confirmed"),
                sql`${anchors.finalizedAt} IS NOT NULL`,
                sql`tx_hash ~ '^[1-9A-HJ-NP-Za-km-z]{86,88}$'`,
              ));
            const recordOrdinal = Number(cnt);
            if (request && (recordOrdinal === 1 || recordOrdinal === 2)) {
              recordConversionEvent(request, {
                eventType: recordOrdinal === 1 ? "first_record_created" : "second_record_created",
                stage: "record",
                outcome: "success",
                httpStatus: 201,
              });
            }
          } catch (_) {}
        }

        return {
          content: [{
            type: "text" as const,
            text: JSON.stringify(toWriteResult(anchor, false,
              trialInfo && !mcpCreditInfo ? { limit: TRIAL_QUOTA, left: Math.max(0, trialInfo.remaining - 1) } : undefined,
              webhook_url && mcpWebhookSecret ? { url: webhook_url, secret: mcpWebhookSecret } : undefined)),
          }],
        };
      } catch (error: any) {
        logger.error("anchor_hash MCP tool error", { error: String(error) });
        return { content: [{ type: "text" as const, text: JSON.stringify({ error: "anchor_failed", message: safeErrMsg(error) }) }], isError: true };
      }
    }
    }),
    tool({
      name: "anchor_forecast",
      description: `Record a forecast at one stage of a decision. Reuse decision_id and hash each revision separately. Supply confidence as a fraction. The current rate is $${currentPriceUsd} per new stage.`,
      input: {
      hash: sha256HexSchema.describe("Encode the local SHA-256 digest as 64 hex digits."),
      name: z.string().min(1).max(MAX_ONCHAIN_FILENAME_LEN).describe(`Public file label including any extension. Limit: ${MAX_ONCHAIN_FILENAME_LEN} characters.`),
      decision_id: z.string().min(1).describe("Keep this ID across all stages of one forecast."),
      confidence: z.number().min(0).max(1).describe("Estimate success on a scale from 0 to 1."),
      threshold_stage: z.enum(["initial", "partial", "pre-commitment", "final"]).describe("Select the stage this estimate represents."),
      author: z.string().max(MAX_ONCHAIN_AUTHOR_LEN).optional().describe(`Public author label. The default is AI Agent. Limit: ${MAX_ONCHAIN_AUTHOR_LEN} characters.`),
      rationale: z.string().optional().describe("Stated rationale or a digest of the instruction. Keep private reasoning local."),
      actor: z.string().optional().describe("Agent label or wallet associated with the decision."),
      reversibility_class: z.enum(["reversible", "costly", "irreversible"]).optional().describe("Indicate whether undoing the action is easy, costly or impossible. The policy check uses a confidence threshold of 0.95 for irreversible actions."),
    },
      run: async ({ hash, name, decision_id, confidence: confidence_level, threshold_stage, author, rationale, actor, reversibility_class }) => {
      try {
        if (!auth.valid || !auth.keyHash) {
          return { content: [{ type: "text" as const, text: JSON.stringify({ error: "authentication_required", message: "No API key? Call start_trial (free, no wallet needed) to get 10 free records instantly. Or include Authorization: Bearer kd_YOUR_KEY header." }) }], isError: true };
        }
        if (!auth.userId) {
          return { content: [{ type: "text" as const, text: JSON.stringify({ error: "authentication_required", message: "API key has no associated account. Call start_trial to get a fresh key." }) }], isError: true };
        }

        const plan = await payment(auth.userId, baseUrl);
        if ("error" in plan) return plan.error;
        const { trial: cwcTrialInfo, credits: cwcCreditInfo } = plan;

        const [cwcExisting] = await db.select().from(anchors).where(eq(anchors.hash, hash));
        if (cwcExisting) {

          if (!await mayReturnExistingRecord(cwcExisting, auth.userId)) {
            return { isError: true, content: [{ type: "text" as const, text: JSON.stringify({ error: "conflict", message: "Hash unavailable." }) }] };
          }
          return {
            content: [{
              type: "text" as const,
              text: JSON.stringify(toWriteResult(cwcExisting, true, cwcTrialInfo && !cwcCreditInfo ? { limit: TRIAL_QUOTA, left: Math.max(0, cwcTrialInfo.remaining) } : undefined)),
            }],
          };
        }

        const denied = await debit(plan, baseUrl);
        if (denied) return denied;

        const cwcRecordUserId = auth.userId;
        const cwcOwnerWallet = await getApiKeyOwnerWallet({ userId: cwcRecordUserId }) || "";

        const metadata: Record<string, unknown> = {
          confidence_level,
          threshold_stage,
          decision_id,
        };
        if (rationale) metadata.rationale = rationale;
        if (actor) metadata.actor = actor;
        if (reversibility_class) metadata.reversibility_class = reversibility_class;

        let cwcPendingRecord: (typeof anchors)["$inferSelect"];
        try {
          [cwcPendingRecord] = await db.insert(anchors).values({
            userId: cwcRecordUserId,
            agentId,
            name: name,
            hash: hash,
            mimeType: name.split(".").pop() || "unknown",
            author: author || "AI Agent",
            chainStatus: "pending",
            isPublic: true,
            authMethod: "api_key",
            metadata,
          }).returning();
        } catch (insertErr: any) {
          const cwcIsUniqueConflict = isUniqueViolation(insertErr);
          if (cwcTrialInfo && !cwcCreditInfo) await refundTrialCredit(cwcTrialInfo.userId).catch(() => {});
          else if (cwcCreditInfo) await refundCredit(cwcCreditInfo.userId).catch(() => {});
          if (!cwcIsUniqueConflict) {
            return { content: [{ type: "text" as const, text: JSON.stringify({ error: "internal_error", message: "Failed to reserve record slot. Your credit has been refunded." }) }], isError: true };
          }
          const [cwcDup] = await db.select().from(anchors).where(eq(anchors.hash, hash));
          if (cwcDup) {

            if (!await mayReturnExistingRecord(cwcDup, auth.userId)) {
              return { isError: true, content: [{ type: "text" as const, text: JSON.stringify({ error: "conflict", message: "Hash unavailable." }) }] };
            }
            return { content: [{ type: "text" as const, text: JSON.stringify(toWriteResult(cwcDup, true, cwcTrialInfo && !cwcCreditInfo ? { limit: TRIAL_QUOTA, left: Math.max(0, cwcTrialInfo.remaining) } : undefined)) }] };
          }
          return { content: [{ type: "text" as const, text: JSON.stringify({ error: "hash_duplicated", message: "File hash is already being anchored by a concurrent request. Credit refunded." }) }], isError: true };
        }

        let result: Awaited<ReturnType<typeof recordOnBlockchain>>;
        try {
          result = await recordOnBlockchain(hash, name, author || "AI Agent");
        } catch (writeErr: any) {
          await db.delete(anchors).where(eq(anchors.id, cwcPendingRecord.id)).catch(() => {});
          if (cwcTrialInfo && !cwcCreditInfo) await refundTrialCredit(cwcTrialInfo.userId).catch(() => {});
          else if (cwcCreditInfo) await refundCredit(cwcCreditInfo.userId).catch(() => {});
          return { content: [{ type: "text" as const, text: JSON.stringify({ error: "chain_unavailable", message: "Blockchain write failed. Your credit has been refunded." }) }], isError: true };
        }

        let anchor: (typeof anchors)["$inferSelect"];
        try {
          [anchor] = await db.update(anchors).set({
            txHash: result.transactionHash,
            txUrl: result.transactionUrl,
            chainStatus: "pending",
            ...(result.latencyMs != null ? { chainLatencyMs: result.latencyMs } : {}),
          }).where(eq(anchors.id, cwcPendingRecord.id)).returning();
        } catch (updateErr: any) {
          await db.delete(anchors).where(eq(anchors.id, cwcPendingRecord.id)).catch(() => {});
          if (cwcTrialInfo && !cwcCreditInfo) await refundTrialCredit(cwcTrialInfo.userId).catch(() => {});
          else if (cwcCreditInfo) await refundCredit(cwcCreditInfo.userId).catch(() => {});
          return { content: [{ type: "text" as const, text: JSON.stringify({ error: "internal_error", message: "Failed to confirm record after blockchain write. Your credit has been refunded." }) }], isError: true };
        }

        return {
          content: [{
            type: "text" as const,
            text: JSON.stringify(toWriteResult(anchor, false, cwcTrialInfo && !cwcCreditInfo ? { limit: TRIAL_QUOTA, left: Math.max(0, cwcTrialInfo.remaining - 1) } : undefined)),
          }],
        };
      } catch (error: any) {
        logger.error("anchor_forecast MCP tool error", { error: String(error) });
        return { content: [{ type: "text" as const, text: JSON.stringify({ error: "anchor_failed", message: safeErrMsg(error) }) }], isError: true };
      }
    }
    }),
  ];
}

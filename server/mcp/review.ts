import { computeTrackRecordByWallet } from "../trackRecord";
import { mayReturnExistingRecord } from "../routes/helpers";
import { toRecordDetail } from "../routes/record-shape";
import { z } from "zod";
import crypto from "crypto";
import { db, isUniqueViolation } from "../db";
import { anchors, users } from "@shared/schema";
import { eq, sql, and, or } from "drizzle-orm";
import { recordOnBlockchain } from "../blockchain";
import { logger } from "../logger";
import { reconstructAuditTrail } from "../decisionTrace";
import { isX402Configured, verifyX402PaymentRaw, getInvestigatePaymentRequirements } from "../x402";
import { getTrialUser, getUserCreditBalance, atomicConsumeCredit, atomicConsumeTrialCredit, refundCredit, refundTrialCredit, isAdminWallet, getApiKeyOwnerWallet, safeErrMsg } from "../routes/helpers";

import { type Context, tool, mcpTrialExhausted, mcpInsufficientCredits, mcpPaymentRequired, payment, debit } from "./tool";
import { utcRows } from "../utc";

export function review({ baseUrl, auth, xPaymentHeader, host, request, agentId }: Context) {
  return [
    tool({
      name: "review_session",
      description: `Anchor a structured decision before the action. Kallido receives the submitted fields and hashes the entry. Your operator sets the execution policy. See ${baseUrl}/.well-known/kallido-record-schema.json.`,
      input: {
      agent_id: z.string().min(1).describe("Stable label, wallet or DID identifying the agent across sessions."),
      session_id: z.string().min(1).describe("A distinct ID for this run. Reuse it for related entries."),
      action_type: z.enum(["trade_execution", "code_deploy", "data_access", "content_generation", "api_call", "other"]).describe("Select the category that fits the proposed operation."),
      action_description: z.string().min(1).describe("Describe the operation and its target in terms a reviewer can check."),
      inputs_hash: z.string().length(64).regex(/^[a-fA-F0-9]+$/).describe("SHA-256 of the input bytes, encoded as 64 hex digits. Keep a copy of those bytes for comparison."),
      risk_level: z.enum(["low", "medium", "high", "critical"]).describe("Severity assigned by the agent before the action."),
      decision: z.enum(["approved", "rejected", "deferred"]).describe("Use approved to proceed, rejected to decline or deferred to wait."),
      timestamp: z.string().describe("ISO 8601 time assigned to this session entry by its author."),
      risk_summary: z.string().optional().describe("State the main risk and the constraint used to assess it."),
      context: z.record(z.unknown()).optional().describe("Extra details suitable for disclosure, such as the policy version."),
      reversibility_class: z.enum(["reversible", "costly", "irreversible"]).optional().describe("Indicate whether undoing the action is easy, costly or impossible. The policy check uses a confidence threshold of 0.95 for irreversible actions."),
    },
      run: async (params) => {
      try {
        if (!auth.valid || !auth.keyHash) {
          return {
            content: [{ type: "text" as const, text: JSON.stringify({ error: "authentication_required", message: "No API key? Call start_trial (free, no wallet needed) to get 10 free records instantly. Or include Authorization: Bearer kd_YOUR_KEY header." }) }],
            isError: true,
          };
        }
        if (!auth.userId) {
          return { content: [{ type: "text" as const, text: JSON.stringify({ error: "authentication_required", message: "API key has no associated account. Call start_trial to get a fresh key." }) }], isError: true };
        }

        const plan = await payment(auth.userId, baseUrl);
        if ("error" in plan) return plan.error;
        const { trial: auditTrialInfo, credits: auditCreditInfo } = plan;

        const canonicalJson = JSON.stringify(params, (_, item: unknown) => {
          if (!item || typeof item !== "object" || Array.isArray(item)) return item;
          return Object.fromEntries(Object.keys(item).sort().map(key => [key, (item as Record<string, unknown>)[key]]));
        });
        const fileHash = crypto.createHash("sha256").update(canonicalJson).digest("hex");

        const fileName = `audit-log-${params.session_id}.json`;

        const [mcpExisting] = await db.select().from(anchors).where(eq(anchors.hash, fileHash));
        if (mcpExisting) {

          if (!await mayReturnExistingRecord(mcpExisting, auth.userId)) {
            return { isError: true, content: [{ type: "text" as const, text: JSON.stringify({ error: "conflict", message: "Hash unavailable." }) }] };
          }
          return {
            content: [{
              type: "text" as const,
              text: JSON.stringify(toRecordDetail(mcpExisting)),
            }],
          };
        }

        const auditRecordUserId = auth.userId;

        const denied = await debit(plan, baseUrl);
        if (denied) return denied;

        let mcpPending: (typeof anchors)["$inferSelect"];
        try {
          [mcpPending] = await db.insert(anchors).values({
            userId: auditRecordUserId,
            agentId,
            name: fileName,
            hash: fileHash,
            mimeType: "json",
            author: params.agent_id,
            chainStatus: "pending",
            isPublic: true,
            authMethod: "api_key",
            metadata: params,
          }).returning();
        } catch (reserveErr: any) {
          const auditIsUniqueConflict = isUniqueViolation(reserveErr);
          if (auditTrialInfo && !auditCreditInfo) await refundTrialCredit(auditTrialInfo.userId).catch(() => {});
          else if (auditCreditInfo) await refundCredit(auditCreditInfo.userId).catch(() => {});
          if (!auditIsUniqueConflict) {
            return { content: [{ type: "text" as const, text: JSON.stringify({ error: "internal_error", message: "Failed to reserve record slot. Your credit has been refunded." }) }], isError: true };
          }
          const [auditDup] = await db.select().from(anchors).where(eq(anchors.hash, fileHash));
          if (auditDup) {

            if (!await mayReturnExistingRecord(auditDup, auth.userId)) {
              return { isError: true, content: [{ type: "text" as const, text: JSON.stringify({ error: "conflict", message: "Hash unavailable." }) }] };
            }
            return { content: [{ type: "text" as const, text: JSON.stringify(toRecordDetail(auditDup)) }] };
          }
          return { content: [{ type: "text" as const, text: JSON.stringify({ error: "hash_duplicated", message: "File hash is already being anchored by a concurrent request. Credit refunded." }) }], isError: true };
        }

        let result: Awaited<ReturnType<typeof recordOnBlockchain>>;
        let anchor: (typeof anchors)["$inferSelect"];
        try {
          result = await recordOnBlockchain(fileHash, fileName, params.agent_id);
          [anchor] = await db.update(anchors).set({
            txHash: result.transactionHash,
            txUrl: result.transactionUrl,
            chainStatus: "pending",
            ...(result.latencyMs != null ? { chainLatencyMs: result.latencyMs } : {}),
          }).where(eq(anchors.id, mcpPending.id)).returning();
        } catch (writeErr: any) {
          await db.delete(anchors).where(eq(anchors.id, mcpPending.id)).catch(() => {});
          if (auditTrialInfo && !auditCreditInfo) await refundTrialCredit(auditTrialInfo.userId).catch(() => {});
          else if (auditCreditInfo) await refundCredit(auditCreditInfo.userId).catch(() => {});
          return { content: [{ type: "text" as const, text: JSON.stringify({ error: "chain_unavailable", message: "Blockchain or DB write failed. Your credit has been refunded." }) }], isError: true };
        }

        return {
          content: [{
            type: "text" as const,
            text: JSON.stringify(toRecordDetail(anchor)),
          }],
        };
      } catch (error: any) {
        logger.error("review_session MCP tool error", { error: String(error) });
        return {
          content: [{ type: "text" as const, text: JSON.stringify({ error: "audit_anchor_failed", message: safeErrMsg(error) }) }],
          isError: true,
        };
      }
    }
    }),
    tool({
      name: "list_endorsements",
      description: "List active endorsements for a public wallet and see how many Track Record points they contribute.",
      input: {
      wallet: z.string().min(3).describe("Public wallet associated with the agent."),
    },
      run: async (params) => {
      try {
        const now = new Date();
        const subjectCheck = await db
          .select({ isPublicProfile: users.isPublicProfile })
          .from(users)
          .where(eq(users.walletAddress, params.wallet));
        if (!subjectCheck[0]?.isPublicProfile) {
          return {
            content: [{ type: "text" as const, text: JSON.stringify({ error: "not_found", message: "Agent profile not found or not public" }) }],
            isError: true,
          };
        }

        const result = await db.execute(sql`
          SELECT a.id, a.endorser_wallet, a.endorser_name, a.domain, a.framework, a.title, a.description, a.expires_at, a.created_at
          FROM endorsements a
          INNER JOIN users endorser_u ON endorser_u.wallet_address = a.endorser_wallet AND endorser_u.is_public_profile = true
          WHERE a.subject_wallet = ${params.wallet}
            AND a.status = 'active'
            AND (a.expires_at IS NULL OR a.expires_at > ${now})
          ORDER BY a.created_at DESC
        `);
        const endorsements = utcRows(result.rows, ["expires_at", "created_at"]);

        const record = await computeTrackRecordByWallet(params.wallet);

        return {
          content: [{
            type: "text" as const,
            text: JSON.stringify({
              wallet: params.wallet,
              endorsement_count: endorsements.length,
              endorsement_points: record?.components.endorsements ?? 0,
              endorsements: endorsements.map(a => ({
                id: a.id,
                domain: a.domain,
                standard: a.framework,
                title: a.title,
                endorser_name: a.endorser_name,
                endorser_wallet: a.endorser_wallet,
                expires_at: a.expires_at,
                issued_at: a.created_at,
                endorsement_url: `${baseUrl}/endorsement/${a.id}`,
              })),
              profile_url: `${baseUrl}/agent/${params.wallet}`,
              trust_url: `${baseUrl}/v1/track-record/${params.wallet}`,
            }),
          }],
        };
      } catch (error: any) {
        logger.error("list_endorsements MCP tool error", { error: String(error) });
        return {
          content: [{ type: "text" as const, text: JSON.stringify({ error: "check_endorsements_failed", message: safeErrMsg(error) }) }],
          isError: true,
        };
      }
    }
    }),
    tool({
      name: "trace_record",
      description: "Read the decision trace for a wallet and record ID. Inspect the stated rationale, outcome, timing and any session seal. Supply a Bearer key or authorize x402 payment in USDC on Solana.",
      input: {
      record_id: z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i).describe("Use the entry's UUID from record_id."),
      wallet: z.string().min(3).describe("Public wallet associated with the agent."),
    },
      run: async ({ record_id, wallet }) => {
      try {
        if (!auth.valid) {
          if (isX402Configured()) {
            if (xPaymentHeader) {
              const x402Result = await verifyX402PaymentRaw(xPaymentHeader, host, "investigate");
              if (!x402Result.valid) {
                return {
                  content: [{ type: "text" as const, text: JSON.stringify({ error: "payment_failed", message: x402Result.error, trace_url: `${baseUrl}/trace/${wallet}/${record_id}` }) }],
                  isError: true,
                };
              }
            } else {
              const paymentInfo = await getInvestigatePaymentRequirements(host);
              return {
                content: [{ type: "text" as const, text: JSON.stringify({
                  error: "payment_required",
                  message: "x402 payment required for trace_record. Include X-PAYMENT header with USDC payment on Solana.",
                  payment_requirements: paymentInfo,
                  trace_url: `${baseUrl}/trace/${wallet}/${record_id}`,
                  hint: "Include the x-payment header in your MCP POST request to /mcp. Payment is the current per-call USDC price on Solana; the exact amount is in the payment_requirements block.",
                }) }],
                isError: true,
              };
            }
          } else {
            return {
              content: [{ type: "text" as const, text: JSON.stringify({ error: "authentication_required", message: "No API key? Call start_trial (free, no wallet needed) to get 10 free records instantly. Or include Authorization: Bearer kd_YOUR_KEY header.", trace_url: `${baseUrl}/trace/${wallet}/${record_id}` }) }],
              isError: true,
            };
          }
        } else {
          if (!auth.userId) {
            return {
              content: [{ type: "text" as const, text: JSON.stringify({ error: "authentication_required", message: "API key has no associated account. Please re-register.", trace_url: `${baseUrl}/trace/${wallet}/${record_id}` }) }],
              isError: true,
            };
          }

          const invTrialInfo = await getTrialUser({ userId: auth.userId });
          let invCreditInfo: { userId: string; balance: number } | null = null;

          if (invTrialInfo && invTrialInfo.remaining <= 0) {
            const balance = await getUserCreditBalance(auth.userId);
            if (balance <= 0) {
              return await mcpTrialExhausted(baseUrl, { trace_url: `${baseUrl}/trace/${wallet}/${record_id}` });
            }
            invCreditInfo = { userId: auth.userId, balance };
          } else if (!invTrialInfo) {
            const ownerWallet = await getApiKeyOwnerWallet({ userId: auth.userId });
            if (!ownerWallet || !isAdminWallet(ownerWallet)) {
              const balance = await getUserCreditBalance(auth.userId);
              if (balance <= 0) {
                return await mcpPaymentRequired(baseUrl, { trace_url: `${baseUrl}/trace/${wallet}/${record_id}` });
              }
              invCreditInfo = { userId: auth.userId, balance };
            }
          }

          // Atomically consume credit BEFORE the governance write to prevent race conditions.
          if (invTrialInfo && !invCreditInfo) {
            const consumed = await atomicConsumeTrialCredit(invTrialInfo.userId);
            if (!consumed) {
              return await mcpTrialExhausted(baseUrl, { trace_url: `${baseUrl}/trace/${wallet}/${record_id}` });
            }
          } else if (invCreditInfo) {
            const consumed = await atomicConsumeCredit(invCreditInfo.userId);
            if (!consumed) {
              return await mcpInsufficientCredits(baseUrl, { trace_url: `${baseUrl}/trace/${wallet}/${record_id}` });
            }
          }

          const callerWallet = await getApiKeyOwnerWallet({ userId: auth.userId });
          const isAuthorizedGovernanceActor = !!callerWallet && (
            isAdminWallet(callerWallet) || callerWallet === wallet
          );

          let result: Awaited<ReturnType<typeof reconstructAuditTrail>>;
          try {
            result = await reconstructAuditTrail(
              wallet,
              record_id,
              isAuthorizedGovernanceActor ? { recordIncidents: true } : {},
            );
          } catch (trailErr: any) {
            if (invTrialInfo && !invCreditInfo) await refundTrialCredit(invTrialInfo.userId).catch(() => {});
            else if (invCreditInfo) await refundCredit(invCreditInfo.userId).catch(() => {});
            throw trailErr;
          }

          return {
            content: [{
              type: "text" as const,
              text: JSON.stringify(result),
            }],
          };
        }

        const result = await reconstructAuditTrail(wallet, record_id);

        return {
          content: [{
            type: "text" as const,
            text: JSON.stringify(result),
          }],
        };
      } catch (error: any) {
        logger.error("trace_record MCP tool error", { error: String(error) });
        return {
          content: [{ type: "text" as const, text: JSON.stringify({ error: "investigation_failed", message: safeErrMsg(error), trace_url: `${baseUrl}/trace/${wallet}/${record_id}` }) }],
          isError: true,
        };
      }
    }
    }),
  ];
}

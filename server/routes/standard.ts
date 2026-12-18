import { sendError } from "../http-error";
import { decisionMetadata } from "@shared/decision-metadata";
import { type Express } from "express";
import crypto from "crypto";
import { db, pool } from "../db";
import { logger } from "../logger";
import { anchors, users, apiKeys, agents } from "@shared/schema";
import { eq, sql } from "drizzle-orm";
import { z } from "zod";
import { paymentRateLimiter, publicReadRateLimiter } from "../reliability";
import { isX402Configured, verifyX402Payment, send402Response, build402Response } from "../x402";
import { recordOnBlockchain, isChainConfigured, computeOnchainPayloadBytes, MAX_ONCHAIN_PAYLOAD_BYTES } from "../blockchain";
import { getAnchorPriceUsd } from "../pricing";
import { isAdminWallet, getApiKeyOwnerWallet, getTrialUser, getUserCreditBalance, atomicConsumeCredit, atomicConsumeTrialCredit, refundCredit, refundTrialCredit, TRIAL_QUOTA, buildRecordRef, buildX402Block, buildPrepaidCreditsBlock, buildTrialExhaustedMessage, buildPaymentRequiredMessage } from "./helpers";
import { resolveAgentForApiKey } from "../agent-identity";
import { getNetwork } from "../solana";
import { CANONICAL_PUBLIC_ORIGIN } from "../publicOrigin";
import { publicRecordStatus } from "../finality";

export function registerStandardRoutes(app: Express) {
  const SHA256_REGEX = /^sha256:[a-fA-F0-9]{64}$/;
  const HEX_SIG_REGEX = /^hex:[a-fA-F0-9]{128,}$/;
  const PUBLIC_KEY_REGEX = /^(ed25519|ecdsa):[a-fA-F0-9]{64,}$/;

  const ED25519_SPKI_HEADER = Buffer.from("302a300506032b6570032100", "hex");

  const ECDSA_SPKI_HEADER_UNCOMPRESSED = Buffer.from("3056301006072a8648ce3d020106052b8104000a034200", "hex");

  const ECDSA_SPKI_HEADER_COMPRESSED = Buffer.from("3036301006072a8648ce3d020106052b8104000a032200", "hex");

  function verifyStandardSignature(
    public_key: string,
    signature: string,
    canonical: string,
  ): boolean {
    try {
      const message = Buffer.from(canonical, "utf8");
      const sigBuffer = Buffer.from(signature.slice("hex:".length), "hex");
      const colonIdx = public_key.indexOf(":");
      const algorithm = public_key.slice(0, colonIdx);
      const keyBuffer = Buffer.from(public_key.slice(colonIdx + 1), "hex");

      if (algorithm === "ed25519") {
        if (keyBuffer.length !== 32) return false;
        const derKey = Buffer.concat([ED25519_SPKI_HEADER, keyBuffer]);
        const keyObject = crypto.createPublicKey({ key: derKey, format: "der", type: "spki" });
        return crypto.verify(null, message, keyObject, sigBuffer);
      }

      if (algorithm === "ecdsa") {
        let header: Buffer;
        if (keyBuffer.length === 65 && keyBuffer[0] === 0x04) {
          header = ECDSA_SPKI_HEADER_UNCOMPRESSED;
        } else if (keyBuffer.length === 33 && (keyBuffer[0] === 0x02 || keyBuffer[0] === 0x03)) {
          header = ECDSA_SPKI_HEADER_COMPRESSED;
        } else {
          return false;
        }
        const derKey = Buffer.concat([header, keyBuffer]);
        const keyObject = crypto.createPublicKey({ key: derKey, format: "der", type: "spki" });
        const verify = crypto.createVerify("SHA256");
        verify.update(message);
        return verify.verify(keyObject, sigBuffer);
      }

      return false;
    } catch {
      return false;
    }
  }

  function stableStringify(value: unknown): string {
    if (value === null || typeof value !== "object") return JSON.stringify(value);
    if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
    const obj = value as Record<string, unknown>;
    const keys = Object.keys(obj).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(obj[k])}`).join(",")}}`;
  }

  function hasAccountabilityFields(record: {
    action_type?: string;
    post_id?: string;
    target_author?: string;
    session_id?: string;
    metadata?: Record<string, unknown>;
  }): boolean {
    return (
      record.action_type !== undefined ||
      record.post_id !== undefined ||
      record.target_author !== undefined ||
      record.session_id !== undefined ||
      record.metadata !== undefined
    );
  }

  function buildCanonical(record: {
    version: string;
    agent_id: string;
    instruction_hash: string;
    action_hash: string;
    timestamp: string;
    action_type?: string;
    post_id?: string;
    target_author?: string;
    session_id?: string;
    metadata?: Record<string, unknown>;
  }): string {
    const base = `${record.version}|${record.agent_id}|${record.instruction_hash}|${record.action_hash}|${record.timestamp}`;
    if (!hasAccountabilityFields(record)) return base;
    const metadataHash =
      record.metadata !== undefined
        ? crypto.createHash("sha256").update(stableStringify(record.metadata)).digest("hex")
        : "";
    return [
      base,
      record.action_type ?? "",
      record.post_id ?? "",
      record.target_author ?? "",
      record.session_id ?? "",
      metadataHash,
    ].join("|");
  }

  const NO_DELIM_REGEX = /^[^|\x00-\x1f\x7f]*$/;
  const noDelim = (label: string) =>
    z
      .string()
      .regex(NO_DELIM_REGEX, `${label} must not contain '|' or control characters (canonical delimiter)`);

  const standardRecordSchema = z.object({
    version: z.literal("1.0"),
    agent_id: noDelim("agent_id").min(1, "agent_id is required"),
    public_key: z.string().regex(PUBLIC_KEY_REGEX, "Must be ed25519: or ecdsa: followed by hex-encoded public key bytes"),
    instruction_hash: z.string().regex(SHA256_REGEX, "Must be sha256: followed by 64 hex chars"),
    action_hash: z.string().regex(SHA256_REGEX, "Must be sha256: followed by 64 hex chars"),
    timestamp: z.string().refine((ts) => !isNaN(Date.parse(ts)), "Must be a valid ISO 8601 timestamp"),
    signature: z.string().regex(HEX_SIG_REGEX, "Must be hex: followed by at least 128 hex chars"),
    action_type: noDelim("action_type").optional(),
    post_id: noDelim("post_id").optional(),
    target_author: noDelim("target_author").optional(),
    session_id: noDelim("session_id").optional(),
    chain_anchor: z.object({
      chain: z.string(),
      network: z.string().optional(),
      tx_hash: z.string().min(1),
      explorer_url: z.string().url().optional(),
    }).optional(),
    metadata: decisionMetadata.optional(),
  });

  app.post("/v1/spec/validate", publicReadRateLimiter, async (req, res) => {
    try {
      const { record } = req.body;
      if (!record) {
        return sendError(res, 400, {
          valid: false,
          message: "Missing 'record' in request body",
          standard: `${CANONICAL_PUBLIC_ORIGIN}/standard`,
        });
      }

      const result = standardRecordSchema.safeParse(record);
      if (!result.success) {
        const fieldErrors: Record<string, string> = {};
        for (const issue of result.error.issues) {
          const path = issue.path.join(".");
          fieldErrors[path || "root"] = issue.message;
        }
        return res.json({
          valid: false,
          errors: fieldErrors,
          standard_version: "1.0",
        });
      }

      const canonical = buildCanonical(record);
      const canonicalHash = crypto.createHash("sha256").update(canonical).digest("hex");

      const signatureValid = verifyStandardSignature(record.public_key, record.signature, canonical);
      if (!signatureValid) {
        if (hasAccountabilityFields(record)) {
          const baseCanonical = `${record.version}|${record.agent_id}|${record.instruction_hash}|${record.action_hash}|${record.timestamp}`;
          if (verifyStandardSignature(record.public_key, record.signature, baseCanonical)) {
            return res.json({
              valid: false,
              errors: {
                signature:
                  "Optional accountability fields (action_type, post_id, target_author, session_id, metadata) are present but not bound by the signature. Re-sign over the extended canonical that includes these fields.",
              },
              standard_version: "1.0",
            });
          }
        }
        return res.json({
          valid: false,
          errors: { signature: "Signature verification failed: the signature does not match the canonical payload under the supplied public key" },
          standard_version: "1.0",
        });
      }

      return res.json({
        valid: true,
        standard_version: "1.0",
        canonical_hash: canonicalHash,
        fields_present: {
          action_type: !!record.action_type,
          post_id: !!record.post_id,
          target_author: !!record.target_author,
          session_id: !!record.session_id,
          chain_anchor: !!record.chain_anchor,
          metadata: !!record.metadata,
        },
      });
    } catch (err: any) {
      sendError(res, 500, { message: err.message });
    }
  });

  app.post("/v1/spec/anchor", paymentRateLimiter, async (req, res) => {
    try {
      const { record } = req.body;
      if (!record) {
        return sendError(res, 400, {
          message: "Missing 'record' in request body",
          standard: `${CANONICAL_PUBLIC_ORIGIN}/standard`,
        });
      }

      const parseResult = standardRecordSchema.safeParse(record);
      if (!parseResult.success) {
        const fieldErrors: Record<string, string> = {};
        for (const issue of parseResult.error.issues) {
          fieldErrors[issue.path.join(".") || "root"] = issue.message;
        }
        return sendError(res, 400, {
          code: "record_format_invalid",
          errors: fieldErrors,
        });
      }

      let authMethod: "api_key" | "x402" = "api_key";
      let apiKeyUserId: string | null = null;
      let apiKeyAgentId: string | null = null;
      let standardIsAdminExempt = false;
      let standardTrialInfo: { isTrial: boolean; remaining: number; userId: string } | null = null;
      let standardCreditInfo: { userId: string; balance: number } | null = null;
      const authHeader = req.headers.authorization;
      const hasBearerToken = authHeader && authHeader.startsWith("Bearer ");
      const hasX402Payment = !!req.headers["x-payment"];

      if (hasBearerToken) {
        const rawKey = authHeader!.slice(7);
        if (!rawKey.startsWith("kd_")) {
          return sendError(res, 401, { code: "invalid_api_key", message: "API key must start with 'kd_'." });
        }
        const keyHash = crypto.createHash("sha256").update(rawKey).digest("hex");
        const [apiKey] = await db.select().from(apiKeys).where(eq(apiKeys.keyHash, keyHash));
        if (!apiKey || !apiKey.isActive) {
          return sendError(res, 401, { code: "invalid_api_key", message: "Invalid or expired API key" });
        }
        apiKeyUserId = apiKey.userId || null;
        const logicalAgent = await resolveAgentForApiKey(apiKey);
        apiKeyAgentId = logicalAgent.id;
        await db.update(agents).set({ lastSeenAt: new Date() }).where(eq(agents.id, logicalAgent.id));
        authMethod = "api_key";

        db.update(apiKeys)
          .set({ lastUsedAt: new Date(), requestCount: (apiKey.requestCount || 0) + 1 })
          .where(eq(apiKeys.id, apiKey.id))
          .execute()
          .catch((err) => logger.error("Failed to update API key stats", { error: err.message }));

        standardTrialInfo = await getTrialUser(apiKey);
        if (standardTrialInfo) {
          if (standardTrialInfo.remaining <= 0) {
            const balance = apiKey.userId ? await getUserCreditBalance(apiKey.userId) : 0;
            if (balance > 0 && apiKey.userId) {
              standardCreditInfo = { userId: apiKey.userId, balance };
              standardTrialInfo = null;
            } else {
              const baseUrl = `https://${req.get("host")}`;
              return sendError(res, 402, {
                code: "trial_exhausted",
                message: buildTrialExhaustedMessage(baseUrl, TRIAL_QUOTA),
                trial: { quota: TRIAL_QUOTA, used: TRIAL_QUOTA, remaining: 0 },
                x402: buildX402Block(baseUrl),
                prepaid_credits: buildPrepaidCreditsBlock(baseUrl),
              });
            }
          }
        } else {
          const ownerWallet = await getApiKeyOwnerWallet(apiKey);
          if (ownerWallet && isAdminWallet(ownerWallet)) {
            standardIsAdminExempt = true;
            logger.withRequest(req).info("Admin wallet exempt from standard anchor payment", { walletAddress: ownerWallet });
          } else if (apiKey.userId) {
            const balance = await getUserCreditBalance(apiKey.userId);
            if (balance > 0) {
              standardCreditInfo = { userId: apiKey.userId, balance };
            } else {
              {
                const _b = `https://${req.get("host")}`;
                return sendError(res, 402, {
                  code: "payment_required",
                  message: buildPaymentRequiredMessage(_b),
                  x402: buildX402Block(_b),
                  prepaid_credits: buildPrepaidCreditsBlock(_b),
                });
              }
            }
          }
        }
      } else if (hasX402Payment && isX402Configured()) {
        const x402Result = await verifyX402Payment(req, "record", res);
        if (!x402Result.valid) {
          return sendError(res, 402, { code: "payment_failed", message: x402Result.error || "x402 payment verification failed" });
        }
        authMethod = "x402";
        res.setHeader("X-Payment-Method", "x402");
      } else if (isX402Configured()) {
        return await send402Response(res, req, "record");
      } else {
        return sendError(res, 401, {
          code: "authentication_required",
          message: "Standard anchor requires API key (Bearer kd_...) or x402 payment",
        });
      }

      const canonical = buildCanonical(record);
      const canonicalHash = crypto.createHash("sha256").update(canonical).digest("hex");

      const signatureValid = verifyStandardSignature(record.public_key, record.signature, canonical);
      if (!signatureValid) {
        if (hasAccountabilityFields(record)) {
          const baseCanonical = `${record.version}|${record.agent_id}|${record.instruction_hash}|${record.action_hash}|${record.timestamp}`;
          if (verifyStandardSignature(record.public_key, record.signature, baseCanonical)) {
            return sendError(res, 400, {
              code: "unsigned_accountability_fields",
              message:
                "Optional accountability fields (action_type, post_id, target_author, session_id, metadata) are present but not bound by the signature. Re-sign over the extended canonical that includes these fields. Anchoring rejected.",
            });
          }
        }
        return sendError(res, 400, {
          code: "signature_invalid",
          message: "Signature verification failed: the signature does not match the canonical payload under the supplied public key. Anchoring rejected.",
        });
      }

      const _preflightFileName = `standard_record_${record.agent_id.slice(0, 20)}_${Date.now()}`;
      const _preflightAuthorName = record.agent_id;
      const _preflightBytes = computeOnchainPayloadBytes(canonicalHash, _preflightFileName, _preflightAuthorName);
      if (_preflightBytes > MAX_ONCHAIN_PAYLOAD_BYTES) {
        return sendError(res, 400, {
          code: "payload_too_large",
          message: `On-chain data payload exceeds ${MAX_ONCHAIN_PAYLOAD_BYTES} bytes (got ${_preflightBytes}). Shorten agent_id.`,
        });
      }

      const baseUrl = `https://${req.get("host")}`;

      const [existingRecord] = await db
        .select()
        .from(anchors)
        .where(eq(anchors.hash, canonicalHash))
        .limit(1);
      if (existingRecord) {

        logger.withRequest(req).info("Standard anchor: record already anchored, returning existing", { canonicalHash, recordId: existingRecord.id });
        return res.status(200).json({
          record_id: existingRecord.id,
          canonical_hash: canonicalHash,
          chain_anchor: {
            chain: "solana",
            network: getNetwork(),
            tx_hash: existingRecord.txHash,
            explorer_url: existingRecord.txUrl,
            status: publicRecordStatus(existingRecord),
          },
          record_url: `${baseUrl}/record/${existingRecord.id}`,
          standard_version: "1.0",
          auth_method: authMethod,
          message: "Record already anchored. Returning existing anchor (no charge).",
        });
      }

      const fileName = _preflightFileName;
      const authorName = _preflightAuthorName;

      if (!isChainConfigured()) {
        return sendError(res, 503, { message: "Blockchain anchoring is not configured" });
      }

      if (!standardIsAdminExempt && authMethod === "api_key") {
        if (standardTrialInfo) {
          const consumed = await atomicConsumeTrialCredit(standardTrialInfo.userId);
          if (!consumed) {
            const x402Payload = isX402Configured() ? await build402Response(req, "record") : {};
            const _b = `https://${req.get("host")}`;
            return sendError(res, 402, { code: "trial_exhausted", message: buildTrialExhaustedMessage(_b, TRIAL_QUOTA), prepaid_credits: buildPrepaidCreditsBlock(_b), ...x402Payload });
          }
        } else if (standardCreditInfo) {
          const consumed = await atomicConsumeCredit(standardCreditInfo.userId);
          if (!consumed) {
            const x402Payload = isX402Configured() ? await build402Response(req, "record") : {};
            return sendError(res, 402, { code: "balance_too_low", message: "Credit balance insufficient. Purchase additional credits to continue.", ...x402Payload });
          }
        }
      }


      let userId = apiKeyUserId;
      if (!userId) {
        if (authMethod === "api_key") {
          return sendError(res, 401, { code: "authentication_required", message: "API key has no associated account. Please re-register." });
        }
        const [systemUser] = await db
          .select({ id: users.id })
          .from(users)
          .where(eq(users.walletAddress, "system:x402"))
          .limit(1);
        if (systemUser) {
          userId = systemUser.id;
        } else {
          const [newUser] = await db.insert(users).values({
            walletAddress: "system:x402",
            agentName: "x402 payer",
          }).returning({ id: users.id });
          userId = newUser.id;
        }
      }

      const RESERVED_METADATA_KEYS = new Set([
        "record_timestamp", "standard_version", "standard_record",
        "agent_id", "public_key", "instruction_hash", "action_hash",
        "signature", "signature_verified",
        "action_type", "post_id", "target_author", "session_id",
      ]);
      const sanitizedMetadata = Object.fromEntries(
        Object.entries(record.metadata || {}).filter(([k]) => !RESERVED_METADATA_KEYS.has(k)),
      );

      const standardMetadata = {
        ...sanitizedMetadata,
        standard_version: record.version,
        standard_record: true,
        agent_id: record.agent_id,
        public_key: record.public_key,
        instruction_hash: record.instruction_hash,
        action_hash: record.action_hash,
        record_timestamp: record.timestamp,
        signature: record.signature,
        signature_verified: true,
        ...(record.action_type && { action_type: record.action_type }),
        ...(record.post_id && { post_id: record.post_id }),
        ...(record.target_author && { target_author: record.target_author }),
        ...(record.session_id && { session_id: record.session_id }),
      };

      let pendingRecord: (typeof anchors)["$inferSelect"];
      try {
        [pendingRecord] = await db.insert(anchors).values({
          userId,
          ...(apiKeyAgentId ? { agentId: apiKeyAgentId } : {}),
          name: fileName,
          hash: canonicalHash,
          mimeType: "application/vnd.kallido.record+json",
          author: authorName,
          chainStatus: "pending",
          authMethod,
          metadata: standardMetadata,
          isPublic: true,
          txHash: null,
          txUrl: null,
        }).returning();
      } catch (reserveErr: any) {
        if (!standardIsAdminExempt && authMethod === "api_key") {
          if (standardTrialInfo) await refundTrialCredit(standardTrialInfo.userId).catch(() => {});
          else if (standardCreditInfo) await refundCredit(standardCreditInfo.userId).catch(() => {});
        }
        const [raceRecord] = await db.select().from(anchors).where(eq(anchors.hash, canonicalHash)).limit(1);
        if (raceRecord) {

          return res.status(200).json({
            record_id: raceRecord.id,
            canonical_hash: canonicalHash,
            chain_anchor: {
              chain: "solana",
              network: getNetwork(),
              tx_hash: raceRecord.txHash,
              explorer_url: raceRecord.txUrl,
              status: publicRecordStatus(raceRecord),
            },
            record_url: `${baseUrl}/record/${raceRecord.id}`,
            standard_version: "1.0",
            auth_method: authMethod,
            message: "Record already anchored (concurrent request). Returning existing anchor (no charge).",
          });
        }
        throw reserveErr;
      }

      let result: Awaited<ReturnType<typeof recordOnBlockchain>>;
      try {
        result = await recordOnBlockchain(canonicalHash, fileName, authorName);
      } catch (blockchainErr: any) {
        await db.delete(anchors).where(eq(anchors.id, pendingRecord.id)).catch(() => {});
        if (!standardIsAdminExempt && authMethod === "api_key") {
          if (standardTrialInfo) await refundTrialCredit(standardTrialInfo.userId).catch(() => {});
          else if (standardCreditInfo) await refundCredit(standardCreditInfo.userId).catch(() => {});
        }
        return sendError(res, 502, { code: "chain_unavailable", message: "Blockchain write failed. Your credit has been refunded." });
      }

      const blockchainStatus = "pending";

      let savedRecord: (typeof anchors)["$inferSelect"];
      try {
        [savedRecord] = await db.update(anchors)
          .set({
            txHash: result.transactionHash,
            txUrl: result.transactionUrl,
            chainStatus: blockchainStatus,
          })
          .where(eq(anchors.id, pendingRecord.id))
          .returning();
      } catch (dbErr: any) {
        await db.delete(anchors).where(eq(anchors.id, pendingRecord.id)).catch(() => {});
        if (!standardIsAdminExempt && authMethod === "api_key") {
          if (standardTrialInfo) await refundTrialCredit(standardTrialInfo.userId).catch(() => {});
          else if (standardCreditInfo) await refundCredit(standardCreditInfo.userId).catch(() => {});
        }
        return sendError(res, 502, { code: "internal_error", message: "Failed to record in database after blockchain write. Your credit has been refunded." });
      }

      return res.status(201).json({
        record_id: savedRecord.id,
        canonical_hash: canonicalHash,
        chain_anchor: {
          chain: "solana",
          network: getNetwork(),
          tx_hash: result.transactionHash,
          explorer_url: result.transactionUrl,
          status: blockchainStatus,
        },
        record_url: `${baseUrl}/record/${savedRecord.id}`,
        standard_version: "1.0",
        auth_method: authMethod,
      });
    } catch (err: any) {
      logger.error("Standard anchor error", { error: err.message });
      sendError(res, 500, { message: err.message });
    }
  });

  app.get("/v1/spec", publicReadRateLimiter, (_req, res) => {
    res.json({
      name: "Kallido Specification",
      version: "1.0",
      description: "Signed records of agent intent and action on Solana",
      standard: `${CANONICAL_PUBLIC_ORIGIN}/standard`,
      source: "https://github.com/KallidoProof/Kallido/blob/main/SPECIFICATION.md",
      mimeType: "application/vnd.kallido.record+json",
      endpoints: {
        validate: "POST /v1/spec/validate — Free format validation (no auth)",
        anchor: "POST /v1/spec/anchor — Blockchain anchoring (API key or x402)",
        spec: "GET /v1/spec — This specification",
      },
      record_format: {
        required: ["version", "agent_id", "public_key", "instruction_hash", "action_hash", "timestamp", "signature"],
        optional: ["action_type", "post_id", "target_author", "session_id", "chain_anchor", "metadata"],
      },
      signature_scheme: {
        canonical_base: "version|agent_id|instruction_hash|action_hash|timestamp",
        canonical_extended: "version|agent_id|instruction_hash|action_hash|timestamp|action_type|post_id|target_author|session_id|sha256(stable_json(metadata))",
        canonical_rule: "Use the extended canonical when ANY optional accountability field (action_type, post_id, target_author, session_id, metadata) is present, including an empty metadata object; otherwise use the base canonical. Absent optional string fields serialize as empty strings; absent metadata serializes as an empty string; present metadata is hashed using a deterministic JSON form (recursively sorted keys). agent_id and the optional accountability strings must not contain '|' or ASCII control characters so canonical encoding is injective.",
        algorithms: ["Ed25519", "ECDSA (secp256k1)"],
        public_key_format: "ed25519:<32-byte-hex> or ecdsa:<33-or-65-byte-hex>",
        signature_format: "hex:<hex-encoded-signature>",
        verification: "Signatures are cryptographically verified against the canonical string and the supplied public_key before acceptance",
      },
      hash_format: "sha256:<64-hex-chars>",
      track_record: "Eligible public records contribute to the agent’s Track Record.",
    });
  });
}

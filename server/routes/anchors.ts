import { SIGNATURE_RE } from "@shared/chain-format";
import { sendError } from "../http-error";
import { type Express } from "express";
import crypto from "crypto";
import { db, isUniqueViolation } from "../db";
import { logger } from "../logger";
import { anchors, users, apiKeys, agents, sha256HexSchema } from "@shared/schema";
import { eq, desc, sql, and, count, ne } from "drizzle-orm";
import { z } from "zod";
import { isWalletAuthenticated } from "../walletAuth";
import { getAnchorPriceKallido } from "../pricing";
import { getTxExplorerUrl } from "../blockchain";
import { ensureDefaultAgent } from "../agent-identity";
import { lookupRecordFinality } from "../finality";
import { refreshTrackRecordAfterAnchor } from "../trackRecord";
import { isAdminWallet } from "../records/access";

function parseAnchorPayloadMeta(decoded: string): { fileName?: string; authorName?: string } {
  const meta: { fileName?: string; authorName?: string } = {};
  const parts = decoded.split("|");
  for (let i = 1; i < parts.length; i++) {
    if (parts[i].startsWith("name:")) {
      meta.fileName = parts[i].slice("name:".length);
    } else if (parts[i].startsWith("author:")) {
      meta.authorName = parts[i].slice("author:".length);
    }
  }
  return meta;
}

export function registerAnchorsRoutes(app: Express) {
  app.post("/api/anchors", isWalletAuthenticated, async (req: any, res) => {
    try {
      const walletAddress = req.walletAddress;

      const [user] = await db.select().from(users).where(eq(users.walletAddress, walletAddress));
      
      if (!user) {
        return sendError(res, 404, { message: "User not found" });
      }
      const defaultAgent = await ensureDefaultAgent(user.id!);

      const schema = z.object({
        name: z.string().min(1),
        hash: sha256HexSchema,
        fileType: z.string().optional(),
        fileSize: z.number().optional(),
        author: z.string().min(1),
        authorSignature: z.string().optional(),
        paymentTxHash: z.string().regex(SIGNATURE_RE).optional(),
      });

      const data = schema.parse(req.body);

      const [existing] = await db
        .select()
        .from(anchors)
        .where(eq(anchors.hash, data.hash));


      if (existing) {
        return sendError(res, 409, {
          code: "record_exists",
          message: "This file is already recorded.",
          record_id: existing.id,
        });
      }

      const isAdmin = isAdminWallet(walletAddress);
      const paymentTxHash = data.paymentTxHash || null;

      if (data.name.includes("|") || data.author.includes("|")) {
        return sendError(res, 400, { message: "name and author must not contain the | character." });
      }
      const { computeOnchainPayloadBytes, MAX_ONCHAIN_PAYLOAD_BYTES, recordOnBlockchain, isChainConfigured, BlockchainValidationError } = await import("../blockchain");
      if (computeOnchainPayloadBytes(data.hash, data.name, data.author) > MAX_ONCHAIN_PAYLOAD_BYTES) {
        return sendError(res, 400, { message: `name + author exceed ${MAX_ONCHAIN_PAYLOAD_BYTES} bytes of on-chain metadata.` });
      }
      if (process.env.NODE_ENV === "production" && !isChainConfigured()) {
        return sendError(res, 503, { message: "Anchoring is temporarily unavailable. Please try again later." });
      }

      let paidAmount: string | null = null;
      if (!isAdmin) {
        if (!paymentTxHash) {
          return sendError(res, 402, { message: "Payment required: send $KALLIDO to the Kallido treasury and provide paymentTxHash." });
        }
        const [usedPayment] = await db.select({ id: anchors.id }).from(anchors).where(eq(anchors.paymentTxHash, paymentTxHash));
        if (usedPayment) {
          return sendError(res, 409, { message: "This payment has already been used for a record. Each payment anchors one file.", recordId: usedPayment.id });
        }
        const { isKallidoPaymentConfigured, getKallidoTreasury, getKallidoTokenAddress, minAcceptedBaseUnits } = await import("../kallidoPrice");
        if (!isKallidoPaymentConfigured()) {
          return sendError(res, 503, { message: "$KALLIDO payments are not configured yet." });
        }
        let quoted: bigint;
        try {
          quoted = BigInt((await getAnchorPriceKallido()).priceKallido);
        } catch (e) {
          logger.withRequest(req).warn("KALLIDO price unavailable", { error: (e as Error).message });
          return sendError(res, 503, { message: "The $KALLIDO price is temporarily unavailable. Please retry in a few minutes." });
        }
        const { verifyTransactionOnChain } = await import("../verifyTransaction");
        const v = await verifyTransactionOnChain(paymentTxHash, getKallidoTreasury()!, minAcceptedBaseUnits(quoted).toString(), { tokenAddress: getKallidoTokenAddress()! });
        if (v.error === "pending" || v.error === "Transaction not found on blockchain") {
          return sendError(res, 402, { message: "Payment is not yet confirmed on Solana. Please retry in a few seconds.", detail: v.error });
        }
        if (!v.verified) {
          logger.withRequest(req).warn("KALLIDO payment verification failed", { paymentTxHash, error: v.error });
          return sendError(res, 402, { message: "Payment verification failed", detail: v.error });
        }
        if (!v.sender || v.sender !== walletAddress) {
          return sendError(res, 403, { message: "The payment was not sent from your signed-in wallet." });
        }
        paidAmount = v.value ?? null;
      }


      // 1) Reserve the payment + file hash atomically (unique indexes stop double use under concurrency).
      let anchor: typeof anchors.$inferSelect;
      try {
        [anchor] = await db
          .insert(anchors)
          .values({
            userId: user.id!,
            agentId: defaultAgent.id,
            name: data.name,
            hash: data.hash,
            mimeType: data.fileType || "unknown",
            sizeBytes: data.fileSize || 0,
            author: data.author,
            authorSignature: data.authorSignature,
            paymentTxHash,
            chainStatus: "pending",
            isPublic: true,
            authMethod: "web",
            metadata: paidAmount ? { payment: { asset: "KALLIDO", amount_base_units: paidAmount, tx_hash: paymentTxHash } } : null,
          })
          .returning();
      } catch (insertErr: any) {
        logger.withRequest(req).warn("Record insert conflict", { paymentTxHash, fileHash: data.hash, error: insertErr?.message });
        const [duplicate] = await db.select({ id: anchors.id }).from(anchors).where(eq(anchors.hash, data.hash));
        if (duplicate) {
          return sendError(res, 409, { code: "record_exists", record_id: duplicate.id, message: "This file is already recorded." });
        }
        if (isUniqueViolation(insertErr)) {
          return sendError(res, 409, { code: "payment_reused", message: "This payment already funds another record." });
        }
        throw insertErr;
      }

      try {
        const anchored = await recordOnBlockchain(data.hash, data.name, data.author);
        [anchor] = await db
          .update(anchors)
          .set({ txHash: anchored.transactionHash, txUrl: anchored.transactionUrl, chainLatencyMs: anchored.latencyMs ?? null, updatedAt: new Date() })
          .where(eq(anchors.id, anchor.id))
          .returning();
      } catch (anchorErr) {
        await db.delete(anchors).where(eq(anchors.id, anchor.id));
        if (anchorErr instanceof BlockchainValidationError) {
          return sendError(res, anchorErr.code === "hash_anchored" ? 409 : 400, { message: anchorErr.message, code: anchorErr.code });
        }
        logger.withRequest(req).error("Anchoring failed after verified payment", { paymentTxHash, error: (anchorErr as Error).message });
        return sendError(res, 502, { message: "Your payment is verified but anchoring failed. Retry with the same paymentTxHash — it has not been used.", paymentTxHash });
      }

      const recordSheetUrl = `/v1/records/${anchor.id}/sheet.pdf`;
      await db.update(agents).set({ lastSeenAt: new Date() }).where(eq(agents.id, defaultAgent.id));
      if (anchor.chainStatus === "confirmed" && anchor.finalizedAt) {
        try {
          await refreshTrackRecordAfterAnchor(walletAddress, "confirmed");
        } catch (error: any) {
          logger.withRequest(req).error("Confirmed record track record refresh failed", {
            wallet: walletAddress,
            error: error?.message ?? String(error),
          });
        }
      }

      res.status(201).json({
        ...anchor,
        sheetUrl: recordSheetUrl,
      });
    } catch (error) {
      if (error instanceof z.ZodError) {
        return sendError(res, 400, { message: "Invalid request data", errors: error.errors });
      }
      logger.withRequest(req).error("Failed to create record");
      sendError(res, 500, { message: "Failed to create record" });
    }
  });

  app.get("/api/anchors", async (req: any, res) => {
    try {
      let userId: string | null = null;

      const authHeader = req.headers.authorization;
      if (authHeader && authHeader.startsWith("Bearer ")) {
        const rawKey = authHeader.slice(7);
        if (!rawKey.startsWith("kd_")) {
          return sendError(res, 401, { code: "invalid_api_key", message: "API key must start with 'kd_'." });
        }
        const keyHash = crypto.createHash("sha256").update(rawKey).digest("hex");
        const [apiKey] = await db.select().from(apiKeys).where(eq(apiKeys.keyHash, keyHash));
        if (!apiKey || !apiKey.isActive) {
          return sendError(res, 401, { code: "invalid_api_key", message: "Invalid or expired API key" });
        }
        userId = apiKey.userId || null;
      } else {
        const walletAddress = req.session?.walletAddress;
        if (!walletAddress) {
          return sendError(res, 401, {
            code: "authentication_required",
            message: "Provide a wallet session or Bearer API key",
            options: [
              { type: "api_key", header: "Authorization: Bearer kd_xxx" },
              { type: "wallet", description: "Sign in with a Solana wallet (Phantom, Solflare, Backpack)" },
            ],
          });
        }
        const [user] = await db.select().from(users).where(eq(users.walletAddress, walletAddress));
        userId = user?.id || null;
      }

      if (!userId) {
        return sendError(res, 404, { message: "User not found" });
      }

      const userAnchors = await db
        .select()
        .from(anchors)
        .where(eq(anchors.userId, userId))
        .orderBy(desc(anchors.createdAt));

      res.json(userAnchors.map(({ webhookSigningSecret, webhookBaseUrl, ...anchor }) => anchor));
    } catch (error) {
      logger.withRequest(req).error("Failed to fetch records");
      sendError(res, 500, { message: "Failed to fetch records" });
    }
  });

  // Balances the payment form needs before building a transfer.
  app.get("/api/blockchain/account/:address", isWalletAuthenticated, async (req: any, res) => {
    try {
      const { address } = req.params;
      const { isSolanaAddress, getRpc, toAddress } = await import("../solana");
      if (!isSolanaAddress(address)) {
        return sendError(res, 400, { message: "Invalid wallet address (expected a Solana address)" });
      }
      const { getKallidoTokenAddress } = await import("../kallidoPrice");
      const rpc = getRpc();
      const mint = getKallidoTokenAddress();
      const [{ value: lamports }, tokens] = await Promise.all([
        rpc.getBalance(toAddress(address)).send(),
        mint ? rpc.getTokenAccountsByOwner(toAddress(address), { mint }, { encoding: "jsonParsed" }).send() : Promise.resolve(null),
      ]);
      const kallido = (tokens?.value ?? []).reduce((total, account) => {
        const amount = (account.account.data as { parsed?: { info?: { tokenAmount?: { amount?: string } } } }).parsed?.info?.tokenAmount?.amount;
        return total + BigInt(amount ?? "0");
      }, 0n);
      res.json({ address, lamports: lamports.toString(), kallido_base_units: kallido.toString() });
    } catch (error: any) {
      logger.withRequest(req).error("Failed to fetch account info", { error: error.message });
      sendError(res, 500, {
        message: "Failed to fetch account info",
        detail: error.message
      });
    }
  });

  app.post("/api/blockchain/broadcast", isWalletAuthenticated, (_req: any, res) => {
    sendError(res, 410, {
      code: "endpoint_retired",
      message: "Send the $KALLIDO payment from your wallet, then POST /api/anchors with paymentTxHash.",
    });
  });

}

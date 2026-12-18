import { checkoutRecord } from "../commerce-record";
import { registerCommerceSpec } from "./commerce-spec";
import { RequestFailure, sendError, type ErrorDetails } from "../http-error";
import { type Express, type Response } from "express";
import crypto from "crypto";
import { z } from "zod";
import { db, isUniqueViolation } from "../db";
import { logger } from "../logger";
import { refreshTrackRecordAfterAnchor } from "../trackRecord";
import { anchors, commerceCheckouts, creditPurchases, users, acpCheckoutRequestSchema, acpConfirmRequestSchema, type ACPProduct, type ACPCheckoutResponse, type ACPConfirmResponse } from "@shared/schema";
import { eq, sql, and, gt } from "drizzle-orm";
import { publicReadRateLimiter } from "../reliability";
import { getAnchorPriceKallido, getAnchorPriceUsd } from "../pricing";
import { validatedMeta, recordOnBlockchain, getTxExplorerUrl, BlockchainValidationError } from "../blockchain";
import { getChainId, getNetwork, isSolanaAddress } from "../solana";
import { getKallidoTreasury, getKallidoTokenAddress, minAcceptedBaseUnits } from "../kallidoPrice";
import { verifyTransactionOnChain } from "../verifyTransaction";
import { verifyWalletSignature } from "../walletLogin";
import { mayReturnExistingRecord, isAdminWallet, getApiKeyOwnerWallet, validateApiKey } from "./helpers";

const HOUR = 60 * 60_000;
function failure(status: number, code: string, message: string, extra: ErrorDetails = {}) {
  return new RequestFailure(status, { ...extra, code, message });
}

function commerceError(res: Response, error: unknown) {
  if (error instanceof RequestFailure) return sendError(res, error.status, error.details);
  if (error instanceof z.ZodError) return sendError(res, 400, { message: "Invalid checkout data", details: error.issues });
  if (error instanceof BlockchainValidationError && error.code === "hash_anchored")
    return sendError(res, 409, { code: "hash_anchored", message: "This hash is already on chain." });
  if (error instanceof BlockchainValidationError) return sendError(res, 400, { code: error.code, message: error.message });
  if (isUniqueViolation(error)) return sendError(res, 409, { code: "payment_reused", message: "Transfer already used." });
  logger.error("Commerce request failed", { error: String(error) });
  return sendError(res, 500, { message: "Commerce request failed. Retry with the same identifiers." });
}

async function recordConflict(existing: Pick<typeof anchors.$inferSelect, "id" | "isPublic" | "userId">, owner: string) {
  if (await mayReturnExistingRecord(existing, owner)) {
    return failure(409, "record_exists", "This hash already has a record.", { record_id: existing.id });
  }
  return failure(409, "conflict", "Hash unavailable.");
}

function hashTaken() {
  return failure(409, "hash_taken", "Another checkout recorded this hash first. The payment was added to the account as one record credit.",
    { credited_records: 1 });
}

async function verifyPayer({ payer_wallet, payer_wallet_signature: signature, inputs }: z.infer<typeof acpCheckoutRequestSchema>) {
  const wallet = payer_wallet?.trim() ?? "";
  const valid = isSolanaAddress(wallet);
  const message = ["Kallido checkout v1", "product: anchor", "hash: " + inputs.hash,
    "payer: " + (valid ? wallet : "<your_solana_address>")].join("\n");
  const context = { message_to_sign: message, param: "payer_wallet_signature" };
  if (!valid) throw failure(400, "payer_wallet_required", "Provide a Solana payer wallet.", { ...context, param: "payer_wallet" });
  if (!signature) throw failure(400, "signature_required", "Sign the checkout message with the payer wallet.", context);
  if (!/^[1-9A-HJ-NP-Za-km-z]{86,88}$/.test(signature)) throw failure(400, "signature_format_invalid", "Expected a 64-byte ed25519 signature in base58.", context);
  if (!(await verifyWalletSignature(wallet, message, signature))) {
    throw failure(403, "signature_invalid", "Signature does not match the payment wallet.", context);
  }
  return wallet;
}

export function registerAcpRoutes(app: Express) {

  app.get("/v1/commerce/products", publicReadRateLimiter, async (req, res) => {
    const priceUsd = await getAnchorPriceUsd();
    
    const products: ACPProduct[] = [
      {
        id: "anchor",
        name: "Kallido Record",
        description: "Kallido creates cryptographic record of existence and integrity for digital files on Solana. It records a SHA-256 hash with a timestamp, providing immutable evidence at a specific point in time.",
        pricing: {
          type: "fixed",
          amount: priceUsd.toString(),
          currency: "USD",
          note: "Current live price, converted to $KALLIDO at checkout based on the current exchange rate. See /v1/pricing for the quoted USD rate.",
        },
        inputs: {
          hash: "SHA-256 hash of the file (64 character hex string)",
          name: "Original name with extension",
          author: "Optional - Name of the author/submitter",
          metadata: "Optional - Additional JSON metadata (supports model_hash, strategy_hash, version_number and any custom fields). Searchable via GET /v1/records/search",
        },
        outputs: {
          record_id: "Unique record ID",
          sheet_url: "URL to download PDF record sheet",
          record_url: "Public verification page URL",
          tx_hash: "Solana transaction signature",
          explorer_url: "Link to view transaction on explorer",
        },
        checkout_requirements: {
          payer_wallet: "Required (non-admin). The Solana wallet address (base58) that will send the $KALLIDO payment.",
          payer_wallet_signature: "Required (non-admin). ed25519 signature by payer_wallet over the UTF-8 message, base58 encoded (64 bytes).",
          message_format: "Kallido checkout v1\nproduct: anchor\nhash: <hash>\npayer: <payer_wallet>",
          message_format_example: "Kallido checkout v1\nproduct: anchor\nhash: <sha256_hash>\npayer: <base58 address>",
          signing_algorithm: "ed25519 over the UTF-8 message, as returned by a wallet's signMessage (e.g. @solana/kit signBytes, solders Keypair.sign_message).",
        },
      },
    ];

    res.json({ 
      protocol: "Commerce",
      version: "1.0",
      provider: "kallido",
      chain: "Solana",
      products 
    });
  });

  app.post("/v1/commerce/checkout", validateApiKey, async (req, res) => {
    try {
      const data = acpCheckoutRequestSchema.parse(req.body);
      if (data.product_id !== "anchor") throw failure(404, "product_not_found", "Unknown product ID");
      const key = (req as any).apiKey;
      const owner: string = key.userId;
      const wallet = await getApiKeyOwnerWallet(key);
      const exempt = Boolean(wallet && isAdminWallet(wallet));
      const payerWallet = exempt ? null : await verifyPayer(data);
      const result = await db.transaction(async tx => {
        await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('commerce.account'), hashtext(${owner}))`);
        const now = new Date();
        const [open] = await tx.select().from(commerceCheckouts).where(and(
          eq(commerceCheckouts.userId, owner), eq(commerceCheckouts.hash, data.inputs.hash),
          eq(commerceCheckouts.status, "pending"), gt(commerceCheckouts.expiresAt, now),
        ));
        if (open) return { status: 200, response: open.quote };

        validatedMeta(data.inputs.name, data.inputs.author || "AI Agent");
        const [existing] = await tx.select({ id: anchors.id, userId: anchors.userId, isPublic: anchors.isPublic }).from(anchors).where(eq(anchors.hash, data.inputs.hash));
        if (existing) throw await recordConflict(existing, owner);
        const recent = await tx.select({ created: commerceCheckouts.createdAt }).from(commerceCheckouts)
          .where(and(eq(commerceCheckouts.userId, owner), gt(commerceCheckouts.createdAt, new Date(now.getTime() - HOUR))))
          .orderBy(commerceCheckouts.createdAt);
        if (recent.length >= 10) {
          const wait = (recent[0].created!.getTime() + HOUR - now.getTime()) / 1000;
          throw failure(429, "rate_limited", "Ten checkouts per account are available each hour.", { retry_after: Math.ceil(wait) });
        }
        const receiver = getKallidoTreasury();
        const token = getKallidoTokenAddress();
        if (!receiver || !token) throw failure(503, "payment_unconfigured", "Token payments are unavailable.");
        const price = exempt ? null : await getAnchorPriceKallido().catch(() => {
          throw failure(503, "price_unavailable", "A token quote is unavailable.", { retry_after: 60 });
        });
        const id = crypto.randomUUID();
        const expires = new Date(now.getTime() + 20 * 60_000);
        const quote: ACPCheckoutResponse = {
          checkout_id: id, product_id: data.product_id, currency: "USD", amount: (price?.priceUsd ?? 0).toFixed(2),
          status: "ready", expires_at: expires.toISOString(),
          execution: {
            type: "spl_token_transfer", mode: "direct", network: getNetwork(), chain_id: getChainId(),
            token, token_symbol: "KALLIDO", token_decimals: price?.decimals ?? null, payer_wallet: payerWallet,
            pay_to: receiver, amount_base_units: price?.priceKallido ?? "0",
            instructions: "Send the quoted token amount with TransferChecked to the associated token account of pay_to (create it idempotently if missing), then submit checkout_id and the transaction signature as tx_hash to /v1/commerce/confirm.",
          },
        };
        await tx.insert(commerceCheckouts).values({
          id, quote, userId: owner, agentId: (req as any).agentId, hash: data.inputs.hash, name: data.inputs.name,
          author: data.inputs.author || "AI Agent", productId: data.product_id, metadata: data.inputs.metadata,
          buyerType: data.buyer?.type, buyerId: data.buyer?.id, createdAt: now, expiresAt: expires, status: "pending",
          expectedReceiver: receiver, expectedValue: quote.execution.amount_base_units,
        });
        return { status: 201, response: quote };
      });
      return res.status(result.status).json(result.response);
    } catch (error) {
      return commerceError(res, error);
    }
  });

  app.post("/v1/commerce/confirm", validateApiKey, async (req, res) => {
    try {
      const { checkout_id, tx_hash } = acpConfirmRequestSchema.parse(req.body);
      const owner: string = (req as any).apiKey.userId;
      const checkout = await db.transaction(async tx => {
        const [row] = await tx.select().from(commerceCheckouts).where(and(
          eq(commerceCheckouts.id, checkout_id), eq(commerceCheckouts.userId, owner),
        )).for("update");
        if (!row) throw failure(404, "checkout_not_found", "Checkout session not found.");
        if (row.txHash && row.txHash !== tx_hash) throw failure(409, "checkout_conflict", "This checkout is bound to another transfer.");
        if (row.anchorId) return row;
        if (row.status === "credited") throw hashTaken();
        if (row.expiresAt <= new Date()) throw failure(410, "checkout_expired", "The quote has expired.");
        const terms = row.quote.execution;
        if (terms.amount_base_units !== "0") {
          const [used] = await tx.select({ id: anchors.id }).from(anchors).where(eq(anchors.paymentTxHash, tx_hash));
          const [credited] = await tx.select({ id: creditPurchases.id }).from(creditPurchases).where(eq(creditPurchases.txHash, tx_hash));
          if (used || credited) throw failure(409, "payment_reused", "The transfer already paid for a record.");
          const payment = await verifyTransactionOnChain(tx_hash, terms.pay_to!,
            minAcceptedBaseUnits(BigInt(terms.amount_base_units)).toString(), { tokenAddress: terms.token! });
          if (!payment.verified || !payment.timestamp || payment.timestamp + 2 < row.createdAt!.getTime() / 1000 ||
              payment.sender !== terms.payer_wallet) {
            throw failure(402, "payment_unverified", "The transfer does not match this quote.", { retry: true });
          }
        }
        const [record] = await tx.insert(anchors).values(checkoutRecord(row, tx_hash)).onConflictDoNothing().returning();
        if (!record) {
          const [existing] = await tx.select({ id: anchors.id, userId: anchors.userId, isPublic: anchors.isPublic }).from(anchors).where(eq(anchors.hash, row.hash));
          if (!existing) throw failure(409, "payment_reused", "The transfer already paid for a record.");
          if (terms.amount_base_units === "0") throw await recordConflict(existing, owner);
          // Paid, but the hash was recorded first under another checkout: keep the payment as one record credit.
          await tx.insert(creditPurchases).values({ userId: owner, packageId: "commerce-anchor", txHash: tx_hash,
            creditsAdded: 1, priceUsdc: row.quote.amount, network: terms.chain_id });
          await tx.update(users).set({ creditBalance: sql`coalesce(credit_balance, 0) + 1` }).where(eq(users.id, owner));
          await tx.update(commerceCheckouts).set({ txHash: tx_hash, status: "credited", confirmedAt: new Date() })
            .where(eq(commerceCheckouts.id, row.id));
          return null;
        }
        const [bound] = await tx.update(commerceCheckouts).set({ txHash: tx_hash, anchorId: record.id, status: "processing" })
          .where(eq(commerceCheckouts.id, row.id)).returning();
        return bound;
      });
      if (!checkout) throw hashTaken();
      const result = await db.transaction(async tx => {
        const [record] = await tx.select().from(anchors).where(eq(anchors.id, checkout.anchorId!)).for("update");
        if (record.txHash) return { hash: record.txHash, created: false };
        const written = await recordOnBlockchain(record.hash, record.name, record.author || "AI Agent").catch(error => {
          if (error instanceof BlockchainValidationError) throw error;
          throw failure(502, "chain_unavailable", "Retry confirmation with the same transfer.", { retry_after: 10 });
        });
        await tx.update(anchors).set({ txHash: written.transactionHash, txUrl: getTxExplorerUrl(written.transactionHash) })
          .where(eq(anchors.id, record.id));
        await tx.update(commerceCheckouts).set({ status: "confirmed", confirmedAt: new Date() })
          .where(eq(commerceCheckouts.id, checkout.id));
        return { hash: written.transactionHash, created: true };
      });
      if (result.created) {
        const wallet = await getApiKeyOwnerWallet((req as any).apiKey);
        if (wallet) await refreshTrackRecordAfterAnchor(wallet, "confirmed").catch(error =>
          logger.error("Track record refresh failed", { error: String(error) }));
      }
      const recordUrl = "/record/" + checkout.anchorId;
      return res.json({
        checkout_id, tx_hash, status: "confirmed", record_id: checkout.anchorId!,
        sheet_url: "/v1/records/" + checkout.anchorId + "/sheet.pdf", record_url: recordUrl,
        explorer_url: getTxExplorerUrl(result.hash) ?? undefined, message: "Check the record for chain finality.",
      } satisfies ACPConfirmResponse);
    } catch (error) {
      return commerceError(res, error);
    }
  });

  app.get("/v1/commerce/checkout/:checkoutId", validateApiKey, publicReadRateLimiter, async (req, res) => {
    try {
      const { checkoutId } = req.params;

      const [checkout] = await db
        .select()
        .from(commerceCheckouts)
        .where(and(eq(commerceCheckouts.id, checkoutId), eq(commerceCheckouts.userId, (req as any).apiKey.userId)));

      if (!checkout) {
        return sendError(res, 404, {
          code: "checkout_not_found",
          message: "Checkout session not found",
        });
      }

      res.json({
        checkout_id: checkout.id,
        product_id: checkout.productId,
        status: checkout.status,
        hash: checkout.hash,
        name: checkout.name,
        tx_hash: checkout.txHash,
        record_id: checkout.anchorId!,
        expires_at: checkout.expiresAt,
        created_at: checkout.createdAt,
        confirmed_at: checkout.confirmedAt,
      });
    } catch (error) {
      logger.withRequest(req).error("Commerce status check failed");
      sendError(res, 500, {
        code: "status_check_failed",
        message: "Failed to check checkout status",
      });
    }
  });

  registerCommerceSpec(app);
}

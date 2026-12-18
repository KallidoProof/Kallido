import { isSignatureText } from "@shared/chain-format";
import { sendError } from "../http-error";
import { type Express } from "express";
import crypto from "crypto";
import { verifyWalletSignature } from "../walletLogin";
import { getUsdcMint, getX402Network, isSolanaAddress } from "../solana";
import { db, isUniqueViolation } from "../db";
import { logger } from "../logger";
import { apiKeys, creditPurchases, creditPurchaseIntents, users } from "@shared/schema";
import { eq, and, gt, sql } from "drizzle-orm";
import { CREDIT_PACKAGES, getPackage, getEffectivePackages, getEffectivePackage, verifyUsdcPayment } from "../credits";
import { getTotalAnchorCount } from "../pricing";
import { addCredits, getUserCreditBalance } from "./helpers";

export function registerCreditsRoutes(app: Express) {
  app.get("/api/credits/packages", async (_req, res) => {
    const baseUrl = `https://${_req.get("host")}`;
    const totalRecords = await getTotalAnchorCount();
    const effectivePackages = await getEffectivePackages(totalRecords);
    res.json({
      packages: effectivePackages,
      pricing_url: `${baseUrl}/v1/pricing`,
      promo: { active: false },
      payment: {
        network: getX402Network(),
        asset: "USDC",
        mint: getUsdcMint(),
        pay_to: process.env.X402_PAY_TO || "",
        note: "Send USDC on Solana to pay_to, then confirm via POST /api/credits/confirm",
      },
      payment_methods: [
        {
          provider: "stripe",
          label: "Stripe Checkout (cards and locally available methods)",
          checkout_endpoint: `${baseUrl}/api/credits/stripe/checkout`,
          status_endpoint_template: `${baseUrl}/api/credits/stripe/status/{session_id}`,
          note: "Additional hosted checkout option, particularly useful for buyers who do not use crypto.",
        },
        {
          provider: "usdc_solana",
          label: "USDC on Solana",
          purchase_endpoint: `${baseUrl}/api/credits/purchase`,
          confirm_endpoint: `${baseUrl}/api/credits/confirm`,
        },
      ],
      workflow: [
        `1. GET ${baseUrl}/api/credits/packages — pick a package_id`,
        `2. POST ${baseUrl}/api/credits/purchase — get payment requirements`,
        `3. Send USDC on Solana to the pay_to address`,
        `4. POST ${baseUrl}/api/credits/confirm — confirm with tx_hash to credit your account`,
      ],
      stripe_workflow: [
        `1. GET ${baseUrl}/api/credits/packages — pick a package_id`,
        `2. POST ${baseUrl}/api/credits/stripe/checkout — receive checkout_url`,
        "3. Complete payment on Stripe Checkout",
        `4. GET ${baseUrl}/api/credits/stripe/status/{session_id} — wait for status paid`,
      ],
    });
  });

  app.post("/api/credits/purchase", async (req, res) => {
    try {
      const authHeader = req.headers.authorization;
      if (!authHeader?.startsWith("Bearer ")) {
        return sendError(res, 401, { code: "authentication_required", message: "Provide Authorization: Bearer kd_xxx" });
      }
      const rawKey = authHeader.slice(7);
      if (!rawKey.startsWith("kd_")) {
        return sendError(res, 401, { code: "invalid_api_key", message: "API key must start with 'kd_'." });
      }
      const keyHash = crypto.createHash("sha256").update(rawKey).digest("hex");
      const [apiKey] = await db.select().from(apiKeys).where(eq(apiKeys.keyHash, keyHash));
      if (!apiKey?.isActive) {
        return sendError(res, 401, { code: "invalid_api_key", message: "Invalid or expired API key" });
      }
      if (!apiKey.userId) {
        return sendError(res, 400, { code: "account_missing", message: "API key has no associated account" });
      }

      const body = req.body as { package_id?: string; payer_address?: string; signature?: string };
      const totalRecords = await getTotalAnchorCount();
      const pkg = await getEffectivePackage(body?.package_id || "", totalRecords);
      if (!pkg) {
        return sendError(res, 400, {
          code: "package_invalid",
          message: `Unknown package. Available: ${CREDIT_PACKAGES.map((p) => p.id).join(", ")}`,
          packages: await getEffectivePackages(totalRecords),
        });
      }

      const payerAddress = (body?.payer_address || "").trim();
      if (!isSolanaAddress(payerAddress)) {
        return sendError(res, 400, {
          code: "payer_address_required",
          message: "Provide the Solana wallet address (payer_address) that will send the USDC",
        });
      }

      const ownershipMessage = `kallido-credit-purchase:${pkg.id}:${payerAddress}`;
      if (!body?.signature) {
        return sendError(res, 400, {
          code: "signature_required",
          message: `Sign the UTF-8 message "${ownershipMessage}" with the payer_address wallet (ed25519, as signMessage returns it) and send the base58 signature to prove wallet ownership.`,
          message_to_sign: ownershipMessage,
        });
      }
      if (!(await verifyWalletSignature(payerAddress, ownershipMessage, body.signature))) {
        return sendError(res, 403, {
          code: "signature_invalid",
          message: `Signature does not prove ownership of ${payerAddress}. Sign "${ownershipMessage}" with the payer_address wallet and send the base58 signature.`,
        });
      }

      const payTo = process.env.X402_PAY_TO || "";
      if (!payTo) {
        return sendError(res, 503, { code: "payment_not_configured", message: "Credit purchases are not yet enabled" });
      }

      const now = new Date();
      const [existingIntent] = await db
        .select({ id: creditPurchaseIntents.id, userId: creditPurchaseIntents.userId })
        .from(creditPurchaseIntents)
        .where(
          and(
            eq(creditPurchaseIntents.payerAddress, payerAddress),
            gt(creditPurchaseIntents.expiresAt, now),
          )
        );
      if (existingIntent && existingIntent.userId !== apiKey.userId!) {
        return sendError(res, 409, {
          code: "payer_address_in_use",
          message: "An active purchase intent already exists for this payer_address under a different account. Each wallet address can only have one pending intent at a time. Wait for the existing intent to expire (24h) or use a different wallet address.",
        });
      }

      const intentToken = crypto.randomBytes(32).toString("hex");
      const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000);
      await db.insert(creditPurchaseIntents).values({
        userId: apiKey.userId!,
        packageId: pkg.id,
        intentToken,
        payerAddress,
        priceUsdcRaw: pkg.price_usdc_raw,
        expiresAt,
      });

      return res.status(202).json({
        status: "payment_required",
        package: pkg,
        payment: {
          network: getX402Network(),
          asset: "USDC",
          mint: getUsdcMint(),
          pay_to: payTo,
          amount_usdc: pkg.price_usdc,
          amount_raw: pkg.price_usdc_raw,
          decimals: 6,
          pricing_url: `https://${req.get("host")}/v1/pricing`,
          pricing_note: "The requested amount is calculated from the current live record rate, not a fixed published price.",
        },
        intent_token: intentToken,
        next_step: "After sending USDC on Solana from payer_address, call POST /api/credits/confirm with { package_id, tx_hash, intent_token }",
      });
    } catch (err: any) {
      logger.withRequest(req).error("Credits purchase error", { error: err.message });
      return sendError(res, 500, { code: "internal_error" });
    }
  });

  app.post("/api/credits/confirm", async (req, res) => {
    try {
      const authHeader = req.headers.authorization;
      if (!authHeader?.startsWith("Bearer ")) {
        return sendError(res, 401, { code: "authentication_required", message: "Provide Authorization: Bearer kd_xxx" });
      }
      const rawKey = authHeader.slice(7);
      if (!rawKey.startsWith("kd_")) {
        return sendError(res, 401, { code: "invalid_api_key", message: "API key must start with 'kd_'." });
      }
      const keyHash = crypto.createHash("sha256").update(rawKey).digest("hex");
      const [apiKey] = await db.select().from(apiKeys).where(eq(apiKeys.keyHash, keyHash));
      if (!apiKey?.isActive) {
        return sendError(res, 401, { code: "invalid_api_key", message: "Invalid or expired API key" });
      }
      if (!apiKey.userId) {
        return sendError(res, 400, { code: "account_missing", message: "API key has no associated account" });
      }

      const body = req.body as { package_id?: string; tx_hash?: string; intent_token?: string };
      const pkg = await getPackage(body?.package_id || "");
      if (!pkg) {
        return sendError(res, 400, {
          code: "package_invalid",
          message: `Unknown package_id. Available: ${CREDIT_PACKAGES.map((p) => p.id).join(", ")}`,
        });
      }

      const txHash = String(body?.tx_hash ?? "").trim();
      if (!isSignatureText(txHash)) {
        return sendError(res, 400, { code: "tx_hash_invalid", message: "Provide the Solana transaction signature (base58)" });
      }

      const intentToken = (body?.intent_token || "").trim();
      if (!intentToken) {
        return sendError(res, 400, { code: "intent_token_required", message: "Provide the intent_token returned by POST /api/credits/purchase" });
      }

      const now = new Date();
      const [intent] = await db
        .select()
        .from(creditPurchaseIntents)
        .where(
          and(
            eq(creditPurchaseIntents.intentToken, intentToken),
            eq(creditPurchaseIntents.userId, apiKey.userId!),
            eq(creditPurchaseIntents.packageId, pkg.id),
            gt(creditPurchaseIntents.expiresAt, now),
          )
        );
      if (!intent) {
        return sendError(res, 403, {
          code: "intent_token_invalid",
          message: "intent_token is invalid, expired, or does not belong to this account. Call POST /api/credits/purchase first.",
        });
      }

      const [existing] = await db.select().from(creditPurchases).where(eq(creditPurchases.txHash, txHash));
      if (existing) {
        return sendError(res, 409, { code: "payment_reused", message: "This transaction has already been used to credit an account" });
      }

      const payTo = process.env.X402_PAY_TO || "";
      if (!payTo) {
        return sendError(res, 503, { code: "payment_not_configured" });
      }

      const effectivePriceRaw = intent.priceUsdcRaw ?? pkg.price_usdc_raw;
      const effectivePriceUsdc = intent.priceUsdcRaw
        ? (parseInt(intent.priceUsdcRaw, 10) / 1_000_000).toFixed(2)
        : pkg.price_usdc;

      const { valid, error: verifyError, txTimestamp } = await verifyUsdcPayment(txHash, payTo, effectivePriceRaw, intent.payerAddress);
      if (!valid) {
        return sendError(res, 402, {
          code: "payment_unverified",
          message: verifyError || "Could not verify the USDC transfer",
          expected: { pay_to: payTo, amount_usdc: effectivePriceUsdc, asset: "USDC", network: getX402Network() },
        });
      }

      // Fail closed: if the block timestamp is unavailable we cannot verify ordering, so reject.
      if (!txTimestamp) {
        return sendError(res, 402, {
          code: "tx_timestamp_unavailable",
          message: "Transaction block timestamp could not be verified. Cannot confirm payment without record that the transaction postdates this purchase intent.",
        });
      }

      if (intent.createdAt && txTimestamp < intent.createdAt) {
        return sendError(res, 403, {
          code: "tx_predates_intent",
          message: "Transaction occurred before this purchase intent was created. Cannot claim credits for a payment that predates this intent. Call POST /api/credits/purchase first, then send the USDC transfer.",
        });
      }

      let newBalance: number;
      try {
        await db.transaction(async (tx) => {
          await tx.insert(creditPurchases).values({
            userId: apiKey.userId,
            packageId: pkg.id,
            txHash,
            creditsAdded: pkg.records,
            priceUsdc: effectivePriceUsdc,
            network: getX402Network(),
          });
          // Atomically add credits in the same transaction — no partial state possible.
          await tx.update(users)
            .set({ creditBalance: sql`credit_balance + ${pkg.records}` })
            .where(eq(users.id, apiKey.userId!));
          await tx.delete(creditPurchaseIntents)
            .where(eq(creditPurchaseIntents.intentToken, intentToken));
        });
        newBalance = await getUserCreditBalance(apiKey.userId);
      } catch (txErr: any) {
        if (isUniqueViolation(txErr)) {
          return sendError(res, 409, { code: "payment_reused", message: "This transaction has already been used to credit an account" });
        }
        throw txErr;
      }
      logger.withRequest(req).info("Credits added", { userId: apiKey.userId, package: pkg.id, credits: pkg.records, txHash });

      return res.json({
        status: "credited",
        credits_added: pkg.records,
        credit_balance: newBalance,
        package: pkg,
        tx_hash: txHash,
      });
    } catch (err: any) {
      logger.withRequest(req).error("Credits confirm error", { error: err.message });
      return sendError(res, 500, { code: "internal_error" });
    }
  });
}

import { sendError } from "../http-error";
import express, { type Express, type Request } from "express";
import crypto from "crypto";
import { and, eq, sql } from "drizzle-orm";
import type Stripe from "stripe";
import { apiKeys, creditPurchases, stripeCreditCheckouts, users } from "@shared/schema";
import { db } from "../db";
import { CREDIT_PACKAGES, getEffectivePackage } from "../credits";
import { getTotalAnchorCount } from "../pricing";
import { getUncachableStripeClient } from "../stripeClient";
import { getUserCreditBalance } from "./helpers";
import { logger } from "../logger";

async function resolveCheckoutUser(req: Request): Promise<{ id: string; email: string | null } | null> {
  const walletAddress = (req as any).session?.walletAddress as string | undefined;
  if (walletAddress) {
    const [user] = await db.select({ id: users.id, email: users.email })
      .from(users)
      .where(eq(users.walletAddress, walletAddress));
    if (user) return user;
  }

  const authHeader = req.headers.authorization;
  if (!authHeader?.startsWith("Bearer ")) return null;
  const rawKey = authHeader.slice(7);
  if (!rawKey.startsWith("kd_")) return null;
  const keyHash = crypto.createHash("sha256").update(rawKey).digest("hex");
  const [row] = await db.select({ userId: apiKeys.userId, isActive: apiKeys.isActive })
    .from(apiKeys)
    .where(eq(apiKeys.keyHash, keyHash));
  if (!row?.isActive || !row.userId) return null;
  const [user] = await db.select({ id: users.id, email: users.email })
    .from(users)
    .where(eq(users.id, row.userId));
  return user ?? null;
}

async function getPackagePriceId(packageId: string, amountUsdCents: number): Promise<string> {
  const stripe = await getUncachableStripeClient();
  const products = await stripe.products.list({ active: true, limit: 100 });
  const product = products.data.find((item) => item.metadata.kallido_package_id === packageId);
  if (!product) {
    throw new Error(`Stripe product for package ${packageId} is not configured`);
  }
  const prices = await stripe.prices.list({ product: product.id, active: true, currency: "usd", limit: 100 });
  const existing = prices.data.find((price) => price.unit_amount === amountUsdCents && price.type === "one_time");
  if (existing) return existing.id;

  const price = await stripe.prices.create({
    product: product.id,
    unit_amount: amountUsdCents,
    currency: "usd",
    metadata: { kallido_package_id: packageId, pricing_source: "live_record_rate" },
  });
  return price.id;
}

function paymentIntentId(session: Stripe.Checkout.Session): string | null {
  if (!session.payment_intent) return null;
  return typeof session.payment_intent === "string" ? session.payment_intent : session.payment_intent.id;
}

export async function fulfillStripeCheckout(session: Stripe.Checkout.Session): Promise<boolean> {
  if (session.payment_status !== "paid") return false;
  const orderId = session.metadata?.kallido_order_id;
  if (!orderId || session.currency !== "usd" || typeof session.amount_total !== "number") return false;

  let fulfilled = false;
  await db.transaction(async (tx) => {
    // Only the transaction that claims a pending checkout may credit its owner.
    const [order] = await tx.update(stripeCreditCheckouts)
      .set({
        status: "paid",
        stripePaymentIntentId: paymentIntentId(session),
        fulfilledAt: new Date(),
      })
      .where(and(
        eq(stripeCreditCheckouts.id, orderId),
        eq(stripeCreditCheckouts.stripeSessionId, session.id),
        eq(stripeCreditCheckouts.status, "pending"),
        eq(stripeCreditCheckouts.amountUsdCents, session.amount_total!),
        eq(stripeCreditCheckouts.currency, session.currency!),
      ))
      .returning({
        userId: stripeCreditCheckouts.userId,
        packageId: stripeCreditCheckouts.packageId,
        credits: stripeCreditCheckouts.credits,
        amountUsdCents: stripeCreditCheckouts.amountUsdCents,
      });
    if (!order) return;

    await tx.insert(creditPurchases).values({
      userId: order.userId,
      packageId: order.packageId,
      txHash: `stripe:${session.id}`,
      creditsAdded: order.credits,
      priceUsdc: (order.amountUsdCents / 100).toFixed(2),
      network: "stripe",
    });
    await tx.update(users)
      .set({ creditBalance: sql`credit_balance + ${order.credits}` })
      .where(eq(users.id, order.userId));
    fulfilled = true;
  });
  return fulfilled;
}

async function applyStripeEvent(event: Stripe.Event): Promise<void> {
  if (event.type === "checkout.session.completed" || event.type === "checkout.session.async_payment_succeeded") {
    const fulfilled = await fulfillStripeCheckout(event.data.object as Stripe.Checkout.Session);
    logger.info("Stripe checkout webhook processed", {
      component: "stripe",
      eventId: event.id,
      sessionId: (event.data.object as Stripe.Checkout.Session).id,
      fulfilled,
    });
  }
}

export function registerStripeCreditsRoutes(app: Express): void {
  const checkoutPath = "/api/credits/stripe/checkout";
  const statusPath = "/api/credits/stripe/status/{session_id}";

  const sendStripeDiscovery = (req: Request, res: express.Response) => {
    const origin = `${req.protocol}://${req.get("host")}`;
    return res.json({
      status: process.env.STRIPE_SECRET_KEY ? "available" : "disabled",
      provider: "stripe",
      ui_url: `${origin}/billing`,
      packages_url: `${origin}/api/credits/packages`,
      checkout: {
        method: "POST",
        canonical_url: `${origin}${checkoutPath}`,
        compatibility_url: `${origin}/api/checkout`,
        authentication: "Wallet session or Authorization: Bearer kd_xxx",
        body: { package_id: "starter" },
      },
      status_url_template: `${origin}${statusPath}`,
      fulfillment: "A verified Stripe payment notification releases the credits.",
    });
  };

  app.get("/checkout", (_req, res) => res.redirect(308, "/billing"));
  app.get(["/api/billing", "/api/stripe", "/api/checkout", "/api/payments"], sendStripeDiscovery);
  app.get(checkoutPath, (req, res) => {
    res.status(405).set("Allow", "POST");
    return sendError(res, 405, {
      code: "method_not_allowed",
      message: `Use POST ${checkoutPath} to create a checkout session.`,
      discovery_url: `${req.protocol}://${req.get("host")}/api/stripe`,
    });
  });

  app.post("/api/webhooks/stripe", express.raw({ type: "application/json", limit: "256kb" }), async (req, res) => {
    const header = req.headers["stripe-signature"];
    const signature = Array.isArray(header) ? header[0] : header;
    if (!signature) return sendError(res, 400, { code: "signature_missing", message: "Missing Stripe-Signature header" });
    const secret = process.env.STRIPE_WEBHOOK_SECRET;
    if (!secret || !process.env.STRIPE_SECRET_KEY) return sendError(res, 503, { code: "service_unavailable", message: "Card checkout is not configured" });
    let event: Stripe.Event;
    try {
      const stripe = await getUncachableStripeClient();
      event = stripe.webhooks.constructEvent(req.body as Buffer, signature, secret);
    } catch {
      return sendError(res, 400, { code: "signature_invalid", message: "Stripe event signature could not be verified" });
    }
    try {
      await applyStripeEvent(event);
      return res.json({ received: true });
    } catch (error) {
      logger.error("Stripe event fulfillment failed", { eventId: event.id, error: String(error) });
      return sendError(res, 500, { code: "internal_error" });
    }
  });

  app.post([checkoutPath, "/api/checkout"], async (req, res) => {
    const user = await resolveCheckoutUser(req);
    if (!user) return sendError(res, 401, { code: "authentication_required", message: "Use a wallet session or Authorization: Bearer kd_xxx" });

    if (!process.env.STRIPE_SECRET_KEY) return sendError(res, 503, { code: "stripe_checkout_unavailable" });
    const packageId = typeof req.body?.package_id === "string" ? req.body.package_id : "";
    const totalRecords = await getTotalAnchorCount();
    const pkg = await getEffectivePackage(packageId, totalRecords);
    if (!pkg) {
      return sendError(res, 400, {
        code: "package_invalid",
        packages: CREDIT_PACKAGES.map((item) => item.id),
      });
    }
    const amountUsdCents = Math.round(Number(pkg.price_usdc) * 100);
    if (!Number.isSafeInteger(amountUsdCents) || amountUsdCents <= 0) {
      return sendError(res, 503, { code: "live_price_invalid" });
    }

    let orderId: string | null = null;
    try {
      const [order] = await db.insert(stripeCreditCheckouts).values({
        userId: user.id,
        packageId: pkg.id,
        credits: pkg.records,
        amountUsdCents,
      }).returning({ id: stripeCreditCheckouts.id });
      orderId = order.id;

      const stripe = await getUncachableStripeClient();
      const priceId = await getPackagePriceId(pkg.id, amountUsdCents);
      const origin = `${req.protocol}://${req.get("host")}`;
      const session = await stripe.checkout.sessions.create({
        mode: "payment",
        line_items: [{ price: priceId, quantity: 1 }],
        client_reference_id: order.id,
        customer_email: user.email || undefined,
        success_url: `${origin}/credits?stripe=success&session_id={CHECKOUT_SESSION_ID}`,
        cancel_url: `${origin}/credits?stripe=cancelled`,
        metadata: {
          kallido_order_id: order.id,
          kallido_package_id: pkg.id,
          kallido_user_id: user.id,
          kallido_credits: String(pkg.records),
        },
        payment_intent_data: {
          metadata: {
            kallido_order_id: order.id,
            kallido_package_id: pkg.id,
            kallido_user_id: user.id,
          },
        },
        expires_at: Math.floor(Date.now() / 1000) + (31 * 60),
      }, { idempotencyKey: `kallido-credit-checkout-${order.id}` });

      if (!session.url) throw new Error("Stripe did not return a checkout URL");
      await db.update(stripeCreditCheckouts)
        .set({
          stripeSessionId: session.id,
          expiresAt: new Date(session.expires_at * 1000),
        })
        .where(eq(stripeCreditCheckouts.id, order.id));

      return res.status(201).json({
        status: "checkout_created",
        checkout_url: session.url,
        session_id: session.id,
        order_id: order.id,
        package: pkg,
        payment: { provider: "stripe", currency: "usd", amount: (amountUsdCents / 100).toFixed(2) },
        fulfillment: "A verified Stripe payment notification releases the credits.",
      });
    } catch (error) {
      if (orderId) {
        await db.delete(stripeCreditCheckouts).where(and(
          eq(stripeCreditCheckouts.id, orderId),
          eq(stripeCreditCheckouts.status, "pending"),
        )).catch(() => {});
      }
      logger.withRequest(req).error("Stripe checkout creation failed", {
        error: error instanceof Error ? error.message : String(error),
      });
      return sendError(res, 503, { code: "stripe_checkout_unavailable" });
    }
  });

  app.get("/api/credits/stripe/status/:sessionId", async (req, res) => {
    const user = await resolveCheckoutUser(req);
    if (!user) return sendError(res, 401, { code: "authentication_required" });
    const [order] = await db.select({
      status: stripeCreditCheckouts.status,
      packageId: stripeCreditCheckouts.packageId,
      credits: stripeCreditCheckouts.credits,
      fulfilledAt: stripeCreditCheckouts.fulfilledAt,
    }).from(stripeCreditCheckouts).where(and(
      eq(stripeCreditCheckouts.stripeSessionId, req.params.sessionId),
      eq(stripeCreditCheckouts.userId, user.id),
    ));
    if (!order) return sendError(res, 404, { code: "checkout_not_found" });
    return res.json({
      ...order,
      credit_balance: await getUserCreditBalance(user.id),
      message: order.status === "paid"
        ? "Payment confirmed and credits added."
        : "Waiting for Stripe's signed payment confirmation.",
    });
  });
}
import { getUncachableStripeClient } from "./stripeClient";
import { logger } from "./logger";
import { CREDIT_PACKAGES } from "./credits";
import { getAnchorPriceUsd } from "./pricing";

async function ensureStripeCreditCatalog(): Promise<void> {
  const stripe = await getUncachableStripeClient();
  const products = await stripe.products.list({ limit: 100 });
  const unitPriceUsd = await getAnchorPriceUsd();

  for (const pkg of CREDIT_PACKAGES) {
    let product = products.data.find(
      (candidate) => candidate.metadata.kallido_package_id === pkg.id,
    );

    if (!product) {
      product = await stripe.products.create({
        name: pkg.name,
        description: pkg.description,
        active: true,
        metadata: { kallido_package_id: pkg.id },
      });
    } else if (
      product.name !== pkg.name
      || product.description !== pkg.description
      || !product.active
    ) {
      product = await stripe.products.update(product.id, {
        name: pkg.name,
        description: pkg.description,
        active: true,
        metadata: { kallido_package_id: pkg.id },
      });
    }

    const amountUsdCents = Math.round(unitPriceUsd * pkg.records * 100);
    if (!Number.isSafeInteger(amountUsdCents) || amountUsdCents <= 0) {
      throw new Error(`Invalid Stripe catalog price for package ${pkg.id}`);
    }

    const prices = await stripe.prices.list({
      product: product.id,
      active: true,
      currency: "usd",
      limit: 100,
    });
    let price = prices.data.find(
      (candidate) => candidate.type === "one_time"
        && candidate.unit_amount === amountUsdCents,
    );
    if (!price) {
      price = await stripe.prices.create({
        product: product.id,
        unit_amount: amountUsdCents,
        currency: "usd",
        metadata: {
          kallido_package_id: pkg.id,
          pricing_source: "live_record_rate",
        },
      });
    }

    if (
      (typeof product.default_price === "string"
        ? product.default_price
        : product.default_price?.id)
      !== price.id
    ) {
      await stripe.products.update(product.id, { default_price: price.id });
    }
  }

  logger.info("Stripe credit catalog synchronized", {
    component: "stripe",
    packages: CREDIT_PACKAGES.length,
  });
}

export async function initializeStripe(): Promise<void> {
  if (!process.env.STRIPE_SECRET_KEY) {
    logger.info("Card checkout is disabled", { component: "stripe" });
    return;
  }
  await ensureStripeCreditCatalog();
}

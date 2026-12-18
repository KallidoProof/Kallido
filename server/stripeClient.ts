import Stripe from "stripe";

export async function getUncachableStripeClient(): Promise<Stripe> {
  const key = process.env.STRIPE_SECRET_KEY;
  if (!key) throw new Error("Card checkout is disabled");
  return new Stripe(key);
}

import Stripe from "stripe";
import { afterEach, expect, it, vi } from "vitest";
import { account, balance, digest, pool } from "./fixtures";
import { api } from "./app";

afterEach(() => { vi.unstubAllEnvs(); });

it("matches signed paid events to pending orders and fulfills each order once", async () => {
  const owner = await account({ credits: 2 });
  const secret = "whsec_" + digest();
  const token = "sk_test_" + digest();
  vi.stubEnv("STRIPE_WEBHOOK_SECRET", secret);
  vi.stubEnv("STRIPE_SECRET_KEY", token);
  const stripe = new Stripe(token);
  const id = "cs_test_" + digest();
  const { rows } = await pool.query(`INSERT INTO stripe_credit_checkouts
    (user_id, package_id, credits, amount_usd_cents, stripe_session_id)
    VALUES ($1,'starter',100,100,$2) RETURNING id`, [owner.id, id]);
  const checkout = { id, amount_total: 100, payment_status: "paid", currency: "usd",
    payment_intent: "pi_" + digest(), metadata: { kallido_order_id: rows[0].id } };
  function deliver(changes: object, key = secret) {
    const payload = JSON.stringify({ type: "checkout.session.completed", id: "evt_" + id,
      data: { object: { ...checkout, ...changes } } }, null, 2);
    const signature = stripe.webhooks.generateTestHeaderString({ secret: key, payload });
    return api.post("/api/webhooks/stripe").type("json").set("stripe-signature", signature).send(payload);
  }
  await deliver({}, "whsec_other").expect(400);
  for (const patch of [{ metadata: {} }, { payment_status: "unpaid" }, { amount_total: 99 }, { currency: "eur" }]) {
    await deliver(patch).expect(200);
  }
  expect((await balance(owner.id)).credit_balance).toBe(2);
  await Promise.all([deliver({}).expect(200), deliver({}).expect(200)]);
  expect((await balance(owner.id)).credit_balance).toBe(102);
  const purchases = await pool.query("SELECT package_id,network,credits_added,tx_hash FROM credit_purchases WHERE user_id=$1", [owner.id]);
  expect(purchases.rows).toEqual([{ package_id: "starter", network: "stripe", credits_added: 100, tx_hash: "stripe:" + id }]);
});

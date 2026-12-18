import { afterEach, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { checkoutRecord } from "../../server/commerce-record";
import { walletAddress, type Account } from "../support";
import { account, balance, digest, pool, txHash } from "./fixtures";
import { api, broadcast, send } from "./app";

const verify = vi.hoisted(() => vi.fn());
vi.mock("../../server/verifyTransaction", async original => ({
  ...await original<typeof import("../../server/verifyTransaction")>(), verifyTransactionOnChain: verify,
}));
vi.mock("../../server/kallidoPrice", async original => ({
  ...await original<typeof import("../../server/kallidoPrice")>(),
  getKallidoTokenAddress: () => "F1Jn9cew7roSMLKPp2fVbMXXep1hCQmoLuknmTeKpump",
  getKallidoTreasury: () => "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU",
}));
vi.mock("../../server/pricing", async original => ({
  ...await original<typeof import("../../server/pricing")>(),
  getAnchorPriceKallido: async () => ({ decimals: 6, priceKallido: "450000", priceUsd: 0.01 }),
}));

afterEach(() => {
  verify.mockReset();
  vi.unstubAllEnvs();
});

const metadata = { agentId: "untrusted", userId: "untrusted" };
const endpoint = "/v1/commerce/checkout";
async function order(owner: Account, hash = digest(), payer = owner) {
  const inputs = { name: "shipment.pdf", hash, metadata };
  const message = `Kallido checkout v1\nproduct: anchor\nhash: ${hash}\npayer: ${payer.wallet}`;
  const signed = payer.signer.sign(message);
  return send(endpoint, { product_id: "anchor", inputs, payer_wallet: payer.wallet, payer_wallet_signature: signed }, owner.key);
}
function settlement(owner: Account, id: string, payer = owner) {
  verify.mockImplementation(async () => ({
    verified: true, sender: payer.signer.address, timestamp: Math.floor(Date.now() / 1000),
  }));
  return (tx = txHash()) => send("/v1/commerce/confirm", { checkout_id: id, tx_hash: tx }, owner.key);
}

it("returns the exact signing challenge and rejects another wallet's signature", async () => {
  const payer = await account();
  const other = await account();
  const inputs = { name: "proof.csv", hash: digest() };
  const message = ["Kallido checkout v1", "product: anchor", "hash: " + inputs.hash, "payer: " + payer.wallet].join("\n");
  const body = { product_id: "anchor", inputs, payer_wallet: payer.signer.address };
  const challenge = await send(endpoint, body, payer.key).expect(400);
  expect(challenge.body.error).toMatchObject({ code: "signature_required", message_to_sign: message });
  const signature = other.signer.sign(message);
  const denied = await send(endpoint, { ...body, payer_wallet_signature: signature }, payer.key).expect(403);
  expect(denied.body.error.code).toBe("signature_invalid");
});

it("serializes simultaneous quotes and replaces an expired reservation after twenty minutes", async () => {
  const owner = await account();
  const hash = digest();
  const start = Date.now();
  const responses = await Promise.all(Array.from({ length: 5 }, () => order(owner, hash)));
  expect(responses.map(r => r.status).sort()).toEqual([200, 200, 200, 200, 201]);
  const quote = responses[0].body;
  for (const result of responses) expect(result.body).toEqual(quote);
  expect(Date.parse(quote.expires_at) - start).toBeGreaterThanOrEqual(1200000);
  expect(Date.parse(quote.expires_at) - Date.now()).toBeLessThanOrEqual(1200000);
  await pool.query("UPDATE commerce_checkouts SET expires_at=now()-interval '1 minute' WHERE id=$1", [quote.checkout_id]);
  const expired = await settlement(owner, quote.checkout_id)().expect(410);
  expect(expired.body.error.code).toBe("checkout_expired");
  const fresh = await order(owner, hash);
  expect(fresh.status).toBe(201);
  expect(fresh.body.checkout_id).not.toBe(quote.checkout_id);
});

it("limits new quotes per account within a rolling hour even with a shared payer", async () => {
  const owner = await account();
  const payer = await account();
  const requests = await Promise.all(Array.from({ length: 11 }, () => order(owner, digest(), payer)));
  expect(requests.filter(x => x.status === 201)).toHaveLength(10);
  const denied = requests.find(x => x.status === 429)!;
  expect(denied.body.error.code).toBe("rate_limited");
  expect(denied.body.error.retry_after).toBeGreaterThan(3500);
  expect(denied.headers["retry-after"]).toBe(String(denied.body.error.retry_after));
  expect((await order(payer)).status).toBe(201);
  await pool.query("UPDATE commerce_checkouts SET created_at=now()-interval '61 minutes' WHERE user_id=$1", [owner.id]);
  expect((await order(owner)).status).toBe(201);
});

it("checks payer, transfer time and verification before binding ownership and payment", async () => {
  const buyer = await account();
  const payer = await account();
  const agent = randomUUID();
  await pool.query("INSERT INTO agents(id,owner_account_id,name) VALUES ($1,$2,'dispatch')", [agent, buyer.id]);
  await pool.query("UPDATE api_keys SET agent_id=$1 WHERE user_id=$2", [agent, buyer.id]);
  const hash = digest();
  const quote = await order(buyer, hash, payer);
  await pool.query("UPDATE api_keys SET agent_id=NULL WHERE user_id=$1", [buyer.id]);
  const confirm = settlement(buyer, quote.body.checkout_id, payer);
  for (const invalid of [{ verified: false }, { verified: true, sender: buyer.wallet, timestamp: Date.now() / 1000 },
    { verified: true, sender: payer.wallet, timestamp: Date.now() / 1000 - 20 }]) {
    verify.mockResolvedValueOnce(invalid);
    const rejected = await confirm().expect(402);
    expect(rejected.body.error.code).toBe("payment_unverified");
  }
  expect(broadcast).not.toHaveBeenCalled();
  const tx = txHash();
  const replies = await Promise.all([confirm(tx).expect(200), confirm(tx).expect(200)]);
  expect(replies[1].body.record_id).toBe(replies[0].body.record_id);
  expect(broadcast).toHaveBeenCalledTimes(1);
  const row = await pool.query(`SELECT user_id, agent_id, metadata, payment_tx_hash, auth_method, chain_status
    FROM anchors WHERE hash=$1`, [hash]);
  expect(row.rows).toEqual([{ user_id: buyer.id, agent_id: agent, metadata, auth_method: "commerce",
    chain_status: "pending", payment_tx_hash: tx }]);
  const other = await order(buyer);
  const reuse = await settlement(buyer, other.body.checkout_id)(tx).expect(409);
  expect(reuse.body.error.code).toBe("payment_reused");
});

it("preserves a verified payment through a broadcast outage", async () => {
  const owner = await account();
  const quote = await order(owner);
  const confirm = settlement(owner, quote.body.checkout_id);
  const transfer = txHash();
  broadcast.mockRejectedValueOnce(new Error("offline"));
  const stopped = await confirm(transfer).expect(502);
  expect(stopped.body.error.code).toBe("chain_unavailable");
  const row = await pool.query("SELECT payment_tx_hash,tx_hash FROM anchors WHERE user_id=$1", [owner.id]);
  expect(row.rows).toEqual([{ payment_tx_hash: transfer, tx_hash: null }]);
  await confirm().expect(409);
  await confirm(transfer).expect(200);
  expect(verify).toHaveBeenCalledTimes(1);
});

it("keeps reservations independent and credits the second payer exactly once after hash_taken", async () => {
  const first = await account();
  const second = await account({ credits: 3 });
  const hash = digest();
  const [a, b] = await Promise.all([order(first, hash), order(second, hash)]);
  expect([a.status, b.status]).toEqual([201, 201]);
  const id = b.body.checkout_id;
  expect(a.body.checkout_id).not.toBe(id);
  const denied = await settlement(first, id)().expect(404);
  expect(denied.body.error.code).toBe("checkout_not_found");
  await settlement(first, a.body.checkout_id)().expect(200);
  const payment = txHash();
  const pay = settlement(second, id);
  for (const reply of await Promise.all([pay(payment), pay(payment)])) {
    expect(reply.status).toBe(409);
    expect(reply.body.error).toMatchObject({ code: "hash_taken", credited_records: 1 });
  }
  const status = await api.get(endpoint + "/" + id).auth(second.key, { type: "bearer" }).expect(200);
  expect(status.body.status).toBe("credited");
  const alternative = await order(second);
  const reused = await settlement(second, alternative.body.checkout_id)(payment).expect(409);
  expect(reused.body.error.code).toBe("payment_reused");
  expect((await balance(second.id)).credit_balance).toBe(4);
  expect(broadcast).toHaveBeenCalledTimes(1);
});

it("leaves payment and agent unset on an account-only free order", () => {
  const terms = { userId: digest(), agentId: null, hash: digest(), name: "quote.txt", author: "desk",
    quote: { execution: { amount_base_units: "0" } }, metadata };
  expect(checkoutRecord(terms, txHash())).toMatchObject({ userId: terms.userId, paymentTxHash: null, agentId: null });
});

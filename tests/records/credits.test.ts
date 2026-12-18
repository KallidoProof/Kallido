import { afterEach, expect, it, vi } from "vitest";
import { account, balance, digest, pool, txHash } from "./fixtures";
import { walletAddress } from "../support";
import { sql } from "drizzle-orm";
import { db, isUniqueViolation } from "../../server/db";
import { send } from "./app";
import { clearNetwork, network } from "./rpc";

afterEach(clearNetwork);

const treasury = walletAddress();

/** A parsed USDC transfer from `from` to the treasury, as getTransaction(jsonParsed) returns it. */
function usdcTransfer(signature: string, from: string, mint: string, amount: bigint, blockTime: number, paid: boolean) {
  const row = (accountIndex: number, owner: string, value: bigint) =>
    ({ accountIndex, mint, owner, programId: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", uiTokenAmount: { amount: String(value), decimals: 6, uiAmount: null, uiAmountString: "" } });
  const moved = paid ? amount : 0n;
  return {
    slot: 82, blockTime, version: 0,
    meta: { err: null, fee: 5000, preBalances: [1, 1, 1], postBalances: [1, 1, 1],
      preTokenBalances: [row(1, from, 10n ** 9n), row(2, treasury, 0n)],
      postTokenBalances: [row(1, from, 10n ** 9n - moved), row(2, treasury, moved)] },
    transaction: { signatures: [signature], message: { accountKeys: [
      { pubkey: from, signer: true, writable: true, source: "transaction" },
      { pubkey: walletAddress(), signer: false, writable: true, source: "transaction" },
      { pubkey: walletAddress(), signer: false, writable: true, source: "transaction" },
    ], instructions: [] } },
  };
}

async function purchase(initial = 8) {
  const owner = await account({ credits: initial });
  vi.stubEnv("X402_PAY_TO", treasury);
  const payer_address = owner.wallet;
  const package_id = "starter";
  async function begin() {
    const signature = owner.signer.sign("kallido-credit-purchase:starter:" + payer_address);
    const result = await send("/api/credits/purchase", { package_id, payer_address, signature }, owner.key).expect(202);
    return result.body;
  }
  const { intent_token, payment } = await begin();
  const transfer = txHash();
  const chain = { paid: true, timestamp: Math.ceil(Date.now() / 1000) + 60, meet: 0 };
  const waiting: Array<() => void> = [];
  network(async method => {
    if (method === "getTransaction") {
      // Hold the transaction so concurrent confirmations all pass the duplicate pre-check.
      // Identical lookups may share one RPC call, so the hold also ends after a pause.
      if (chain.meet > 1) await new Promise<void>(release => {
        waiting.push(release);
        const open = () => { chain.meet = 0; waiting.splice(0).forEach(done => done()); };
        if (waiting.length >= chain.meet) open(); else setTimeout(open, 400);
      });
      return usdcTransfer(transfer, owner.wallet, payment.mint, BigInt(payment.amount_raw), chain.timestamp, chain.paid);
    }
    if (method === "getSignatureStatuses") return { context: { slot: 90 }, value: [{ slot: 82, confirmations: null, err: null, confirmationStatus: "finalized" }] };
  });
  // The quote was issued before the RPC stub switched clusters: keep its USDC mint.
  vi.stubEnv("USDC_MINT", payment.mint);
  const confirm = (tx_hash = transfer, token = intent_token) =>
    send("/api/credits/confirm", { package_id, tx_hash, intent_token: token }, owner.key);
  async function state() {
    const query = await pool.query(`SELECT
      (SELECT count(*)::int FROM credit_purchases WHERE user_id=$1) purchases,
      (SELECT count(*)::int FROM credit_purchase_intents WHERE user_id=$1) intents`, [owner.id]);
    return { ...query.rows[0], balance: (await balance(owner.id)).credit_balance };
  }
  return { begin, confirm, state, chain, transfer, owner };
}

it("retains the purchase intent through input, ownership, receipt and timing failures", async () => {
  const { state, chain, confirm, transfer } = await purchase();
  const invalid = await confirm("22").expect(400);
  expect(invalid.body.error.code).toBe("tx_hash_invalid");
  const unknown = await confirm(transfer, digest()).expect(403);
  expect(unknown.body.error.code).toBe("intent_token_invalid");
  chain.paid = false;
  const unpaid = await confirm().expect(402);
  expect(unpaid.body.error.code).toBe("payment_unverified");
  chain.paid = true;
  chain.timestamp -= 600;
  const early = await confirm().expect(403);
  expect(early.body.error.code).toBe("tx_predates_intent");
  expect(await state()).toEqual({ balance: 8, intents: 1, purchases: 0 });
  chain.timestamp += 600;
  const paid = await confirm(transfer).expect(200);
  expect(paid.body).toMatchObject({ status: "credited", tx_hash: transfer, credit_balance: 108, credits_added: 100 });
  expect(await state()).toEqual({ balance: 108, intents: 0, purchases: 1 });
});

it("credits one transfer once across concurrent requests", async () => {
  const { begin, transfer, state, confirm, chain } = await purchase();
  const extra = await begin();
  chain.meet = 2;
  const replies = await Promise.all([confirm(), confirm(transfer, extra.intent_token)]);
  expect(replies.map(r => r.status).sort()).toEqual([200, 409]);
  expect(replies.find(r => r.status === 409)!.body.error.code).toBe("payment_reused");
  expect(await state()).toEqual({ purchases: 1, intents: 1, balance: 108 });
  const retry = await begin();
  const duplicate = await confirm(transfer, retry.intent_token).expect(409);
  expect(duplicate.body.error).toMatchObject({ code: "payment_reused", message: expect.stringMatching(/\S/) });
  expect(duplicate.body).not.toHaveProperty("credits_added");
  expect(await state()).toEqual({ purchases: 1, intents: 2, balance: 108 });
});

it("rolls back the purchase when adding credits would overflow the balance", async () => {
  const ceiling = 2147483647;
  const { confirm, state, owner } = await purchase(ceiling);
  const log = vi.spyOn(process.stderr, "write");
  try {
    const failure = await confirm().expect(500);
    expect(failure.body.error.code).toBe("internal_error");
    for (const field of ["credit_balance", "credits_added"]) expect(failure.body).not.toHaveProperty(field);
    expect(log.mock.calls.some(([line]) => String(line).includes("Credits confirm error"))).toBe(true);
  } finally { log.mockRestore(); }
  expect(await state()).toEqual({ intents: 1, balance: ceiling, purchases: 0 });
  await pool.query("UPDATE users SET credit_balance=0 WHERE id=$1", [owner.id]);
  await confirm().expect(200);
  expect(await state()).toEqual({ intents: 0, balance: 100, purchases: 1 });
});

it("recognises unique violations wrapped by the query builder", async () => {
  const table = "dup_" + digest().slice(0, 10);
  await pool.query(`CREATE TABLE ${table} (k text PRIMARY KEY)`);
  try {
    const error = await db.execute(sql.raw(`INSERT INTO ${table} VALUES ('a'), ('a')`)).catch(e => e);
    expect(isUniqueViolation(error)).toBe(true);
    expect(isUniqueViolation(await db.execute(sql.raw(`SELECT 1/0`)).catch(e => e))).toBe(false);
    expect(isUniqueViolation({ code: "23505" })).toBe(true);
    expect(isUniqueViolation(undefined)).toBe(false);
  } finally {
    await pool.query(`DROP TABLE ${table}`);
  }
});

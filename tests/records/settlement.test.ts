import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { verifyX402PaymentRaw } from "../../server/x402";
import { account, digest, pool, sample, seed } from "./fixtures";
import { broadcast, send } from "./app";
import { walletAddress } from "../support";

const gateway = vi.hoisted(() => ({ verify: vi.fn(), settle: vi.fn(), init: vi.fn() }));
vi.mock("@x402/express", () => ({
  x402ResourceServer: class {
    register(network: string) {
      gateway.init(network);
      return this;
    }
    registerExtension() {}
    verify = gateway.verify;
    settle = gateway.settle;
  },
}));

const header = Buffer.from(JSON.stringify({ payload: { receipt: digest() } })).toString("base64");
const hashes: string[] = [];
const system = "system_acp_agent";
let exists: boolean;
beforeAll(async () => {
  exists = Boolean((await pool.query("SELECT id FROM users WHERE wallet_address=$1", [system])).rowCount);
});
beforeEach(() => {
  vi.stubEnv("X402_PAY_TO", walletAddress());
  vi.stubEnv("X402_NETWORK", "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp");
  gateway.init.mockClear();
  gateway.verify.mockReset().mockResolvedValue({ isValid: true });
  gateway.settle.mockReset().mockResolvedValue({ success: true });
});
afterEach(() => { vi.unstubAllEnvs(); });
afterAll(async () => {
  await pool.query("DELETE FROM anchors WHERE hash=ANY($1) AND auth_method='x402'", [hashes]);
  if (!exists) await pool.query(`DELETE FROM users WHERE wallet_address=$1
    AND NOT EXISTS (SELECT 1 FROM anchors WHERE user_id=users.id)`, [system]);
});

const immediate = () => verifyX402PaymentRaw(header, "billing.example.test", "investigate");
function pay(data = sample()) {
  hashes.push(data.hash);
  return send("/v1/records", data).set("X-PAYMENT", header);
}

it("reuses the facilitator only while recipient, chain and endpoint stay unchanged", async () => {
  for (const [i, [key, value]] of [
    ["X402_PAY_TO", walletAddress()], ["X402_PAY_TO", walletAddress()], ["X402_NETWORK", "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1"],
    ["X402_FACILITATOR_URL", "https://settle.example.test"],
  ].entries()) {
    vi.stubEnv(key, value);
    await expect(immediate()).resolves.toEqual({ valid: true });
    await immediate();
    expect(gateway.init).toHaveBeenCalledTimes(i + 1);
  }
});

it("distinguishes rejection, verification outage and settlement outage for an immediate payment", async () => {
  gateway.verify.mockResolvedValueOnce({ isValid: false }).mockRejectedValueOnce(new Error("unreachable"));
  expect(await immediate()).toMatchObject({ valid: false, error: expect.stringMatching(/\S/) });
  expect(await immediate()).toEqual({ valid: false, error: "Payment verification error: unreachable" });
  expect(gateway.settle).not.toHaveBeenCalled();
  gateway.settle.mockRejectedValueOnce(new Error("refused"));
  expect(await immediate()).toEqual({ valid: false, error: "Payment settlement failed: refused" });
});

it("settles only after the new transaction is persisted", async () => {
  const input = sample();
  let recorded: unknown;
  gateway.settle.mockImplementationOnce(async () => {
    const rows = await pool.query("SELECT tx_hash FROM anchors WHERE hash=$1", [input.hash]);
    recorded = rows.rows[0]?.tx_hash;
    return { success: true };
  });
  const reply = await pay(input).expect(201);
  expect(reply.body.existing).toBe(false);
  expect(recorded).toMatch(/^[1-9A-HJ-NP-Za-km-z]{86,88}$/);
  expect(recorded).toBe(reply.body.chain.tx);
  expect(gateway.settle).toHaveBeenCalledTimes(1);
});

it("skips settlement for an outage, a private conflict and a public existing record", async () => {
  broadcast.mockRejectedValueOnce(new Error("timeout"));
  await pay().expect(502);
  for (const visible of [false, true]) {
    const owner = await account({ publicProfile: visible });
    const row = await seed(owner.id);
    const response = await pay({ hash: row.hash, name: row.name }).expect(visible ? 200 : 409);
    if (visible) expect(response.body).toMatchObject({ existing: true, record_id: row.id });
    else expect(response.body.error.code).toBe("conflict");
  }
  expect(gateway.verify).toHaveBeenCalledTimes(3);
  expect(gateway.settle).not.toHaveBeenCalled();
});

it("reports payment_failed after a successful write if settlement fails", async () => {
  gateway.settle.mockRejectedValueOnce(new Error("bank offline"));
  const result = await pay().expect(402);
  expect(result.body.error).toMatchObject({ code: "payment_failed", message: expect.stringContaining("bank offline") });
  expect(broadcast).toHaveBeenCalledTimes(1);
  expect(gateway.settle).toHaveBeenCalledTimes(1);
});

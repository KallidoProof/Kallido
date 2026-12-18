import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { db } from "../../server/db";
import { call, walletAddress } from "../support";
import { account, digest, label, pool, sample, source } from "./fixtures";
import { broadcast, send, tool } from "./app";

vi.mock("../../server/blockchain", async original => ({
  ...await original<typeof import("../../server/blockchain")>(), isChainConfigured: () => true,
}));

const live = process.env.X402_PAY_TO;
const recipient = walletAddress();
const root = "/v1/records";
const batch = root + "/batch";
const audit = () => ({ agent_id: "router", session_id: randomUUID(), inputs_hash: digest(), action_type: "api_call",
  action_description: "Fetch departures", decision: "approved", risk_level: "low", timestamp: new Date().toISOString() });
const trace = () => ({ wallet: recipient, record_id: randomUUID() });
function args(name: string) {
  switch (name) {
    case "review_session": return audit();
    case "anchor_forecast": return { ...sample(), threshold_stage: "initial", confidence: 0.6, decision_id: randomUUID() };
    case "anchor_intent": return { intent: label(), decision: "delay", context: "rain" };
    case "trace_record": return trace();
    default: return sample();
  }
}
const tools = ["anchor_hash", "anchor_forecast", "anchor_intent", "review_session", "trace_record"];

beforeEach(() => {
  vi.stubEnv("X402_PAY_TO", recipient);
  vi.stubEnv("X402_NETWORK", "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp");
});
afterEach(() => { vi.unstubAllEnvs(); });

function challenge(body: object, path: string, payTo = recipient) {
  expect(body).toMatchObject({
    x402Version: 1, description: expect.stringMatching(/\S/), resource: expect.stringMatching(new RegExp(path + "$")),
    accepts: [expect.objectContaining({ scheme: "exact", network: expect.stringMatching(/^solana:[1-9A-HJ-NP-Za-km-z]+$/), price: "$0.01", payTo })],
  });
}
function discovery(body: object) {
  expect(body).toMatchObject({ free_trial: { register: expect.stringContaining("/v1/agents"), free_records: 10 } });
}
function prepaid(body: object) {
  expect(body).toMatchObject({ prepaid_credits: { endpoint: expect.stringContaining("/api/credits/purchase"),
    packs: expect.objectContaining({ "100_records": expect.any(String) }) } });
}

it.each([root, batch])("offers an anonymous payer the correct resource for %s", async path => {
  const body = path === batch ? { files: [sample()] } : sample();
  const result = await send(path, body).expect(402);
  challenge(result.body, path);
  discovery(result.body);
  if (live) {
    const running = await call(path + "?utm_source=" + source, { body });
    expect(running.status).toBe(402);
    challenge(running.body, path, live);
  }
});

it.each([true, false])("explains insufficient funds across REST routes for trial=%s", async trial => {
  const { key } = await account(trial ? { trial: { quota: 10, used: 10 } } : {});
  const record = { version: "1.0", agent_id: label(), public_key: "ed25519:" + digest(), instruction_hash: "sha256:" + digest(),
    action_hash: "sha256:" + digest(), timestamp: new Date().toISOString(), signature: "hex:" + digest() + digest() };
  for (const [path, data] of [[root, sample()], [batch, { files: [sample()] }], [root + "/audit", audit()],
    ["/v1/spec/anchor", { record }]] as const) {
    const { body } = await send(path, data, key).expect(402);
    const code = trial ? "trial_exhausted" : path === root ? "balance_too_low" : "payment_required";
    const native = path === root || (path === batch && !trial);
    if (native) {
      challenge(body, path);
      discovery(body);
      expect(body.error).toBe(code);
    } else {
      expect(body.error.code).toBe(code);
      expect(body.error.x402.doc).toContain("/llms.txt");
      prepaid(body.error);
      if (trial) expect(body.error.trial.remaining).toBe(0);
    }
    expect((native ? body : body.error).message).toContain("/llms.txt");
    if (!trial) expect(body).not.toHaveProperty("trial");
  }
  expect(broadcast).not.toHaveBeenCalled();
});

it("quotes only the missing batch allowance and distinguishes trial from prepaid", async () => {
  for (const trial of [true, false]) {
    const user = await account(trial ? { trial: { quota: 10, used: 9 } } : { credits: 1 });
    const { body } = await send(batch, { files: [sample(), sample()] }, user.key).expect(402);
    challenge(body, batch);
    if (trial) expect(body).toMatchObject({ error: "insufficient_trial_quota", trial: { remaining: 1, requested: 2 } });
    else {
      expect(body).toMatchObject({ error: "balance_too_low", credits: { balance: 1, requested: 2 } });
      expect(body).not.toHaveProperty("trial");
    }
  }
});

it.each(tools)("preserves payment options in serialized %s errors", async name => {
  for (const trial of [false, true]) {
    const owner = await account(trial ? { trial: { quota: 10, used: 10 } } : {});
    const input = args(name);
    const result = await tool(name, input, owner.key, true);
    expect(result.error).toBe(trial ? "trial_exhausted" : "payment_required");
    expect(result.message).toContain("/llms.txt");
    challenge(result, root);
    discovery(result);
    prepaid(result);
    if ("wallet" in input) expect(result.trace_url).toContain("/trace/" + input.wallet + "/" + input.record_id);
  }
});

// Hold the last debit uncommitted until the second request reaches its conditional update.
async function compete<T>(trial: boolean, start: (key: string) => Promise<T>) {
  const owner = await account(trial ? { trial: { quota: 10, used: 9 } } : { credits: 1 });
  await pool.query("INSERT INTO agents(id,owner_account_id,name) VALUES ($1,$1,'route')", [owner.id]);
  let pending!: Promise<T>;
  await db.transaction(async connection => {
    const debit = trial ? sql`trial_used=10` : sql`credit_balance=0`;
    const locked = await connection.execute(sql`UPDATE users SET ${debit} WHERE id=${owner.id} RETURNING pg_backend_pid() AS pid`);
    pending = start(owner.key);
    void pending.catch(() => {});
    await vi.waitFor(async () => {
      const locks = await pool.query("SELECT pid FROM pg_stat_activity WHERE $1::int=ANY(pg_blocking_pids(pid))", [locked.rows[0].pid]);
      expect(locks.rows.length).toBeGreaterThan(0);
    }, { timeout: 5000, interval: 25 });
  }).catch(async error => {
    await pending?.catch(() => {});
    throw error;
  });
  return pending;
}

it.each([root, batch, root + "/audit"])("returns a native challenge when another request takes the last unit on %s", async path => {
  for (const trial of [false, true]) {
    const data = path === root ? sample() : path === batch ? { files: [sample()] } : audit();
    const res = await compete(trial, async key => await send(path, data, key));
    expect(res.status).toBe(402);
    expect(res.body.error).toBe(trial ? "trial_exhausted" : "balance_too_low");
    challenge(res.body, path === batch ? path : root);
    discovery(res.body);
    if (trial) expect(res.body.trial.remaining).toBe(0);
  }
});

it.each(tools)("returns a recoverable %s error when another debit wins", async name => {
  const input = args(name);
  for (const trial of [true, false]) {
    const result = await compete(trial, key => tool(name, input, key, true));
    expect(result).toMatchObject({ error: trial ? "trial_exhausted" : "balance_too_low", message: expect.stringMatching(/\S/) });
    challenge(result, root);
    prepaid(result);
    if ("wallet" in input) expect(result.trace_url).toContain(input.wallet + "/" + input.record_id);
  }
  expect(broadcast).not.toHaveBeenCalled();
});

it("routes anonymous trace payments to MCP and explains sign-in when disabled", async () => {
  const input = trace();
  const paid = await tool("trace_record", input, undefined, true);
  expect(paid.error).toBe("payment_required");
  expect(paid.trace_url).toContain(input.wallet + "/" + input.record_id);
  challenge(paid.payment_requirements, "/mcp");
  vi.stubEnv("X402_PAY_TO", undefined);
  const disabled = await tool("trace_record", input, undefined, true);
  expect(disabled.error).toBe("authentication_required");
  expect(disabled.trace_url).toContain(input.wallet + "/" + input.record_id);
  expect(disabled.message).toMatch(/start_trial|API key/i);
});

it("suggests a unique MCP name and enforces the registration limit", async () => {
  const name = label();
  await account({ name });
  const register = () => tool("start_trial", { agent_name: name }, undefined, true);
  for (let i = 0; i < 10; i++) {
    const result = await register();
    expect(result.error).toBe("agent_name_taken");
    expect(result.message).toContain(name);
    expect(result.message).toContain(result.next_action.arguments.agent_name);
  }
  expect(await register()).toMatchObject({ error: "rate_limited", message: expect.stringContaining("10") });
});

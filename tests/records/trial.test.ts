import { randomUUID } from "node:crypto";
import { expect, it, vi } from "vitest";
import { call, signIn } from "../support";
import { account, balance, pool, registration, sample, seed, source } from "./fixtures";
import { broadcast, send, tool } from "./app";

const quota = { limit: 10, used: 0, left: 10 };
async function signup(channel: string) {
  const name = registration();
  const rest = channel === "REST";
  const signup = rest ? await call("/v1/agents?utm_source=" + source, { body: name }) : null;
  if (signup) expect(signup.status).toBe(201);
  const data = signup ? signup.body : await tool("start_trial", name);
  expect(data.agent_id).toEqual(expect.any(String));
  expect(data.api_key).toMatch(/^kd_[a-f0-9]{48}$/);
  expect(data.trial).toEqual(quota);
  expect(data[rest ? "credential_handling" : "credential_context"]).toMatchObject({
    usable_until: "revoked", disclosure: "one_time",
  });
  const key: string = data.api_key;
  const action = rest ? { method: "POST", path: "/v1/records" } : { tool: "anchor_hash" };
  expect(data.next_action).toMatchObject({ ...action, authorization: "Bearer " + key });
  for (const omitted of ["first_record", "first_record_skipped", "onboarding_record"]) expect(data).not.toHaveProperty(omitted);
  if (rest) {
    const sdk = data.quick_start.sdk.npm;
    expect(sdk.status).toBe("not yet published");
    expect(sdk).not.toHaveProperty("install");
    for (const part of ['from "kallido"', key, "client.anchor(hash,", "record.chain.explorer_url"]) {
      expect(sdk.usage).toContain(part);
    }
  } else {
    expect(data.success).toBe(true);
    const guide = data.quick_start;
    expect(guide.rest_example).toContain(key);
    expect(guide.rest_example).toContain("/v1/records");
    expect(guide.rest_example).toMatch(/"hash":\s*"[0-9a-f]{64}"/);
    expect(guide.mcp_anchor).toContain("anchor_hash");
    expect(guide.batch).toContain("/v1/records/batch");
  }
  expect((await pool.query("SELECT id FROM anchors WHERE user_id=$1", [data.agent_id])).rows).toEqual([]);
  const me = await call("/v1/agents/me", { key });
  expect(me.status).toBe(200);
  expect(me.body.credits.trial).toEqual(quota);
  expect(JSON.stringify(me.body)).not.toContain(key);
  return { key, id: data.agent_id as string };
}

it("allows ten explicit records and retains the last unit after a failed broadcast", async () => {
  const { id, key } = await signup("REST");
  await send("/v1/records/batch", { files: Array.from({ length: 9 }, sample) }, key).expect(201);
  const input = sample();
  const write = () => send("/v1/records", input, key);
  broadcast.mockRejectedValueOnce(new Error("offline"));
  await write().expect(502);
  expect((await balance(id)).trial_used).toBe(9);
  const last = await write().expect(201);
  expect(last.body.trial).toEqual({ left: 0, limit: 10, used: 10 });
  const denied = await send("/v1/records", sample(), key).expect(402);
  expect(denied.body.error.code ?? denied.body.error).toBe("trial_exhausted");
  expect((await balance(id)).trial_used).toBe(10);
  expect((await pool.query("SELECT id FROM anchors WHERE user_id=$1", [id])).rowCount).toBe(10);
});

it("refunds a prepaid unit and clears the reservation so the same hash can succeed", async () => {
  const owner = await account({ credits: 1 });
  const data = sample();
  broadcast.mockRejectedValueOnce(new Error("no reply"));
  const failure = await send("/v1/records", data, owner.key).expect(502);
  expect(failure.body.error.code).toBe("chain_unavailable");
  expect((await balance(owner.id)).credit_balance).toBe(1);
  expect((await pool.query("SELECT id FROM anchors WHERE hash=$1", [data.hash])).rowCount).toBe(0);
  await send("/v1/records", data, owner.key).expect(201);
  expect((await balance(owner.id)).credit_balance).toBe(0);
});

it("counts each verified record once across REST and MCP and never echoes the key", async () => {
  const { key, id } = await signup("MCP");
  async function check(record_id: string, status: string) {
    const rest = await call("/v1/records/" + record_id);
    expect(rest.status).toBe(200);
    for (const body of [rest.body, await tool("check_record", { record_id })]) {
      expect(body.status).toBe(status);
      expect(JSON.stringify(body)).not.toContain(key);
    }
  }
  const ids: string[] = [];
  for (const via of ["REST", "MCP"]) {
    const input = sample();
    const row = via === "MCP" ? await tool("anchor_hash", input, key)
      : (await send("/v1/records", input, key).expect(201)).body;
    expect(row.chain.tx).toMatch(/^[1-9A-HJ-NP-Za-km-z]{86,88}$/);
    expect(row.status).toBe("pending");
    await check(row.record_id, "pending");
    await pool.query("UPDATE anchors SET finalized_at=now(),chain_status='confirmed' WHERE id=$1", [row.record_id]);
    await check(row.record_id, "final");
    ids.push(row.record_id);
  }
  await Promise.all(ids.flatMap(record => [check(record, "final"), check(record, "final")]));
  await vi.waitFor(async () => {
    const { rows } = await pool.query(`SELECT event_type FROM conversion_events
      WHERE dedup_key=ANY($1) ORDER BY event_type`, [ids.map(value => "record-verification:" + value)]);
    expect(rows.map(r => r.event_type)).toEqual(["external_agent_second_record_verified", "first_record_verified"]);
  }, { timeout: 3000 });
  const me = await call("/v1/agents/me", { key });
  expect(me.body.credits.trial).toEqual({ limit: 10, used: 2, left: 8 });
  expect(JSON.stringify(me.body)).not.toContain(key);
  for (const state of ["pending", "failed", "confirmed"]) {
    const row = await seed(id, { state, tx: state === "confirmed" ? randomUUID() : null });
    await check(row.id, state === "failed" ? "failed" : "pending");
  }
});

it("keeps simultaneous registrations and their writes with the right owner", async () => {
  const owners = await Promise.all([signup("REST"), signup("REST")]);
  await Promise.all(owners.map(async owner => {
    const input = sample();
    await send("/v1/records", input, owner.key).expect(201);
    const stored = await pool.query("SELECT user_id FROM anchors WHERE hash=$1", [input.hash]);
    expect(stored.rows).toEqual([{ user_id: owner.id }]);
  }));
});

it("transfers the trial identity, key and record to a signed-in wallet", async () => {
  const owner = await account();
  const trial = await signup("REST");
  const input = sample();
  await send("/v1/records", input, trial.key).expect(201);
  const cookie = await signIn(owner);
  try {
    const claim = await call("/v1/trial/claim", { cookie, body: { trial_api_key: trial.key } });
    expect(claim.status).toBe(200);
    expect(claim.body).toMatchObject({ success: true, wallet: owner.wallet, transferred: { records: 1, api_keys: 1 } });
    const moved = await pool.query(`SELECT a.user_id FROM anchors a JOIN api_keys k
      ON k.agent_id=a.agent_id AND k.user_id=a.user_id WHERE a.hash=$1`, [input.hash]);
    expect(moved.rows).toEqual([{ user_id: owner.id }]);
  } finally {
    await call("/api/auth/logout", { cookie, method: "POST" });
  }
});

it.each(["anchor_hash", "anchor_forecast"])("keeps %s pending regardless of other final records", async name => {
  for (const hasHistory of [true, false]) {
    const user = await account({ trial: { quota: 10 }, publicProfile: true });
    if (hasHistory) await seed(user.id);
    const options = name === "anchor_hash" ? {} : { confidence: 0.79, decision_id: randomUUID(), threshold_stage: "final" };
    const result = await tool(name, { ...sample(), ...options }, user.key);
    expect(result.status).toBe("pending");
    expect(result.record_url).toBe("https://kallido.xyz/record/" + result.record_id);
    for (const field of ["milestone", "first_record", "trust_profile", "isError"]) expect(result).not.toHaveProperty(field);
    const saved = await pool.query("SELECT chain_status,finality_evidence,finalized_at FROM anchors WHERE id=$1", [result.record_id]);
    expect(saved.rows).toEqual([{ chain_status: "pending", finalized_at: null, finality_evidence: null }]);
  }
});

import { createHash, randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { buildAlignmentAnchor } from "../../server/alignment-anchor";
import { pool } from "../../server/db";
import { call, digest, walletAddress } from "../support";
import { ago, intent, person, prepare, record } from "./fixtures";

prepare();
const link = (intent_record_id: string, outcome_record_id: string, key?: string) =>
  call("/v1/alignment/link", { key, body: { intent_record_id, outcome_record_id } });

it("binds a canonical intent to the account even with an explicit actor", async () => {
  const members = [await person(), await person()];
  const hashes = new Set<string>();
  for (const owner of members) {
    const input = { ownerIdent: owner.wallet, intent: "reserve seats", decision: "two", context: "train" };
    const plan = buildAlignmentAnchor({ ...input, actor: "desk" });
    const data = JSON.stringify({ actor: "desk", context: "train", decision: "two", intent: "reserve seats",
      owner: owner.wallet, role: "intent", type: "alignment_check" });
    expect(plan.payloadJson).toBe(data);
    expect(plan.anchor).toBe(createHash("sha256").update(data).digest("hex"));
    const implicit = buildAlignmentAnchor(input);
    expect(implicit.effectiveWho).toBe(owner.wallet);
    expect(implicit).toEqual(buildAlignmentAnchor({ ...input, actor: owner.wallet }));
    hashes.add(implicit.anchor);
    hashes.add(plan.anchor);
    const start = await intent(owner, ago(12), { hash: plan.anchor });
    const end = await record(owner, { metadata: { intent_record_id: start.id } });
    expect(await link(start.id, end.id, members.find(item => item !== owner)!.key)).toMatchObject({
      status: 404, body: { error: { code: "intent_record_not_found" } },
    });
    const first = await link(start.id, end.id, owner.key);
    expect(first).toMatchObject({ status: 200, body: { linked: true, success: true, alignment_score: 1,
      alignment_score_percent: 100, score_breakdown: { linked: true, action_within_1h: true,
        action_references_intent: true, action_confirmed_on_chain: true, execution_preceded_intent: false } } });
    expect(await link(start.id, end.id, owner.key)).toMatchObject({ status: 200, body: {
      already_linked: true, alignment_id: first.body.alignment_id, alignment_check: first.body.alignment_check,
    } });
  }
  expect(hashes.size).toBe(4);
});

it("requires authorization, distinct UUIDs and an intent record", async () => {
  const owner = await person();
  const plain = await record(owner);
  expect((await link(plain.id, randomUUID())).status).toBe(401);
  for (const value of ["bad", plain.id]) {
    expect(await link(value, plain.id, owner.key)).toMatchObject({ status: 400, body: { error: { code: "invalid_request" } } });
  }
  expect(await link(plain.id, (await record(owner)).id, owner.key)).toMatchObject({
    status: 400, body: { error: { code: "not_an_alignment_anchor" } },
  });
});

it.each([true, false])("stores one winner with the original timestamp when lazy creation is %s", async lazy => {
  const owner = await person();
  const start = await intent(owner, ago(85), { lazy });
  const ends = [await record(owner), await record(owner)];
  const replies = await Promise.all(ends.map(end => link(start.id, end.id, owner.key)));
  expect(replies.map(r => r.status).sort()).toEqual([200,409]);
  const index = replies.findIndex(r => r.status === 200);
  const winner = ends[index].id;
  const error = replies[1 - index].body.error;
  expect(error).toMatchObject({ code: "already_linked", message: expect.stringContaining(winner) });
  if (error.alignment_check) expect(error.alignment_check).toMatchObject({ linked_record_id: winner, intent_record_id: start.id });
  const saved = await pool.query("SELECT linked_anchor_id,created_at FROM alignment_checks WHERE anchor_id=$1", [start.id]);
  expect(saved.rows).toEqual([{ linked_anchor_id: winner, created_at: start.at }]);
  expect((await link(start.id, winner, owner.key)).body.already_linked).toBe(true);
});

it("orders history and excludes open and inverted pairs from timely completions", async () => {
  const user = await person();
  const now = Date.now();
  const at = (min: number) => new Date(now - 60000 * min);
  const path = (wallet: string) => "/v1/agents/" + wallet + "/alignment";
  for (const wallet of [(await person({ publicProfile: false })).wallet, walletAddress()])
    expect((await call(path(wallet))).status).toBe(404);
  const read = (suffix = "") => call(path(user.wallet) + "?_asOf=" + at(0).toISOString() + suffix);
  const pending = await intent(user, at(2));
  const stale = await intent(user, at(60));
  for (const [age, delay] of [[75, 60], [90, -1]]) {
    const start = await intent(user, at(age));
    const end = await record(user, { at: at(age - delay) });
    expect((await link(start.id, end.id, user.key)).status).toBe(200);
  }
  const { body } = await read();
  expect(body).toMatchObject({ wallet_address: user.wallet, total: 4, limit: 50, offset: 0,
    aggregate: { total_anchors: 4, linked_count: 2, linked_within_1h: 1, pending_count: 1,
      mismatch_count: 1, alignment_rate: 33, avg_alignment_score: 60 },
    checks: [
      { status: "pending", intent_hash: pending.hash, alignment_score: null, linked_anchor_id: null, linked_within_1h: null },
      { status: "mismatch", intent_record_id: stale.id, created_at: stale.at.toISOString(), alignment_score: null,
        linked_anchor_id: null, linked_within_1h: null },
      { status: "linked", linked_within_1h: true, alignment_score: 80 },
      { status: "linked", linked_within_1h: false, alignment_score: 40 },
    ] });
  for (const check of body.checks) {
    expect(check.id).toBeTruthy();
    expect(check.intent_record_id).toBeTruthy();
    expect(check.intent_hash).toMatch(/^[a-f0-9]{64}$/);
    if (check.status === "linked") expect(check.linked_anchor_id).toBeTruthy();
    expect(new Date(check.created_at).toISOString()).toBe(check.created_at);
  }
  for (let offset = 0; offset < 4; offset++)
    expect((await read("&limit=1&offset=" + offset)).body).toMatchObject({ limit: 1, total: 4, checks: [body.checks[offset]] });
  expect((await read("&offset=10000&limit=101")).body).toMatchObject({ limit: 100, total: 4, checks: [] });
  for (const query of ["&limit=0", "&offset=10001"]) expect((await read(query)).status).toBe(400);
  const earlier = await call(path(user.wallet) + "?_asOf=" + new Date(now - 1000).toISOString());
  expect(earlier.body.aggregate).toMatchObject({ pending_count: 2, mismatch_count: 0, alignment_rate: 50 });
});

it("requires a fresh intent belonging to the caller before delegation", async () => {
  const owner = await person();
  const fresh = await intent(owner, ago(6));
  const stale = await intent(owner, ago(110));
  async function check(args: Record<string, unknown>, key?: string, failure = false) {
    const reply = await call("/mcp", { key, headers: { Accept: "application/json, text/event-stream" },
      body: { jsonrpc: "2.0", id: 8, method: "tools/call", params: { name: "require_intent", arguments: args } } });
    expect(reply.status).toBe(200);
    expect(Boolean(reply.body.result.isError)).toBe(failure);
    return JSON.parse(reply.body.result.content[0].text);
  }
  const token = { intent_hash: fresh.hash };
  expect(await check(token, undefined, true)).toMatchObject({ error: "authentication_required" });
  expect(await check({}, owner.key, true)).toMatchObject({ error: "invalid_request" });
  const valid = await check(token, owner.key);
  expect(valid).toMatchObject({ permitted: true, intent_record_id: fresh.id });
  expect(Date.parse(valid.expires_at)).toBeGreaterThan(Date.now());
  const next = { tool: "anchor_intent" };
  for (const result of [await check(token, (await person()).key), await check({ intent_hash: digest() }, owner.key)])
    expect(result).toMatchObject({ permitted: false, code: "intent_missing", next });
  expect(await check({ intent_hash: stale.hash }, owner.key)).toMatchObject({
    permitted: false, code: "intent_stale", intent_record_id: stale.id, next, stale_since: expect.any(String),
  });
  expect(await check({ intent_hash: stale.hash, max_age_minutes: 150 }, owner.key))
    .toMatchObject({ permitted: true, intent_record_id: stale.id });
});

import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { pool } from "../../server/db";
import { call, resetRateLimits, type Account } from "../support";
import { person, prepare, privateReply, record } from "./fixtures";

prepare("eligible_records", "pub_csv", "outcome_submit");
const path = (id: string) => "/v1/calibration/" + id;
const forecast = (owner: Account, visible = true) => record(owner, { visible, metadata: { confidence_level: 0.7328 } });
const headers = { "x-test-force-rate-limit": "1" };

it("refreshes both profile URLs after each outcome and keeps other profiles cached", async () => {
  const agent = await person();
  const other = await person();
  const pending = async (id: string) => (await call(path(id))).body.pending_outcome_count;
  await forecast(other);
  expect(await pending(other.id)).toBe(1);
  await forecast(other);
  const items = await Promise.all([forecast(agent), forecast(agent), forecast(agent)]);
  const hidden = await forecast(agent, false);
  expect(await pending(agent.id)).toBe(3);
  expect(await pending(agent.wallet)).toBe(3);
  const eligible = await call(path(agent.wallet) + "/eligible", { key: agent.key });
  expect(eligible.body.records).toContainEqual(expect.objectContaining({ id: hidden.id }));
  for (const [index, item] of items.entries()) {
    const body = { record_id: item.id, outcome_score: 0.9104, visibility: index === 2 ? "private" : "public" };
    const send = () => call("/v1/outcomes", { key: agent.key, body });
    expect(await send()).toMatchObject({ status: 201, body: { ...body, anchored_confidence: 0.7328,
      confidence_gap: -0.1776, bias_hint: "underconfident" } });
    if (!index) expect(await send()).toMatchObject({ status: 409, body: { error: { code: "outcome_already_submitted" } } });
    for (const id of [agent.id, agent.wallet]) expect(await pending(id)).toBe(2 - index);
  }
  expect(await pending(other.id)).toBe(1);
  const profile = await call(path(agent.id));
  expect(profile.body).toMatchObject({ outcome_count: 2, calibration: { mean_gap: -0.1776, variance: 0 } });
  expect(JSON.stringify(profile.body)).not.toContain(items[2].id);
  const csv = path(agent.id) + "/export.csv";
  const guest = await call(csv);
  privateReply(guest, 401);
  expect(guest.body.error.code).toBe("authentication_required");
  const download = await call<string>(csv, { key: agent.key });
  privateReply(download, 200);
  expect(download.body.trim().split("\n")).toHaveLength(4);
  for (const { id } of items) expect(download.body).toContain(id + ",0.7328,0.9104,-0.1776");
});

it("prevents caching empty exports and lookup errors including invalid cursors", async () => {
  const visible = await person();
  const hidden = await person({ publicProfile: false });
  for (const suffix of ["", "/export.csv"]) {
    const empty = await call(path(visible.id) + suffix);
    privateReply(empty, 200);
    if (suffix) expect(empty.body.trim()).toBe("submitted_at,record_id,anchored_confidence,outcome_score,confidence_gap");
    for (const id of [hidden.wallet, randomUUID()]) {
      const missing = await call(path(id) + suffix);
      privateReply(missing, 404);
      expect(missing.body.error.code).toBe("agent_not_found");
    }
  }
  const invalid = await call(path(visible.wallet) + "?before=tomorrow");
  privateReply(invalid, 400);
  expect(invalid.body.error.code).toBe("cursor_invalid");
});

it.each([
  ["csv", "owner", 30, 200], ["csv", "guest", 5, 200], ["eligible", "owner", 30, 200],
  ["eligible", "guest", 10, 401], ["eligible", "other", 10, 401], ["eligible", "wallet", 10, 401],
  ["profile", "guest", 20, 200],
] as const)("limits %s for %s at %i while refunding owner IP checks", async (resource, mode, budget, allowed) => {
  const agent = await person();
  const key = mode === "owner" ? agent.key : mode === "guest" ? undefined : (await person()).key;
  const suffix = { csv: "/export.csv", eligible: "/eligible", profile: "" }[resource];
  const url = path(mode === "wallet" ? agent.wallet : agent.id) + suffix;
  const request = () => call(url, { key, headers });
  // Repeat only if the fixed Postgres minute changes during the burst.
  for (let attempt = 0; attempt < 2; attempt++) {
    await resetRateLimits(resource === "csv" ? "pub_csv" : "eligible_records");
    const start = Math.floor(Date.now() / 60000);
    for (let i = 0; i < budget; i++) {
      const reply = await request();
      expect(reply.status).toBe(allowed);
      if (resource === "csv") {
        expect(reply.headers.get("content-type")).toContain("text/csv");
        if (key) expect(reply.headers.get("x-ratelimit-limit")).toBe("30");
      }
    }
    const blocked = await request();
    if (resource !== "profile" && !attempt && start !== Math.floor(Date.now() / 60000)) continue;
    expect(blocked).toMatchObject({ status: 429, body: { error: { code: "rate_limited" } } });
    if (resource !== "eligible") privateReply(blocked, 429);
    if (resource === "csv" && key) expect(Number(blocked.headers.get("retry-after"))).toBeGreaterThan(0);
    return;
  }
});

it("resumes a stored submission budget and counts even the rejected attempt", async () => {
  const user = await person();
  const key = (await pool.query<{ id: string }>("SELECT id FROM api_keys WHERE user_id=$1", [user.id])).rows[0].id;
  const send = async () => call("/v1/outcomes", { key: user.key, headers,
    body: { record_id: (await forecast(user)).id, outcome_score: 0.3 } });
  for (let pass = 0; pass < 2; pass++) {
    const start = Math.floor(Date.now() / 300000) * 300000;
    const bucket = "outcome_submit:" + key + ":" + start;
    await pool.query(`INSERT INTO rate_limit_counters(bucket,count,reset_at) VALUES ($1,9,$2)
      ON CONFLICT(bucket) DO UPDATE SET count=9`, [bucket, new Date(start + 300000)]);
    const [last, excess] = [await send(), await send()];
    if (!pass && Date.now() >= start + 300000) continue;
    expect(last).toMatchObject({ status: 201, body: { bias_hint: "overconfident", confidence_gap: 0.4328 } });
    expect(excess.status).toBe(429);
    expect((await pool.query("SELECT count FROM rate_limit_counters WHERE bucket=$1", [bucket])).rows).toEqual([{ count: 11 }]);
    return;
  }
});

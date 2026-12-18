import { expect, it } from "vitest";
import { computeTrackRecord } from "../../server/trackRecord";
import { call } from "../support";
import { account, digest, pool, sample, seed } from "./fixtures";
import { send } from "./app";

it("offers only unresolved forecasts under the exact confidence key to their owner", async () => {
  const { id, key } = await account({ credits: 2 });
  const url = "/v1/calibration/" + id + "/eligible";
  const file = { ...sample(), metadata: { confidence_level: 0.65 } };
  const batch = await send("/v1/records/batch", { files: [file] }, key).expect(201);
  const added = batch.body.results[0];
  expect(added).toMatchObject({ hash: file.hash, existing: false, status: "pending" });
  const saved = await pool.query("SELECT metadata,metadata->>'confidence_level' AS value FROM anchors WHERE hash=$1", [file.hash]);
  expect(saved.rows).toEqual([{ metadata: file.metadata, value: "0.65" }]);
  const earlier = await seed(id, { time: new Date(Date.now() - 60000), metadata: { confidence_level: 0.35 } });
  await seed(id);
  await seed(id, { metadata: { confidence: 0.6 } });
  expect((await call(url)).status).toBe(401);
  async function eligible() {
    const reply = await call<{ records: { id: string; created_at: string }[] }>(url, { key });
    expect(reply.status).toBe(200);
    return reply.body.records;
  }
  const both = await eligible();
  expect(both).toMatchObject([{ id: added.record_id, name: file.name, confidence_level: 0.65 },
    { id: earlier.id, name: file.name, confidence_level: 0.35 }]);
  for (const item of both) expect(new Date(item.created_at).toISOString()).toBe(item.created_at);
  expect(both[0].created_at).not.toBe(both[1].created_at);
  await pool.query(`INSERT INTO agent_outcomes (anchor_id,user_id,anchored_confidence,outcome_score,confidence_gap,visibility)
    VALUES ($1,$2,0.65,0.6,0.05,'public')`, [added.record_id, id]);
  expect(await eligible()).toEqual([both[1]]);
});

it("validates pagination before looking up a private profile", async () => {
  const { wallet } = await account();
  const url = "/v1/agents/" + wallet + "/timeline";
  for (const limit of ["0", "-2", "none", "2.5"]) {
    const reply = await call(url + "?limit=" + limit);
    expect(reply.status).toBe(400);
    expect(reply.body.error).toMatchObject({ code: "invalid_request", message: expect.stringMatching(/positive integer/i) });
  }
  const bad = await call(url + "?offset=10001");
  expect(bad.status).toBe(400);
  expect(bad.body.error.message).toMatch(/offset must be <= 10000/);
  for (const suffix of ["", "?limit=1", "?offset=10000"]) expect((await call(url + suffix)).status).toBe(404);
});

it("pages newest first and reports the full count even for an empty page", async () => {
  const user = await account({ publicProfile: true });
  const records = await Promise.all([1, 2, 3].map(n => seed(user.id, { time: new Date(Date.now() - n * 10000) })));
  for (const [limit, offset] of [[50, 0], [1, 0], [2, 0], [1, 1], [1, 100]]) {
    const suffix = limit === 50 ? "" : "?limit=" + limit + "&offset=" + offset;
    const { body, status } = await call("/v1/agents/" + user.wallet + "/timeline" + suffix);
    expect(status).toBe(200);
    expect(body).toMatchObject({ walletAddress: user.wallet, total: 3, limit, offset,
      events: records.slice(offset, offset + limit).map(({ id }) => ({ id })) });
  }
});

it("pairs matching actions chronologically and leaves an anonymous trace read-only", async () => {
  const { id, wallet } = await account({ publicProfile: true });
  const trace = async (target: string) => {
    const reply = await call("/v1/agents/" + wallet + "/trace?record_id=" + target);
    expect(reply.status).toBe(200);
    expect(reply.headers.get("content-type")).toContain("application/json");
    expect(reply.body).toMatchObject({ contested_record_id: target, agent: { wallet } });
    return reply.body;
  };
  const solitary = await seed(id, { state: "pending", tx: null, metadata: { action_type: "content_generation" } });
  const single = await trace(solitary.id);
  expect(single.timeline).toMatchObject([{ role: "contested", record_id: solitary.id, name: solitary.name }]);
  expect(single.verification).toMatchObject({ intent_preceded_execution: null, intent_anchored: false, outcome_anchored: false });
  const metadata = { post_id: digest(), target_author: "scheduler" };
  const step = (action_type: string, time: Date) => seed(id, { time, tx: null,
    metadata: { ...metadata, action_type, record_timestamp: time.toISOString() } });
  const intent = await step("comment_reasoning", new Date(Date.now() - 9000));
  const outcome = await step("comment", new Date());
  const report = await trace(intent.id);
  expect(report.timeline).toMatchObject([
    { record_id: intent.id, role: "intent", action_type: "comment_reasoning", metadata },
    { record_id: outcome.id, role: "outcome", action_type: "comment", metadata },
  ]);
  expect(Date.parse(report.timeline[0].anchored_at)).toBeLessThan(Date.parse(report.timeline[1].anchored_at));
  expect(report.verification).toMatchObject({ intent_preceded_execution: true, intent_anchored: true, outcome_anchored: true });
  expect(report.verdict.checks_passed).toBeGreaterThanOrEqual(3);
  expect(report.verdict.detail).not.toContain("execution preceded intent");
  expect((await pool.query("SELECT id FROM agent_incidents WHERE wallet_address=$1", [wallet])).rowCount).toBe(0);
});

it("deducts a minor penalty only after confirmation and ignores rejected reports", async () => {
  const { id, wallet } = await account({ publicProfile: true });
  await seed(id);
  const baseline = (await computeTrackRecord(id)).score;
  expect(baseline).toBeGreaterThan(0);
  const incident = (status: string) => pool.query(`INSERT INTO agent_incidents(wallet_address,type,status,reason)
    VALUES ($1,'minor',$2,'schedule variance')`, [wallet, status]);
  try {
    await incident("proposed");
    expect(await computeTrackRecord(id)).toMatchObject({ score: baseline, incidents: { proposed: 1, minor: 0 } });
    await pool.query("UPDATE agent_incidents SET status='confirmed',confirmed_at=now() WHERE wallet_address=$1", [wallet]);
    const confirmed = await computeTrackRecord(id);
    expect(confirmed).toMatchObject({ score: Math.max(0, baseline - 6), penalties: { incidents_minor: -6 },
      incidents: { proposed: 0, minor: 1 } });
    await incident("rejected");
    expect(await computeTrackRecord(id)).toMatchObject({ score: confirmed.score, incidents: { minor: 1 } });
  } finally {
    await pool.query("DELETE FROM agent_incidents WHERE wallet_address=$1", [wallet]);
  }
});

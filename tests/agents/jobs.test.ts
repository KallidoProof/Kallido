import "./isolated";
import express from "express";
import supertest from "supertest";
import { beforeAll, expect, it, vi } from "vitest";
import { pool } from "../../server/db";
import { purgeExpiredConversionEvents } from "../../server/maintenance";
import { registerRoutes } from "../../server/routes";
import { runAlignmentMismatchScan } from "../../server/alignment-mismatch";
import { computeTrackRecord } from "../../server/trackRecord";
import { ago, intent, person, record, tag } from "./fixtures";

const app = express();
beforeAll(async () => {
  app.use(express.json());
  await registerRoutes(app);
});

it("flags stale intents once, exempts trial callers and confirms only a repeat incident", async () => {
  const user = await person();
  const other = await person();
  const trial = await person({ trial: { quota: 10 } });
  await pool.query("UPDATE users SET wallet_address=$1 WHERE id=$2", ["trial_" + tag(), trial.id]);
  const first = await intent(user, ago(600));
  await intent(trial, ago(400));
  expect(await runAlignmentMismatchScan()).toEqual({ flagged: 2, incidents: 1 });
  const repeat = await intent(user, ago(200));
  const once = await intent(other, ago(210));
  expect(await runAlignmentMismatchScan()).toEqual({ flagged: 2, incidents: 2 });
  await pool.query("UPDATE alignment_checks SET mismatch_at=NULL WHERE anchor_id=$1", [repeat.id]);
  expect(await runAlignmentMismatchScan()).toEqual({ flagged: 1, incidents: 0 });
  expect(await runAlignmentMismatchScan()).toEqual({ flagged: 0, incidents: 0 });
  const observed = await pool.query("SELECT anchor_id,status,auto_confirmed FROM agent_incidents");
  expect(observed.rows).toHaveLength(3);
  for (const anchor_id of [first.id, once.id]) expect(observed.rows).toContainEqual({ anchor_id, status: "proposed", auto_confirmed: false });
  expect(observed.rows).toContainEqual({ anchor_id: repeat.id, status: "confirmed", auto_confirmed: true });
  expect((await computeTrackRecord(user.id)).penalties.incidents_minor).toBe(-6);
  expect((await computeTrackRecord(other.id)).penalties.incidents_minor).toBe(0);
});

it.each(["insert", "update", "missing", "conflict"])("returns a safe error after an alignment %s failure", async failure => {
  const user = await person();
  const start = await intent(user, ago(9), { lazy: failure !== "update" });
  const end = await record(user);
  const operation = failure === "update" ? "UPDATE" : "INSERT";
  const statement = failure === "missing" ? "RETURN NULL;" : failure === "conflict"
    ? "RAISE unique_violation;"
    : "RAISE EXCEPTION 'injected database error' USING ERRCODE='08006';";
  await pool.query(`CREATE OR REPLACE FUNCTION reject_link() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN ${statement} END; $$`);
  await pool.query(`CREATE TRIGGER reject_write BEFORE ${operation} ON alignment_checks FOR EACH ROW EXECUTE FUNCTION reject_link()`);
  const output = vi.spyOn(process.stderr, "write");
  try {
    const reply = await supertest(app).post("/v1/alignment/link").set("Authorization", "Bearer " + user.key)
      .send({ intent_record_id: start.id, outcome_record_id: end.id }).expect(500);
    const messages = output.mock.calls.map(([line]) => String(line)).join("");
    if (failure === "insert") {
      expect(messages).toContain(start.id);
      expect(messages).toContain("08006");
    }
    if (failure === "insert" || failure === "update") {
      expect(messages).toContain("alignment/link");
      expect(reply.body.error.message).toMatch(/link alignment records/);
    } else {
      expect(messages).not.toContain("alignment/link");
    }
    expect(reply.body.error.code).toBe("internal_error");
    expect(reply.text).not.toContain("injected database error");
    if (failure === "missing" || failure === "conflict") expect(reply.body.error.message).toMatch(/create alignment check/);
    const saved = await pool.query("SELECT linked_anchor_id FROM alignment_checks WHERE anchor_id=$1", [start.id]);
    expect(saved.rows).toEqual(failure === "update" ? [{ linked_anchor_id: null }] : []);
  } finally {
    output.mockRestore();
    await pool.query("DROP TRIGGER reject_write ON alignment_checks");
  }
});

it("claims both verification milestones once across concurrent reads and event retention", async () => {
  const agent = await person();
  const ids = [(await record(agent, { at: ago(12) })).id, (await record(agent)).id];
  const read = (id: string) => supertest(app).get("/v1/records/" + id).expect(200);
  const claims = () => pool.query("SELECT record_id FROM conversion_event_dedup_keys");
  const events = () => pool.query("SELECT event_type FROM conversion_events ORDER BY event_type");
  await Promise.all(ids.flatMap(id => [read(id), read(id), read(id)]));
  await expect.poll(async () => (await events()).rows).toEqual([
    { event_type: "external_agent_second_record_verified" }, { event_type: "first_record_verified" },
  ]);
  expect((await claims()).rowCount).toBe(2);
  const { rows } = await pool.query(`SELECT k.record_id,e.event_type FROM conversion_event_dedup_keys k
    JOIN conversion_events e USING (dedup_key) ORDER BY e.event_type DESC`);
  expect(rows).toEqual([{ record_id: ids[0], event_type: "first_record_verified" },
    { record_id: ids[1], event_type: "external_agent_second_record_verified" }]);
  await pool.query("UPDATE conversion_events SET created_at=now()-interval '95 days'");
  expect(await purgeExpiredConversionEvents()).toBe(2);
  await Promise.all(ids.map(read));
  expect((await claims()).rows.map(row => row.record_id).sort()).toEqual(ids.sort());
  expect((await events()).rows).toEqual([]);
});

it.each([true, false])("reports the concurrent winner after a guarded update loses, identical outcome %s", async same => {
  const agent = await person();
  const start = await intent(agent, ago(11));
  const result = await record(agent);
  const winner = same ? result.id : (await record(agent)).id;
  await pool.query(`CREATE OR REPLACE FUNCTION choose_winner() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF pg_trigger_depth() > 1 THEN RETURN NEW; END IF;
      UPDATE alignment_checks SET linked_anchor_id=TG_ARGV[0], alignment_score=80 WHERE id=NEW.id;
      RETURN NULL;
    END; $$`);
  expect(winner).toMatch(/^[a-f0-9-]+$/);
  await pool.query(`CREATE TRIGGER race BEFORE UPDATE ON alignment_checks FOR EACH ROW EXECUTE FUNCTION choose_winner('${winner}')`);
  try {
    const reply = await supertest(app).post("/v1/alignment/link").set("Authorization", "Bearer " + agent.key)
      .send({ intent_record_id: start.id, outcome_record_id: result.id }).expect(same ? 200 : 409);
    if (same) expect(reply.body).toMatchObject({ success: true, already_linked: true });
    else expect(reply.body.error).toMatchObject({ code: "already_linked", message: expect.stringContaining(winner) });
    expect((reply.body.error ?? reply.body).alignment_check).toMatchObject({
      intent_record_id: start.id, linked_record_id: winner, alignment_score: 80,
    });
  } finally {
    await pool.query("DROP TRIGGER race ON alignment_checks");
  }
});

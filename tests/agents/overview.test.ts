import { expect, it } from "vitest";
import { pool } from "../../server/db";
import { fleetHealth } from "../../server/routes/fleet-overview";
import { defaultAgentName } from "../../server/agent-identity";
import { call } from "../support";
import { ago, person, prepare, privateReply, record, session, tag } from "./fixtures";

prepare();

it("prioritizes failures, then stalled work or missing activity, including the 24-hour boundary", () => {
  const edge = ago(1440);
  const now = edge.getTime() + 86400000;
  expect(fleetHealth(null, 2, 1, now)).toEqual({ health: "red", reasons: ["failed_record_within_24h"] });
  expect(fleetHealth(null, 0, 1, now)).toEqual({ health: "orange", reasons: ["no_last_seen_at", "pending_record_over_15m"] });
  expect(fleetHealth(new Date(+edge - 1), 0, 0, now).health).toBe("orange");
  expect(fleetHealth(edge, 0, 0, now)).toEqual({ health: "green", reasons: [] });
  expect(fleetHealth(edge, 0, 1, now).health).toBe("orange");
  expect(["  Echo ", " ", null].map(agentName => defaultAgentName({ agentName, companyName: agentName ? " Lake " : null })))
    .toEqual(["Echo", "Lake", "Default agent"]);
});

it("enforces account ownership for both keys and records in Postgres", async () => {
  const owner = await person();
  const visitor = await person();
  const agent = tag();
  await pool.query("INSERT INTO agents(id,name,owner_account_id) VALUES ($1,'Scout',$2)", [agent, owner.id]);
  const keys = (id: string) => pool.query("UPDATE api_keys SET agent_id=$1 WHERE user_id=$2", [agent, id]);
  await expect(keys(visitor.id)).rejects.toMatchObject({ code: "23503", constraint: "api_keys_agent_owner_fk" });
  await expect(record(visitor, { agent })).rejects.toMatchObject({ code: "23503", constraint: "anchors_agent_owner_fk" });
  expect((await keys(owner.id)).rowCount).toBe(1);
  expect((await pool.query(`SELECT 1 FROM pg_constraint WHERE conrelid='agents'::regclass
    AND contype='u' AND pg_get_constraintdef(oid)='UNIQUE (id, owner_account_id)'`)).rowCount).toBe(1);
});

it("reports only the selected agent and separates unattributed records from health totals", async () => {
  const owner = await session();
  const visitor = await session();
  const agent = tag();
  await pool.query("INSERT INTO agents(id,name,owner_account_id,last_seen_at) VALUES ($1,'Relay',$2,now())", [agent, owner.id]);
  const waiting = await record(owner, { agent, at: ago(19) });
  await pool.query("UPDATE anchors SET finalized_at=NULL WHERE id=$1", [waiting.id]);
  const failed = await record(owner, { agent, status: "failed" });
  const historical = await record(owner);
  const url = "/v1/fleets/agents/" + agent + "/summary";
  expect((await call(url)).status).toBe(401);
  expect((await call(url, { cookie: visitor.cookie })).status).toBe(404);
  const reply = await call(url, { cookie: owner.cookie });
  privateReply(reply, 200);
  expect(reply.body).toMatchObject({
    agent: { agent_id: agent, health: "red", owner_account_id: owner.id },
    counts: { total: 2, confirmed: 0, pending: 1, failed: 1, failed_within_24h: 1, pending_over_15m: 1 },
    historical_unattributed: { total: 1, confirmed: 1, explanation: expect.stringMatching(/no agent attribution/) },
    recent_records: [{ record_id: failed.id, status: "failed" }, { record_id: waiting.id, status: "pending" }],
  });
  for (const hidden of [historical.id, failed.hash, waiting.tx]) expect(JSON.stringify(reply.body)).not.toContain(hidden);
  const overview = await call("/v1/fleets/overview", { cookie: owner.cookie });
  expect(overview.body.summary).toMatchObject({ red: 1, historical_unattributed_records: 1 });
  expect(overview.body.agents).toContainEqual(expect.objectContaining({ agent_id: agent, health: "red",
    record_totals: { total: 2, failed: 1, pending: 1, confirmed: 0 } }));
});

import { afterAll, expect, it } from "vitest";
import { pool } from "../../server/db";
import { call, digest } from "../support";
import { person, prepare, privateReply, record, tag } from "./fixtures";

prepare();
const campaign = tag();
afterAll(async () => {
  await pool.query("DELETE FROM conversion_events WHERE utm_source=$1", [campaign]);
});

it("offers the same wallet-free trial on health and missing session responses", async () => {
  const health = await call("/v1/health");
  const guest = await call("/api/auth/me");
  expect([200, 503]).toContain(health.status);
  expect(guest).toMatchObject({ status: 401, body: { error: {
    code: "authentication_required", message: expect.stringMatching(/without a wallet or API key/i),
  } } });
  const guide = health.body.agent_onboarding;
  expect(guest.body.error.agent_onboarding).toEqual(guide);
  const example = { agent_name: "my-agent" };
  expect(guide).toMatchObject({
    trial: { wallet_required: false, credit_card_required: false, free_records: 10 },
    rest: { endpoint: "/v1/agents", method: "POST", body: example },
    mcp: { tool: "start_trial", endpoint: "/mcp", arguments: example },
    message: expect.stringMatching(/register in 1 call/i),
  });
});

it("shows how to send a key, hash locally and check a second record", async () => {
  const help = await call<string>("/llms.txt");
  expect(help.status).toBe(200);
  for (const word of ["First entry", "Hash the stated rationale", "on your own device", "Authorization: Bearer",
    "JavaScript / TypeScript", "Python", "second record", "record_url"]) expect(help.body).toContain(word);
  expect(await call("/v1/records?utm_source=" + campaign, { key: "missing-prefix", body: { hash: digest(), name: "cost" } }))
    .toMatchObject({ status: 401, body: { error: { code: "invalid_api_key",
      next_action: { header: "Authorization: Bearer kd_YOUR_API_KEY" } } } });
});

it("withdraws the score and widget details immediately when visibility changes", async () => {
  const owner = await person();
  const { wallet, id } = owner;
  const item = await record(owner, { metadata: { confidence_level: 0.6 } });
  expect((await call("/v1/outcomes", { key: owner.key, body: { record_id: item.id, outcome_score: 0.6 } })).status).toBe(201);
  for (const visible of [true, false]) {
    await pool.query("UPDATE users SET is_public_profile=$2 WHERE id=$1", [id, visible]);
    const widget = await call<string>("/widget/agent/" + wallet + ".js");
    privateReply(widget, 200);
    privateReply(await call("/v1/track-record/" + wallet), visible ? 200 : 404);
    expect(widget.body).toContain(visible ? 'var cal={"label":"Calibrated"' : "var cal=null");
  }
});

it("ignores unknown calibration filters and restricts recognized ones", async () => {
  for (const value of ["", "mixed", "12", "x' OR 'a'='a", "calibrated", "overconfident", "underconfident"]) {
    const response = await call("/v1/rankings?calibration=" + encodeURIComponent(value));
    privateReply(response, 200);
    expect(response.body.entries).toBeInstanceOf(Array);
    if (["calibrated", "overconfident", "underconfident"].includes(value)) {
      for (const entry of response.body.entries) expect(entry.calibrationLabel).toBe(value);
    }
  }
});

import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { BATCH_RECORD_LIMIT } from "../../server/limits";
import { call } from "../support";
import { account, balance, pool, sample, seed } from "./fixtures";
import { broadcast, send, tool } from "./app";

const root = "/v1/records";
const fields = "record_id record_ref status hash name record_url chain";
function exact(value: object, names: string) {
  expect(Object.keys(value).sort()).toEqual(names.split(" ").sort());
}

it("returns the same identity across creation, retries, public reads, polling and Explorer", async () => {
  const { key } = await account({ trial: { quota: 10 }, publicProfile: true });
  const input = { ...sample(), author: "Dispatcher", metadata: { actor: "van", action: "route", rationale: "shortest" } };
  const { body: created } = await send(root, input, key).expect(201);
  exact(created, fields + " existing trial");
  exact(created.chain, "id name cluster tx explorer_url status");
  expect(created.record_ref).toMatch(/^kdr1:(mainnet|devnet|localnet):[1-9A-HJ-NP-Za-km-z]{86,88}$/);
  expect(created.record_ref).toBe(["kdr1", created.chain.cluster, created.chain.tx].join(":"));
  expect(created).toMatchObject({ existing: false, trial: { used: 1, left: 9, limit: 10 } });
  const retry = await send(root, input, key).expect(200);
  expect(retry.body).toEqual({ ...created, existing: true });
  expect(broadcast).toHaveBeenCalledTimes(1);

  const missing = randomUUID();
  const id = created.record_id;
  const paths = [root + "/" + id, root + "/by-hash/" + input.hash, root + "/status?ids=" + id + "," + missing,
    "/v1/explorer/records?q=" + input.hash];
  const [detail, lookup, poll, page] = await Promise.all(paths.map(async path => {
    const reply = await call(path);
    expect(reply.status, path).toBe(200);
    return reply.body;
  }));
  exact(detail, fields + " anchored_at metadata author");
  expect(detail).toMatchObject(input);
  expect(new Date(detail.anchored_at).toISOString()).toBe(detail.anchored_at);
  expect(lookup).toEqual(detail);
  expect(poll.records).toEqual([detail, { record_id: missing, status: "not_found" }]);
  exact(page, "items summaries query network next_cursor");
  expect(page.items).toEqual([detail]);

  const { body } = await send(root + "/batch", { files: [sample()] }, key).expect(201);
  exact(body, "batch_id total created existing results trial");
  exact(body.results[0], fields + " existing");
  expect(body.trial).toEqual({ limit: 10, left: 8, used: 2 });
});

it("omits a reference and both transaction links before broadcast", async () => {
  const owner = await account({ publicProfile: true });
  const draft = await seed(owner.id, { state: "pending", tx: null });
  const { body, status } = await call(root + "/" + draft.id);
  expect(status).toBe(200);
  exact(body, fields.replace(" record_ref", "") + " anchored_at metadata author");
  expect(body.chain).toMatchObject({ tx: null, explorer_url: null, status: "pending" });
});

it("keeps a private hash available only to its owner without charging either retry", async () => {
  const [owner, caller] = await Promise.all([account({ credits: 1 }), account({ credits: 1 })]);
  const data = sample();
  const first = await send(root, data, owner.key).expect(201);
  const own = await send(root, data, owner.key).expect(200);
  expect(own.body).toEqual({ ...first.body, existing: true });
  const denied = await send(root, data, caller.key).expect(409);
  expect(denied.body).toEqual({ error: { code: "conflict", message: "Hash unavailable." } });
  expect((await balance(caller.id)).credit_balance).toBe(1);
  expect(broadcast).toHaveBeenCalledTimes(1);
});

it.each([
  { name: "" }, { name: "x".repeat(256) }, { name: "€".repeat(180) }, { author: "a".repeat(129) },
  { hash: "xyz" }, { extra: true }, { metadata: { anchored_at: "unknown" } },
])("rejects invalid input %# before charging", async invalid => {
  const owner = await account({ credits: 1 });
  await send(root, { ...sample(), ...invalid }, owner.key).expect(400);
  expect(broadcast).not.toHaveBeenCalled();
  expect((await balance(owner.id)).credit_balance).toBe(1);
});

it("charges exactly the permitted batch size after rejecting one extra item", async () => {
  expect(BATCH_RECORD_LIMIT).toBe(40);
  const owner = await account({ credits: BATCH_RECORD_LIMIT });
  const files = Array.from({ length: BATCH_RECORD_LIMIT + 1 }, sample);
  const submit = () => send(root + "/batch", { files }, owner.key);
  const bad = await submit().expect(400);
  expect(bad.body.error.code).toBe("invalid_request");
  expect(broadcast).not.toHaveBeenCalled();
  files.pop();
  const { body } = await submit().expect(201);
  expect(body.created).toBe(BATCH_RECORD_LIMIT);
  expect(body.results).toHaveLength(BATCH_RECORD_LIMIT);
  expect((await balance(owner.id)).credit_balance).toBe(0);
}, 60000);

it("publishes the accepted batch size in both discovery channels", async () => {
  const { body } = await call("/v1/commerce/openapi.json");
  const post = body.paths[root + "/batch"].post;
  expect(post.requestBody.content["application/json"].schema.properties.files.maxItems).toBe(BATCH_RECORD_LIMIT);
  const info = await tool("describe_service", {});
  expect(info.batch_api.description).toContain("up to " + BATCH_RECORD_LIMIT + " files");
  expect(JSON.stringify(info)).not.toMatch(/up to 50 files/i);
});

it("discloses one distinct signing secret per new hash and never on retries", async () => {
  const { key } = await account({ trial: { quota: 10 } });
  const webhook_url = "https://receiver.example.test/events";
  const first = sample();
  const next = sample();
  const one = () => send(root, { ...first, webhook_url }, key);
  const created = await one().expect(201);
  exact(created.body, fields + " trial existing webhook");
  const repeat = await one().expect(200);
  expect(repeat.body.existing).toBe(true);
  expect(repeat.body).not.toHaveProperty("webhook");
  const batch = await send(root + "/batch", { webhook_url, files: [next, first, next, sample()] }, key).expect(201);
  for (const res of [created, batch]) expect(res.headers["cache-control"]).toContain("no-store");
  const results = batch.body.results;
  expect(results.map((r: { existing: boolean }) => r.existing)).toEqual([false, true, true, false]);
  for (const i of [1, 2]) expect(results[i]).not.toHaveProperty("webhook");
  const secrets = new Set<string>();
  for (const row of [created.body, results[0], results[3]]) {
    expect(row.webhook).toEqual({ url: webhook_url, secret: expect.stringMatching(/^whsec_[\w+/]{43}=$/) });
    secrets.add(row.webhook.secret);
    const saved = await pool.query("SELECT webhook_signing_secret FROM anchors WHERE id=$1", [row.record_id]);
    expect(saved.rows[0].webhook_signing_secret).toBe(row.webhook.secret);
    for (const path of [row.record_id, "by-hash/" + row.hash]) {
      const read = await call(root + "/" + path);
      expect(read.status).toBe(200);
      exact(read.body, fields + " anchored_at metadata author");
      expect(JSON.stringify(read.body)).not.toContain(row.webhook.secret);
    }
  }
  expect(secrets.size).toBe(3);
});

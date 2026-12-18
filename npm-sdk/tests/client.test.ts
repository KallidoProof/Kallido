import { randomUUID } from "node:crypto";
import { writeFile, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { KallidoClient } from "../src/client.js";
import { hashString } from "../src/hash.js";
import { ValidationError } from "../src/errors.js";
import { api, batch, key, origin, record } from "./api.js";

const writer = () => new KallidoClient({ apiKey: key });
const { hash, name } = record;
const author = "dispatcher";
const path = origin + "/v1/records";
const fields = { hash, name, author };
const webhook = { url: origin + "/queue", secret: "example" };

it("register uses the returned key for the next write", async () => {
  const trial = { limit: 10, left: 10, used: 0 };
  const calls = api([201, { api_key: key, agent_name: author, trial }], [201, record]);
  const client = await KallidoClient.register(author);
  expect(client.registration).toMatchObject({ trial, apiKey: key });
  expect(await client.anchor(hash, name, author)).toEqual(record);
  expect(calls).toEqual([
    { method: "POST", url: origin + "/v1/agents", token: null, body: { agent_name: author } },
    { method: "POST", url: path, token: "Bearer " + key, body: fields },
  ]);
});

const decision = { actor: author, rationale: "ready", action: "send", action_taken_at: record.anchored_at };
it.each([
  ["minimal", undefined, fields],
  ["decision", { ...decision, metadata: { lane: 2 } }, { ...fields, metadata: { ...decision, lane: 2 } }],
  ["custom", { metadata: { lane: 3 } }, { ...fields, metadata: { lane: 3 } }],
] as const)("anchor posts the %s payload and reads server time", async (_, options, body) => {
  const calls = api([201, record]);
  expect((await writer().anchor(hash, name, author, options)).anchored_at).toBe(record.anchored_at);
  expect(calls).toEqual([{ url: path, token: "Bearer " + key, method: "POST", body }]);
});

it("anchorIntent marks the write and retains the callback secret", async () => {
  const receipt = { ...record, status: "pending", existing: false, record_url: origin + "/record/dispatch",
    chain: { ...record.chain, tx: null, status: "pending", explorer_url: null }, webhook };
  const calls = api([201, receipt]);
  expect(await writer().anchorIntent(hash, name, author, { webhookUrl: webhook.url })).toEqual(receipt);
  expect(calls[0]).toMatchObject({ url: path, body: { webhook_url: webhook.url, metadata: { type: "alignment_check" } } });
});

it.each([undefined, "receipt.txt"])("anchorFile hashes local bytes with name override %s", async override => {
  const calls = api([201, record]);
  const base = randomUUID() + ".txt";
  const file = join(tmpdir(), base);
  await writeFile(file, "dispatch", { flag: "wx" });
  try {
    expect(await writer().anchorFile(file, author, override)).toEqual(record);
    expect(calls[0].body).toEqual({ author, name: override ?? base, hash: hashString("dispatch") });
  } finally {
    await unlink(file);
  }
});

it.each(["anchor", "anchorFile", "anchorBatch"] as const)("%s requires credentials before reading or sending data", async method => {
  const calls = api();
  const client = new KallidoClient();
  const actions = {
    anchor: () => client.anchor(hash, name, author),
    anchorFile: () => client.anchorFile("missing.txt", author),
    anchorBatch: () => client.anchorBatch([fields]),
  };
  await expect(actions[method]()).rejects.toThrow("apiKey is required");
  expect(calls).toEqual([]);
});

const start = "2026-10-11T12:23:30Z";
const reasoning = "2026-10-11T12:23:31Z";
const timing = { instructionReceivedAt: start, reasoningStartedAt: reasoning,
  jurisdictionType: "autonomous_inference", actionTakenAt: record.anchored_at } as const;
const encoded = { instruction_received_at: start, reasoning_started_at: reasoning,
  jurisdiction_type: "autonomous_inference", action_taken_at: record.anchored_at };
const forecast = { confidenceLevel: 0.87, decisionId: "route", thresholdStage: "final" } as const;

it.each([
  ["absent", undefined, {}],
  ["full", timing, encoded],
  ["partial", { instructionReceivedAt: start }, { instruction_received_at: start }],
  ["computed", { instructionReceivedAt: start, reasoningDurationMs: 1200, totalDurationMs: 1400 },
    { instruction_received_at: start }],
] as const)("anchorForecast serializes only writable timing fields (%s)", async (_, input, expected) => {
  const calls = api([201, record]);
  await writer().anchorForecast(hash, name, author, { ...forecast, timing: input });
  expect(calls[0].body?.metadata).toEqual({ confidence_level: 0.87, decision_id: "route", threshold_stage: "final", ...expected });
});

it.each(["human_approved", "instruction_following", "autonomous_inference"] as const)(
  "anchorForecast supports %s", async jurisdictionType => {
    const calls = api([201, record]);
    expect(await writer().anchorForecast(hash, name, author, { ...forecast, timing: { jurisdictionType } })).toEqual(record);
    expect(calls[0].body?.metadata).toMatchObject({ jurisdiction_type: jurisdictionType });
    expect(calls[0].body?.metadata).not.toHaveProperty("timing_breakdown");
  });

it.each(["anchorForecast", "anchorBatch"])("%s rejects unknown jurisdictions locally", async method => {
  const calls = api();
  const invalid = { jurisdictionType: "unspecified" as never };
  const client = writer();
  await expect(method === "anchorBatch" ? client.anchorBatch([{ hash, timing: invalid }])
    : client.anchorForecast(hash, name, author, { ...forecast, timing: invalid })).rejects.toThrow(ValidationError);
  expect(calls).toEqual([]);
});

it.each([0, 41])("anchorBatch rejects %i entries", async length => {
  const calls = api();
  await expect(writer().anchorBatch(Array.from({ length }, () => fields))).rejects.toThrow("maximum of 40");
  expect(calls).toHaveLength(0);
});

it.each([1, 2, 40])("anchorBatch returns every receipt for %i plain files", async size => {
  const response = batch(size);
  const calls = api([201, response]);
  const files = response.results.map(({ record_id }) => ({ name: record_id, hash: hashString(record_id) }));
  const result = await writer().anchorBatch(files.map((file, i) => i ? file : { ...file, author }));
  expect(calls[0]).toMatchObject({ url: path + "/batch", body: { files, author } });
  expect(calls[0].body?.files).toEqual(files);
  expect(result).toMatchObject({ batchId: "delivery", results: response.results, summary: { total: size, created: size, existing: 0 } });
});

it("anchorBatch keeps timing and custom data local to each file", async () => {
  const calls = api([201, batch()]);
  const second = { hash: hashString("next"), name: "next" };
  await writer().anchorBatch([{ ...fields, timing },
    { ...second, timing: { instructionReceivedAt: start }, metadata: { index: 1 } }]);
  expect(calls[0].body?.files).toEqual([{ hash, name, metadata: encoded },
    { ...second, metadata: { index: 1, instruction_received_at: start } }]);
});

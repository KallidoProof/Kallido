import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import openapiTS, { astToString } from "openapi-typescript";
import { afterEach, expect, it, vi } from "vitest";
import { SAMPLE_RECORD } from "@/lib/quickstart-snippets";
import { ENDPOINT_GROUPS } from "@/pages/docs";
import { toOpenApi30 } from "../../server/openapiCompatibility";
import { commerceSpec } from "../../server/routes/commerce-spec";
import { buildWebhookPayload } from "../../server/webhook";
import { createWebhookSecret, recordWebhookHeaders } from "../../server/webhookHeaders";
import { call } from "../support";

const headers = ["webhook-id", "webhook-signature", "webhook-timestamp"];
const example = ENDPOINT_GROUPS.find(group => group.id === "webhooks")!.endpoints[0];

afterEach(() => { vi.unstubAllEnvs(); });

function notification() {
  vi.stubEnv("SOLANA_CLUSTER", "devnet");
  vi.stubEnv("SOLANA_EXPLORER_URL", "https://explorer.solana.com");
  const { record_id: id, hash, name, author, metadata, chain, anchored_at } = SAMPLE_RECORD;
  const time = new Date(anchored_at);
  return buildWebhookPayload({ id, name, author, hash, metadata, txHash: chain.tx,
    chainStatus: "confirmed", finalizedAt: time, createdAt: time });
}

type Schema = { type?: string | string[]; enum?: unknown[]; $ref?: string; required?: string[]; properties?: Record<string, Schema> };
function validate(value: unknown, node: Schema, schemas: Record<string, Schema>): void {
  if (node.$ref) return validate(value, schemas[node.$ref.split("/").pop()!], schemas);
  const kind = value === null ? "null" : Number.isInteger(value) ? "integer" : typeof value;
  expect([node.type].flat()).toContain(kind);
  if (node.enum) expect(node.enum).toContain(value);
  if (node.properties && value && typeof value === "object") {
    for (const required of node.required ?? []) expect(value).toHaveProperty(required);
    for (const [field, child] of Object.entries(value)) {
      expect(node.properties).toHaveProperty(field);
      validate(child, node.properties[field], schemas);
    }
  }
}

it("exports equivalent public operations and nullable transactions in both OpenAPI versions", async () => {
  const documents = await Promise.all(["openapi", "openapi-3.0"].map(async name => {
    const reply = await call("/v1/commerce/" + name + ".json");
    expect(reply.status).toBe(200);
    expect(reply.headers.get("content-type")).toContain("application/json");
    return reply.body;
  }));
  const [main, compatible] = documents;
  expect(main.openapi).toBe("3.1.0");
  expect(compatible.openapi).toBe("3.0.3");
  expect(compatible).not.toHaveProperty("webhooks");
  expect(compatible).toEqual(toOpenApi30(main));
  expect(compatible["x-webhooks"]).toEqual(main.webhooks);
  expect(JSON.stringify(compatible)).not.toMatch(/"type":\[/);
  for (const doc of documents) {
    expect(doc.info.title).toContain("Kallido");
    expect(doc.info.version).toBeTruthy();
    expect(doc.servers).toBeInstanceOf(Array);
    expect(doc.components.securitySchemes).toBeDefined();
    for (const suffix of ["checkout", "products", "confirm"]) expect(doc.paths["/v1/commerce/" + suffix]).toBeDefined();
    for (const [method, suffix, operationId] of [
      ["get", "records/status", "getRecordStatuses"], ["get", "records/{id}", "getRecord"],
      ["get", "records/by-hash/{hash}", "getRecordByHash"], ["get", "explorer/records", "listExplorerRecords"],
      ["post", "records/batch", "createRecordBatch"], ["post", "records", "createRecord"],
    ]) expect(doc.paths["/v1/" + suffix][method].operationId).toBe(operationId);
    expect(JSON.stringify(doc.paths)).not.toContain("recordFinalWebhook");
    expect(Object.keys(doc.paths).some(path => path.includes("record.final"))).toBe(false);
  }
  expect(compatible.components.schemas.RecordDetail.properties.chain.properties.tx).toMatchObject({ type: "string", nullable: true });
});

it("keeps the outbound webhook discoverable by generators with three required headers", async () => {
  const doc = commerceSpec(0.01);
  const event = doc.webhooks["record.final"];
  expect(event.description).toMatch(/outbound HTTPS POST/i);
  expect(event.description).toMatch(/not a callable/i);
  expect(event.post).toMatchObject({ operationId: "recordFinalWebhook", security: [], requestBody: {
    required: true, content: { "application/json": { schema: { $ref: "#/components/schemas/RecordFinalWebhook" } } },
  } });
  expect(event.post.parameters.map(p => p.name).sort()).toEqual(headers);
  for (const param of event.post.parameters) expect(param).toMatchObject({ required: true, in: "header", schema: { type: "string" } });
  const schemas = doc.components.schemas;
  expect(schemas.RecordFinalWebhook.required).toEqual(["type", "timestamp", "data"]);
  const chain = schemas.RecordDetail.properties.chain.properties;
  for (const field of [chain.tx, chain.explorer_url]) expect(field.type).toEqual(["string", "null"]);
  validate(notification(), schemas.RecordFinalWebhook, schemas as unknown as Record<string, Schema>);
  for (const input of [doc, toOpenApi30(doc)]) {
    const source = astToString(await openapiTS(JSON.stringify(input), { silent: true }));
    expect(source).toContain("RecordFinalWebhook:");
    expect(source).toMatch(/RecordDetail:\s*\{[^]*?record_id: string/);
    expect(source).toMatch(/tx: string \| null/);
    if (input === doc) {
      expect(source).toMatch(/interface webhooks[^]*?"record\.final"[^]*?post: operations\["recordFinalWebhook"\]/);
      const operation = source.split("recordFinalWebhook: {")[1];
      for (const header of headers) expect(operation.split("requestBody:")[0]).toContain('"' + header + '": string;');
      expect(operation).toContain('components["schemas"]["RecordFinalWebhook"]');
    }
  }
  expect(() => toOpenApi30({ openapi: "3.1.0", schema: { type: ["integer", "string"] } })).toThrow(/type union/);
});

it("matches the documented sample and covers raw bytes, acknowledgement and deduplication", () => {
  expect(example.responseLabel).toBe("Webhook POST body");
  expect(JSON.parse(example.response!)).toEqual(notification());
  const guide = example.description + "\n" + example.curl;
  const readme = readFileSync("README.md", "utf8").split("### Webhooks")[1].split("\n### ")[0];
  for (const name of headers) {
    expect(guide).toContain(name);
    expect(readme).toContain(name);
  }
  for (const rule of [/untouched.*bytes/i, /\{delivery\}\.\{stamp\}\..*encode.*\+ body/, /acknowledge.*committed ID/i,
    /automatic and manual retries/i, /commit.*one transaction/i]) expect(guide).toMatch(rule);
});

it("publishes the signature window and retry schedule for webhook consumers", async () => {
  const response = await call<string>("/llms-full.txt");
  expect(response.status).toBe(200);
  const guide = response.body.split("## Webhooks")[1].split("\n## ")[0];
  for (const token of [...headers, "record.final", "account.alert", "300 seconds"]) expect(guide).toContain(token);
  for (const rule of [/ID.*period.*timestamp.*period.*unchanged/i, /verify before parsing/i, /either direction/i,
    /five attempts.*10.*40.*160.*640/i, /manual retries.*same ID/i, /commit.*one transaction/i]) expect(guide).toMatch(rule);
  expect(guide).not.toMatch(/HMAC of the JSON body/i);
});

it("verifies and deduplicates actual signed bytes with both Python receivers", () => {
  const event = notification();
  expect(event.data.status).toBe("final");
  const body = JSON.stringify(event);
  const key = createWebhookSecret();
  const signed = recordWebhookHeaders(event.data.record_id, body, key);
  expect(Object.keys(signed).sort()).toEqual(headers);
  const program = `
import sys, sqlite3, json, runpy
from examples.webhooks.python_receiver import receive
message = json.load(sys.stdin)
raw, fields, secret = message['body'].encode(), message['signed'], message['key']
store = sqlite3.connect(':memory:')
store.executescript('CREATE TABLE deliveries(id TEXT PRIMARY KEY,payload TEXT); CREATE TABLE record_secrets(record_id TEXT PRIMARY KEY,secret TEXT);')
store.execute('INSERT INTO record_secrets VALUES (?,?)', (fields['webhook-id'], secret))
consume = runpy.run_path('python-sdk/examples/webhook_receiver.py')['accept']
for payload, headers, ok in [(raw, fields, True), (raw, fields, True), (raw+b' ', fields, False),
                              (raw, dict(fields, **{'webhook-id':'other'}), False),
                              (raw, dict(fields, **{'webhook-timestamp':'1'}), False)]:
    assert receive(store, payload, headers) == (200 if ok else 401)
    assert bool(consume(payload, headers, secret, store)) == ok
for table in ('deliveries','final_records'):
    assert store.execute('SELECT count(*) FROM '+table).fetchone() == (1,)
print('accepted once')
`;
  const binary = process.platform === "win32" ? "python" : "python3";
  const output = execFileSync(binary, ["-B", "-c", program], { input: JSON.stringify({ body, signed, key }),
    encoding: "utf8", timeout: 10000 });
  expect(output.trim()).toBe("accepted once");
});

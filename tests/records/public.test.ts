import { randomUUID } from "node:crypto";
import { expect, it, vi } from "vitest";
import { call, createWallet, BASE_URL } from "../support";
import { account, digest, pool, sample, source } from "./fixtures";
import { api } from "./app";
import { clearNetwork, network } from "./rpc";

const spec = "https://kallido.xyz/standard";
async function get(path: string, type = "application/json") {
  const reply = await call(path + "?utm_source=" + source);
  expect(reply.status, path).toBe(200);
  expect(reply.headers.get("content-type"), path).toContain(type);
  return reply.body;
}

it("publishes consistent agent discovery, pricing and the full tool inventory", async () => {
  for (const [file, type] of [["kallido.json", "application/json"], ["kallido.md", "text/markdown"]]) {
    const response = await fetch(BASE_URL + "/.well-known/" + file, { redirect: "manual" });
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain(type);
    await response.text();
  }
  const [service, plugin, agent, mcp] = await Promise.all(["kallido", "ai-plugin", "agent", "mcp"]
    .map(name => get("/.well-known/" + name + ".json")));
  for (const entry of [service, plugin, agent, mcp]) expect(entry.specification_url).toBe(spec);
  expect(service.pricing.price_per_record).toMatch(/^\$\d/);
  expect(plugin).toMatchObject({ schema_version: "v1", name_for_human: "Kallido", name_for_model: "Kallido",
    api: { type: "openapi" }, auth: expect.anything(), description_for_human: expect.any(String), description_for_model: expect.any(String) });
  expect(agent).toMatchObject({ name: "Kallido", version: expect.stringMatching(/^\d+\.\d+\.\d+$/),
    protocols: expect.anything(), capabilities: expect.any(Array), pricing: expect.anything(),
    authentication: { type: "bearer" }, alternative_payment: { price_per_record: expect.stringMatching(/^\$\d/) } });
  expect(mcp).toMatchObject({ name: "Kallido", schema_version: "1.0", version: "2.0.0", resources: expect.any(Array),
    endpoint: expect.anything(), transport: "streamable-http", capabilities: expect.anything(), authentication: { token_prefix: "kd_" } });
  expect(mcp.tools.map((entry: { name: string }) => entry.name).sort()).toEqual([
    "start_trial", "fetch_record", "anchor_hash", "anchor_intent", "anchor_forecast", "check_record", "describe_service",
    "record_outcome", "list_endorsements", "require_intent", "review_session", "trace_record", "read_calibration",
  ].sort());
  const html = await get("/mcp", "text/html");
  for (const token of ["Kallido for AI agents", "POST", "start_trial"]) expect(html).toContain(token);
});

it("links crawlers to the specification and identifies the source of each decision field", async () => {
  const robots = await get("/robots.txt", "text/plain");
  expect(robots).toMatch(/User-agent/);
  expect(robots).toContain("Sitemap");
  const map = await get("/sitemap.xml", "application/xml");
  expect(map).toMatch(/<\?xml[\s\S]*<urlset/);
  expect(map).toMatch(/\/standard<\/loc>\s*<changefreq>monthly<\/changefreq>\s*<priority>0\.9<\/priority>/);
  for (const path of ["/llms.txt", "/llms-full.txt", "/for-agents.md"]) {
    const text: string = await get(path, path.endsWith(".md") ? "text/markdown" : "text/plain");
    const reference = text.split("\n").find(line => /Kallido specification/i.test(line) && line.includes("http"));
    expect(reference?.match(/https?:\/\/[^\s<>)\]]+/g)).toEqual([spec]);
    for (const token of ["Kallido", "## Decision Record fields", "Solana", "actor", "action", "anchored_at", "rationale", "for-agents"]) {
      expect(text, path).toContain(token);
    }
    if (path === "/llms-full.txt") expect(text).toContain("POST /v1/records");
  }
  const html: string = await get("/for-agents", "text/html");
  expect(html).toContain("Decision Record fields");
  const rows = html.match(/<tr\b[^]*?<\/tr>/gi) ?? [];
  for (const [key, word] of Object.entries({ actor: "agent", action: "Operation", rationale: "reasons", anchored_at: "Kallido" })) {
    const row = rows.find(text => text.includes(">" + key + "<"));
    expect(row, key).toContain(word);
    if (key === "actor") expect(row).not.toContain("Kallido");
  }
});

it("keeps Commerce discoverable but requires authentication for financial operations", async () => {
  expect(await get("/v1/commerce/health")).toMatchObject({ service: "kallido", status: "operational",
    version: expect.anything(), endpoints: expect.anything(), timestamp: expect.anything() });
  const result = await get("/v1/commerce/products");
  expect(result).toMatchObject({ protocol: "Commerce", provider: "kallido", chain: "Solana" });
  expect(result.products[0]).toMatchObject({ id: "anchor", inputs: expect.anything(), outputs: expect.anything(), pricing: expect.anything() });
  for (const stage of ["checkout", "confirm"]) {
    const denied = await call("/v1/commerce/" + stage, { body: {} });
    expect(denied.status).toBe(401);
    expect(denied.body.error.code).toBe("authentication_required");
  }
});

it("requires a bearer credential or x402 even with full decision timing", async () => {
  const schema = await get("/.well-known/kallido-record-schema.json", "application/schema+json");
  const metadata: Record<string, string> = {};
  for (const name of ["instruction_received_at", "reasoning_started_at", "action_taken_at"]) {
    expect(schema.properties[name].format).toBe("date-time");
    metadata[name] = new Date().toISOString();
  }
  expect(schema.properties.jurisdiction_type.enum.sort()).toEqual(["autonomous_inference", "human_approved", "instruction_following"]);
  for (const path of ["/v1/records", "/v1/records/batch"]) {
    const item = { ...sample(), metadata };
    const body = path.endsWith("batch") ? { files: [item] } : item;
    for (const headers of [{ Authorization: "missing-prefix" }, { Authorization: "" }]) {
      const result = await call(path + "?utm_source=" + source, { headers, body });
      if (result.status === 402) expect(result.body).toMatchObject({ x402Version: 1, accepts: expect.any(Array) });
      else {
        expect(result.status).toBe(401);
        expect(result.body.error.code).toBe("authentication_required");
      }
    }
    for (const key of ["kd_" + digest(), "bad"]) {
      const result = await call(path + "?utm_source=" + source, { body, key });
      expect(result.status).toBe(401);
      expect(result.body.error.code).toBe("invalid_api_key");
      if (key === "bad" && path.endsWith("records")) {
        expect(result.body.error.message).toContain("kd_");
        expect(result.body.error.next_action.header).toBe("Authorization: Bearer kd_YOUR_API_KEY");
      }
    }
  }
});

it("distinguishes malformed lookups, missing decisions, optional CSV credentials and unknown API paths", async () => {
  for (const suffix of ["bad", "by-hash/xyz"]) {
    const result = await call("/v1/records/" + suffix);
    expect(result.status).toBe(400);
    expect(result.body.error).toBeDefined();
  }
  const badge = await get("/badge/record/invalid.svg", "image/svg+xml");
  for (const token of ["<svg", "Kallido", "Not Found"]) expect(badge).toContain(token);
  const id = randomUUID();
  const missing = await call("/v1/decisions/" + id + "/trail");
  expect(missing.status).toBe(404);
  expect(missing.body.error.decision_id).toBe(id);
  expect([400, 404]).toContain((await call("/v1/decisions/%20/trail")).status);
  for (const options of [{}, { key: "kd_invalid" }, { cookie: "connect.sid=expired" }]) {
    const result = await call("/v1/calibration/" + id + "/export.csv", options);
    expect(result.status).toBe(404);
    expect(result.body.error.code).toBe("agent_not_found");
  }
  for (const [method, suffix] of [["POST", "records"], ["GET", id]]) {
    const result = await call("/api/" + suffix, { method });
    expect(result.status).toBe(404);
    expect(result.body).toEqual({ error: { code: "not_found", message: expect.any(String) } });
  }
});

it("shares the read limit across endorsement lookups and scopes trace limits to the target", async () => {
  const { wallet } = await account();
  const headers = { "x-test-force-rate-limit": "1" };
  const lookup = "/v1/endorsements/" + randomUUID();
  await call(lookup, { headers });
  await pool.query("UPDATE rate_limit_counters SET count=60 WHERE bucket LIKE 'pub_read:%'");
  for (const path of [lookup, "/v1/endorsers/" + wallet]) {
    expect((await call(path, { headers })).status).toBe(429);
  }
  await pool.query("DELETE FROM rate_limit_counters WHERE bucket LIKE 'pub_read:%'");
  const trace = "/v1/agents/" + wallet + "/trace";
  for (let n = 1; n <= 3; n++) {
    expect((await call(trace, { headers: { ...headers, "X-Forwarded-For": "192.0.2." + n } })).status).toBe(400);
  }
  const retry = "/api/trace/" + wallet + "/" + randomUUID() + "/re-evaluate";
  for (const [path, method] of [[retry, "POST"], [trace, "GET"]]) {
    const denied = await call(path, { headers, method });
    expect(denied.status).toBe(429);
    expect(denied.body.error.code).toBe("rate_limited");
  }
  const limits = await pool.query(`SELECT count, (extract(epoch FROM reset_at) * 1000)::bigint -
    split_part(bucket, ':', 3)::bigint AS duration FROM rate_limit_counters WHERE bucket LIKE $1`,
    ["incident_reevaluate:" + wallet + ":%"]);
  expect(limits.rows).toEqual([{ count: 5, duration: "3600000" }]);
});

it("publishes only the signer health category when funds are critically low", async () => {
  const signer = createWallet();
  const lamports = 1234567;
  try {
    network(method => method === "getBalance" ? { context: { slot: 723087 }, value: lamports } : method === "getSlot" ? 723087 : null);
    vi.stubEnv("KALLIDO_OPERATOR_SECRET_KEY", JSON.stringify([...signer.secretKey]));
    const response = await api.get("/v1/health");
    expect([200, 503]).toContain(response.status);
    expect(response.body.checks.signer_balance).toEqual({ status: "critical_low_balance" });
    const text = JSON.stringify(response.body);
    for (const value of [signer.address, String(lamports), "723087"]) expect(text).not.toContain(value);
  } finally { clearNetwork(); }
});

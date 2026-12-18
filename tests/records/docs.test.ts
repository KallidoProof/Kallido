import { readFileSync, readdirSync } from "node:fs";
import { afterAll, expect, it } from "vitest";
import { BATCH_RECORD_LIMIT } from "../../server/limits";
import { acpCheckoutRequestSchema } from "@shared/schema";
import { BASE_URL, call, digest, txHash, walletAddress } from "../support";

const read = (file: string) => readFileSync(file, "utf8").replaceAll("\r", "");
const reference = "docs/api-reference.md";
const agents = "client/src/pages/for-agents.tsx";
const guides = ["README.md", "docs/agent-integration.md", reference, "python-sdk/README.md",
  "npm-sdk/README.md", "kallido-examples/README.md"];
const spec = "SPECIFICATION.md";
const action = "github-action/README.md";
const site = ["server/routes/content.ts", "server/prerender.ts", "client/src/pages/docs.tsx"];
let source: string | undefined;
afterAll(async () => {
  if (!source) return;
  const { pool } = await import("../../server/db");
  await pool.query("DELETE FROM visits WHERE utm_source=$1", [source]);
  await pool.query("DELETE FROM conversion_events WHERE utm_source=$1", [source]);
});

it("documents signed Commerce reservations, compensation and distinct error codes", () => {
  const payer_wallet = walletAddress();
  const request = { inputs: { name: "fare.csv", hash: digest() }, product_id: "anchor", payer_wallet,
    payer_wallet_signature: txHash() };
  expect(acpCheckoutRequestSchema.parse(request)).toEqual(request);
  const guide = read(reference);
  expect(guide).toContain(["Kallido checkout v1", "product: anchor", "hash: <hash>", "payer: <payer_wallet>"].join("\n"));
  expect(guide).toMatch(/409 .hash_taken.[^\n]+credited_records: 1/);
  for (const token of ["payer_wallet_signature", "/v1/commerce/checkout", "/v1/commerce/confirm",
    "trial_exhausted", "payment_reused", "payment_failed", "invalid_api_key"]) expect(guide).toContain(token);
  const sources = [...site, "server/routes/agents.ts", ...readdirSync("docs").filter(p => p.endsWith(".md")).map(p => "docs/" + p)];
  expect(sources.map(read).join("\n")).not.toContain("blockchain-record");
});

it("aligns SDK batch sizes, the machine specification and the MCP catalog", () => {
  for (const file of [spec, reference]) {
    const doc = read(file);
    expect(doc).toContain("/v1/spec/validate");
    expect(doc).toMatch(/\/standard.*HTML|HTML.*\/standard/);
    expect(doc).not.toMatch(/GET\s+\x60?\/(?:v1\/spec\/validate|api\/standard)\b/);
  }
  for (const sdk of guides.slice(3, 5)) {
    expect(read(sdk)).toMatch(new RegExp("up to " + BATCH_RECORD_LIMIT + " (files|items)", "i"));
  }
  for (const file of [...site, agents, "README.md", ...readdirSync("server/mcp").map(name => "server/mcp/" + name), "server/x402.ts", "server/routes/agents.ts", "client/src/pages/landing.tsx"]) {
    expect(read(file), file).not.toMatch(/up to 50 (?:files|records|items)|50[×x] fewer/i);
  }
  for (const file of ["README.md", "docs/mcp.md", guides[1], agents, site[1], "server/routes/agents.ts"]) {
    const doc = read(file);
    for (const tool of ["anchor_hash", "review_session", "trace_record", "check_record"]) expect(doc, file).toContain(tool);
    if (!file.endsWith("agents.ts")) expect(doc).toContain("start_trial");
  }
  expect(read("docs/mcp.md")).toContain("tools/list");
  expect(read("README.md")).toMatch(/exhaustive|complete,[^]*schema/i);
});

it("keeps disclosable rationale separate from private inputs across integration guides", () => {
  const terms = [
    [/accountability pattern/i, /commitment.*Solana/i, /stated rationale/i, /private chain-of-thought/i],
    [/accountability pattern/i, /commitment.*Solana/i, /stated rationale/i, /private chain-of-thought/i],
    [/Intend.*Anchor.*Act/, /POST \/v1\/records/, /stated rationale/i, /private chain-of-thought/i],
    [/anchor/, /get_record/, /fingerprint.*rationale/i, /only public/i],
    [/anchorIntent/, /getRecord/, /send.*metadata/i, /only public/i],
    [/record ID.*digest.*status/i, /outbound metadata/i, /one decision/i, /public metadata/i],
  ];
  for (const [i, file] of guides.entries()) for (const term of terms[i]) expect(read(file), file).toMatch(term);
  for (const file of [...guides, agents, action, spec]) {
    expect(read(file), file).not.toMatch(/(?:anchor(?:s|ing)?|hash|produces) (?:its |your |the )?reasoning|sha256_of_reasoning|reasoning(?:\.json| trace| preceded)|complete reasoning process|chain.of.thought or tool.call/i);
  }
  expect(read(action)).toMatch(/digest.*name.*author.*public metadata/i);
  expect(read(action)).toMatch(/private decision inputs.*workspace/i);
  expect(read(spec)).toMatch(/SHA-256.*disclosable intent/);
  expect(read(spec)).toMatch(/metadata\.intent_record_id.*POST \/v1\/alignment\/link/);
  expect(read(spec)).not.toMatch(/decision chains|rules applied|before reasoning|reasoning existed|<type>_intent/i);
  for (const marker of ["banner-integrator-invariant", "digest of the stated rationale", "private chain-of-thought", "raw prompts", "on your device"]) {
    expect(read(agents)).toContain(marker);
  }
});

it("keeps integration metadata free of raw prompts, goals and rationale documents", () => {
  const root = "python-sdk/kallido/";
  const adapters = readdirSync(root + "integrations").filter(p => p.endsWith(".py")).map(p => root + "integrations/" + p);
  const client = root + "client.py";
  for (const path of [spec, agents, guides[3], client, root + "langchain_tool.py", ...adapters]) {
    const text = read(path);
    expect(text, path).not.toMatch(/(?:metadata\s*:|why\s*:|\.\.\.)\s*(?:decision_?basis|declared_?basis|alignment_?payload|rationaleDocument)\b|metadata\s*:\s*\{[^}]{0,600}\bwhy\s*:/i);
    if (adapters.includes(path)) {
      expect(text, path).not.toMatch(/metadata(?:\[|\s*=\s*\{[^}]{0,600})["'](?:action_context|task_description|goal|prompt|source|decision_text|rationale)["'](?:\]|\s*:)/i);
    }
  }
  expect(read(client)).toMatch(/metadata\["rationale"\]\s*=\s*\w*fingerprint\w*\(rationale\)/);
  expect(read(client)).not.toMatch(/metadata\["rationale"\]\s*=\s*(?:why|rationale)\b|(?:arbitrary|any additional) key-value/i);
  for (const path of [root + "integrations/crewai.py", "python-sdk/examples/crewai-crew/main.py"]) {
    expect(read(path)).not.toMatch(/WHY\s*=\s*task description/);
  }
  const config = read("python-sdk/examples/deerflow/kallido.yaml");
  expect(config).toMatch(/public classification.*hash/i);
  expect(config).not.toMatch(/context or reason for the record/i);
});

it("documents card checkout alongside token and USDC payments", () => {
  const docs = ["README.md", reference, ...site].map(read).join("\n");
  for (const fact of ["USDC", "x402", "$KALLIDO", "Commerce", "/api/credits/stripe/checkout", "/api/credits/stripe/status/"]) {
    expect(docs).toContain(fact);
  }
  expect(docs).toMatch(/additional (payment )?option/i);
  expect(docs).toMatch(/signed Stripe webhook/i);
  const settings = read("docs/environment-variables.md");
  for (const key of ["STRIPE_WEBHOOK_SECRET", "/api/webhooks/stripe"]) expect(settings).toContain(key);
  expect(read("server/conversion-telemetry.ts")).toMatch(/"\/api\/checkout"\s*:\s*"purchase"/);
  const routes = read("client/src/App.tsx");
  expect(routes).toMatch(/"\/billing",\s*CreditsPage/);
  expect(routes).toMatch(/path="\/checkout".*Redirect to="\/billing"/);
});

it("discovers all credit packs, card checkout aliases and allowed methods", async () => {
  const { body } = await call("/api/credits/packages");
  expect(body.payment_methods.map((o: { provider: string }) => o.provider).sort()).toEqual(["stripe", "usdc_solana"]);
  expect(body.stripe_workflow).toBeDefined();
  expect(body.packages.map((p: { records: number }) => p.records).sort((a: number, b: number) => a - b)).toEqual([100, 1000, 10000]);
  expect(JSON.stringify(body.packages)).not.toMatch(/best unit price/i);
  source = "packs-" + digest().slice(0, 11);
  const marker = "?utm_source=" + source;
  const browser = await fetch(BASE_URL + "/checkout" + marker, { redirect: "manual" });
  expect(browser.status).toBe(308);
  expect(browser.headers.get("location")).toBe("/billing");
  const path = "/api/credits/stripe/checkout";
  for (const name of ["billing", "stripe", "checkout", "payments"]) {
    const info = await call("/api/" + name);
    expect(info.status).toBe(200);
    expect(info.body.checkout.canonical_url).toContain(path);
    expect(info.body.provider).toBe("stripe");
  }
  const wrong = await call(path);
  expect(wrong.status).toBe(405);
  expect(wrong.body.error.code).toBe("method_not_allowed");
  for (const url of [path, "/api/checkout"]) expect((await call(url + marker, { body: {} })).status).toBe(401);
});

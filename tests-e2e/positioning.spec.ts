import { expect, test } from "@playwright/test";
import { fetchText } from "./support/documents";

test.use({ viewport: { width: 1280, height: 900 } });

const visible = {
  "/": [
    "Before your agent sends funds or ships a release, anchor a fingerprint of its plan on Solana."],
  "/agents": ["Hash the plan locally and keep private reasoning on your device."],
  "/for-agents": ["Anchor a digest of the stated rationale."],
  "/docs/decision-records": ["State the reason you can share. Exclude private chain-of-thought and raw prompts."],
  "/alignment": ["keep private reasoning local"],
  "/docs/trading": ["Wait for the intent record ID before releasing the order.",
    "Keep model parameters and private chain-of-thought outside public metadata."],
  "/docs/incident-events": ["An outcome without a preceding intent record can trigger a major incident review."],
  "/how-it-works": [],
};
const headings = new Map([
  ["/agents", "Add a record to your agent’s workflow."], ["/for-agents", "A recording guide for agents"],
  ["/docs/decision-records", "rationale"], ["/alignment", "Create an intent record"],
]);
for (const [path, phrases] of Object.entries(visible)) {
  test(path + " explains the public record workflow", async ({ page }) => {
    await page.goto(path);
    for (const text of phrases) await expect(page.getByText(text).first()).toBeVisible();
    const name = headings.get(path);
    if (name) await expect(page.getByRole("heading", { name, exact: true }).first()).toBeVisible();
    if (path === "/") await expect(page.getByRole("link", { name: /Check a record/ }).first()).toBeVisible();
    if (path === "/how-it-works") await expect(page.getByRole("link", { name: "Try the service →" })).toBeVisible();
  });
}

for (const [id, label, explanation] of [
  ["gap", "Intent link missing", "The agent can share its plan while keeping its private reasoning local."],
  ["incident", "Records out of order", "The outcome anchor predates the intent."],
]) {
  test("trace explains " + label, async ({ page }) => {
    const incident = id === "incident";
    const wallet = "test-wallet";
    const json = {
      agent: { wallet, name: "Dispatch" }, timeline: [], trust: null, session: null,
      report_generated_at: "2026-10-11T12:23:34Z",
      verification: { intent_anchored: incident, intent_preceded_execution: !incident,
        all_confirmed: true, session_anchored: false, outcome_anchored: true },
      verdict: { label: "Audit anomaly", status: "anomaly", checks_total: 6,
        detail: "Review record order.", checks_passed: incident ? 4 : 5 },
    };
    await page.route("**/v1/agents/" + wallet + "/trace?record_id=" + id, route => route.fulfill({ json }));
    await page.goto("/trace/" + wallet + "/" + id);
    await expect(page.getByRole("heading", { name: label, exact: true })).toBeVisible();
    await expect(page.getByText(explanation)).toBeVisible();
    if (incident) await expect(page.getByRole("heading", { name: "Decision trace" })).toBeVisible();
    else await expect(page.getByText(label, { exact: true }).and(page.locator(".ir-anomaly__k"))).toBeVisible();
  });
}

const privateInputs = ["Hash the stated rationale on your own device.",
  "Keep prompts, credentials and private chain-of-thought out of those fields."];
const documents: [string, string[], string?][] = [
  ["/", ["A decision ledger for agents", "Intend → Anchor → Act", "Keep private reasoning on your device.", "Verify a record"]],
  ["/agents", ["Keep the stated rationale on your own machine", "Keep private chain-of-thought and secrets out of submitted fields."]],
  ["/for-agents", ["Kallido operator guide", "Anchor the stated rationale before the action.",
    "Keep the file and private chain-of-thought local.", "Shareable reasons for the action.",
    "reasoning_started_at marks the start of assessment"]],
  ["/alignment", ["Decision alignment", "Keep private chain-of-thought local", "Record an intent"]],
  ["/llms.txt", privateInputs], ["/for-agents.md", privateInputs],
  ["/skill.md", [...privateInputs, "Anchor an agent's stated rationale before the action"]],
  ["/.well-known/kallido.md", ["The intent must precede the action."]],
  ["/.well-known/ai-plugin.json", ["Hash the stated rationale locally before the action.",
    "Keep private chain-of-thought on the device.", "Submit a safe name and digest to /v1/records."], "description_for_model"],
  ["/.well-known/agent.json", ["Kallido records an agent’s stated rationale", "outcome on Solana",
    "Hash files locally and keep private reasoning off the ledger."], "description"],
  ["/.well-known/mcp.json", ["Connect an agent to the Solana decision ledger.", "Use POST /mcp for JSON-RPC",
    "Send only publishable inputs."], "description"],
];

for (const [path, phrases, field] of documents) {
  test("published guidance for " + path, async ({ request }) => {
    const text = await fetchText(request, path);
    const content = field ? JSON.parse(text)[field] : text;
    for (const phrase of phrases) expect(content).toContain(phrase);
  });
}

test("browser fallback describes a private plan and a public digest", async ({ request }) => {
  const html = await fetchText(request, "/", {
    "Sec-Fetch-Mode": "navigate", "User-Agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/123.0 Safari/537.36",
    Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
  });
  for (const text of ["Kallido · Decision records on Solana", "Anchor a fingerprint of your agent’s plan before it acts.",
    "Keep private reasoning on your device."]) expect(html).toContain(text);
  for (const text of ["on-chain notary", "record and accountability layer"]) expect(html).not.toContain(text);
});

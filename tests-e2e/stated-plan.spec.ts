import { createHash } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";

const plan = { actor: "dispatch-demo", action: "Release crate 17", rationale: "The route was approved and the crate passed inspection." };
const hash = createHash("sha256").update(JSON.stringify(plan)).digest("hex");
const TX = "4TwbQsGBB6SLcJrWC9t6tQM1PpvuE75X1PWr3stFaSkaHe9vJHVvos6EQpiFXzgHhHeYts8R3iUZaUPCyGSajtry";
const detail = (id: string, rationale: string) => ({
  status: "final", record_id: id, name: "plan.json", anchored_at: "2026-10-11T12:23:34Z", hash, author: "desk",
  metadata: { rationale, action: plan.action, actor: plan.actor },
  chain: { id: "solana:x", name: "Solana", cluster: "mainnet", tx: TX, explorer_url: `https://explorer.solana.com/tx/${TX}`, status: "final" },
});

async function explorer(page: Page) {
  const items = [detail("true-plan", plan.rationale), detail("edited-plan", "Something else.")];
  await page.route("**/v1/explorer/records*", (route) => route.fulfill({ json: {
    items, next_cursor: null, query: null,
    summaries: Object.fromEntries(items.map((i) => [i.record_id, { slot: 1, channel: "api", agent: { name: "desk", wallet: "trial_0a1b2c3d4e5f" } }])),
    network: { chain_id: "solana:x", cluster: "mainnet", testnet: false, explorer: null, memo_program: "", signer_address: null, signer_url: null },
  } }));
  await page.goto("/explorer");
}

test("Explorer lists a reason only when it matches the fingerprint", async ({ page }) => {
  await explorer(page);
  await expect(page.getByTestId("row-explorer-why")).toHaveCount(1);
  await expect(page.getByTestId("row-explorer-why")).toContainText(plan.rationale);
  await expect(page.getByText("Something else.")).toHaveCount(0);
});

for (const [id, rationale, verdict] of [["true-plan", plan.rationale, /Matches fingerprint/i], ["edited-plan", "Something else.", /Label only/i]] as const) {
  test(`record page checks the stated reason: ${id}`, async ({ page }) => {
    await page.route(`**/v1/records/${id}`, (route) => route.fulfill({ json: detail(id, rationale) }));
    await page.goto(`/record/${id}`);
    await expect(page.getByTestId("text-record-why")).toHaveText(rationale);
    await expect(page.getByTestId("text-why-check")).toContainText(verdict);
  });
}

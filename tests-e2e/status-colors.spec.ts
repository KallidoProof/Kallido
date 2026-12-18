import { expect, test, type Locator } from "@playwright/test";
import { paymentPreview } from "./support/wallet";

const colors = {
  pending: ["38 100% 29%", "36 100% 62%"],
  verified: ["88 100% 22%", "75 80% 51%"],
  failed: ["335 86% 44%", "336 100% 62%"],
  warning: ["25 90% 37%", "24 100% 62%"],
};
type State = keyof typeof colors;
const states = Object.keys(colors) as State[];

async function checkColor(label: Locator, state: State, surface: number) {
  await expect(label).toBeVisible();
  await expect(label).toHaveClass(new RegExp("\\bledger-state-" + state + "\\b"));
  const expected = await label.page().evaluate(value => {
    const reference = document.createElement("i");
    reference.style.color = "hsl(" + value + ")";
    document.body.appendChild(reference);
    const normalized = getComputedStyle(reference).color;
    reference.remove();
    return normalized;
  }, colors[state][surface]);
  await expect(label).toHaveCSS("color", expected);
  return label.evaluate(el => getComputedStyle(el).color);
}

test("record and anchor labels use distinct colors on paper and dark backgrounds", async ({ page }) => {
  const layouts = ["pv-sheet", "dark pv-page"];
  const markup = states.map(state => {
    const style = "ledger-state-" + state;
    return '<div class="' + style + ' flex items-center gap-2 border border-current/30 bg-current/10 px-3 py-2">' +
      state + ' record</div><p class="' + style + ' mb-3 text-xs uppercase tracking-[0.16em]">' + state + " anchor</p>";
  }).join("");
  const body = '<!doctype html><script type="module">import "/src/index.css";</script>' +
    layouts.map(classes => '<main class="' + classes + '">' + markup + "</main>").join("");
  await page.route("**/__palette", route => route.fulfill({ contentType: "text/html", body }));
  await page.goto("/__palette");
  await expect(page.locator('style[data-vite-dev-id*="index.css"]')).toHaveCount(1);
  const observed: string[][] = [[], []];
  for (const index of [0, 1]) {
    const group = page.getByRole("main").nth(index);
    for (const state of states) {
      const row = await checkColor(group.getByText(state + " record"), state, index);
      expect(await checkColor(group.getByText(state + " anchor"), state, index)).toBe(row);
      observed[index].push(row);
    }
    expect(new Set(observed[index]).size).toBe(states.length);
  }
  states.forEach((_, i) => expect(observed[0][i]).not.toBe(observed[1][i]));
});

for (const [state, status, label] of [
  ["verified", "final", "Finalized on Solana"], ["pending", "pending", "Anchoring in progress"],
] as const) {
  test("public record renders the " + state + " paper badge", async ({ page }) => {
    const json = { status, record_id: "dispatch", name: "route.txt", anchored_at: "2026-10-11T12:23:34Z",
      hash: "b".repeat(64), metadata: {}, chain: { explorer_url: null, tx: null } };
    await page.route("**/v1/records/dispatch", request => request.fulfill({ json }));
    await page.goto("/record/dispatch");
    await checkColor(page.getByText(label, { exact: true }).locator(".."), state, 0);
  });
}

test("submission and confirmation show different payment statuses", async ({ page }) => {
  const count = await paymentPreview(page);
  await page.goto("/anchor");
  for (const [state, label] of [
    ["pending", "Waiting for blockchain confirmation..."], ["verified", "Transaction confirmed on blockchain"],
  ] as const) {
    const file = page.locator('input[type="file"]');
    await expect(file).toBeAttached();
    await file.setInputFiles({ name: "route.txt", mimeType: "text/plain", buffer: Buffer.from("North") });
    const submit = page.getByRole("button", { name: /Pay and anchor|Connect wallet to anchor/ });
    await expect(submit).toBeEnabled();
    await submit.click();
    await checkColor(page.getByText(label, { exact: true }).locator(".."), state, 1);
    if (state === "pending") await page.getByRole("button", { name: "Anchor another file" }).click();
  }
  expect(count()).toBe(2);
});

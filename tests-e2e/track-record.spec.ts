import { expect, type Page } from "@playwright/test";
import { snapshot } from "./support/score";
import { captureRecordScreens } from "./fixtures/record-screenshots";
import { test } from "./support/agent";

test.describe.configure({ mode: "default", timeout: 60_000 });
const timeout = 15_000;
const chart = (page: Page) => page.getByRole("img", { name: "Track Record history" });
const placeholder = (page: Page) => page.getByText("History starts with the first saved daily score.");
const summary = (page: Page) => page.locator("section").filter({ hasText: "Public agent profile / live evidence" }).first();
type Sample = { date: string; rank: number | null; score: number; grade: string };

async function expectChart(page: Page, size: number) {
  await expect(chart(page)).toBeVisible({ timeout });
  await expect(placeholder(page)).toHaveCount(0);
  await expect(page.getByText(size + " data points", { exact: true })).toBeVisible();
  await expect(page.getByText(/^[+-]\d+ pts$/).first()).toBeVisible();
}

test("the public score stays cached until an administrator refreshes it", async ({ agent, page }) => {
  await agent.signIn("admin");
  await agent.anchor();
  await page.goto(agent.profile);
  const card = summary(page);
  await expect(card).toBeVisible({ timeout });
  await expect(card.getByRole("heading", { name: agent.name })).toBeVisible();
  const total = page.getByText("confirmed on-chain", { exact: true }).locator("..").locator("div").first();
  const score = card.locator(".agp-score");
  await expect(score).toContainText("7");
  await expect(total).toHaveText("1");
  const actual = await agent.get<Record<string, unknown>>(agent.stats);
  const expected = {
    anchors_total: 1, active_weeks_12: 1, anchors_30d: 1, grade: "New", score: 7,
    penalties: { mismatch: 0, incidents_major: 0, incidents_minor: 0 },
    components: { recency: 0.7, tenure: 0, alignment: 0, volume: 4.4, consistency: 1.7, endorsements: 0 },
  };
  expect(actual).toMatchObject(expected);
  expect(Object.keys(actual).sort()).toEqual([...Object.keys(expected),
    "first_anchor_at", "last_anchor_at", "wallet", "rank", "updated_at"].sort());
  await agent.anchor();
  for (const refreshed of [false, true]) {
    if (refreshed) await agent.refresh();
    await page.reload();
    await expect(card).toBeVisible({ timeout });
    await expect(total).toHaveText(refreshed ? "2" : "1");
  }
  await expect(score).toContainText("10");
  await expect(card.getByText("New", { exact: true }).first()).toBeVisible();
  await captureRecordScreens(page, "profile");
});

test("refresh adds today's point and replaces the empty history", async ({ agent, page }) => {
  await agent.signIn("admin");
  await agent.anchor();
  await agent.save([{ age: 1, data: snapshot(agent.user.wallet, 40) }]);
  const history = () => agent.get<Sample[]>(agent.stats + "/history");
  const today = new Date().toISOString().slice(0, 10);
  const current = (point: Sample) => point.date.slice(0, 10) === today;
  const before = await history();
  expect(before).toHaveLength(1);
  expect(before.some(current)).toBe(false);
  await page.goto(agent.profile);
  await expect(summary(page)).toBeVisible({ timeout });
  await expect(placeholder(page)).toBeVisible();
  await expect(chart(page)).toHaveCount(0);
  await agent.refresh();
  const after = await history();
  expect(after).toHaveLength(2);
  const point = after.find(current)!;
  expect(point).toMatchObject({ grade: "New", score: 7 });
  expect(Object.keys(point).sort()).toEqual(["date", "grade", "rank", "score"]);
  await page.reload();
  await expectChart(page, 2);
});

test("ninety days render within fifteen seconds and support inspecting a sample", async ({ agent, page }) => {
  await agent.anchor();
  const series = Array.from({ length: 90 }, (_, score) => ({
    age: 89 - score, data: { ...snapshot(agent.user.wallet, score), rank: score + 1, anchors_total: 1 },
  }));
  await agent.save(series);
  expect(await agent.get<Sample[]>(agent.stats + "/history")).toHaveLength(90);
  const start = Date.now();
  await page.goto(agent.profile);
  await expect(summary(page)).toBeVisible({ timeout });
  await expect(chart(page)).toBeVisible({ timeout });
  expect(Date.now() - start).toBeLessThan(timeout);
  await expectChart(page, 90);
  await expect(page.getByText(/^\+89 pts$/)).toBeVisible();
  const bars = chart(page).locator("rect");
  await expect(bars).toHaveCount(90);
  await bars.nth(45).hover();
  await expect(page.getByRole("figure", { name: "Track Record history" }).locator("figcaption")).toBeVisible();
});

test("a public agent enters rankings after the snapshot refresh", async ({ page, agent }) => {
  await agent.signIn("admin");
  await agent.anchor();
  agent.refreshAfterCleanup = true;
  const row = page.getByRole("row").filter({ hasText: agent.name });
  const search = page.getByPlaceholder("Search by name or wallet…");
  await page.goto("/rankings");
  const response = page.waitForResponse(res => {
    const url = new URL(res.url());
    return url.pathname === "/v1/rankings" && url.searchParams.get("search") === agent.user.wallet;
  });
  await search.fill(agent.user.wallet);
  expect((await response).status()).toBe(200);
  await expect(row).toHaveCount(0, { timeout: 10_000 });
  await agent.refresh();
  await page.reload();
  await search.fill(agent.user.wallet);
  await expect(row).toBeVisible({ timeout });
  await expect(row).toContainText("1");
});

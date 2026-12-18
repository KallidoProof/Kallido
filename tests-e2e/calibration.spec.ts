import { expect } from "@playwright/test";
import { computeTrackRecord } from "../server/trackRecord";
import { test } from "./support/agent";

test.describe.configure({ timeout: 60_000 });

test("confirmation adds a timeline event and a public outcome unlocks the gap", async ({ page, agent }) => {
  await agent.signIn("owner");
  const record_id = await agent.anchor("pending", .8);
  const timeline = async (count: number) => {
    const path = "/v1/agents/" + agent.user.wallet + "/timeline";
    const feed = await agent.get<{ total: number; events: { id: string }[] }>(path);
    expect(feed.total).toBe(count);
    expect(feed.events.some(row => row.id === record_id)).toBe(count === 1);
  };
  await timeline(0);
  await page.goto(agent.profile + "/calibration");
  await expect(page.getByText("The first reported outcome will appear here.")).toBeVisible({ timeout: 10_000 });
  const gap = page.getByText("Mean confidence gap", { exact: true }).and(page.locator("dt"));
  await expect(gap).toHaveCount(0);
  await agent.confirm(record_id);
  await timeline(1);
  const response = await page.request.post("/v1/outcomes", {
    data: { visibility: "public", record_id, outcome_score: .6 },
  });
  expect(response.status()).toBe(201);
  expect((await response.json()).confidence_gap).toBeCloseTo(.2, 4);
  await page.reload();
  await expect(gap).toBeVisible({ timeout: 15_000 });
  await expect(gap.locator("..").locator("dd").first()).toContainText("0.200");
  await expect(page.locator("dt").filter({ hasText: "Bias label" }).locator("..").locator("dd").first()).toBeVisible();
});

test("only the tab receiving visibilitychange clears its pending badge", async ({ agent, context, request }) => {
  const record_id = await agent.anchor("confirmed", .8);
  await agent.save([{ age: 0, data: await computeTrackRecord(agent.user.id) }]);
  await agent.signIn("owner");
  const tabs = [await context.newPage(), await context.newPage()];
  const badges = tabs.map(tab => tab.getByText("1 record awaiting an outcome", { exact: true }));
  for (const tab of tabs) {
    await tab.clock.install();
    await tab.goto(agent.profile);
  }
  for (const badge of badges) await expect(badge).toBeVisible();
  const response = await request.post("/v1/outcomes", {
    headers: { Authorization: "Bearer " + agent.user.key }, data: { record_id, outcome_score: .5 },
  });
  expect(response.status()).toBe(201);
  await tabs[1].clock.fastForward(31_000);
  await tabs[1].evaluate(() => window.dispatchEvent(new Event("visibilitychange")));
  await expect(badges[1]).toHaveCount(0, { timeout: 10_000 });
  await expect(badges[0]).toBeVisible();
});

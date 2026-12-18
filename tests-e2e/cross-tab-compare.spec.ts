import { expect, test } from "@playwright/test";
import { mockLeaderboard } from "./fixtures/rankings";

test("shortlists are isolated across browser contexts", async ({ page, browser }) => {
  const other = await browser.newContext();
  try {
    const second = await other.newPage();
    for (const tab of [page, second]) {
      await mockLeaderboard(tab);
      await tab.goto("/rankings");
      await expect(tab.getByRole("checkbox", { name: "Compare Dispatch North" })).toBeVisible();
    }
    await page.getByRole("checkbox", { name: "Compare Dispatch North" }).click();
    await expect(page.getByText(/^1\/\d+ selected$/)).toBeVisible();
    await expect(second.locator(".ag-cmpbar")).toHaveCount(0);
  } finally {
    await other.close();
  }
});

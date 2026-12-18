import { expect, test } from "@playwright/test";
import { mockLeaderboard } from "./fixtures/rankings";
import { captureRecordScreens } from "./fixtures/record-screenshots";

test("rankings display a search field and the leading grade", async ({ page }) => {
  await mockLeaderboard(page);
  await page.goto("/rankings");
  await expect(page.getByPlaceholder("Search by name or wallet…")).toBeVisible();
  const table = page.locator("table").filter({ hasText: "Dispatch North" });
  await expect(table).toBeVisible();
  await expect(table.getByText(/Exemplary/).first()).toBeVisible();
  await captureRecordScreens(page, "rankings");
});

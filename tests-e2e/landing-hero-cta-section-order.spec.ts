import { expect, test } from "@playwright/test";
import { hero, input, register } from "./support/trial";

test.beforeEach(async ({ page }) => { await page.goto("/"); });

test("the primary trial action precedes the outlined lookup", async ({ page }) => {
  const start = hero(page);
  const lookup = page.locator('a[href="#verify-record"]').filter({ hasText: "Check a record" }).first();
  for (const control of [start, lookup]) await expect(control).toBeVisible();
  await expect(start).toHaveAttribute("href", "#free-trial");
  await expect(start).not.toHaveClass(/\bborder-input\b/);
  expect((await start.boundingBox())!.y).toBeLessThanOrEqual((await lookup.boundingBox())!.y + 4);
  const clear = "rgba(0, 0, 0, 0)";
  await expect(lookup).toHaveCSS("border-style", "solid");
  await expect(lookup).not.toHaveCSS("border-color", clear);
  await expect(lookup).toHaveCSS("background-color", clear);
});

for (const section of ["kallido", "how-it-works"]) {
  test("the registration form precedes " + section, async ({ page }) => {
    const form = page.locator("#free-trial");
    await expect(form).toBeAttached();
    await expect(input(page)).toBeVisible();
    await expect(register(page)).toBeVisible();
    expect((await form.boundingBox())!.y).toBeLessThan((await page.locator("#" + section).boundingBox())!.y);
  });
}

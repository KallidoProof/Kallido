import { expect, test } from "@playwright/test";
import { screens, tabTo } from "./support/navigation";
import { firstRecord, hero, input, key, picker, reached, register } from "./support/trial";

for (const [device, viewport] of Object.entries(screens)) {
  test.describe(device + " registration", () => {
    test.use({ viewport });
    for (const name of ["hero", "Approve a payment", "Delegate a task"]) {
      test(name + " opens the trial form", async ({ page }) => {
        await page.goto("/");
        await (name === "hero" ? hero(page) : page.getByRole("link", { name })).click();
        await reached(page);
        if (device === "mobile") expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        if (name === "Delegate a task") await firstRecord(page);
      });
    }
  });
}

test("keyboard users can correct a taken name and retry a service failure", async ({ page }) => {
  await page.setViewportSize(screens.desktop);
  const names: string[] = [];
  const replies = [
    { status: 409, json: { error: { code: "agent_name_taken", message: "Name taken" } } },
    { status: 503, json: { error: { code: "service_unavailable", message: "Service unavailable" } } },
    { status: 200, json: { api_key: key } },
  ];
  await page.route("**/v1/agents", route => {
    names.push(route.request().postDataJSON().agent_name);
    return route.fulfill(replies[names.length - 1]);
  });
  await page.goto("/");
  await hero(page).click();
  await reached(page);
  const field = input(page);
  const button = register(page);
  const alert = page.locator("#free-trial").getByRole("alert");
  await field.focus();
  await page.keyboard.type("reserved");
  for (const [name, message] of [
    ["reserved", "This name is in use. Enter a different agent name."],
    ["dispatch", "Could not register this agent. Try again later."],
  ]) {
    await page.keyboard.press("Enter");
    await expect(alert).toHaveText(message);
    await expect(alert).toHaveAttribute("role", "alert");
    await expect(alert).toBeFocused();
    await expect(field).toHaveValue(name);
    await tabTo(button, 1, true);
    if (name === "reserved") {
      await expect(field).toHaveAttribute("aria-invalid", "true");
      await expect(field).toHaveAttribute("aria-describedby", "trial-register-error");
      await tabTo(field, 1, true);
      await page.keyboard.press("ControlOrMeta+A");
      await page.keyboard.type("dispatch");
      await expect(alert).toHaveCount(0);
      await expect(field).toHaveAttribute("aria-invalid", "false");
      await tabTo(button);
    }
  }
  await page.keyboard.press("Enter");
  await expect(page.getByText(key, { exact: true })).toBeVisible();
  await expect(picker(page)).toBeVisible();
  expect(names).toEqual(["reserved", "dispatch", "dispatch"]);
});

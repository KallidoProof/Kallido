import { expect, type Page } from "@playwright/test";
import { tabTo } from "./navigation";

export const input = (page: Page) => page.getByRole("textbox", { name: "Agent name", exact: true });
export const register = (page: Page) => page.getByRole("button", { name: /Create key/ });
export const picker = (page: Page) => page.getByRole("button", { name: "Select a file to anchor" });
export const hero = (page: Page) => page.getByRole("link", { name: /Start free/ }).and(page.locator('[href="#free-trial"]')).first();
export const key = "kd_demo_dispatch";

export async function reached(page: Page, id = "free-trial") {
  await expect.poll(() => page.locator("#" + id).evaluate(el => {
    const rect = el.getBoundingClientRect();
    return rect.bottom > 0 && rect.top >= -1 && rect.top < window.innerHeight;
  }), { timeout: id === "faq" ? 4000 : 3000 }).toBe(true);
  if (id === "free-trial") await expect(input(page)).toBeVisible({ timeout: 2000 });
}

export async function firstRecord(page: Page) {
  const calls: string[] = [];
  for (const [path, json] of [
    ["agents", { api_key: key }],
    ["records", { record_id: "dispatch", record_url: "/record/dispatch", trial: { left: 9 }, chain: { tx: "sample" } }],
  ] as const) {
    await page.route("**/v1/" + path, route => {
      calls.push(path);
      return route.fulfill({ json });
    });
  }
  await input(page).focus();
  await page.keyboard.type("dispatch-agent");
  await tabTo(register(page));
  await page.keyboard.press("Enter");
  await expect(page.getByText(key, { exact: true })).toBeVisible();
  await picker(page).focus();
  await expect(picker(page)).toBeFocused();
  const chooser = page.waitForEvent("filechooser");
  await page.keyboard.press("Enter");
  await (await chooser).setFiles({ name: "route.md", mimeType: "text/markdown", buffer: Buffer.from("# Dispatch approved") });
  const send = page.getByRole("button", { name: "Anchor this file" });
  await expect(send).toBeVisible();
  await send.press("Enter");
  await expect(page.locator(".lp-result")).toBeVisible();
  await expect(page.getByText("Record ready for review")).toBeVisible();
  const section = page.locator("#free-trial");
  const open = section.getByRole("link", { name: "Open record" });
  await expect(open).toBeVisible();
  await expect(open).toHaveAttribute("target", "_blank");
  await expect(open).toHaveAttribute("href", "/record/dispatch");
  const popup = page.waitForEvent("popup");
  await open.click();
  const detail = await popup;
  await expect(detail).toHaveURL(/\/record\/dispatch$/);
  await detail.close();
  await expect(section.getByRole("link", { name: /Agent guide/ })).toBeVisible();
  expect(calls).toEqual(["agents", "records"]);
}

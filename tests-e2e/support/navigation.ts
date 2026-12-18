import { expect, type Locator, type Page } from "@playwright/test";
import { snapshot } from "./score";

export const screens = {
  desktop: { width: 1280, height: 800 },
  mobile: { width: 390, height: 844 },
};
export const crawler = { accept: "text/html", "user-agent": "Googlebot/2.1 (+http://www.google.com/bot.html)" };
export const header = (page: Page) => page.locator("header.pv-mast");
export const trial = (page: Page) => header(page).getByRole("link", { name: "Start free" });
export const toggle = (page: Page) => header(page).getByRole("button", { name: /navigation menu/i });
export const menu = (page: Page) => page.getByRole("navigation", { name: "Mobile navigation" });
export const brand = (page: Page) => header(page).getByRole("link", { name: /^Kallido( home)?$/ });

export async function tabTo(target: Locator, count = 1, reverse = false) {
  for (let i = 0; i < count; ++i) {
    await target.page().keyboard.press(reverse ? "Shift+Tab" : "Tab");
    if (i + 1 < count) await expect(target).not.toBeFocused();
  }
  await expect(target).toBeFocused();
}

export async function enterMenu(page: Page) {
  const button = toggle(page);
  await button.press("Enter");
  await expect(button).toHaveAttribute("aria-expanded", "true");
  await expect(menu(page)).toBeVisible();
}

export async function skipNavigation(page: Page, expanded = false) {
  const skip = page.getByRole("link", { name: "Skip to content", exact: true });
  const main = page.locator("#main-content");
  await expect(skip).toHaveCount(1);
  await expect(skip).toBeVisible();
  await expect(skip).toHaveAttribute("href", "#main-content");
  await expect(main).toHaveCount(1);
  await expect(main).toHaveAttribute("tabindex", "-1");
  if (expanded) {
    await enterMenu(page);
    await skip.focus();
  } else await tabTo(skip);
  await expect(skip).toBeFocused();
  if (new URL(page.url()).pathname === "/fleet") await expect(skip).toBeInViewport();
  await page.keyboard.press("Enter");
  await expect(main).toBeFocused();
  if (expanded) await expect(menu(page)).toBeHidden();
}

export async function checkClearance(page: Page, fleet: boolean) {
  const bar = fleet ? page.locator("header").first() : header(page);
  if (fleet) await expect(page.getByRole("main")).toHaveCount(1);
  const box = (await bar.boundingBox())!;
  const main = (await page.locator("#main-content").boundingBox())!;
  if (!fleet) {
    expect(box.y).toBeCloseTo(0, 0);
    expect(main.y).toBeLessThan(page.viewportSize()!.height);
  }
  expect(main.y).toBeGreaterThanOrEqual(box.y + box.height - 1);
}

const wallets = [71, 72].map(n => "0x" + n.toString(16).padStart(40, "0"));
const [account] = wallets;
export const details = [
  "/compare?wallets=" + wallets.join(","), "/agent/" + account, "/agent/" + account + "/calibration",
  "/endorsement/notice", "/endorser/" + account, "/record/review", "/record/note",
];

export async function publicData(page: Page, path: string) {
  const stub = (route: string, json: object) => page.route("**/v1/" + route, handler => handler.fulfill({ json }));
  if (path.startsWith("/record/")) {
    const record_id = path.split("/")[2];
    await stub("records/" + record_id, {
      record_id, name: "dispatch.txt", hash: "b".repeat(64), status: "pending",
      chain: { tx: null, explorer_url: null }, anchored_at: "2026-10-11T12:23:34Z",
      metadata: record_id === "review" ? { decision: "approved", risk_level: "low", action_type: "other" } : null,
    });
  } else if (path.startsWith("/compare")) {
    const agents = wallets.map((walletAddress, index) => ({
      ...snapshot(walletAddress, 10), walletAddress, agentName: "Dispatcher " + index,
      agentDescription: null, agentCategory: null, agentWebsite: null,
    }));
    await stub("agents/compare?wallets=*", { agents });
  } else if (path.startsWith("/endorser/")) {
    await stub("endorsers/" + account, {
      endorser_name: "Dispatcher", endorserWallet: account, endorsements: [],
      firstIssuedAt: null, lastIssuedAt: null, agentsEndorsed: 0, domainCount: 0, activeCount: 0, revokedCount: 0,
    });
  }
}

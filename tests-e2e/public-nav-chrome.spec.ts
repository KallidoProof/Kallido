import { expect, test } from "@playwright/test";
import {
  brand, checkClearance, details, enterMenu, header, menu, publicData, screens,
  skipNavigation, tabTo, toggle, trial,
} from "./support/navigation";

const pages = [
  "/", "/docs", "/docs/decision-records", "/docs/incident-events", "/docs/trading",
  "/agents", "/rankings", "/standard", "/alignment", "/explorer", "/how-it-works", "/for-agents",
];
const primary = [
  ["How it works", "/how-it-works"], ["Explorer", "/explorer"], ["Agents", "/rankings"], ["Standard", "/standard"], ["$KALLIDO", "/token"],
];
const developer = [
  ["Developer hub", "/developers"], ["API reference", "/docs"], ["For AI agents", "/for-agents"],
  ["Decision Records", "/docs/decision-records"], ["MCP server", "/developers#protocols"],
];

test.describe("Public pages", () => {
  test.use({ viewport: screens.desktop });
  for (const route of pages) {
    test(route + " links home and offers both footer directories", async ({ page }) => {
      await page.goto(route);
      await expect(brand(page)).toBeVisible();
      await expect(brand(page)).toHaveAttribute("href", "/");
      const footer = page.locator("footer").last();
      await footer.scrollIntoViewIfNeeded();
      for (const name of ["Records", "Developers"]) await expect(footer.getByRole("heading", { name })).toBeVisible();
      for (const name of [/Kallido Specification/i, /API Docs/i]) await expect(footer.getByRole("link", { name })).toBeVisible();
    });
  }
  for (const path of pages.concat(details)) {
    test("Tab and Enter skip the header on " + path, async ({ page }) => {
      await publicData(page, path);
      await page.goto(path);
      await skipNavigation(page);
    });
  }
  for (const [label, href] of [...primary, ["Start free", "/#free-trial"]]) {
    test("Standard header links to " + label, async ({ page }) => {
      await page.goto("/standard");
      const link = header(page).getByRole("link", { name: label, exact: true });
      await expect(link).toBeVisible();
      await expect(link).toHaveAttribute("href", href);
    });
  }
  for (const path of ["/", "/standard", "/agents"]) {
    test("Developers is the sixth keyboard stop on " + path, async ({ page }) => {
      await page.goto(path);
      const developers = page.getByRole("button", { name: "Developers menu" });
      await expect(developers).toBeVisible();
      await tabTo(developers, 6);
      await page.keyboard.press("Enter");
      const items = page.getByRole("menuitem");
      await expect(items).toHaveCount(developer.length);
      for (const [i, [text, url]] of developer.entries()) {
        await expect(items.nth(i)).toBeVisible();
        await expect(items.nth(i)).toContainText(text);
        await expect(items.nth(i)).toHaveAttribute("href", url);
      }
      await page.keyboard.press("ArrowDown");
      await expect(page.locator('[role="menuitem"]:focus')).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(items.first()).toBeHidden();
      await expect(developers).toBeFocused();
    });
  }
  test("the home header opens the developer directory by click", async ({ page }) => {
    await page.goto("/");
    await expect(page.locator('a[href="/zh"]')).toHaveCount(0);
    await header(page).getByRole("button", { name: "Developers menu" }).click();
    await expect(page.getByRole("menuitem").filter({ hasText: "Developer hub" })).toBeVisible();
    await expect(page.getByRole("menuitem")).toHaveCount(developer.length);
  });
});

for (const [size, viewport] of Object.entries(screens)) {
  test.describe(size + " skip destinations", () => {
    test.use({ viewport, contextOptions: { reducedMotion: "reduce" } });
    for (const path of ["/fleet", "/agents", "/standard"]) {
      test("the header clears the main region on " + path, async ({ page }) => {
        await page.goto(path);
        await skipNavigation(page);
        await checkClearance(page, path === "/fleet");
      });
    }
  });
}

test.describe("Mobile navigation", () => {
  test.use({ viewport: screens.mobile, contextOptions: { reducedMotion: "reduce" } });
  test("the third keyboard stop focuses the trial link", async ({ page }) => {
    await page.goto("/standard");
    await expect(brand(page)).toBeVisible();
    await expect(header(page).getByRole("navigation", { name: "Primary navigation" })).toBeHidden();
    await expect(trial(page)).toBeVisible();
    await expect(trial(page)).toHaveAttribute("href", "/#free-trial");
    await tabTo(trial(page), 3);
  });
  test("Escape restores focus to the collapsed menu button", async ({ page }) => {
    await page.goto("/standard");
    await enterMenu(page);
    await tabTo(menu(page).getByRole("link", { name: "How it works" }));
    await page.keyboard.press("Escape");
    await expect(menu(page)).toBeHidden();
    await expect(toggle(page)).toHaveAttribute("aria-expanded", "false");
    await expect(toggle(page)).toBeFocused();
  });
  test("Tab follows the directory in both directions and exits after FAQ", async ({ page }) => {
    await page.goto("/standard");
    await enterMenu(page);
    const button = toggle(page);
    await expect(button).toHaveAttribute("aria-label", "Close navigation menu");
    await expect(button).toBeFocused();
    const expected = [...primary, ...developer, ["Interactive demo", "/demo"], ["Metrics", "/explorer?tab=metrics"],
      ["Alignment", "/alignment"], ["FAQ", "/#faq"]];
    const links = menu(page).getByRole("link");
    await expect(links).toHaveCount(expected.length);
    await tabTo(links.first());
    await tabTo(button, 1, true);
    for (const [index, [name, path]] of expected.entries()) {
      const current = links.nth(index);
      await expect(current).toHaveText(name);
      await expect(current).toHaveAttribute("href", path);
      await tabTo(current);
    }
    await page.keyboard.press("Tab");
    await expect(menu(page).locator(":focus")).toHaveCount(0);
  });
  test("skipping collapses the menu before focusing the content", async ({ page }) => {
    await page.goto("/agents");
    await skipNavigation(page, true);
    await checkClearance(page, false);
  });
});

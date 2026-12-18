import { expect, test, type Locator } from "@playwright/test";
import { brand, crawler, header, menu, screens, toggle, trial } from "./support/navigation";

test.use({ viewport: screens.mobile });

async function fits(...elements: Locator[]) {
  for (const el of elements) {
    await expect(el).toBeVisible();
    const bounds = (await el.boundingBox())!;
    expect(bounds.x).toBeGreaterThanOrEqual(-1);
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(screens.mobile.width + 1);
  }
}

for (const [route, surface] of [["/standard", "paper"], ["/agents", "dark"]]) {
  for (const bot of [true, false]) {
    test((bot ? "Crawler" : "Interactive") + " controls fit " + route, async ({ page, request }) => {
      if (bot) {
        const response = await request.get(route, { headers: crawler });
        expect(response.status()).toBe(200);
        const body = await response.text();
        expect(body).toContain('class="pv-mast');
        await page.route("**" + route, handler => handler.fulfill({ body, contentType: "text/html" }));
      }
      expect((await page.goto(route))?.status()).toBe(200);
      const bar = header(page);
      const nav = bar.getByRole("navigation", { name: "Primary navigation" });
      await expect(bar).toHaveAttribute("data-brand-surface", surface);
      await fits(bar, brand(page), trial(page));
      if (bot) {
        await expect(nav.getByRole("link", { name: "Standard" })).toBeHidden();
        await expect(nav.getByRole("link", { name: "Start free" })).toBeVisible();
      } else {
        await expect(nav).toBeHidden();
        await fits(toggle(page), bar.getByRole("button", { name: /Switch to .* theme/ }));
        await toggle(page).click();
        await fits(menu(page));
        await expect(menu(page).getByRole("link", { name: "Standard" })).toBeVisible();
      }
      const footer = page.locator("footer.pv-colophon");
      const grid = footer.locator(bot ? ".public-site-footer-grid" : ".pv-footer__in");
      await fits(footer, grid);
      expect(await grid.evaluate(el => getComputedStyle(el).gridTemplateColumns.split(" ").length)).toBe(2);
      const width = (await grid.boundingBox())!.width;
      const intro = grid.locator(bot ? ".public-site-footer-about" : ":scope > :first-child");
      const span = (await intro.boundingBox())!.width;
      if (bot) {
        expect(span).toBeCloseTo(width, 0);
        await expect(footer.locator(".public-site-footer-bottom")).toHaveCSS("flex-direction", "column");
      } else {
        expect(span).toBeGreaterThan(width / 2);
        await fits(footer.locator(".pv-footer__base"));
      }
    });
  }
}

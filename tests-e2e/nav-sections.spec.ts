import { expect, test } from "@playwright/test";
import { header, screens, trial } from "./support/navigation";
import { input, reached } from "./support/trial";

for (const [size, viewport] of Object.entries(screens)) {
  test.describe(size + " landing sections", () => {
    test.use({ viewport });
    test("Start free scrolls the name field into view", async ({ page }) => {
      await page.goto("/");
      const start = trial(page);
      await expect(start).toBeVisible();
      await expect(start).toHaveAttribute("href", "/#free-trial");
      await start.click();
      await reached(page);
      await expect(input(page)).toBeInViewport({ timeout: 3000 });
    });
    for (const id of ["faq", "how-it-works"]) {
      test("visitors can reach " + id, async ({ page }) => {
        if (size === "mobile") {
          await page.goto("/#" + id);
        } else {
          await page.goto("/");
          if (id === "faq") {
            const faq = page.locator("footer").getByRole("link", { name: "FAQ", exact: true });
            await expect(faq).toHaveAttribute("href", "/#faq");
            await page.goto("/standard");
            await faq.click();
            await expect(page).toHaveURL(/\/#faq$/);
          } else {
            const guide = header(page).getByRole("link", { name: "How it works" });
            await expect(guide).toBeVisible();
            await expect(guide).toHaveAttribute("href", "#how-it-works");
            await guide.click();
          }
        }
        await reached(page, id);
      });
    }
  });
}

import { expect, test } from "@playwright/test";
import { funnel, stats } from "./support/campaigns";

test("the largest campaign loss excludes sources with fewer than ten visitors", async ({ page }) => {
  await page.route("**/api/admin/**", route => route.fulfill({ status: 403, json: { error: { code: "forbidden" } } }));
  for (const [path, json] of Object.entries({
    "/api/auth/me": { isAdmin: true, walletAddress: "0x" + "0".repeat(39) + "7" },
    "/api/admin/conversion-funnel": funnel, "/v1/stats": stats,
    "/v1/health": { status: "healthy", uptime_seconds: 100, components: {} },
  })) await page.route("**" + path, route => route.fulfill({ json }));
  await page.goto("/admin");
  const section = page.locator(".adm-review").filter({ hasText: "Campaign source comparison" }).last();
  for (const text of ["Campaign source comparison", "min. 10 entry visitors", "direct / unknown"]) {
    await expect(section.getByText(text, { exact: true }).first()).toBeVisible();
  }
  const rows = section.locator("tbody tr");
  await expect(rows).toHaveCount(3);
  const insufficient = "Insufficient entry sample (9 / 10)";
  for (const [source, expected] of [
    ["newsletter", "Primary CTA → Registered (4/8 converted in order, 50% drop)"],
    ["direct / unknown", "Scenario → Primary CTA (10/12 converted in order, 17% drop)"],
    ["pilot", insufficient],
  ]) {
    const row = rows.filter({ hasText: source });
    await expect(row).toContainText(expected);
    if (source === "pilot") await expect(row.locator("td").last()).toHaveText(insufficient);
  }
  await expect(section.getByText("Largest qualifying campaign drop: newsletter — Primary CTA → Registered (4 converted in order / 8 starting, 50% drop)")).toBeVisible();
});

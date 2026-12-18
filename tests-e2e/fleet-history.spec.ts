import { expect, test, type Page } from "@playwright/test";

const prompt = "Enter a prefix or fleet slug to see public members.";
const modes = {
  org: { label: "Wallet prefix", sample: "7xKXtg2C", invalid: "0Ol",
    warning: "Enter the first 4–44 characters of a Solana address, then select View fleet." },
  fleet: { label: "Fleet name", sample: "North-Line", invalid: "bad_slug",
    warning: "Enter a fleet slug of 3–60 letters, digits and internal hyphens. Then select View fleet." },
};
type Mode = keyof typeof modes;
const field = (page: Page) => page.getByRole("textbox", { name: "Fleet identifier" });
const search = (page: Page) => page.getByRole("button", { name: /View fleet/ });
const mode = (page: Page, key: Mode) => page.getByRole("button", { name: modes[key].label });
// Slugs are case-insensitive; Solana addresses are not.
const value = (key: Mode) => key === "fleet" ? modes[key].sample.toLowerCase() : modes[key].sample;
const path = (key: Mode, raw = value(key)) => "/fleet?" + key + "=" + raw;

async function observe(page: Page) {
  const queries: URLSearchParams[] = [];
  await page.route("**/v1/fleets/alignment?*", route => {
    const query = new URL(route.request().url()).searchParams;
    queries.push(query);
    const slug = query.get("fleet");
    const selection = slug ? { fleet_slug: slug, fleet_name: slug } : { org_prefix: query.get("org") };
    const fleet = { alignment_rate: null, fleet_score: null, avg_alignment_score: null, score_formula: "Demo",
      total_anchors: 0, agent_count: 0, linked_within_1h: 0, linked_count: 0,
      mismatch_count: 0, flagged_mismatch_count: 0, pending_count: 0 };
    return route.fulfill({ json: { ...selection, fleet, agents: [] } });
  });
  return queries;
}

async function selected(page: Page, key: Mode, raw = value(key)) {
  await expect(field(page)).toHaveValue(raw);
  await expect(mode(page, key)).toHaveClass(/bg-muted/);
  await expect(page.locator("#fleet-link-validation")).toHaveCount(0);
  const summary = page.locator(".fl-summary__id");
  await expect(summary.locator(".fl-summary__name")).toHaveText(value(key) + (key === "org" ? "…" : ""));
  if (key === "org") await expect(summary.locator(".fl-mono-s")).toHaveCount(0);
  else await expect(summary.locator(".fl-mono-s")).toHaveText(value(key));
}

for (const key of ["org", "fleet"] as const) {
  for (const raw of new Set([value(key), modes[key].sample])) {
    test("direct lookup preserves " + raw + " and normalizes the request", async ({ page }) => {
      const queries = await observe(page);
      await page.goto(path(key, raw));
      await selected(page, key, raw);
      expect(queries[0].get(key)).toBe(value(key));
    });
  }
  for (const raw of ["", modes[key].invalid]) {
    test("invalid " + path(key, raw) + " waits for correction", async ({ page }) => {
      const queries = await observe(page);
      await page.goto(path(key, raw));
      await expect(field(page)).toHaveValue(raw);
      await expect(mode(page, key)).toHaveClass(/bg-muted/);
      await expect(page.getByRole("alert").filter({ hasText: modes[key].warning })).toBeVisible();
      await expect(search(page)).toBeDisabled();
      expect(queries).toHaveLength(0);
      await field(page).fill(value(key));
      await expect(search(page)).toBeEnabled();
      await field(page).press("Enter");
      await expect(page).toHaveURL(path(key));
      await selected(page, key);
      expect(queries).toHaveLength(1);
    });
  }
}

test("history restores the empty form, prefix and registered name", async ({ page }) => {
  await observe(page);
  await page.goto("/fleet");
  await expect(page.getByText(prompt)).toBeVisible();
  for (const key of ["org", "fleet"] as const) {
    if (key === "fleet") await mode(page, key).click();
    await field(page).fill(value(key));
    await search(page).click();
    await expect(page).toHaveURL(path(key));
    await selected(page, key);
  }
  await page.goBack();
  await expect(page).toHaveURL(path("org"));
  await selected(page, "org");
  await page.goBack();
  await expect(page).toHaveURL("/fleet");
  await expect(field(page)).toHaveValue("");
  await expect(page.getByText(prompt)).toBeVisible();
  for (const key of ["org", "fleet"] as const) {
    await page.goForward();
    await expect(page).toHaveURL(path(key));
    await selected(page, key);
  }
});

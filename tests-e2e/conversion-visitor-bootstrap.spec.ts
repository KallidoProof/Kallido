import { expect, test, type Request } from "@playwright/test";
import { hero, input, key, register } from "./support/trial";

for (const registration of [true, false]) {
  const action = registration ? "registration" : "hero click";
  test(action + " waits for visitor setup before sending cookies", async ({ page }) => {
    // Visitor setup gives up after 1.5 s; hold that limit so a slow machine does not decide the result.
    await page.addInitScript(() => { AbortSignal.timeout = () => new AbortController().signal; });
    const setup = "**/api/conversion-visitor";
    const seen: Request[] = [];
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    await page.route(setup, async route => {
      await gate;
      await route.continue();
    });
    const target = registration ? "**/v1/agents" : "**/api/conversion-events**";
    await page.route(target, route => {
      seen.push(route.request());
      return route.fulfill(registration ? { json: { api_key: key } } : { status: 202, json: {} });
    });
    const pending = page.waitForRequest(setup);
    try {
      await page.goto(registration ? "/" : "/?utm_source=partner%20blog&utm_medium=social&email=private%40example.com");
      await pending;
      if (registration) {
        await input(page).fill("dispatch");
        await register(page).click();
        await expect(page.getByRole("button", { name: /Registering/ })).toBeDisabled();
      } else {
        await hero(page).click();
        await expect(page).toHaveURL(/#free-trial$/);
      }
      expect(seen).toHaveLength(0);
    } finally {
      release();
    }
    const match = () => seen.find(request => {
      const body = request.postDataJSON();
      return registration || (body.event === "cta_clicked" && body.cta === "hero_free_trial");
    });
    await expect.poll(() => Boolean(match())).toBe(true);
    expect(await match()!.headerValue("cookie")).toContain("kallido_visitor=");
    if (registration) {
      await expect(page.getByText(key, { exact: true })).toBeVisible();
      expect(seen).toHaveLength(1);
    } else {
      const url = new URL(match()!.url());
      expect(url.searchParams.get("utm_source")).toBe("partner blog");
      for (const field of ["email", "utm_medium"]) expect(url.href).not.toContain(field);
    }
  });
}

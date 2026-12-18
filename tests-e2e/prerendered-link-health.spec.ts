import { expect, test } from "@playwright/test";
import { fetchText, internalLinks, site, staticPage } from "./support/documents";
import { crawler, tabTo } from "./support/navigation";

const guide = "/for-agents";
const catalog = [
  { path: guide, title: "Kallido", nav: ["standard", "Standard"],
    links: ["/", "/standard", "/for-agents.md", "/agents", "/alignment", "/docs", "/rankings"],
    copy: ["Operator guide in Markdown", "kallido.xyz/for-agents.md", "kallido.xyz/docs", "kallido.xyz/rankings", "kallido.xyz/alignment"] },
  { path: "/fleet", title: "Fleet alignment", nav: ["alignment", "Alignment"],
    links: ["/", "/alignment", guide], copy: ["kallido.xyz/for-agents"] },
  { path: "/alignment", title: "Decision alignment", links: ["/", "/fleet", guide],
    copy: ["fleet dashboard", "Operator guide", "kallido.xyz/fleet", "kallido.xyz/for-agents"] },
  { path: "/agents", title: "Connect an agent to Kallido",
    links: [guide, "/docs", "/rankings", "/skill.md", "/.well-known/mcp.json"], copy: [site + "/mcp"] },
];

for (const { path, title, links, nav, copy } of catalog) {
  test.describe("Published HTML " + path, () => {
    let html: string;
    test.beforeAll(async ({ request }) => {
      html = await fetchText(request, path, path === "/agents" ? crawler : undefined);
    });

    test("includes the expected content and canonical navigation", () => {
      expect(html.length).toBeGreaterThan(500);
      for (const text of [title, "Kallido", ...copy]) expect(html).toContain(text);
      if (path === "/agents") {
        expect(internalLinks(html).has("/mcp")).toBe(false);
        return;
      }
      const bar = html.match(/<header class="pv-mast[^]*?<\/header>/)?.[0];
      expect(bar).toBeDefined();
      expect(html).toMatch(/href="https:\/\/kallido\.xyz\/?"/);
      if (nav) expect(bar).toContain('<a href="' + site + '/' + nav[0] + '">' + nav[1] + '</a>');
      if (path !== guide) {
        expect(bar).toContain('<a class="pv-nav__brand" href="' + site + '/">');
        expect(bar).toMatch(/<img[^>]+alt="Kallido"/);
      }
    });

    for (const link of links) {
      test("serves " + link, async ({ request }) => {
        if (path === "/agents") expect(internalLinks(html).has(link)).toBe(true);
        await fetchText(request, link);
      });
    }
    test("all discovered internal pages respond successfully", async ({ request }) => {
      const found = [...internalLinks(html)].filter(staticPage);
      expect(found.length).toBeGreaterThan(0);
      for (const target of found) await fetchText(request, target);
    });
  });
}

test.describe("Guide keyboard access", () => {
  test.use({ userAgent: crawler["user-agent"] });
  test("skip link moves from the first child to the guide and its first link", async ({ page }) => {
    const response = await page.goto(guide, { waitUntil: "domcontentloaded" });
    expect(response?.status()).toBe(200);
    expect(response?.headers()["content-type"]).toContain("text/html");
    const skip = page.getByRole("link", { name: "Skip to main content", exact: true });
    const main = page.locator("main#main-content");
    await expect(page.locator("body > :first-child")).toHaveAttribute("class", "agent-guide-skip");
    await expect(skip).toHaveClass("agent-guide-skip");
    await expect(skip).toHaveAttribute("href", "#main-content");
    await expect(page.locator("#main-content")).toHaveCount(1);
    await expect(main).toHaveAttribute("tabindex", "-1");
    await tabTo(skip);
    await expect(skip).toBeVisible();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/\/for-agents#main-content$/);
    await expect(main).toBeFocused();
    await tabTo(main.getByRole("link").first());
  });
});

const title = "Kallido Specification | Decision Records";
const description = "Recording rules for agent intent, action and outcome. Check ordering, verify hashes and link entries on Solana.";
const url = site + "/standard";
test.describe("Specification metadata", () => {
  let html: string;
  test.beforeAll(async ({ request }) => { html = await fetchText(request, "/standard", crawler); });

  test("Open Graph and search previews agree", () => {
    for (const tag of [
      '<link rel="canonical" href="' + url + '">', "<title>" + title + "</title>",
      '<meta name="description" content="' + description + '">',
    ]) expect(html).toContain(tag);
    for (const [field, content] of Object.entries({ title, description, url })) {
      expect(html).toContain('<meta property="og:' + field + '" content="' + content + '">');
    }
  });

  test("contact links have the same spelling and target in both views", async ({ page }) => {
    const contact = html.match(/<p>Contact:[^]*?<\/p>/)?.[0];
    const links = [...(contact ?? "").matchAll(/<a href="([^"]+)">([^<]+)<\/a>/g)];
    expect(links.length).toBeGreaterThanOrEqual(2);
    expect(links[1].slice(1)).toEqual(["https://x.com/kallidoproof", "@kallidoproof"]);
    expect(html).not.toMatch(/@kallido(?!proof\b|\/)/i);
    await page.goto("/standard");
    const link = page.locator("#contribute p").filter({ hasText: "Contact:" }).getByRole("link").nth(1);
    await expect(link).toBeVisible();
    await expect(link).toHaveText(links[1][2]);
    await expect(link).toHaveAttribute("href", links[1][1]);
  });

  test("structured data describes the article and the two breadcrumb positions", () => {
    const scripts = html.matchAll(/<script\s+type="application\/ld\+json">([^]*?)<\/script>/gi);
    const entries = Array.from(scripts, match => JSON.parse(match[1]) as Record<string, unknown>);
    const crumbs = ["Home", "Technical Specification"].map((name, i) => ({
      name, "@type": "ListItem", position: i + 1, item: i ? url : site,
    }));
    for (const [type, fields] of Object.entries({
      Article: { headline: title, url, mainEntityOfPage: url }, BreadcrumbList: { itemListElement: crumbs },
    })) expect(entries.find(row => row["@type"] === type)).toMatchObject({ "@context": "https://schema.org", ...fields });
  });
});

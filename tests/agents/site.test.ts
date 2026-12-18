import { get } from "node:http";
import { afterAll, expect, it } from "vitest";
import { PUBLIC_PRIMARY_NAV, PUBLIC_PRIMARY_CTA, PUBLIC_MORE_NAV, PUBLIC_FOOTER_COLUMNS } from "@shared/public-site";
import { BASE_URL, call, digest } from "../support";
import { prepare, tag } from "./fixtures";
import { pool } from "../../server/db";

prepare();
const campaign = tag();
afterAll(async () => {
  await pool.query("DELETE FROM visits WHERE utm_source=$1", [campaign]);
  await pool.query("DELETE FROM conversion_events WHERE utm_source=$1", [campaign]);
});
const tagged = (path: string) => path + "?utm_source=" + campaign;
const root = /<div id="root">\s*<\/div>/;
async function page(path: string) {
  const response = await call<string>(tagged(path), { headers: { "User-Agent": "Googlebot", Accept: "text/html" } });
  expect(response.status).toBe(200);
  expect(response.body).not.toMatch(root);
  return response.body;
}

it.each([["/fleet", "Fleet alignment"], ["/alignment", "Decision alignment"], ["/for-agents", "Kallido operator guide"]])(
  "serves interactive navigation and readable documents without fetch metadata on %s", async (path, title) => {
    const headers = { "User-Agent": "Mozilla/5.0", Accept: "text/html" };
    const browser = await call<string>(tagged(path), { headers: { ...headers, "Sec-Fetch-Mode": "navigate" } });
    expect(browser.status).toBe(200);
    expect(browser.body).toMatch(root);
    // Fetch supplies Sec-Fetch-Mode even when callers omit it.
    const html = await new Promise<string>((resolve, reject) => {
      get(BASE_URL + tagged(path), { headers }, response => {
        const parts: Buffer[] = [];
        response.on("data", piece => parts.push(piece));
        response.on("end", () => resolve(Buffer.concat(parts).toString()));
      }).on("error", reject);
    });
    expect(html).toContain(title);
    if (path === "/fleet") expect(html).toContain("Select a group");
    expect(html).not.toMatch(root);
  },
);

it.each(["/", "/standard", "/agents", "/for-agents", "/alignment", "/fleet"])(
  "exposes working destinations, typography and public branding to crawlers on %s", async path => {
    const html = await page(path);
    expect(html).not.toMatch(/\p{Script=Han}/u);
    for (const phrase of [["multi","vers","x"], ["prove","before","act",".com"]])
      expect(html.toLowerCase()).not.toContain(phrase.join(""));
    for (const word of ["pv-mast", "pv-colophon", 'data-brand-palette="ledger"', "Libre Baskerville|DM Sans|IBM Plex Mono",
      "/favicon.svg", "/favicon-32.png", "family=Libre+Baskerville"]) expect(html).toContain(word);
    if (["/standard", "/agents", "/alignment", "/fleet"].includes(path)) {
      const paper = path === "/standard";
      expect(html).toContain('data-brand-surface="' + (paper ? "paper" : "dark") + '"');
      expect(html).toContain('data-brand-logo="' + (paper ? "light" : "dark") + '"');
      expect(html).toContain(paper ? "/logo-on-light.svg" : "/logo.svg");
      expect(html).toContain("--pv-paper: #F2F1EC");
      expect(html).toContain("--pv-accent: #C8F03C");
    }
    const links = [...html.matchAll(/<a [^>]*href="([^"]+)"[^>]*>([^<]+)<\/a>/g)].map(([, href, label]) => {
      const url = new URL(href, BASE_URL);
      return { label, href: url.pathname + url.search + url.hash };
    });
    for (const item of [...PUBLIC_PRIMARY_NAV, ...PUBLIC_MORE_NAV, PUBLIC_PRIMARY_CTA]) expect(links).toContainEqual(item);
    for (const column of PUBLIC_FOOTER_COLUMNS) for (const item of column.links) expect(links).toContainEqual(item);
  },
);

it("matches the eight published FAQ answers to visible text and distinguishes manual and automated workflows", async () => {
  const home = await page("/");
  const faq = [...home.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)]
    .map(match => JSON.parse(match[1])).find(schema => schema["@type"] === "FAQPage");
  expect(faq.mainEntity).toHaveLength(8);
  for (const question of faq.mainEntity)
    expect(home).toContain(question.name + "</dt><dd>" + question.acceptedAnswer.text + "</dd>");
  for (const phrase of ["receives the digest", "file stays on your device", "explorer link", "MCP server guide"])
    expect(home).toContain(phrase);
  const manual = await page("/anchor");
  expect(manual).toContain("automated workflow");
  expect(manual).toContain("/agents");
  const agents = await page("/agents");
  for (const topic of ["Connect an agent", "MCP tools by task", "single file"]) expect(agents).toContain(topic);
});

it("keeps agent discovery and payment instructions linked to current rates", async () => {
  const mcp = await call("/.well-known/mcp.json");
  expect(mcp.body.integrations.github_action).toBe("https://github.com/KallidoProof/Kallido/tree/main/github-action");
  expect(mcp.body.integrations.github_action_note).toMatch(/not yet published/);
  expect((await call("/.well-known/ai-plugin.json")).status).toBe(200);
  expect((await call("/v1/commerce/openapi.json")).body.paths["/mcp"].post.description).toContain("kallido://spec/v1");
  for (const route of ["/llms.txt", "/llms-full.txt"])
    expect((await call<string>(route)).body).toMatch(/Python SDK.*JavaScript SDK.*GitHub Action.*not yet published/);
  const pricing = "/v1/pricing";
  expect((await call("/v1/trial")).body.payment.prepaid_credits.price).toContain(pricing);
  const packages = (await call("/api/credits/packages")).body;
  expect(packages.pricing_url).toContain(pricing);
  expect(packages.packages.length).toBeGreaterThan(0);
  for (const item of packages.packages) {
    expect(item.price_per_record).toContain(pricing);
    expect(item.price_per_record).toContain("current live rate");
  }
  for (const [path, body] of [["/v1/records", { hash: digest(), name: "order.csv" }], ["/v1/records/batch", { records: [] }]] as const) {
    const reply = await call(path + "?utm_source=" + campaign, { body });
    expect([401,402]).toContain(reply.status);
    const json = JSON.stringify(reply.body);
    if (/"(options|accepts)"/.test(json)) {
      expect(json).toContain(pricing);
      expect(json).not.toMatch(/\$0\.01\b|0\.01\s*USDC/i);
    }
    if (json.includes('"accepts"')) {
      expect(json).toContain("pricing_url");
      expect(json).toContain("current live rate");
    }
  }
});

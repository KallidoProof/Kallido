import { existsSync, readFileSync, readdirSync } from "node:fs";
import React, { createElement as element } from "react";
import { renderToStaticMarkup as render } from "react-dom/server";
import { Router } from "wouter";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { PUBLIC_PRIMARY_CTA, PUBLIC_FOOTER_COLUMNS } from "@shared/public-site";
import { PublicSiteHeader, PublicSiteFooter } from "@/components/public-site-chrome";
import { StatusIndicator } from "@/components/status-indicator";

const read = (file: string) => readFileSync(file, "utf8");
const page = (name: string) => read("client/src/pages/" + name + ".tsx");
const assets = "dist/public/assets/";
const styles = existsSync(assets)
  ? readdirSync(assets).filter(name => name.endsWith(".css")).map(file => read(assets + file)).join("\n")
  : read("client/src/index.css") + read("client/src/styles/kallido.css");

beforeAll(() => { vi.stubGlobal("React", React); });
afterAll(() => { vi.unstubAllGlobals(); });

it("renders matching trial actions and footer destinations in the React navigation", () => {
  for (const route of ["/agents", "/alignment", "/standard"]) {
    const html = render(element(Router, { ssrPath: route, children: element(PublicSiteHeader) }));
    expect(html).toContain('data-brand-surface="' + (route === "/standard" ? "paper" : "dark") + '"');
    expect(html).toContain("pv-nav-wide");
    expect(html.split('href="' + PUBLIC_PRIMARY_CTA.href + '"')).toHaveLength(3);
    expect(html.split(PUBLIC_PRIMARY_CTA.label)).toHaveLength(3);
  }
  const footer = render(element(PublicSiteFooter));
  for (const section of PUBLIC_FOOTER_COLUMNS) for (const { href, label } of section.links)
    expect(footer).toContain('href="' + href + '">' + label + "</a>");
  expect(read("client/index.html")).toContain('/favicon.svg?v=kd2" type="image/svg+xml"');
});

it("styles both accessible text and badges with four distinct colors in each theme", () => {
  const css = styles.replace(/\s+/g, "");
  for (const font of ["DMSans", "IBMPlexMono", "LibreBaskerville"]) expect(css).toContain(font);
  for (const token of ["--primary:88100%22%", "--background:5019%94%", ".pv-nav-wide", ".pv-colophon", "min-width:768px"])
    expect(css).toContain(token);
  const colors = [new Set<string>(), new Set<string>()];
  for (const status of ["pending", "verified", "warning", "failed"] as const) {
    const token = "ledger-state-" + status;
    const matches = [...css.matchAll(new RegExp("--status-" + status + ":([^;}]+)", "g"))];
    for (const [theme, palette] of colors.entries()) palette.add(matches[theme][1]);
    expect(css.split("." + token + "{").some(rule => rule.split("}")[0].includes("color:hsl(var(--status-" + status + "))"))).toBe(true);
    for (const options of [{ as: "p" }, { badgeVariant: "outline" }] as const) {
      const markup = render(element(StatusIndicator, { ...options, status, "aria-live": "polite", className: "state" }, "Queue"));
      expect(markup).toContain(token);
      expect(markup).toContain('aria-live="polite"');
      expect(markup).toContain("Queue</" + ("as" in options ? "p" : "div") + ">");
    }
  }
  for (const palette of colors) expect(palette.size).toBe(4);
});

it("keeps page status labels on the shared indicator and preserves specialized palettes", () => {
  const permitted = new Map([["agent-calibration",1], ["endorser-profile",2], ["settings",3]]);
  for (const name of readdirSync("client/src/pages").filter(file => file.endsWith(".tsx"))) {
    const key = name.slice(0,-4);
    const source = page(key);
    const usages = source.match(/(?<![\w-])(?:ledger-state-|status-|ledger-tag--)(?:verified|failed|pending|warning)\b/g) ?? [];
    const raw = source.split("\n").filter(line => /className=.*\b(Verified|Pending|Warning|Failed|Down|Degraded)\b/.test(line)
      && /\b(text|bg|border)-(green|emerald|lime|teal|amber|yellow|orange|red|rose|pink)-\d+/.test(line));
    expect(raw.length + usages.length, name).toBeLessThanOrEqual(permitted.get(key) ?? 0);
  }
  const overview = page("fleet-overview");
  for (const [color, state] of [["red","failed"], ["green","verified"], ["orange","warning"]])
    expect(overview).toContain(color + ': "' + state + '"');
  expect(page("record")).toMatch(/isVerified\s*\?\s*"verified".*isFailed\s*\?\s*"failed".*"pending"/);
  for (const name of ["anchor", "dashboard", "admin", "endorsement-detail", "endorser-profile", "fleet"])
    expect(page(name)).toContain("StatusIndicator");
});

it("uses focus for calibration updates and leaves statistics free of polling or manual refresh", () => {
  const profile = page("agent-profile");
  const query = profile.slice(profile.indexOf('queryKey: ["/v1/calibration"')).split("});")[0];
  expect(query).toMatch(/staleTime:\s*30\s*\*\s*1000/);
  expect(query).toMatch(/refetchOnWindowFocus:\s*true/);
  const admin = page("admin");
  const hook = admin.match(/function useOperatorQuery[\s\S]*?\n\}/)?.[0];
  expect(hook).toBeDefined();
  expect(hook).not.toContain("refetchInterval");
  expect(admin).toMatch(/useOperatorQuery.*\("\/api\/admin\/stats"/);
  expect(admin).not.toMatch(/refresh data|auto-refreshes every/i);
});

it("limits responsive summary telemetry to documented dimensions and binds registration to click and Enter", () => {
  const source = page("fleet-overview");
  const doc = read("docs/fleet-record-summary-analytics.md");
  for (const text of ["outcome: success", "outcome: failure", "attempt: initial", "attempt: retry", "/fleet/overview"])
    expect(doc).toContain(text);
  const events = [...source.matchAll(/trackEvent\("(fleet\.summary\.\w+)",\s*\{([^}]+)\}/g)];
  expect(events).toHaveLength(3);
  for (const [, name, fields] of events) {
    expect(doc).toContain(name);
    expect(fields).toContain('location: "fleet_overview"');
    expect(fields).not.toMatch(/wallet|_id/);
    if (name.endsWith("loaded")) expect(fields).toMatch(/outcome: "(success|failure)"[\s\S]*attempt/);
  }
  expect(source).toMatch(/getFleetRecordSummaryAttempt\(.*fetchFailureCount/);
  expect(source).toMatch(/grid-cols-2[^"]*sm:grid-cols-4/);
  expect(source).toContain("sm:max-w-2xl");
  const landing = page("landing");
  expect(landing).toMatch(/useAgentCtaExposure.*"trial_register"/);
  expect(landing).toMatch(/ref=\{trialRegisterCtaRef\}[\s\S]{0,300}onClick=\{submitTrialRegistration\}/);
  expect(landing).toMatch(/"Enter".{0,80}submitTrialRegistration\(/);
});

it("links both audiences to MCP and keeps documentation free of fixed unit prices", () => {
  for (const source of [page("landing"), page("agents")]) expect(source).toMatch(/href="\/mcp"[^>]*>MCP Server/);
  expect(page("anchor")).toContain('href="/agents"');
  expect(page("agents")).toContain('href="/anchor"');
  const incidents = page("docs-incident-events");
  expect(incidents).toContain("off-chain relayer");
  expect(incidents).not.toMatch(/msg\.sender\s*==\s*kallidoIncidentsContract|onIncident\(\) fires/);
  for (const path of ["README.md", "python-sdk/README.md", "github-action/README.md", "docs/x402.md", "docs/agent-integration.md",
    "client/index.html", "server/prerender.ts", ...readdirSync("server/mcp").map(name => "server/mcp/" + name), "server/credits.ts",
    ...["content","agents","acp","records-write","helpers","credits"].map(name => "server/routes/" + name + ".ts"),
    ...["for-agents","agents","landing","docs-incident-events","docs"].map(name => "client/src/pages/" + name + ".tsx")])
    expect(read(path), path).not.toMatch(/\$0\.01\b|0\.01\s*(?:USDC|(?:\/|per)\s*(?:record|anchor))/i);
});

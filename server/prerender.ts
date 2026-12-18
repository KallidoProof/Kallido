import { isAddressText } from "@shared/chain-format";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { PvIcon } from "../client/src/components/pv/icons";
import { homeFaq, faqStructuredData } from "../client/src/lib/home-faq";
import { BATCH_RECORD_LIMIT } from "./limits";
import type { Request, Response, NextFunction } from "express";
import { db } from "./db";
import { anchors, users } from "@shared/schema";
import { eq, sql } from "drizzle-orm";
import { logger } from "./logger";
import { getAnchorPriceUsd } from "./pricing";
import { getLeaderboard, computeTrackRecordByWallet, getGrade } from "./trackRecord";
import { publicReadRateLimiter } from "./reliability";
import { getTxExplorerUrl } from "./blockchain";
import { publicRecordStatus } from "./finality";
import { CANONICAL_PUBLIC_ORIGIN } from "./publicOrigin";
import { PUBLIC_SITE_NAME, PUBLIC_PRIMARY_NAV, PUBLIC_PRIMARY_CTA,
  PUBLIC_MORE_NAV, PUBLIC_DEVELOPER_NAV, PUBLIC_FOOTER_COLUMNS } from "@shared/public-site";

const crawlerAgents = "chatgpt|gptbot|googlebot|bingbot|twitterbot|facebookexternalhit|linkedinbot|slurp|duckduckbot|baiduspider|yandexbot|applebot|ia_archiver|discordbot|whatsapp|telegram|slackbot|embedly|quora link preview|showyoubot|outbrain|pinterest|pinterestbot|slack-imgproxy|vkshare|w3c_validator|redditbot|rogerbot|ahrefsbot|semrushbot|grok|xai|perplexity|claude|anthropic|cohere|mistral|openai|gemini|copilot|scrapy|wget|libwww|go-http-client|java/|okhttp|restsharp|faraday".split("|");

const SKIP_EXTENSIONS = /\.(js|css|png|jpg|jpeg|gif|svg|ico|woff|woff2|ttf|eot|map|json|xml|txt|pdf|zip|webp|avif|mp4|webm)$/i;
const SKIP_PATHS = ["/api/", "/v1/", "/.well-known/", "/mcp", "/llms.txt", "/llms-full.txt", "/robots.txt", "/sitemap.xml", "/dashboard", "/settings"];
const configuredWallet = process.env.KALLIDO_REFERENCE_AGENT_WALLET ?? "";
const REFERENCE_AGENT_WALLET = isAddressText(configuredWallet) ? configuredWallet : null;

type ReferenceAgentSnapshot = Record<"confirmed" | "finalized" | "failed", number> &
  Record<"confirmationRate" | "activeWeeks12" | "recordScore", number | null> &
  { grade: string | null; generatedAt: string };

async function getReferenceAgentSnapshot(): Promise<ReferenceAgentSnapshot | null> {
  if (!REFERENCE_AGENT_WALLET) return null;
  try {
    const [trackRecord, result] = await Promise.all([
      computeTrackRecordByWallet(REFERENCE_AGENT_WALLET),
      db.execute(sql`
        SELECT COUNT(*) FILTER (WHERE c.chain_status = 'confirmed' AND c.finalized_at IS NOT NULL)::int AS confirmed,
               COUNT(*) FILTER (WHERE c.chain_status = 'failed')::int AS failed
        FROM anchors AS c JOIN users AS u ON c.user_id = u.id
        WHERE u.wallet_address = ${REFERENCE_AGENT_WALLET}
          AND c.is_public AND c.auth_method IS DISTINCT FROM 'onboarding'
      `),
    ]);
    const counts = result.rows[0];
    const confirmed = Number(counts?.confirmed ?? 0);
    const failed = Number(counts?.failed ?? 0);
    const finalized = confirmed + failed;
    return {
      confirmed,
      finalized,
      failed,
      confirmationRate: finalized > 0 ? Math.round((confirmed / finalized) * 10_000) / 100 : null,
      activeWeeks12: trackRecord?.active_weeks_12 ?? null,
      recordScore: trackRecord?.score ?? null,
      grade: trackRecord?.grade ?? null,
      generatedAt: new Date().toISOString(),
    };
  } catch (error) {
    logger.warn("Reference agent metrics unavailable", {
      component: "prerender",
      error: error instanceof Error ? error.message : String(error),
    });
    return null;
  }
}

function renderReferenceAgentMetrics(snapshot: ReferenceAgentSnapshot | null): string {
  if (!REFERENCE_AGENT_WALLET) return "";
  if (!snapshot) {
    return `Activity data is unavailable. <a href="/agent/${REFERENCE_AGENT_WALLET}">View the public agent profile</a>.`;
  }
  const confirmation = snapshot.confirmationRate === null
    ? "unavailable until an entry settles"
    : `${snapshot.confirmationRate.toFixed(2)}% across ${snapshot.finalized.toLocaleString("en-US")} settled public entries (${snapshot.failed.toLocaleString("en-US")} failed)`;
  const streak = snapshot.activeWeeks12 === null ? "not available" : `${snapshot.activeWeeks12} weeks`;
  const score = snapshot.recordScore === null
    ? "not available"
    : `${snapshot.recordScore.toLocaleString("en-US")} (${snapshot.grade ?? "unclassified"})`;
  return `${snapshot.confirmed.toLocaleString("en-US")} final public entries. Confirmation rate: ${confirmation}. Activity over 12 weeks: ${streak}. Track Record: ${score}. Updated ${snapshot.generatedAt}.`;
}

function isCrawler(userAgent: string, req?: Request): boolean {
  if (!userAgent) return true;
  const ua = userAgent.toLowerCase();

  if (crawlerAgents.some(bot => ua.includes(bot))) return true;

  if (!ua.includes("mozilla")) return true;

  if (req) {
    const secFetchMode = req.get("sec-fetch-mode");
    if (!secFetchMode) return true;
  }

  return false;
}

function shouldSkip(path: string): boolean {
  if (SKIP_EXTENSIONS.test(path)) return true;
  return SKIP_PATHS.some(skip => path.startsWith(skip));
}

function publicHref(baseUrl: string, path: string): string {
  return `${baseUrl}${path}`;
}

function renderPublicHeader(baseUrl: string, { paper = false }: { paper?: boolean } = {}): string {
  const href = (path: string) => escapeHtml(publicHref(baseUrl, path));
  const links = (items: readonly { href: string; label: string }[]) => items.map(item =>
    `<a href="${href(item.href)}">${escapeHtml(item.label)}</a>`).join("");
  const moreLinks = new Map([...PUBLIC_DEVELOPER_NAV, ...PUBLIC_MORE_NAV].map(item => [item.href, item]));
  const menu = [...PUBLIC_PRIMARY_NAV, ...moreLinks.values()];
  const surface = paper ? "paper" : "dark";
  return `<header class="pv-mast${paper ? " pv-mast--paper" : ""}" data-brand-surface="${surface}" data-brand-logo="${paper ? "light" : "dark"}" data-brand-fonts="Libre Baskerville|DM Sans|IBM Plex Mono" data-brand-palette="ledger">
    <div class="pv-nav__in">
      <a class="pv-nav__brand" href="${href("/")}"><img alt="${PUBLIC_SITE_NAME}" src="${paper ? "/logo-on-light.svg" : "/logo.svg"}"></a>
      <nav class="pv-nav__links" aria-label="Primary navigation">
        ${links(PUBLIC_PRIMARY_NAV)}
        <details class="pv-directory">
          <summary aria-label="More pages">${renderToStaticMarkup(createElement(PvIcon, { name: "menu", width: 20, height: 20 }))}</summary>
          <div class="pv-directory__links">${links(menu)}</div>
        </details>
        <a class="pv-nav-cta" href="${href(PUBLIC_PRIMARY_CTA.href)}">${escapeHtml(PUBLIC_PRIMARY_CTA.label)}</a>
      </nav>
    </div>
  </header>`;
}

function renderPublicFooter(baseUrl: string, { paper = false }: { paper?: boolean } = {}): string {
  const copyright = `<span>© ${new Date().getFullYear()} ${PUBLIC_SITE_NAME}</span>`;
  const network = `<span>${"Powered by"} <a href="https://solana.com/">Solana</a></span>`;
  const columns = PUBLIC_FOOTER_COLUMNS.map(({ heading, links }) => {
    const items = links.map(link => {
      const destination = escapeHtml(publicHref(baseUrl, link.href));
      return `<li><a href="${destination}">${escapeHtml(link.label)}</a></li>`;
    });
    return `<nav aria-label="${escapeHtml(heading)}"><h2>${escapeHtml(heading)}</h2><ul>${items.join("")}</ul></nav>`;
  }).join("");

  return `<footer class="pv-colophon${paper ? " public-site-footer--paper" : ""}">
  <div class="public-site-footer-inner">
    <div class="public-site-footer-grid">
      <div class="public-site-footer-about">
        <a href="${escapeHtml(baseUrl)}"><img src="${paper ? "/logo-on-light.svg" : "/logo.svg"}" alt="${PUBLIC_SITE_NAME}" /></a>
        <p>${"A public ledger of agent decisions on Solana."}</p>
      </div>
      ${columns}
    </div>
    <div class="public-site-footer-bottom">
      ${copyright}
      ${network}
    </div>
  </div>
</footer>`;
}

function cssRules(rules: (string | [string, string])[], scope = "") {
  return rules.map(rule => {
    if (typeof rule === "string") return rule;
    const [selector, style] = rule;
    const target = selector.split(", ").map(item => scope + item).join(", ");
    return "  " + target + " { " + style + " }";
  }).join("\n");
}

const readingStyles = cssRules([
  ["h1", "margin: 0 0 24px; font: 400 clamp(2.1rem, 5vw, 3.3rem)/1.08 var(--pv-serif); letter-spacing: -.028em; color: var(--pv-ink);"],
  ["h2", "margin: 56px 0 18px; padding-bottom: 14px; border-bottom: 1px solid var(--pv-ink-faint); font: 400 1.55rem/1.2 var(--pv-serif); letter-spacing: -.015em; color: var(--pv-ink);"],
  ["h3", "margin: 32px 0 12px; font: 600 .66rem/1.4 var(--pv-mono); letter-spacing: .14em; text-transform: uppercase; color: var(--pv-ink);"],
  ["h4", "margin: 24px 0 8px; font: 600 .95rem/1.4 var(--pv-sans); color: var(--pv-ink);"],
  ["p, li, dd, td", "color: var(--pv-ink-soft); overflow-wrap: break-word;"],
  ["p", "margin: 0 0 14px;"],
  ["strong, b", "color: var(--pv-ink); font-weight: 600;"],
  ["a", "color: var(--pv-accent-text); text-decoration: underline; text-underline-offset: 3px; text-decoration-thickness: 1px;"],
  ["a:hover", "text-decoration-thickness: 2px;"],
  ["ul", "list-style: none; margin: 0 0 18px; padding: 0;"],
  ["ul > li", "position: relative; margin: 0 0 8px; padding-left: 20px;"],
  ["ul > li::before", "content: \"\"; position: absolute; left: 2px; top: .62em; width: 6px; height: 6px; background: var(--pv-accent);"],
  ["ol", "margin: 0 0 18px; padding-left: 1.5em;"],
  ["ol > li", "margin: 0 0 8px;"],
  ["ol > li::marker", "color: var(--pv-accent-text); font: 600 .85em var(--pv-mono);"],
  ["code", "padding: 1px 5px; border: 1px solid var(--pv-ink-faint); background: var(--pv-ink-ghost); color: var(--pv-ink); font: 500 .84em var(--pv-mono); overflow-wrap: anywhere;"],
  ["pre", "margin: 0 0 22px; padding: 18px 20px; overflow-x: auto; border: 1px solid #2A2A2E; background: #0B0B0C; color: #F2F1EC; font: 400 .78rem/1.75 var(--pv-mono);"],
  "  /* code panels are always dark, also on paper pages */",
  ["pre", "--pv-ink: #F2F1EC; --pv-ink-soft: rgba(242, 241, 236, .74); --pv-ink-mid: rgba(242, 241, 236, .55); --pv-ink-faint: rgba(242, 241, 236, .17); --pv-accent: #C8F03C; --pv-accent-text: #C8F03C;"],
  "",
  ["pre code", "padding: 0; border: 0; background: none; color: inherit; font: inherit; overflow-wrap: normal;"],
  ["section", "scroll-margin-top: 88px;"],
  ["table", "width: 100%; margin: 0 0 22px; border-collapse: collapse; font-size: .9rem;"],
  ["th", "padding: 10px 12px 10px 0; border-bottom: 1.3px solid var(--pv-ink); text-align: left; color: var(--pv-ink-mid); font: 600 .58rem/1.3 var(--pv-mono); letter-spacing: .14em; text-transform: uppercase;"],
  ["td", "padding: 10px 12px 10px 0; border-bottom: 1px solid var(--pv-ink-faint); color: var(--pv-ink-soft); vertical-align: top;"],
  ["blockquote", "margin: 0 0 18px; padding: 4px 0 4px 18px; border-left: 2px solid var(--pv-accent); font: italic 400 1.05rem/1.6 var(--pv-serif); color: var(--pv-ink-soft);"],
  ["hr", "margin: 40px 0; border: 0; border-top: 1px solid var(--pv-ink-faint);"],
  ["details", "margin: 0 0 14px; border: 1px solid var(--pv-ink-faint); padding: 0 16px;"],
  ["details > summary", "min-height: 44px; display: flex; align-items: center; cursor: pointer; color: var(--pv-ink); font-weight: 600;"],
  ["> h1:first-child, > section:first-child > h1:first-child", "margin-top: 0;"],
  ["> h1 + p", "font-size: 1.08rem; color: var(--pv-ink-soft);"],
], ":where(main) ");

const demoStyles = cssRules([
  [".kicker", "color: var(--pv-accent-text); font: .7rem var(--pv-mono); letter-spacing: .16em; text-transform: uppercase;"],
  [".loop", "display: grid; gap: .75rem; margin-top: 3rem; grid-template-columns: repeat(4, 1fr);"],
  [".step", "border-top: 2px solid var(--pv-accent); padding: 1rem 0;"],
  [".step strong", "display: block; margin-bottom: .4rem; color: var(--pv-ink); font: .72rem var(--pv-mono); letter-spacing: .12em;"],
  [".step span", "color: var(--pv-ink-soft); font-size: .9rem;"],
  [".note", "margin-top: 3rem; border: 1px solid var(--pv-ink-faint); background: var(--pv-paper-light); padding: 1.25rem; color: var(--pv-ink);"],
  [".note a", "color: var(--pv-accent-text);"],
  "  @media (max-width: 650px) { .loop { grid-template-columns: 1fr 1fr; } }",
]);

const standardStyles = cssRules([
  [".hd", "border-bottom:2px solid var(--pv-ink); padding:3rem 0 2rem; text-align:center;"],
  [".hd-meta", "font-family:var(--pv-mono); font-size:11px; letter-spacing:.12em; text-transform:uppercase; color:var(--pv-ink-mid); margin-bottom:1.5rem;"],
  [".hd h1", "font-size:clamp(1.8rem,4vw,3rem); font-weight:normal; line-height:1.2; letter-spacing:-.02em; max-width:720px; margin:0 auto 1rem;"],
  [".hd-sub", "font-size:1rem; color:var(--pv-ink-soft); font-style:italic;"],
  [".hd-q", "margin-top:1rem; font-size:1rem; color:var(--pv-ink-soft); font-style:italic;"],
  [".hd-ver", "margin-top:1.5rem; font-family:var(--pv-mono); font-size:11px; color:var(--pv-ink-mid); letter-spacing:.08em;"],
  [".wrap", "max-width:720px; margin:0 auto; padding:0 2rem;"],
  [".sn", "font-family:var(--pv-mono); font-size:10px; letter-spacing:.15em; text-transform:uppercase; color:var(--pv-ink-mid); display:block; margin-bottom:.5rem;"],
  [".callout", "border:1px solid var(--pv-ink-faint); border-left:4px solid var(--pv-ink); padding:1.25rem 1.5rem; margin:2rem 0; background:var(--pv-paper-light);"],
  [".callout p:last-child", "margin-bottom:0;"],
  ["ul.ck", "list-style:none; margin:1rem 0 1.5rem; padding:0;"],
  ["ul.ck li", "padding:.3rem 0 .3rem 1.5rem; position:relative;"],
  ["ul.ck li::before", "content:\"✓\"; position:absolute; left:0; color:var(--pv-ok); font-family:var(--pv-mono);"],
  ["ul.ck li.no::before", "content:\"✗\"; color:var(--pv-bad);"],
  [".flow", "border:1px solid var(--pv-ink-faint); padding:2.5rem; margin:2.5rem 0; background:var(--pv-paper-light); text-align:center;"],
  [".flow-t", "font-family:var(--pv-mono); font-size:10px; letter-spacing:.15em; text-transform:uppercase; color:var(--pv-ink-mid); margin-bottom:2rem;"],
  [".flow-row", "display:flex; align-items:center; justify-content:center; gap:0; flex-wrap:wrap;"],
  [".flow-step", "display:flex; flex-direction:column; align-items:center; gap:.3rem;"],
  [".flow-box", "border:1px solid var(--pv-ink); padding:.6rem 1.2rem; font-family:var(--pv-mono); font-size:12px; letter-spacing:.05em; min-width:100px; text-align:center;"],
  [".flow-box.p", "background:var(--pv-ink); color:var(--pv-paper);"],
  [".flow-lbl", "font-family:var(--pv-mono); font-size:9px; color:var(--pv-ink-mid); letter-spacing:.1em; text-transform:uppercase;"],
  [".flow-arr", "font-size:1.2rem; color:var(--pv-ink-faint); margin:0 .5rem; padding-bottom:1.2rem;"],
  [".toc", "border-top:1px solid var(--pv-ink-faint); border-bottom:1px solid var(--pv-ink-faint); padding:2rem 0; margin:3rem 0;"],
  [".toc-lbl", "font-family:var(--pv-mono); font-size:10px; letter-spacing:.15em; text-transform:uppercase; color:var(--pv-ink-mid); margin-bottom:1rem;"],
  [".toc ol", "list-style:none; columns:2; column-gap:2rem; padding:0; margin:0;"],
  [".toc li", "padding:.2rem 0; font-size:.9rem;"],
  [".toc a", "color:var(--pv-ink-soft); text-decoration:none; border-bottom:1px solid transparent;"],
  [".badge", "display:inline-block; border:1px solid var(--pv-ink); font-family:var(--pv-mono); font-size:11px; padding:.4rem .8rem; margin-top:.5rem; text-decoration:none; color:var(--pv-ink);"],
  [".ft-logo", "font-family:var(--pv-mono); font-size:13px; letter-spacing:.1em; text-transform:uppercase; margin-bottom:.5rem;"],
  [".ft-sub", "font-size:.85rem; color:var(--pv-ink-mid);"],
  "  @media(max-width:600px) { .toc ol { columns:1 }",
  [".flow-row", "flex-direction:column;gap:.5rem }"],
]);

const profileStyles = cssRules([
  [".dossier-nav", "border-bottom: 1px solid var(--pv-ink-faint); padding: 0 1.25rem;"],
  [".dossier-nav-inner", "display:flex; align-items:center; min-height:64px; max-width:1120px; margin:0 auto;"],
  [".dossier-brand", "color:var(--pv-ink); text-decoration:none; font-weight:600; letter-spacing:-.02em;"],
  [".dossier-main", "max-width:1120px; margin:0 auto; padding:2.75rem 1.25rem 5rem;"],
  [".pv-folio-kicker, .pv-folio-label", "color:var(--pv-accent-text); font-family:var(--pv-mono); font-size:.68rem; letter-spacing:.16em; text-transform:uppercase;"],
  [".pv-folio-kicker", "margin:0 0 .75rem;"],
  [".pv-folio-label", "color:var(--pv-ink-mid); font-size:.62rem;"],
  [".dossier-main h1, .dossier-main h2", "color:var(--pv-ink); line-height:1.15; letter-spacing:-.04em;"],
  [".dossier-main h1", "margin:0; font-size:clamp(2.35rem,6vw,4.8rem); font-weight:600;"],
  [".dossier-main h2", "margin:0; font-size:1.2rem;"],
  [".dossier-lede", "max-width:680px; margin:1.1rem 0 0; color:var(--pv-ink-soft); font-size:1.05rem;"],
  [".dossier-hero", "display:grid; grid-template-columns:minmax(0,1fr) 280px; border:1px solid var(--pv-ink-faint); background:var(--pv-paper-light);"],
  [".dossier-identity, .dossier-posture", "padding:2rem; min-width:0;"],
  [".dossier-posture", "border-left:1px solid var(--pv-ink-faint); background:var(--pv-paper-light);"],
  [".dossier-tags", "display:flex; flex-wrap:wrap; gap:.5rem; margin-top:1.25rem;"],
  [".dossier-tag", "display:inline-block; padding:.25rem .55rem; border:1px solid var(--pv-ink-faint); color:var(--pv-ink-soft); font: .7rem \"DM Mono\",monospace; text-transform:uppercase; letter-spacing:.08em;"],
  [".dossier-wallet", "margin-top:1.25rem; padding:.8rem 0; border-top:1px solid var(--pv-ink-faint); border-bottom:1px solid var(--pv-ink-faint); color:var(--pv-ink-soft); font: .78rem \"DM Mono\",monospace; overflow-wrap:anywhere;"],
  [".dossier-site", "display:inline-block; margin-top:1rem; overflow-wrap:anywhere;"],
  [".dossier-status", "display:inline-block; padding:.35rem .65rem; border:1px solid var(--pv-ok); background:var(--pv-ok-tint, rgba(92,198,150,.14)); color:var(--pv-ok); font-size:.8rem; font-weight:600;"],
  [".dossier-score", "margin:.9rem 0 0; color:var(--pv-ink); font-size:2.7rem; font-weight:600; letter-spacing:-.05em;"],
  [".dossier-score small", "color:var(--pv-ink-mid); font-size:.75rem; font-weight:400; letter-spacing:0;"],
  [".dossier-posture p", "color:var(--pv-ink-mid); font-size:.78rem;"],
  [".dossier-index", "display:grid; grid-template-columns:repeat(4,1fr); margin-top:1rem; border:1px solid var(--pv-ink-faint); background:var(--pv-paper-light);"],
  [".dossier-index div", "min-width:0; padding:1rem 1.1rem; border-right:1px solid var(--pv-ink-faint);"],
  [".dossier-index div:last-child", "border-right:0;"],
  [".dossier-value", "display:block; margin-top:.3rem; color:var(--pv-ink); font-size:1.35rem; font-weight:600;"],
  [".dossier-section", "margin-top:3rem;"],
  [".dossier-section-head", "display:flex; justify-content:space-between; gap:1rem; align-items:end; padding-bottom:.75rem; border-bottom:1px solid var(--pv-ink-faint);"],
  [".dossier-note", "color:var(--pv-ink-mid); font-size:.9rem;"],
  [".dossier-link", "display:inline-block; margin-top:1.25rem; border:1px solid var(--pv-ink-faint); padding:.65rem .9rem; color:var(--pv-ok); text-decoration:none;"],
  [".dossier-footer", "border-top:1px solid var(--pv-ink-faint); padding:2rem 1.25rem; color:var(--pv-ink-mid); font-size:.85rem;"],
  [".dossier-footer-inner", "max-width:1120px; margin:0 auto;"],
  "  @media (max-width:700px) { .dossier-main { padding:2rem 1rem 3.5rem; }",
  [".dossier-hero", "grid-template-columns:1fr;"],
  [".dossier-posture", "border-top:1px solid var(--pv-ink-faint); border-left:0;"],
  [".dossier-identity, .dossier-posture", "padding:1.4rem;"],
  [".dossier-index", "grid-template-columns:repeat(2,1fr);"],
  [".dossier-index div:nth-child(2)", "border-right:0;"],
  [".dossier-index div:nth-child(-n+2)", "border-bottom:1px solid var(--pv-ink-faint); }"],
]);

const alignmentStyles = cssRules([
  [".alignment-shell", "min-height: 100vh;"],
  [".alignment-skip", "position: absolute; left: 1rem; top: -5rem; z-index: 10; padding: .65rem .9rem; border-radius: 0; background: var(--pv-accent); color: var(--pv-paper); font-weight: 700; text-decoration: none;"],
  [".alignment-skip:focus", "top: 1rem;"],
  [".alignment-header", "border-bottom: 1px solid var(--pv-ink-faint); background: var(--pv-paper); padding: 0 1.25rem;"],
  [".alignment-nav", "display: flex; align-items: center; justify-content: space-between; gap: 1rem; max-width: 1040px; min-height: 64px; margin: 0 auto;"],
  [".alignment-brand", "color: var(--pv-ink); text-decoration: none; font-weight: 700; letter-spacing: -.02em;"],
  [".alignment-brand-mark", "color: var(--pv-accent-text); margin-right: .45rem;"],
  [".alignment-links", "display: flex; align-items: center; gap: 1.15rem; font-size: .88rem;"],
  [".alignment-links a", "color: var(--pv-ink-soft); text-decoration: none;"],
  [".alignment-links a:hover", "color: var(--pv-accent-text);"],
  [".alignment-main", "max-width: 1040px; margin: 0 auto; padding: 2.5rem 1.25rem 5rem;"],
  [".alignment-main h1, .alignment-main h2, .alignment-main h3", "color: var(--pv-ink); line-height: 1.18;"],
  [".alignment-main h1", "max-width: 780px; margin: 0 0 .8rem; font-size: clamp(2rem, 5vw, 3.45rem); letter-spacing: -.045em;"],
  [".alignment-main h2", "margin: 3.4rem 0 1rem; padding-top: 1.45rem; border-top: 1px solid var(--pv-ink-faint); font-size: clamp(1.25rem, 3vw, 1.65rem); letter-spacing: -.025em;"],
  [".alignment-main h3", "margin: 2rem 0 .75rem; font-size: 1.05rem;"],
  [".alignment-main p", "max-width: 72ch; margin: 0 0 1.15rem; color: var(--pv-ink-soft);"],
  [".alignment-kicker", "margin: 0 0 .6rem; color: var(--pv-accent-text); font-family: var(--pv-mono); font-size: .72rem; letter-spacing: .14em; text-transform: uppercase;"],
  [".alignment-lede", "max-width: 70ch; color: var(--pv-ink) !important; font-size: 1.08rem;"],
  [".alignment-table-scroll", "max-width: 100%; overflow-x: auto; margin-bottom: 1.5rem; border: 1px solid var(--pv-ink-faint); background: var(--pv-paper-light); -webkit-overflow-scrolling: touch;"],
  [".alignment-table-scroll table", "min-width: 680px; margin: 0 !important;"],
  [".alignment-table-scroll th", "background: var(--pv-paper-deep); color: var(--pv-accent-text);"],
  [".alignment-table-scroll th, .alignment-table-scroll td", "border-color: var(--pv-ink-faint) !important; color: var(--pv-ink);"],
  [".alignment-main code, .alignment-main pre", "font-family: var(--pv-mono);"],
  [".alignment-main code", "color: var(--pv-accent-text); background: var(--pv-paper-light); border: 1px solid var(--pv-ink-faint); border-radius: 0; padding: .12em .35em; font-size: .88em; overflow-wrap: anywhere;"],
  [".alignment-main pre code", "padding: 0; border: 0; background: none; color: inherit; font: inherit;"],
  [".alignment-main pre", "max-width: 100%; overflow-x: auto !important; overflow-wrap: anywhere; white-space: pre-wrap !important; word-break: break-word; background: var(--pv-paper-light) !important; color: var(--pv-ink) !important; border: 1px solid var(--pv-ink-faint); border-left: 3px solid var(--pv-accent); border-radius: 0; -webkit-overflow-scrolling: touch;"],
  [".alignment-footer", "border-top: 1px solid var(--pv-ink-faint); padding: 2rem 1.25rem; color: var(--pv-ink-soft); font-size: .88rem;"],
  [".alignment-footer-inner", "max-width: 1040px; margin: 0 auto;"],
  "  @media (max-width: 600px) { .alignment-header { padding: 0 1rem; }",
  [".alignment-nav", "min-height: 58px;"],
  [".alignment-links", "gap: .75rem; font-size: .8rem;"],
  [".alignment-main", "padding: 2rem 1rem 3.5rem;"],
  [".alignment-main h1", "font-size: 2.15rem; }"],
]);

const fleetStyles = cssRules([
  [".fleet-shell", "min-height: 100vh;"],
  [".fleet-nav", "border-bottom: 1px solid var(--pv-ink-faint); background: var(--pv-paper); padding: 0 1.25rem;"],
  [".fleet-nav-inner", "display: flex; align-items: center; justify-content: space-between; gap: 1rem; max-width: 1040px; min-height: 64px; margin: 0 auto;"],
  [".fleet-brand, .fleet-nav a", "text-decoration: none;"],
  [".fleet-brand", "color: var(--pv-ink); font-weight: 700; letter-spacing: -.02em; white-space: nowrap;"],
  [".fleet-brand-mark", "color: var(--pv-accent-text); margin-right: .45rem;"],
  [".fleet-nav-links", "display: flex; align-items: center; gap: 1.15rem; font-size: .88rem;"],
  [".fleet-nav-links a", "color: var(--pv-ink-soft);"],
  [".fleet-nav-links a:hover", "color: var(--pv-accent-text);"],
  [".fleet-main", "max-width: 1040px; margin: 0 auto; padding: 2.5rem 1.25rem 5rem;"],
  [".pv-skip", "position: absolute; left: 1rem; top: -5rem; z-index: 10; padding: .65rem .9rem; border-radius: 0; background: var(--pv-accent); color: var(--pv-paper); font-weight: 700; text-decoration: none;"],
  [".pv-skip:focus", "top: 1rem;"],
  [".fleet-kicker", "margin: 0 0 .6rem; color: var(--pv-accent-text); font-family: var(--pv-mono); font-size: .72rem; letter-spacing: .14em; text-transform: uppercase;"],
  [".fleet-lede", "max-width: 68ch; color: var(--pv-ink); font-size: 1.08rem;"],
  [".fleet-panel", "overflow: hidden; margin: 1.4rem 0 1.5rem; border: 1px solid var(--pv-ink-faint); border-radius: 0; background: var(--pv-paper-light);"],
  [".fleet-panel th, .fleet-panel td", "padding-left: 16px; padding-right: 16px;"],
  [".fleet-scroll", "max-width: 100%; overflow-x: auto; -webkit-overflow-scrolling: touch;"],
  [".fleet-code", "max-width: 100%; overflow-x: auto; margin: 1.25rem 0 1.5rem; padding: 1.1rem 1.2rem; border: 1px solid var(--pv-ink-faint); border-left: 3px solid var(--pv-accent); border-radius: 0; background: var(--pv-paper-light); color: var(--pv-ink); font-size: .82rem; line-height: 1.7; white-space: pre; -webkit-overflow-scrolling: touch;"],
  [".fleet-list", "padding-left: 1.25rem; color: var(--pv-ink-soft);"],
  [".fleet-list li", "padding: .25rem 0;"],
  [".fleet-list a", "text-decoration-thickness: 1px; text-underline-offset: 3px;"],
  [".fleet-footnote", "margin-top: 2.5rem; color: var(--pv-ink-soft); font-size: .88rem;"],
  [".fleet-footer", "border-top: 1px solid var(--pv-ink-faint); max-width: 1040px; margin: 0 auto; padding: 2rem 1.25rem; color: var(--pv-ink-soft); font-size: .88rem;"],
  [".fleet-footer p", "margin: 0 0 .65rem; color: inherit;"],
  [".fleet-footer nav", "display: flex; flex-wrap: wrap; gap: .35rem;"],
  "  @media (max-width: 600px) { .fleet-nav { padding: 0 1rem; }",
  [".fleet-nav-inner", "min-height: 58px;"],
  [".fleet-nav-links", "gap: .75rem; font-size: .8rem;"],
  [".fleet-main", "padding: 2rem 1rem 3.5rem;"],
  [".fleet-lede", "font-size: 1rem;"],
  [".fleet-code", "padding: .9rem; font-size: .76rem; }"],
]);

const fonts = `    --pv-serif: "Libre Baskerville", Georgia, serif;
    --pv-sans: "DM Sans", ui-sans-serif, system-ui, sans-serif;
    --pv-mono: "IBM Plex Mono", ui-monospace, monospace;`;
const skipLink = `  .agent-guide-skip {
    position: fixed; left: 1rem; top: -5rem; z-index: 100;
    display: inline-flex; align-items: center; height: 40px; padding: 0 14px;
    background: var(--pv-accent); color: var(--pv-on-accent); font: 600 .7rem/1 var(--pv-mono);
    letter-spacing: .12em; text-transform: uppercase; text-decoration: none;
  }
  .agent-guide-skip:focus { top: 1rem; outline: 2px solid var(--pv-ink); outline-offset: 2px; }
  .agent-guide-main { scroll-margin-top: 5rem; }`;
const mobileStyles = `  @media (max-width: 760px) {
    .pv-nav__in { padding: 0 16px; }
    .pv-nav__links { gap: 12px; }
    .pv-nav__links > a:not(.pv-nav-cta) { display: none; }
    .pv-colophon { padding-inline: 20px; }
    .public-site-footer-grid { grid-template-columns: 1fr 1fr; }
    .public-site-footer-about { grid-column: 1 / -1; }
    .public-site-footer-bottom { flex-direction: column; }
    :where(body > main, body > div > main) { padding: 36px 20px 72px; }
    :where(main) h2 { margin-top: 44px; font-size: 1.3rem; }
    :where(main) table { display: block; overflow-x: auto; }
  }`;
const PUBLIC_SITE_CHROME_STYLES = `
  /* Ledger tokens for server-rendered pages: dark "instrument" by default,
     light "paper" when the page uses the paper header. */
  :root {
    color-scheme: dark;
    --pv-paper: #0B0B0C; --pv-paper-light: #141416; --pv-paper-deep: #1D1D20;
    --pv-ink: #F2F1EC; --pv-ink-soft: rgba(242, 241, 236, .74); --pv-ink-mid: rgba(242, 241, 236, .5);
    --pv-ink-faint: rgba(242, 241, 236, .17); --pv-ink-ghost: rgba(242, 241, 236, .06);
    --pv-accent: #C8F03C; --pv-accent-text: #C8F03C; --pv-on-accent: #0B0B0C; --pv-ok: #B5E61E; --pv-warn: #FFB23E; --pv-bad: #FF3E8A;
${fonts}
  }
  body:has(.pv-mast--paper) {
    color-scheme: light;
    --pv-paper: #F2F1EC; --pv-paper-light: #FAFAF6; --pv-paper-deep: #E4E3DC;
    --pv-ink: #0b0b0c; --pv-ink-soft: rgba(11, 11, 12, .74); --pv-ink-mid: rgba(11, 11, 12, .5);
    --pv-ink-faint: rgba(11, 11, 12, .17); --pv-ink-ghost: rgba(11, 11, 12, .05);
    --pv-accent: #C8F03C; --pv-accent-text: #3B6E00; --pv-on-accent: #0B0B0C; --pv-ok: #3B6E00; --pv-warn: #935C00; --pv-bad: #D1105F;
  }
  html { background: var(--pv-paper); }
  body { margin: 0; background: var(--pv-paper); color: var(--pv-ink); font: 400 16px/1.65 var(--pv-sans); -webkit-font-smoothing: antialiased; }

${skipLink}

  /* header + footer */
  .pv-mast, .pv-colophon { box-sizing: border-box; font-family: var(--pv-sans); }
  .pv-mast *, .pv-colophon * { box-sizing: border-box; }
  .pv-mast {
    position: sticky; top: 0; z-index: 50; border-bottom: 1px solid var(--pv-ink-faint);
    background: color-mix(in srgb, var(--pv-paper) 94%, transparent); color: var(--pv-ink);
    backdrop-filter: blur(10px);
  }
  .pv-nav__in {
    display: flex; align-items: center; justify-content: space-between; gap: 1rem;
    max-width: 1240px; min-height: 64px; margin: 0 auto; padding: 0 32px;
  }
  .pv-nav__brand { display: inline-flex; align-items: center; flex-shrink: 0; }
  .pv-nav__brand img, .public-site-footer-about img { display: block; width: auto; height: 30px; }
  .pv-nav__links { flex: 1; display: flex; align-items: center; gap: 26px; }
  .pv-nav__links > a:first-child { margin-left: auto; }
  .pv-nav-cta { margin-left: auto; }
  .pv-nav__links > a:not(.pv-nav-cta), .pv-directory summary {
    display: inline-flex; align-items: center; gap: 8px; height: 30px;
    color: var(--pv-ink-soft); text-decoration: none; cursor: pointer;
    font: 500 .62rem/1 var(--pv-mono); letter-spacing: .16em; text-transform: uppercase;
  }
  .pv-nav__links > a:not(.pv-nav-cta)::before { content: ""; width: 5px; height: 5px; background: var(--pv-ink-mid); transition: transform .2s, background .2s; }
  .pv-nav__links > a:not(.pv-nav-cta):hover { color: var(--pv-ink); }
  .pv-nav__links > a:not(.pv-nav-cta):hover::before { background: var(--pv-accent); transform: rotate(45deg); }
  .pv-directory { position: relative; }
  .pv-directory summary { justify-content: center; width: 34px; height: 34px; border: 1px solid var(--pv-ink-faint); list-style: none; }
  .pv-directory summary:hover, .pv-directory[open] summary { color: var(--pv-ink); border-color: var(--pv-ink); }
  .pv-directory summary::-webkit-details-marker { display: none; }
  .pv-directory__links {
    position: absolute; right: 0; top: 46px; z-index: 2; display: grid; min-width: 230px;
    padding: 8px; border: 1.3px solid var(--pv-ink); background: var(--pv-paper-light);
  }
  .pv-directory__links a { display: flex; align-items: center; min-height: 36px; padding: 0 10px; color: var(--pv-ink-soft); text-decoration: none; font-size: .86rem; white-space: nowrap; }
  .pv-directory__links a:hover { background: var(--pv-ink-ghost); color: var(--pv-ink); }
  .pv-nav-cta {
    display: inline-flex; align-items: center; height: 36px; padding: 0 16px;
    background: var(--pv-accent); color: var(--pv-on-accent) !important; text-decoration: none;
    font: 600 .62rem/1 var(--pv-mono); letter-spacing: .14em; text-transform: uppercase;
    box-shadow: 2px 2px 0 var(--pv-ink); transition: transform .15s, box-shadow .15s;
  }
  .pv-nav-cta:hover { transform: translate(1px, 1px); box-shadow: 1px 1px 0 var(--pv-ink); }
  .pv-colophon { border-top: 1px solid var(--pv-ink-faint); padding: 56px 32px 28px; background: var(--pv-paper); color: var(--pv-ink-soft); }
  .public-site-footer-inner { max-width: 1240px; margin: 0 auto; }
  .public-site-footer-grid { display: grid; grid-template-columns: 1.4fr repeat(4, 1fr); gap: 32px; }
  .public-site-footer-about p { max-width: 18rem; font-size: .875rem; line-height: 1.6; }
  .pv-colophon h2 { margin: 0 0 18px; color: var(--pv-ink-mid); font: 600 .58rem/1 var(--pv-mono); letter-spacing: .2em; text-transform: uppercase; }
  .pv-colophon ul { display: grid; gap: 12px; list-style: none; margin: 0; padding: 0; font-size: .86rem; }
  .pv-colophon ul li::before { content: none; }
  .pv-colophon a { color: inherit; text-decoration: none; }
  .pv-colophon a:hover { color: var(--pv-accent-text); }
  .public-site-footer-bottom { display: flex; justify-content: space-between; gap: 1rem; margin-top: 40px; padding-top: 18px; border-top: 1px solid var(--pv-ink-faint); color: var(--pv-ink-mid); font: 500 .56rem/1.6 var(--pv-mono); letter-spacing: .16em; text-transform: uppercase; }

  /* reading typography for server-rendered page bodies (page styles override it) */
  :where(body > main, body > div > main) { display: block; max-width: 860px; margin: 0 auto; padding: 56px 32px 96px; }
${readingStyles}

${mobileStyles}
`;

type Page = {
  path: string;
  title: string;
  description: string;
  sections: string[];
  type?: "article" | "profile";
  styles?: string;
  paper?: boolean;
  opening?: string;
  closing?: string;
  compact?: boolean;
};

function renderPage(baseUrl: string, page: Page) {
  const { title, description, type: ogType = "website", paper = false } = page;
  const canonicalUrl = baseUrl + page.path;
  const lang = "en";
  const head = `<!DOCTYPE html>
<html lang="${lang}">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1">
<title>${escapeHtml(title)}</title>
<link rel="canonical" href="${escapeHtml(canonicalUrl)}">
${Object.entries({
  description, robots: "index, follow", "twitter:card": "summary_large_image", "twitter:title": title,
  "twitter:description": description, "twitter:image": "https://kallido.xyz/og-image.png",
}).map(([name, value]) => `<meta name="${name}" content="${escapeHtml(value)}">`).join("\n")}
${Object.entries({ type: ogType, title, description, url: canonicalUrl, site_name: "Kallido", image: "https://kallido.xyz/og-image.png" })
  .map(([property, value]) => `<meta property="og:${property}" content="${escapeHtml(value)}">`).join("\n")}
<link rel="icon" href="/favicon.svg?v=kd2" type="image/svg+xml">
<link rel="icon" href="/favicon-32.png?v=kd2" sizes="32x32" type="image/png">
<link rel="apple-touch-icon" href="/apple-touch-icon.png?v=kd2">
<link rel="manifest" href="/site.webmanifest">
<meta name="theme-color" content="#F2F1EC">

<meta name="keywords" content="Kallido, Kallido Decision Records, Kallido Track Record, Kallido Specification">
<meta name="author" content="Kallido">

<link rel="ai-plugin" href="/.well-known/ai-plugin.json">
<link rel="openapi" href="/v1/commerce/openapi.json" type="application/json">
<meta name="ai:service" content="record-of-existence">
<meta name="ai:api" content="/v1/commerce/products">
<meta name="ai:spec" content="/.well-known/kallido.md">

<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Libre+Baskerville:ital,wght@0,400;0,700;1,400&family=DM+Sans:opsz,wght@9..40,300..700&family=IBM+Plex+Mono:wght@400;500;600&display=swap" rel="stylesheet">
<style id="public-site-chrome-tokens">${PUBLIC_SITE_CHROME_STYLES}</style>
</head>`;
  const lines = [head];
  if (page.styles) lines.push("<style>", page.styles, "</style>");
  lines.push("<body>");
  if (page.opening) lines.push(page.opening);
  lines.push(renderPublicHeader(baseUrl, { paper }), ...page.sections, renderPublicFooter(baseUrl, { paper }));
  if (page.closing) lines.push(page.closing);
  lines.push(page.compact ? "</body></html>" : "</body>\n</html>");
  return lines.join("\n");
}

function escapeHtml(str: string): string {
  const entities: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#039;" };
  return str.replace(/[&<>"']/g, char => entities[char]);
}

function safeJsonLd(value: unknown): string {
  return (JSON.stringify(value) ?? "null").replace(/[<>&\u2028\u2029]/g, char =>
    "\\u" + char.charCodeAt(0).toString(16).padStart(4, "0"));
}

function schemaScript(type: string, fields: Record<string, unknown>) {
  return `<script type="application/ld+json">${safeJsonLd({ "@context": "https://schema.org", "@type": type, ...fields })}</script>`;
}

function organization(url: string) {
  return { "@type": "Organization", name: PUBLIC_SITE_NAME, url };
}

async function renderHomePage(baseUrl: string): Promise<string> {
  const priceUsd = await getAnchorPriceUsd();
  const title = "A decision ledger for agents | Kallido";
  const description = "Anchor the stated rationale on Solana before the action. Compare the result against the public record.";

  return renderPage(baseUrl, {
    path: "",
    title,
    description,
    closing: `
${schemaScript("Organization", {
  "name": "Kallido",
  "url": "https://kallido.xyz",
  "logo": "https://kallido.xyz/icon-512.png",
  "description": description,
  "sameAs": [
    "https://github.com/KallidoProof/Kallido"
  ],
  "knowsAbout": ["Solana", "Decision Records", "SHA-256", "MCP", "x402"]
})}

${schemaScript("SoftwareApplication", {
  "name": "Kallido",
  "url": "https://kallido.xyz",
  "applicationCategory": "DeveloperApplication",
  "operatingSystem": "Web",
  "description": description,
  "offers": {
    "@type": "Offer",
    "price": `${priceUsd.toFixed(2)}`,
    "priceCurrency": "USD",
    "description": "A trial includes 10 records. Request a live quote for further entries."
  },
  "featureList": [
    "Intent and outcome records",
    "Local file hashing",
    "Bearer authentication",
    "MCP tools",
    "USDC payments via x402",
    "Commerce checkout in $KALLIDO",
    "Session review",
    "Decision traces",
    "Public record sheets",
    "Track Record rankings",
    "Signed finality callbacks",
    "Calibration history"
  ],
  "screenshot": "https://kallido.xyz/icon-512.png",
  "author": organization("https://kallido.xyz")
})}

<script type="application/ld+json">
${safeJsonLd(faqStructuredData())}
</script>`,
    sections: [
`
<main>`,
`  <section>
    <h1>A decision ledger for agents</h1>
    <p>Intend → Anchor → Act. Before an agent releases a payment, deploys code or delegates work, it can record the reasons it is willing to share. A reviewer can later compare that commitment with the actual result.</p>
    <p><a href="${baseUrl}/#free-trial">Get a trial key</a> · <a href="${baseUrl}/#verify-record">Look up a record</a> · <a href="${baseUrl}/demo">Try the demo</a></p>
  </section>`,
`  <section id="why-now">
    <h2>What did the agent know before the action?</h2>
    <p>A release receipt tells you which build shipped. An earlier entry can show which build the agent approved. Keep both so someone outside the team can check their order.</p>
    <a href="${baseUrl}/how-it-works">How anchoring works</a> · <a href="${baseUrl}/standard">Read the specification</a>
  </section>`,
`  <section>
    <h2>From intent to outcome</h2>
    <ol>
      <li>Write down the proposed action and stated rationale. Keep private reasoning on your device.</li>
      <li>Hash those bytes locally. Send the digest with a name you can disclose.</li>
      <li>Check for a final record and follow your execution policy. Anchor the result and link the two entries.</li>
    </ol>
  </section>`,
`  <section id="choose-path">
    <h2>Write an entry or check one</h2>
    <div id="free-trial"><h3>Connect an agent</h3><p>Start with 10 trial records. Read the <a href="${baseUrl}/agents">integration guide</a>, open the <a href="${baseUrl}/mcp">MCP server guide</a> or inspect its <a href="${baseUrl}/.well-known/mcp.json">tool catalog</a>.</p></div>
    <div id="verify-record"><h3>Verify a record</h3><p>Find a public entry in the <a href="${baseUrl}/explorer">Explorer</a>. Compare its hash with your local copy, then inspect the transaction.</p></div>
  </section>`,
`  <section>
    <h2 id="pricing">Price per record</h2>
    <p>The current quote is $${priceUsd.toFixed(2)} per record. Check <a href="${baseUrl}/v1/pricing">live pricing</a> before submitting a request.</p>
  </section>`,
`  <section>
    <h2 id="faq">Questions about records</h2>
    <dl>${homeFaq.map(({ id, q, a }) =>
      `<dt id="${id}">${escapeHtml(q)}</dt><dd>${escapeHtml(a)}</dd>`).join("")}</dl>
  </section>`,
`  <section>
    <h2>Review a public entry</h2>
    <p>Use the record ID to open its detail page or download the record sheet. Once the network transaction is available, follow the explorer link for an independent check.</p>
  </section>
</main>
`,
    ],
  });
}

function renderDemoPage(baseUrl: string): string {
  const title = "Decision Record demo | Kallido";
  const description = "Try a simulated decision and follow its intent, anchor and outcome through the ledger.";
  return renderPage(baseUrl, {
    path: "/demo",
    title,
    description,
    styles: demoStyles,
    compact: true,
    sections: [
`<main>
  <div class="kicker">Interactive walkthrough</div>
  <h1>Follow a <em>sample decision.</em></h1>
  <p>Choose a scenario and inspect what the agent intends to do. The demo shows how a later outcome compares with that plan.</p>`,
`  <div class="loop">
    <div class="step"><strong>Scenario</strong><span>Choose an example action.</span></div>
    <div class="step"><strong>Intent</strong><span>Review the stated rationale.</span></div>
    <div class="step"><strong>Anchor</strong><span>Record the commitment.</span></div>
    <div class="step"><strong>Outcome</strong><span>Compare the result with the plan.</span></div>
  </div>`,
`  <div class="note">Explore the simulation without a wallet or account. <a href="${baseUrl}/demo">Start the demo →</a></div>
</main>`,
    ],
  });
}

function renderTokenPage(baseUrl: string): string {
  const title = "$KALLIDO token | Kallido";
  const description = "$KALLIDO is the Kallido token on Solana. Use it to pay for records. Check the one official mint address before you buy.";
  return renderPage(baseUrl, {
    path: "/token",
    title,
    description,
    styles: demoStyles,
    compact: true,
    sections: [
`<main>
  <div class="kicker">$KALLIDO · Solana token</div>
  <h1>$KALLIDO pays for <em>proof.</em></h1>
  <p>$KALLIDO is the Kallido token on Solana. Use it to pay for records instead of USDC or a card. A record keeps its dollar price; the amount of $KALLIDO follows the market price.</p>`,
`  <div class="loop">
    <div class="step"><strong>Launch</strong><span>Fair launch on pump.fun.</span></div>
    <div class="step"><strong>Standard</strong><span>SPL Token-2022 on Solana.</span></div>
    <div class="step"><strong>Use</strong><span>Pay for decision records.</span></div>
    <div class="step"><strong>Price</strong><span>30-minute median from the pump.fun curve or PumpSwap pool.</span></div>
  </div>`,
`  <div class="note">Only one mint is ours. Compare the address on <a href="${baseUrl}/token">kallido.xyz/token</a> before you buy. We make no promises about the token's price.</div>
</main>`,
    ],
  });
}

function renderStandardPage(baseUrl: string): string {
  const title = "Kallido Specification | Decision Records";
  const description = "Recording rules for agent intent, action and outcome. Check ordering, verify hashes and link entries on Solana.";
  const canonical = `${baseUrl}/standard`;

  return renderPage(baseUrl, {
    path: "/standard",
    title,
    description,
    type: "article",
    paper: true,
    styles: standardStyles,
    closing: `${schemaScript("Article", {
  "headline": title,
  "description": description,
  "url": canonical,
  "mainEntityOfPage": canonical,
  "author": organization(baseUrl),
  "publisher": organization(baseUrl),
  "version": "0.1",
  "datePublished": "2026-08-21",
  "keywords": ["AI agent accountability", "autonomous agent verification", "agent decision provenance", "cryptographic record", "agent audit trail"]
})}
${schemaScript("BreadcrumbList", {
  itemListElement: [["Home", baseUrl], ["Technical Specification", canonical]].map(([name, item], index) =>
    ({ "@type": "ListItem", position: index + 1, name, item })),
})}`,
    sections: [
`<div class="hd">
  <div class="wrap">
    <div class="hd-meta">Technical specification · Draft v0.1</div>
    <h1>Kallido Specification</h1>
    <p class="hd-sub">Decision Records for autonomous agents</p>
    <p class="hd-q"><em>Which commitment can a reviewer verify before the action?</em></p>
    <div class="hd-ver">Intend → Anchor → Act</div>
  </div>
</div>
<div class="wrap">
  <div class="toc">
    <div class="toc-lbl">Contents</div>
    <ol>
      <li><a href="#problem">1. The ordering problem</a></li>
      <li><a href="#definitions">2. Terms used in an entry</a></li>
      <li><a href="#threat-model">3. What a reviewer can establish</a></li>
      <li><a href="#why-logs">4. Logs and ledger evidence</a></li>
      <li><a href="#pattern">5. Intend → Anchor → Act</a></li>
      <li><a href="#primitives">6. Record, verify, order and link</a></li>
      <li><a href="#decision-record">7. Decision Record fields</a></li>
      <li><a href="#agent-to-agent">8. Delegating work</a></li>
      <li><a href="#architectures">9. Two example policies</a></li>
      <li><a href="#implementation">10. Implementation checks</a></li>
      <li><a href="#reference">11. Kallido interfaces</a></li>
      <li><a href="#contribute">12. Contact</a></li>
    </ol>
  </div>
`,
`  <section id="problem">
    <h2><span class="sn">01</span>The ordering problem</h2>
    <p>A release receipt identifies the build that shipped. To check which build the agent approved beforehand, a reviewer needs an earlier commitment and independent evidence of the release time.</p>
  </section>
`,
`  <section id="definitions">
    <h2><span class="sn">02</span>Terms used in an entry</h2>
    <p>An intent record binds a digest to the proposed action and stated rationale. An outcome record describes what followed. A session seal can mark the boundary of the run.</p>
  </section>
`,
`  <section id="threat-model">
    <h2><span class="sn">03</span>What a reviewer can establish</h2>
    <p>A change in the original bytes produces a different digest. A final entry lets a reviewer check which digest the operator submitted. False inputs can also be hashed, and a submitter can omit an event. Identity, execution and motive need separate evidence.</p>
  </section>
`,
`  <section id="why-logs">
    <h2><span class="sn">04</span>Logs and ledger evidence</h2>
    <p>Keep source logs for context. Their author may control both the content and the clock. A ledger receipt provides an independent point of comparison even when a log is later revised.</p>
  </section>
`,
`  <section id="pattern">
    <h2><span class="sn">05</span>Intend → Anchor → Act</h2>
    <p>Hash a shareable plan before execution. Wait for the confirmation required by the operator. Retain the action receipt, anchor the observed result and link it to the intent. If the action precedes confirmation, the entry cannot establish prior commitment.</p>
  </section>
`,
`  <section id="primitives">
    <h2><span class="sn">06</span>Record, verify, order and link</h2>
    <p>Submit the digest and retain record_id. Recompute SHA-256 from the same bytes. Compare it with the anchored digest. Inspect the memo and its sequence number. Use POST /v1/alignment/link to bind the intent and outcome IDs.</p>
  </section>
`,
`  <section id="decision-record">
    <h2><span class="sn">07</span>Decision Record fields</h2>
    <p>actor names the agent, action names the operation and rationale states the reasons the operator chooses to disclose. anchored_at gives the time on the record. Check chain.tx for ledger evidence. Keep private chain-of-thought out of the request.</p>
  </section>
`,
`  <section id="agent-to-agent">
    <h2><span class="sn">08</span>Delegating work</h2>
    <p>A delegating agent can attach an intent ID to its request. The receiving agent can inspect that entry and return an outcome ID with the result. Each operator chooses the conditions under which its agent proceeds.</p>
  </section>
`,
`  <section id="architectures">
    <h2><span class="sn">09</span>Two example policies</h2>
    <p>For a trade, hash the instrument, position limit and expiry before sending the order. Retain the exchange receipt and compare the fill with those limits. For a deployment, record the approved build digest and target environment. After release, compare the deployed artifact with the approval.</p>
  </section>
`,
`  <section id="implementation">
    <h2><span class="sn">10</span>Implementation checks</h2>
    <p>Preserve the exact bytes that produced each digest. Check the cluster, the transaction, its memo and its signer before accepting finality. Retain the relationship between the action receipt and both record IDs. After a timeout, look up the digest before retrying.</p>
  </section>
`,
`  <section id="reference">
    <h2><span class="sn">11</span>Kallido interfaces</h2>
    <p>Wrap signed fields in <code>{"record": {...}}</code>. The media type is <code>application/vnd.kallido.record+json</code> and <code>chain_anchor.network</code> identifies testnet or mainnet. Read <code>GET /v1/spec</code> for the field list, call <code>POST /v1/spec/validate</code> to check it, then use <code>POST /v1/spec/anchor</code> to submit it. See the <a href="${baseUrl}/.well-known/kallido.md">Markdown specification</a> and <a href="${baseUrl}/developers">developer guides</a>.</p>
  </section>
`,
`  <section id="contribute">
    <h2><span class="sn">12</span>Contact</h2>
    <p>Contact: <a href="${baseUrl}">kallido.xyz</a> · <a href="https://x.com/kallidoproof">@kallidoproof</a>.</p>
  </section>
</div>`,
    ],
  });
}

function renderAnchorPage(baseUrl: string): string {
  const title = "Anchor a file | Kallido";
  const description = "Create an Solana entry for a local file and compare its SHA-256 digest later.";

  return renderPage(baseUrl, {
    path: "/anchor",
    title,
    description,
    sections: [
`
<main>
  <h1>Anchor a file</h1>
  <p>Select a file on your device to calculate its SHA-256 digest. The file stays local. Kallido receives the digest and the label you submit.</p>
  <p>Building an automated workflow? Read the <a href="${baseUrl}/agents">agent integration guide</a>.</p>`,
`  <section>
    <h2>From file to record sheet</h2>
    <ol><li>Select the copy you want to anchor.</li><li>Review the name and digest before submission.</li><li>Use the record ID to check finality on Solana.</li><li>Save the record sheet and keep the original bytes for verification.</li></ol>
  </section>
  <p><a href="${baseUrl}">Return to Kallido</a></p>
</main>
`,
    ],
  });
}

function renderRecordPage(baseUrl: string, source: typeof anchors.$inferSelect): string {
  const record = { ...source, chainStatus: publicRecordStatus(source) };
  const title = `${record.name} | Kallido record`;
  const description = `Solana record for ${record.name}. Digest prefix ${record.hash.substring(0, 16)}. Status: ${record.chainStatus}.`;
  const recordUrl = `${baseUrl}/record/${record.id}`;
  const recordDate = record.createdAt ? new Date(record.createdAt).toLocaleString("en-US") : "Unknown";

  return renderPage(baseUrl, {
    path: `/record/${record.id}`,
    title,
    description,
    type: "article",
    closing: `
${schemaScript("CreativeWork", {
  "name": record.name,
  "description": `Solana digest record for ${record.name}`,
  "dateCreated": record.createdAt ? new Date(record.createdAt).toISOString() : undefined,
  "identifier": record.hash,
  "url": recordUrl,
  "publisher": organization("https://kallido.xyz")
})}`,
    sections: [
`
<main>
  <h1>Record for ${escapeHtml(record.name)}</h1>
  <p>Hash your copy with SHA-256 and compare it with the digest below. Check the transaction for independent confirmation.</p>
`,
`  <section>
    <h2>File information</h2>
    <dl>
      <dt>File name</dt>
      <dd>${escapeHtml(record.name)}</dd>
      <dt>SHA-256 hash</dt>
      <dd><code>${escapeHtml(record.hash)}</code></dd>
      <dt>Record date</dt>
      <dd>${escapeHtml(recordDate)}</dd>
      <dt>Status</dt>
      <dd>${escapeHtml(record.chainStatus)}</dd>
      ${record.author ? `<dt>Submitted by</dt><dd>${escapeHtml(record.author)}</dd>` : ""}
      ${record.sizeBytes ? `<dt>File size</dt><dd>${record.sizeBytes} bytes</dd>` : ""}
    </dl>
  </section>
`,
      record.txHash ? `  <section>
    <h2>Blockchain details</h2>
    <dl>
      <dt>Transaction signature</dt>
      <dd><code>${escapeHtml(record.txHash)}</code></dd>
      ${(() => { const u = getTxExplorerUrl(record.txHash); return u ? `<dt>Explorer</dt><dd><a href="${escapeHtml(u)}">View on Solana Explorer</a></dd>` : ""; })()}
    </dl>
  </section>
` : "",
`  <p><a href="${baseUrl}">Open Kallido</a></p>
</main>
`,
    ],
  });
}

function renderRecordNotFound(baseUrl: string): string {
  const title = "Record unavailable | Kallido";
  const description = "This ID has no publicly accessible record.";

  return renderPage(baseUrl, {
    path: "",
    title,
    description,
    sections: [
`
<main>
  <h1>Record unavailable</h1>
  <p>Check the ID and whether the owner has made the entry public.</p>
  <a href="${baseUrl}">Return to Kallido</a>
</main>
`,
    ],
  });
}

async function renderAgentsPage(baseUrl: string): Promise<string> {
  const priceUsd = await getAnchorPriceUsd();
  const title = "Agent integration guide | Kallido";
  const description = "Connect an agent through REST or MCP, anchor a digest before execution and verify the resulting Solana record.";

  return renderPage(baseUrl, {
    path: "/agents",
    title,
    description,
    sections: [
`
<main>
  <h1>Connect an agent to Kallido</h1>
  <p>Intend → Anchor → Act. Keep the stated rationale on your own machine and send its digest with a public label. If your policy requires prior confirmation, check for final status before executing.</p>
  <p>Working with a single file? <a href="${baseUrl}/anchor">Anchor it in the browser</a>.</p>`,
`  <section>
    <h2>Start with a trial key</h2>
    <p>Call <code>start_trial</code> or send <code>POST /v1/agents</code> with a unique agent_name. Save api_key from the response. The trial covers 10 records.</p>
    <p>For an MCP client, substitute your key in this sample configuration.</p>
    <pre><code>{
  "mcpServers": {
    "kallido": {
      "url": "${baseUrl}/mcp",
      "headers": {"Authorization": "Bearer kd_example_key"}
    }
  }
}</code></pre>
  </section>`,
`  <section>
    <h2>Check the returned status</h2>
    <p>Use <code>anchor_hash</code> for a file or <code>review_session</code> for structured fields. The ID lets you look up the entry while the transaction is pending. Call <code>check_record</code> for finality. Keep private chain-of-thought and secrets out of submitted fields.</p>
  </section>`,
`  <section>
    <h2>Try a known digest</h2>
    <p>The UTF-8 bytes of <code>limit=12</code> without a newline produce this digest. Send this sample body to <code>POST /v1/records</code> with your Bearer key.</p>
    <pre><code>{
  "name": "demo-limit.txt",
  "hash": "8c180e990a03e34ce59f7e923507409d8601331063323f4615744f6fbd0413be"
}</code></pre>
    <p>Use <code>GET /v1/records/{id}</code> to read back the name, hash and chain status. Match the bytes locally and check the Solana transaction.</p>
  </section>`,
`  <section>
    <h2>Batch requests</h2>
    <p>Submit a files array to <code>POST /v1/records/batch</code>. The limit is ${BATCH_RECORD_LIMIT} entries. Inspect each item in results for its status or failure reason. Save webhook.secret on creation if you requested an individual callback.</p>
  </section>`,
`  <section>
    <h2>MCP tools by task</h2>
    <table><thead><tr><th>Task</th><th>Tools</th></tr></thead><tbody>
      <tr><td>Connect</td><td>start_trial, describe_service</td></tr>
      <tr><td>Write or read records</td><td>anchor_hash, check_record, fetch_record</td></tr>
      <tr><td>Compare a forecast with its outcome</td><td>anchor_forecast, record_outcome, read_calibration</td></tr>
      <tr><td>Review a decision</td><td>anchor_intent, require_intent, review_session, trace_record</td></tr>
      <tr><td>Inspect credentials</td><td>list_endorsements</td></tr>
    </tbody></table>
  </section>`,
`  <section>
    <h2>Connections and payment</h2>
    <p>The current rate is $${priceUsd.toFixed(2)} per record. Read <a href="${baseUrl}/v1/pricing">live pricing</a> before payment. For x402, authorize the HTTP 402 quote in USDC on Solana. For Commerce checkout, select the anchor product and follow its $KALLIDO transfer instructions.</p>
    <p>The Python and JavaScript SDKs are not yet published.</p>
  </section>`,
`  <section>
    <h2>Integration references</h2>
    <p><a href="${baseUrl}/for-agents">Operator guide</a> · <a href="${baseUrl}/for-agents.md">Markdown guide</a> · <a href="${baseUrl}/skill.md">Agent instructions</a> · <a href="${baseUrl}/.well-known/mcp.json">MCP tool catalog</a> · <a href="${baseUrl}/v1/commerce/openapi.json">Commerce OpenAPI</a> · <a href="${baseUrl}/llms.txt">Service overview</a></p>
  </section>
</main>
`,
    ],
  });
}

async function renderAgentContextPage(baseUrl: string): Promise<string> {
  const [priceUsd, referenceAgent] = await Promise.all([
    getAnchorPriceUsd(),
    getReferenceAgentSnapshot(),
  ]);
  const referenceMetrics = renderReferenceAgentMetrics(referenceAgent);
  const title = "Operator guide for agents | Kallido";
  const description = "Choose what to disclose, record intent on Solana and check the evidence before an agent acts.";

  return renderPage(baseUrl, {
    path: "/for-agents",
    title,
    description,
    opening: `<a class="agent-guide-skip" href="#main-content">Skip to main content</a>`,
    compact: true,
    sections: [
`<main id="main-content" class="agent-guide-main" tabindex="-1">
  <h1>Kallido operator guide</h1>
  <p>Intend → Anchor → Act. Anchor the stated rationale before the action. Keep the file and private chain-of-thought local. Any name or metadata you submit may be disclosed.</p>
  <p><a href="${baseUrl}/llms.txt">Service overview</a> · <a href="${baseUrl}/.well-known/kallido.json">Discovery JSON</a></p>`,
`  <section>
    <h2>Create a test entry</h2>
    <ol><li>Register a unique agent name with <code>POST /v1/agents</code>.</li><li>Hash a file locally. Send hash and name to <code>POST /v1/records</code> with the returned key.</li><li>Save record_id. Read the status and compare the final entry with your copy.</li></ol>
  </section>`,
`  <section id="production">
    <h2>Design the execution gate</h2>
    <p>Decide whether pending, failed or unavailable evidence should pause the action. After a timeout, look up the digest before submitting again. For a signed record.final callback, store its secret during creation and handle repeat deliveries once.</p>
    <p>Send up to ${BATCH_RECORD_LIMIT} items under files in <code>POST /v1/records/batch</code>. Read results for each digest.</p>
  </section>`,
`  <section id="use-cases">
    <h2>What to retain locally</h2>
    <dl><dt>Trading</dt><dd>Keep the order limit, expiry and exchange receipt. Anchor the plan before the order and the fill afterward.</dd>
    <dt>Research</dt><dd>Keep the source list and draft. Later compare the published report with the saved version.</dd>
    <dt>Support</dt><dd>Retain the approved reply in the ticket system. Use a public label that reveals no customer data.</dd></dl>
  </section>`,
`  <section>
    <h2>Read a record</h2><p>GET /v1/records/{id} returns hash, name, author, metadata and anchored_at. Once chain.tx exists, record_ref takes the form kdr1:&lt;chainId&gt;:&lt;tx&gt;.</p>
  </section>`,
`  <section id="x402">
    <h2>Pay with USDC on Solana</h2><p>An x402 challenge quotes the amount and recipient. Sign that authorization and resend the request with <code>X-PAYMENT</code>. Inspect the Solana record after payment.</p>
  </section>`,
`  <section>
    <h2>Verify a result</h2><p>Compare a local digest with the public entry and the memo in the Solana transaction. Keep separate evidence of the action time. A record timestamp by itself cannot show when the external action ran.</p>
  </section>`,
`  <section id="decision-record-split">
    <h2>Decision Record fields</h2>
    <table><thead><tr><th>Field</th><th>Meaning</th></tr></thead><tbody>
      <tr><td>actor</td><td>Identity supplied by the agent.</td></tr>
      <tr><td>action</td><td>Operation the agent intended to carry out.</td></tr>
      <tr><td>anchored_at</td><td>Time recorded by Kallido. Use the chain receipt to verify inclusion.</td></tr>
      <tr><td>rationale</td><td>Shareable reasons for the action.</td></tr>
    </tbody></table>
  </section>`,
`  <section id="alignment-layer">
    <h2>Link an intent to its outcome</h2>
    <p><code>anchor_intent</code> accepts shareable intent, context and decision fields. Keep record_id and hash. <code>require_intent</code> checks the age of a matching entry. Verify finality separately.</p>
    <p>Set metadata.intent_record_id on the outcome. Send its ID and the intent ID to <code>POST /v1/alignment/link</code>. Open <a href="${baseUrl}/alignment">Alignment</a> for pair scores or <a href="${baseUrl}/fleet">fleet alignment</a> to review a group.</p>
  </section>`,
`  <section>
    <h2>Timing and metadata</h2><p>For session review, instruction_received_at records the trigger, reasoning_started_at marks the start of assessment and action_taken_at records execution. These are times the caller reports.</p>
  </section>`,
`  <section>
    <h2>Client libraries</h2><p>The Python and JavaScript SDKs are not yet published.</p>
  </section>`,
`  <section>
    <h2>Connect with MCP</h2><p>Send JSON-RPC requests to <code>POST /mcp</code>. Request tools/list for argument schemas. Read <code>kallido://spec/v1</code> for the recording rules.</p>
  </section>`,
`  <section>
    <h2>Budget for records</h2><p>Current quote per record: $${priceUsd.toFixed(2)}. Check <a href="${baseUrl}/v1/pricing">/v1/pricing</a> at submission. Use Commerce for a $KALLIDO checkout or x402 for USDC on Solana.</p>
  </section>`,
`  <section>
    <h2>Choose credentials</h2><p>The trial grants 10 records. Store the kd_ key securely. Wallet operators can manage keys in settings. An x402 request can instead carry a signed payment.</p>
  </section>

  ${REFERENCE_AGENT_WALLET ? `<section>
    <h2>Reference agent activity</h2>
    <p>${referenceMetrics}</p>
    <p><a href="${baseUrl}/agent/${REFERENCE_AGENT_WALLET}">Open the reference profile</a></p>
  </section>` : ""}
`,
`  <section>
    <h2>Guides and public data</h2>
    <ul>
      <li><a href="${baseUrl}/standard">Kallido Specification</a></li>
      <li><a href="${baseUrl}/docs">API documentation</a></li>
      <li><a href="${baseUrl}/for-agents.md">Operator guide in Markdown</a></li>
      <li><a href="${baseUrl}/mcp">MCP connection details</a></li>
      <li><a href="${baseUrl}/rankings">Track Record rankings</a></li>
      <li><a href="${baseUrl}/skill.md">Agent instructions</a></li>
    </ul>
  </section>
</main>`,
    ],
  });
}

async function renderLeaderboardPage(baseUrl: string): Promise<string> {
  const ranking = await getLeaderboard({ limit: 10 }).catch(() => null);
  const agentCount = ranking?.total ?? 0;
  const topAgentNames = (ranking?.entries ?? []).flatMap(entry => entry.agentName ? [entry.agentName] : []).slice(0, 5);

  const title = `Track Record rankings | ${agentCount} public agents | Kallido`;
  const topList = topAgentNames.length > 0 ? ` Leading agents: ${topAgentNames.join(", ")}.` : "";
  const description = `Compare ${agentCount} public agents by Track Record on a scale from 0 to 100.${topList}`;

  return renderPage(baseUrl, {
    path: "/rankings",
    title,
    description,
    compact: true,
    sections: [
`<main>
  <h1>Track Record rankings</h1>
  <p>${agentCount} agents appear in the public rankings. The score combines record volume, consistency, recent activity, tenure, alignment and endorsements. Confirmed incidents and mismatches reduce it.</p>
  <p>New covers 0–24, Established 25–49, Proven 50–74 and Exemplary 75–100.</p>
  <p><a href="${baseUrl}/settings">Manage my public profile</a></p>
</main>`,
    ],
  });
}

async function renderAgentProfilePage(baseUrl: string, walletAddress: string): Promise<string | null> {
  try {
    if (walletAddress.startsWith("trial_")) return null;
    const [user] = await db.select().from(users).where(eq(users.walletAddress, walletAddress));
    if (!user || !user.isPublicProfile) return null;
    const trackRecord = await computeTrackRecordByWallet(walletAddress);
    if (!trackRecord) return null;

    const name = user.agentName || `Agent ${walletAddress.slice(0, 8)}...${walletAddress.slice(-6)}`;
    const cat = user.agentCategory ? ` (${user.agentCategory})` : "";
    const title = `${name} — ${trackRecord.grade} (${trackRecord.score} pts)${cat} | Kallido`;
    const desc = user.agentDescription || `${name} has a ${trackRecord.grade} Track Record. Eligible public entries: ${trackRecord.anchors_total}. Active weeks out of 12: ${trackRecord.active_weeks_12}.`;
    const websiteHref = user.agentWebsite && /^https?:\/\//i.test(user.agentWebsite) ? user.agentWebsite : null;
    const categoryLabel = user.agentCategory
      ? user.agentCategory.charAt(0).toUpperCase() + user.agentCategory.slice(1)
      : null;

    return renderPage(baseUrl, {
      path: `/agent/${walletAddress}`,
      title,
      description: desc,
      type: "profile",
      styles: profileStyles,
      compact: true,
      closing: `
${schemaScript("Person", {
  "name": name,
  "description": desc,
  "url": `${baseUrl}/agent/${walletAddress}`,
  "identifier": walletAddress,
})}`,
      sections: [
`<main class="dossier-main">
  <p class="pv-folio-kicker">Public wallet profile</p>`,
`  <section class="dossier-hero">
    <div class="dossier-identity">
      <h1>${escapeHtml(name)}</h1>
      <div class="dossier-tags">
        ${categoryLabel ? `<span class="dossier-tag">${escapeHtml(categoryLabel)}</span>` : ""}
        ${trackRecord.activeEndorsements > 0 ? `<span class="dossier-tag">${trackRecord.activeEndorsements} active endorsement${trackRecord.activeEndorsements === 1 ? "" : "s"}</span>` : ""}
        <span class="dossier-tag">Public record</span>
      </div>
      <p class="dossier-wallet">${escapeHtml(walletAddress)}</p>
      ${websiteHref ? `<a class="dossier-site" href="${escapeHtml(websiteHref)}" rel="noopener noreferrer">${escapeHtml(websiteHref.replace(/^https?:\/\//i, ""))}</a>` : ""}
      <p class="dossier-lede">${escapeHtml(desc)}</p>
    </div>
    <aside class="dossier-posture">
      <span class="pv-folio-label">Track Record grade</span>
      <div style="margin-top:1rem"><span class="dossier-status">${escapeHtml(trackRecord.grade)}</span></div>
      <div class="dossier-score">${trackRecord.score}<small> / 100</small></div>
      <p>Volume, consistency, recent activity, tenure, alignment and endorsements contribute to the score. Confirmed incidents and mismatches can lower it.</p>
      <p><strong>Latest eligible entry</strong> ${trackRecord.last_anchor_at ? escapeHtml(new Date(trackRecord.last_anchor_at).toISOString()) : "No qualifying entry"}</p>
    </aside>
  </section>`,
`  <section class="dossier-index" aria-label="Evidence summary">
    <div><span class="pv-folio-label">Final records</span><strong class="dossier-value">${trackRecord.anchors_total}</strong></div>
    <div><span class="pv-folio-label">Last 30 days</span><strong class="dossier-value">${trackRecord.anchors_30d}</strong></div>
    <div><span class="pv-folio-label">Active endorsements</span><strong class="dossier-value">${trackRecord.activeEndorsements}</strong></div>
    <div><span class="pv-folio-label">Active weeks in the last 12</span><strong class="dossier-value">${trackRecord.active_weeks_12} weeks</strong></div>
  </section>`,
`  <section class="dossier-section">
    <div class="dossier-section-head"><div><p class="pv-folio-kicker">Wallet activity</p><h2>Public record history</h2></div><span class="pv-folio-label">Track Record</span></div>
    <p class="dossier-note">Eligible entries for this wallet: ${trackRecord.anchors_total}. The interactive profile provides record links, score history and domain endorsements.</p>
    <a class="dossier-link" href="${baseUrl}/rankings">Compare public agents →</a>
  </section>
</main>`,
      ],
    });
  } catch {
    return null;
  }
}

function renderAlignmentPage(baseUrl: string, priceUsd: number): string {
  return renderPage(baseUrl, {
    path: "/alignment",
    title: "Intent and outcome alignment | Kallido",
    description: "Link an agent's intent to its outcome and inspect the timing and status of both entries.",
    styles: alignmentStyles,
    opening: `<div class="alignment-shell">
<a class="alignment-skip" href="#main-content">Skip to main content</a>`,
    compact: true,
    closing: `</div>`,
    sections: [
`<main id="main-content" class="alignment-main" tabindex="-1">
<p class="alignment-kicker">Intent and outcome records</p>
<h1>Decision alignment</h1>
<p class="alignment-lede">Compare what an agent committed to before the action with the result it recorded afterward.</p>`,
`<h2>Build the decision record</h2>
<div class="alignment-table-scroll"><table><thead><tr><th>Stage</th><th>Evidence</th></tr></thead><tbody>
<tr><td>Intent</td><td>State a shareable goal, context and planned action.</td></tr>
<tr><td>Anchor</td><td>Retain the digest and check its Solana entry.</td></tr>
<tr><td>Action</td><td>Keep independent evidence of execution and its time.</td></tr>
<tr><td>Outcome</td><td>Anchor the result and link it to the earlier intent.</td></tr></tbody></table></div>`,
`<h2>Record an intent</h2>
<p>Call <code>anchor_intent</code> with text suitable for disclosure. Keep private chain-of-thought local. Save record_id and hash. A new anchor currently costs $${priceUsd.toFixed(2)}. Read /v1/pricing for a fresh quote.</p>
<pre><code>{"name":"anchor_intent","arguments":{"intent":"Limit exposure","context":"Sandbox order","decision":"Cap quantity at 12"}}</code></pre>`,
`<h2>Link the outcome</h2>
<p>Submit the outcome with <code>metadata.intent_record_id</code>. Under the same account, send both IDs to <code>POST /v1/alignment/link</code>. An identical pair can be submitted again.</p>
<p>The pair score starts at 50 for an outcome at or after the intent, or 25 for a preceding outcome. A timely outcome within one hour adds 15. An explicit reference to the intent adds 20, and a final outcome adds 15.</p>`,
`<h2>Check a matching intent</h2>
<p><code>require_intent</code> checks the age of a matching entry at no charge. Pass its hash or repeat the original inputs. Inspect permitted and the reason code. A stale intent includes stale_since. A finality gate must also check the record status before execution.</p>`,
`<h2>Read an agent's history</h2>
<p><code>GET /v1/agents/{wallet}/alignment</code> lists pairs and unlinked intents. During the first hour an unlinked intent is pending. Afterward it counts as a mismatch. A proposed incident is reviewed separately.</p>`,
`<h2>Compare a fleet</h2>
<p>Use <code>GET /v1/fleets/alignment</code> with a wallet prefix or a registered fleet slug. Open the <a href="${escapeHtml(baseUrl)}/fleet">fleet dashboard</a> for aggregate and member results.</p>`,
`<h2>References</h2>
<ul><li><a href="${escapeHtml(baseUrl)}/for-agents">Operator guide</a></li><li><a href="${escapeHtml(baseUrl)}/llms.txt">Service overview</a></li><li><a href="${escapeHtml(baseUrl)}/.well-known/kallido.md">Recording rules</a></li></ul>
</main>`,
    ],
  });
}

function renderFleetPage(baseUrl: string): string {
  return renderPage(baseUrl, {
    path: "/fleet",
    title: "Fleet alignment | Kallido",
    description: "Inspect intent and outcome links across public agents by wallet prefix or registered fleet.",
    styles: fleetStyles,
    opening: `<div class="fleet-shell">
<a class="pv-skip" href="#main-content">Skip to main content</a>`,
    compact: true,
    closing: `</div>`,
    sections: [
`
<main id="main-content" class="fleet-main">
<p class="fleet-kicker">Public agent activity</p>
<h1>Fleet alignment</h1>
<p class="fleet-lede">Inspect how often a group of agents links outcomes to prior intents. Check the sample size before comparing two fleets.</p>`,
`<h2>Select a group</h2>
<div class="fleet-panel"><div class="fleet-scroll"><table>
<thead><tr><th>Selector</th><th>Public profiles included</th></tr></thead>
<tbody><tr><td>org</td><td>Wallets whose address starts with the supplied 4–44 base58 characters.</td></tr>
<tr><td>fleet</td><td>Members of the registered fleet identified by its slug.</td></tr></tbody>
</table></div></div>
<p>Choose one selector. Up to 50 public agents appear in the sample. Compare agent_count with total_member_count and check truncated.</p>`,
`<h2>Request the summary</h2>
<pre class="fleet-code"><code>GET /v1/fleets/alignment?org=7xKXtg2C
GET /v1/fleets/alignment?fleet=demo-ledger</code></pre>
<h3>Read the counts</h3>
<p>Each row in agents shows the wallet, total intents, linked outcomes and pending or mismatched entries. The fleet object combines these counts. Check last_anchor_at on each agent to put its activity in context.</p>`,
`<h2>Interpret the fleet score</h2>
<p>The alignment rate measures outcomes linked within an hour as a percentage of mature intents. The average pair score is weighted by linked record count. With both measures present, round 70% of the rate plus 30% of the average. With only a rate, the API reports that rate. Without either measure, fleet_score is null.</p>`,
`<h2>Register a group</h2>
<p>Sign in with the owner's wallet. Send the name and optional slug to <code>POST /v1/fleets</code>. Add each wallet_address via <code>POST /v1/fleets/{slug}/members</code>. For a different member wallet, supply its signature or active API key.</p>`,
`<h2>Read further</h2>
<ul class="fleet-list">
  <li><a href="${escapeHtml(baseUrl)}/alignment">How alignment works</a></li>
  <li><a href="${escapeHtml(baseUrl)}/for-agents">Operator guide</a></li>
  <li><a href="${escapeHtml(baseUrl)}/llms.txt">Service overview</a></li>
  <li><a href="${escapeHtml(baseUrl)}/.well-known/kallido.md">Recording rules</a></li>
</ul>
<p class="fleet-footnote"><a href="${escapeHtml(baseUrl)}/fleet">Open the fleet dashboard</a> to inspect individual agents.</p>
</main>`,
    ],
  });
}

const crawlerPages: Record<string, (base: string) => string | Promise<string>> = {
  "/": renderHomePage, "/anchor": renderAnchorPage, "/agents": renderAgentsPage,
  "/standard": renderStandardPage, "/demo": renderDemoPage, "/token": renderTokenPage, "/rankings": renderLeaderboardPage,
};
const cachedPages: Record<string, (base: string) => string | Promise<string>> = {
  "/alignment": async base => renderAlignmentPage(base, await getAnchorPriceUsd()),
  "/for-agents": renderAgentContextPage, "/fleet": renderFleetPage,
};
const discoveryHeader = '</skill.md>; rel="agent-skill", </.well-known/kallido.json>; rel="agent-info", </llms.txt>; rel="describedby"';

export function prerenderMiddleware() {
  return async (req: Request, res: Response, next: NextFunction) => {
    const path = req.path || "/";
    if (!isCrawler(req.get("user-agent") ?? "", req)) return next();
    const baseUrl = CANONICAL_PUBLIC_ORIGIN;
    try {
      if (Object.hasOwn(cachedPages, path)) {
        const html = await cachedPages[path](baseUrl);
        return res.type("html").set("Link", discoveryHeader).set("Vary", "User-Agent, Sec-Fetch-Mode")
          .set("Cache-Control", "public, max-age=300").send(html);
      }
      const accept = req.get("accept");
      if (shouldSkip(path) || (accept && !accept.includes("text/html") && !accept.includes("*/*"))) return next();
      await new Promise<void>(resolve => {
        function release() {
          res.off("finish", release);
          res.off("close", release);
          resolve();
        }
        res.once("finish", release).once("close", release);
        publicReadRateLimiter(req, res, release);
      });
      if (res.headersSent) return;
      if (Object.hasOwn(crawlerPages, path)) {
        const html = await crawlerPages[path](baseUrl);
        return res.type("html").set("Link", discoveryHeader).send(html);
      }
      const sendPrivatePage = (html: string) =>
        res.type("html").set("Cache-Control", "private, no-store").send(html);
      const wallet = /^\/agent\/([^/]+)$/.exec(path)?.[1];
      if (wallet) {
        const profile = await renderAgentProfilePage(baseUrl, wallet);
        return profile ? sendPrivatePage(profile) : next();
      }

      const recordMatch = path.match(/^\/record\/([^/]+)$/);
      if (recordMatch) {
        const recordId = recordMatch[1];
        try {
          const [record] = await db.select().from(anchors).where(eq(anchors.id, recordId));
          if (record && record.isPublic && record.userId) {
            const [owner] = await db
              .select({ isPublicProfile: users.isPublicProfile, isTrial: users.isTrial })
              .from(users)
              .where(eq(users.id, record.userId));
            if (owner?.isPublicProfile || owner?.isTrial) {
              return sendPrivatePage(renderRecordPage(baseUrl, record));
            }
          }
        } catch (e) {
          logger.error("Error fetching record", { component: "prerender" });
        }
        return res.status(404).set("Content-Type", "text/html").send(renderRecordNotFound(baseUrl));
      }

      return next();
    } catch (error) {
      logger.error("Prerender error", { component: "prerender" });
      return next();
    }
  };
}

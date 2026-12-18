import { sendError } from "../http-error";
import { BATCH_RECORD_LIMIT, MAX_WEBHOOK_ATTEMPTS, webhookRetryDelayMs } from "../limits";
import { toRecordDetail } from "./record-shape";
import { getChainName, getNetwork } from "../solana";
import { type Express } from "express";
import { db } from "../db";
import { logger } from "../logger";
import { publicReadRateLimiter } from "../reliability";
import { anchors, users } from "@shared/schema";
import { eq } from "drizzle-orm";
import { getAnchorPriceUsd } from "../pricing";
import { AUDIT_LOG_JSON_SCHEMA } from "../recordSchema";
import { TRIAL_QUOTA, buildRecordRef } from "./helpers";
import { getTxExplorerUrl } from "../blockchain";
import { CANONICAL_PUBLIC_ORIGIN } from "../publicOrigin";
import { publicRecordStatus } from "../finality";

const CANONICAL_SPECIFICATION_URL = `${CANONICAL_PUBLIC_ORIGIN}/standard`;

const recordDetailExample = `## Reading a record

GET /v1/records/{id} and GET /v1/records/by-hash/{hash} return the public detail. This example shows an entry awaiting a transaction.

\`\`\`json
{
  "record_id": "9731d44c-9a31-4c62-9f4d-011116300c15",
  "status": "pending",
  "hash": "8c180e990a03e34ce59f7e923507409d8601331063323f4615744f6fbd0413be",
  "name": "demo-limit.txt",
  "record_url": "https://kallido.xyz/record/9731d44c-9a31-4c62-9f4d-011116300c15",
  "chain": {"id": "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp", "name": "Solana", "cluster": "mainnet", "tx": null, "explorer_url": null, "status": "pending"},
  "author": "trading-agent-demo",
  "anchored_at": "2026-12-04T08:00:03Z",
  "metadata": null
}
\`\`\`

Once chain.tx exists, record_ref takes the form kdr1:<cluster>:<signature>. GET /v1/chain identifies the configured cluster: chain.id is the CAIP-2 identifier (solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp on mainnet, solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1 on devnet). For public entries, /record/{id} displays the record, /record/{id}.json returns data and /v1/records/{id}/sheet.pdf provides a record sheet.`;

const firstRecordGuide = `## First entry

1. POST /v1/agents with {"agent_name":"trading-agent-demo"} using a unique name. Store the returned api_key securely. The trial includes ${TRIAL_QUOTA} records. Its limit, used and left fields track the allowance.
2. Save the exact input locally. For the UTF-8 bytes of limit=12 without a newline, the SHA-256 digest is 8c180e990a03e34ce59f7e923507409d8601331063323f4615744f6fbd0413be.
3. POST /v1/records with Authorization: Bearer <your key> and Content-Type: application/json. For this example, send the following body.

\`\`\`json
{"hash":"8c180e990a03e34ce59f7e923507409d8601331063323f4615744f6fbd0413be","name":"demo-limit.txt"}
\`\`\`

4. Save record_id and read GET /v1/records/{id}. A new entry returns 201. An accessible duplicate returns 200 with existing set to true. A pending entry still awaits confirmation. When status is final, compare the ledger digest before your operator releases the action. Handle failed according to that operator's policy.`;

const localHashExamples = `## Hash a file locally

JavaScript / TypeScript (Node.js):

\`\`\`js
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
const bytes = await readFile("plan.txt");
const hash = createHash("sha256").update(bytes).digest("hex");
console.log(JSON.stringify({name: "demo-plan.txt", hash}));
\`\`\`

Python:

\`\`\`python
from hashlib import sha256
from pathlib import Path
import json

digest = sha256(Path("plan.txt").read_bytes()).hexdigest()
print(json.dumps({"name": "demo-plan.txt", "hash": digest}))
\`\`\`

Both snippets produce the JSON body for POST /v1/records. Keep the key outside that body. Save record_url and verify the first entry. To check a second record, change the plan locally, hash the revised bytes and submit the new digest. Each version has its own record_id.`;

const mcpToolGuide = `## MCP tools

Use POST /mcp for JSON-RPC. GET /mcp explains the connection. Request tools/list for the server's input schemas.

| Task | Tools |
| --- | --- |
| Get a key or read current terms | start_trial, describe_service |
| Anchor bytes or a staged forecast | anchor_hash, anchor_forecast |
| Save an intent or check its age | anchor_intent, require_intent |
| Inspect an entry or fetch Markdown | check_record, fetch_record |
| Record a session or follow related entries | review_session, trace_record |
| Score a forecast or inspect past estimates | record_outcome, read_calibration |
| Read domain endorsements | list_endorsements |

Read kallido://spec/v1 for the recording rules.`;

const clientLibraryNote = `## Client libraries

The Python SDK, JavaScript SDK and GitHub Action are not yet published. Use REST or an MCP client for the calls in this guide.`;

const paymentGuide = `## Commerce and x402

Read GET /v1/pricing for the live rate. With x402, submit a record request without a key. On HTTP 402, inspect accepts for the amount, asset, network and recipient. Authorize the quoted USDC payment on Solana and repeat the request with X-PAYMENT. The record itself belongs on Solana.

For $KALLIDO checkout, read GET /v1/commerce/products. Sign these four lines with the payer wallet (ed25519 signMessage, base58 signature), using the digest and the payer address exactly as the wallet shows it.

\`\`\`text
Kallido checkout v1
product: anchor
hash: <hash>
payer: <payer_wallet>
\`\`\`

The quote lasts 20 minutes. Each account can create ten quotes in a rolling hour across its keys. An open quote for the same account and hash returns the original payment instructions (HTTP 200). An unpaid quote leaves the hash available to other accounts. POST /v1/commerce/checkout takes product_id "anchor", inputs containing hash and name, payer_wallet and payer_wallet_signature. Transfer the quoted amount_base_units to pay_to using that wallet. POST /v1/commerce/confirm takes checkout_id and tx_hash. Read GET /v1/commerce/checkout/{id} to inspect progress.`;

const webhookGuide = `## Webhooks

Provide a public HTTPS receiver and save the returned webhook secret. A record notification has type record.final, an ISO timestamp and a data object containing the record. Operator notifications use account.alert.

Read webhook-id, webhook-timestamp and webhook-signature. Accept Unix seconds within 300 seconds in either direction. Decode the base64 key after whsec_. Compute HMAC-SHA256 over the UTF-8 bytes of the ID, a period, the timestamp, a period and the unchanged request body. Compare the base64 result in constant time against a v1, signature. Verify before parsing JSON.

Expect up to five attempts with delays of 10, 40, 160 and 640 seconds. Commit the verified webhook ID and the event's effect in one transaction. Manual retries keep the same ID.`;

const decisionFields = `## Decision Record fields

- actor identifies the agent as reported by the submitter.
- action names the operation.
- rationale summarizes the reasons the agent can share.
- anchored_at is the record timestamp. Use chain.tx to check inclusion independently.`;

const trackRecordGuide = `## Track Record

GET /v1/track-record/{wallet} returns a public score from 0 to 100. New covers 0–24, Established 25–49, Proven 50–74 and Exemplary 75–100. GET /v1/rankings lists public agents by score.

Eligible final public entries contribute up to 35 points for volume, 20 for activity across 12 weeks, 10 for activity in 30 days and 10 for tenure. Timely intent/outcome pairs contribute up to 10. Up to three endorsements contribute 15 in total. Confirmed minor incidents cost 6 points each and major incidents cost 20. Starting with five linked pairs, timely links count toward alignment and the mismatch fraction can deduct up to 8.

Volume grows logarithmically and reaches its cap at 250 records. Recent activity reaches its cap at 15 eligible records in 30 days. Tenure reaches full length at 180 days and declines with inactivity after day 30, reaching zero at day 120. An eligible endorser contributes between 1 and 5 points before the ring adjustment, based on its latest score. Circular endorsements receive half weight. Kallido rounds the combined score to a whole number within 0–100.`;

const alignmentGuide = `## Following a decision

Use anchor_intent for a shareable plan. require_intent checks whether that account has a matching entry within the requested age. For the result, call anchor_hash with metadata.intent_record_id. POST /v1/alignment/link takes the two distinct IDs, intent_record_id and outcome_record_id. Repeat the same pair safely. GET /v1/agents/{wallet}/alignment returns recent links and outstanding intents.

To review a group, query GET /v1/fleets/alignment with either fleet=<slug> or org=<wallet prefix>. Inspect the member counts and the fleet score alongside the sample size. Use GET /v1/agents/{wallet}/trace?record_id=<id> for the evidence around one action.`;

const privacy = "Hash the stated rationale on your own device. The digest, name and any metadata you supply reach Kallido. Keep prompts, credentials and private chain-of-thought out of those fields.";
const instructions = "Intend → Anchor → Act. " + privacy;
const specification = "Kallido Specification (HTML): https://kallido.xyz/standard";
const quote = (priceUsd: number) => `Current quote per record: $${priceUsd}. Read /v1/pricing for a fresh quote.`;
const guides = {
  skill: (baseUrl: string, priceUsd: number) => [
    `---
name: Kallido
description: Anchor an agent's stated rationale before the action and check the resulting Solana entry.
version: 1.0.0
author: kallido.xyz
---`,
    `# Kallido agent instructions`,
    instructions,
    firstRecordGuide,
    mcpToolGuide,
    alignmentGuide,
    quote(priceUsd),
    `Connect at ${baseUrl}/mcp. Read ${baseUrl}/llms-full.txt for callbacks, payments and independent verification.`,
  ].join("\n\n") + "\n",
  overview: (priceUsd: number) => [
    `# Kallido | Agent overview`,
    `Intend → Anchor → Act. On Solana, an agent can place a digest in the public ledger before it acts. ${privacy}`,
    specification,
    firstRecordGuide,
    localHashExamples,
    decisionFields,
    mcpToolGuide,
    clientLibraryNote,
    quote(priceUsd),
    `## Payments and delivery`,
    `Use x402 to pay a quoted amount in USDC on Solana. Commerce quotes $KALLIDO on Solana via /v1/commerce/products. To receive a signed record.final webhook, supply webhook_url when creating a record. Save the secret in the response. See /llms-full.txt for signature checks and retries.`,
    trackRecordGuide,
    `Operator guide and examples: https://kallido.xyz/for-agents.md`,
  ].join("\n\n") + "\n",
  reference: (baseUrl: string, priceUsd: number) => [
    `# Kallido | Integration reference`,
    specification,
    instructions,
    firstRecordGuide,
    localHashExamples,
    recordDetailExample,
    decisionFields,
    `## Batches and retrieval`,
    `Send {"files":[{"name":"demo-limit.txt","hash":"8c180e990a03e34ce59f7e923507409d8601331063323f4615744f6fbd0413be"}]} to POST /v1/records/batch. Group up to ${BATCH_RECORD_LIMIT} files. Read results per item, including existing and any error reason. GET /v1/records/status?ids=<id1>,<id2> returns records in the requested order. A hidden or unknown ID yields not_found.`,
    `GET /v1/explorer/records searches the public ledger. Use its cursor for subsequent pages. Obtain a record badge at /badge/record/{id}.svg or its Markdown at /badge/record/{id}.md.`,
    mcpToolGuide,
    clientLibraryNote,
    paymentGuide,
    quote(priceUsd),
    `Stripe Checkout provides prepaid credits. Start at POST /api/credits/stripe/checkout and use GET /api/credits/stripe/status/{sessionId} to check settlement. Credit is posted after validation of the signed Stripe webhook.`,
    webhookGuide,
    alignmentGuide,
    `## Forecasts and outcomes`,
    `Keep one decision_id across stages of anchor_forecast. Later, the owner can submit one score from 0 to 1 with record_outcome or POST /v1/outcomes. Read GET /v1/calibration/{agentId} for public outcomes. A positive confidence gap means the forecast exceeded the observed result.`,
    trackRecordGuide,
    `## Endorsements and incidents`,
    `Use GET /v1/agents/{wallet}/endorsements for domain credentials. Inspect the endorser, domain and expiry before delegating. GET /v1/agents/{wallet}/incidents lists recorded incidents. Confirmed incidents affect Track Record. Inspect the score components, penalties and updated_at when comparing agents.`,
    `Read the session schema at ${baseUrl}/.well-known/kallido-record-schema.json. Examples for operators: https://kallido.xyz/for-agents.md.`,
  ].join("\n\n") + "\n",
  operator: (baseUrl: string, priceUsd: number) => [
    `---
title: Kallido operator guide
description: Connect an agent to the decision ledger and verify its first entry.
url: ${baseUrl}/for-agents.md
human_page: ${baseUrl}/for-agents
---`,
    `# Kallido operator guide`,
    specification,
    instructions,
    firstRecordGuide,
    `## Where the gate belongs`,
    `A trading agent can anchor a digest of its position limit before placing an order. Retain the exchange receipt separately. A research agent can record its source list before publication and anchor the released report afterward. A support agent can hash the approved response without including customer details in the file label.`,
    `A timeout leaves the request's outcome unknown. Look up GET /v1/records/by-hash/{hash} before retrying. Check the returned status. Decide in advance whether a pending or failed entry should pause a deployment, trade or publication. Total latency depends on the network.`,
    decisionFields,
    mcpToolGuide,
    alignmentGuide,
    webhookGuide,
    paymentGuide,
    quote(priceUsd),
    clientLibraryNote,
    trackRecordGuide,
    `Use ${baseUrl}/.well-known/kallido-record-schema.json for session fields. Read ${baseUrl}/llms-full.txt for batch requests and forecast calibration.`,
  ].join("\n\n") + "\n",
};

const sitePages = [
  ["/", "weekly", "1.0"],
  ["/agents", "daily", "0.9"],
  ["/explorer", "weekly", "0.7"],
  ["/how-it-works", "weekly", "0.7"],
  ["/for-agents", "weekly", "0.7"],
  ["/alignment", "weekly", "0.7"],
  ["/developers", "weekly", "0.7"],
  ["/rankings", "daily", "0.9"],
  ["/compare", "weekly", "0.7"],
  ["/standard", "monthly", "0.9"],
  ["/docs", "monthly", "0.8"],
  ["/mcp", "monthly", "0.8"],
  ["/docs/trading", "monthly", "0.7"],
  ["/docs/decision-records", "monthly", "0.7"],
  ["/docs/incident-events", "monthly", "0.7"],
] as const;

const docs = Object.fromEntries(Object.entries({
  agent_context: "/for-agents.md", llms: "/llms.txt", full: "/llms-full.txt",
  spec: "/.well-known/kallido.md", agent: "/.well-known/agent.json",
  openai_plugin: "/.well-known/ai-plugin.json", mcp_manifest: "/.well-known/mcp.json",
}).map(([key, path]) => [key, CANONICAL_PUBLIC_ORIGIN + path]));
const endpoint = CANONICAL_PUBLIC_ORIGIN + "/mcp";
const badgeColors = {
  missing: ["Not Found", "#3B3B3B", "#2A2A2A", "#666"],
  final: ["anchored", "#0D9B6A", "#0A7D55", "#14F195"],
  pending: ["Pending", "#92690D", "#7A580B", "#FBD34D"],
};

function recordBadge(state: keyof typeof badgeColors) {
  const [statusText, statusColor, statusColorDark, dotColor] = badgeColors[state];
  const labelText = "Kallido";
  const pad = 10, dotR = 3.5, dotSpace = 12;
  const labelWidth = Math.round(labelText.length * 6.8 + pad * 2);
  const statusWidth = Math.round(statusText.length * 6.6 + pad * 2 + dotSpace);
  const totalWidth = labelWidth + statusWidth;
  const h = 24, r = 5;
  const box = `width="${totalWidth}" height="${h}"`;
  const baseline = h / 2 + 4;
  const gradient = (id: string, start: string, end: string) => `    <linearGradient id="${id}" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="${start}"/>
      <stop offset="100%" stop-color="${end}"/>
    </linearGradient>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" ${box} role="img" aria-label="${labelText}: ${statusText}">
  <title>${labelText}: ${statusText}</title>
  <defs>
${gradient("bg", "#1E1E1E", "#161616")}
${gradient("st", statusColor, statusColorDark)}
    <clipPath id="cr">
      <rect ${box} rx="${r}"/>
    </clipPath>
  </defs>
  <g clip-path="url(#cr)">
    <rect ${box} fill="url(#bg)"/>
    <rect x="${labelWidth}" width="${statusWidth}" height="${h}" fill="url(#st)"/>
  </g>
  <rect ${box} rx="${r}" fill="none" stroke="rgba(255,255,255,0.08)" stroke-width="1"/>
  <circle cx="${labelWidth + pad + dotR}" cy="${h / 2}" r="${dotR}" fill="${dotColor}"/>
  <g text-anchor="middle" font-family="'Segoe UI','Helvetica Neue',Arial,sans-serif" font-weight="600" font-size="11" text-rendering="geometricPrecision">
    <text x="${labelWidth / 2}" y="${baseline}" fill="rgba(255,255,255,0.9)" letter-spacing="0.5">${labelText}</text>
    <text x="${labelWidth + dotSpace + (statusWidth - dotSpace) / 2}" y="${baseline}" fill="rgba(255,255,255,0.95)">${statusText}</text>
  </g>
</svg>`;
}

export function registerContentRoutes(app: Express) {

  app.get("/.well-known/kallido.md", async (_req, res) => {
    const baseUrl = CANONICAL_PUBLIC_ORIGIN;
    const priceUsd = await getAnchorPriceUsd();

    const spec = `# Kallido Specification v1

Kallido Specification (HTML): https://kallido.xyz/standard

## Intend → Anchor → Act

The intent must precede the action. An outcome records what followed. Keep the original bytes and independent evidence of execution so a reviewer can check both the digest and the order.

1. State the actor, intended action and rationale. Keep chain-of-thought, secrets and private inputs local. Hash a stable copy with SHA-256.
2. Submit the digest with a safe name via POST /v1/records. For a linkable intent, use metadata.type = "alignment_check" or call anchor_intent with shareable text.
3. Save record_id. For a finality gate, wait for status = "final" before releasing the action. An ID or a successful require_intent lookup alone cannot establish chain finality.
4. Anchor the result with metadata.intent_record_id. Send both intent_record_id and outcome_record_id to POST /v1/alignment/link. A session seal can mark the boundary of a run.

## Independent checks

Recompute the digest from the retained bytes. Inspect chain.tx on the network in chain.id. Find the memo kallido:v1:<digest> in that transaction and check that it was signed by the Kallido signer. Order entries by slot when block times coincide. Compare the intent with a separately dated receipt of the action. A digest binds bytes. It cannot establish motive, truth, ownership or the identity behind a label.

## Signed entries

GET /v1/spec lists the signed fields. Wrap them in {"record": {...}} for both POST calls. The stored media type is application/vnd.kallido.record+json. The anchor response identifies mainnet or testnet in chain_anchor.network. POST /v1/spec/validate checks it without writing an anchor. POST /v1/spec/anchor submits it. Sign the canonical fields, including any optional accountability fields. A signature identifies a signing key.

${decisionFields}

${firstRecordGuide}

${recordDetailExample}

${alignmentGuide}

${trackRecordGuide}

${mcpToolGuide}

${paymentGuide}

${webhookGuide}

${clientLibraryNote}

Current quote per record: $${priceUsd}. Read /v1/pricing for a fresh quote.

Service and schema: ${baseUrl}/.well-known/kallido.json and ${baseUrl}/.well-known/kallido-record-schema.json.
`;

    res.setHeader('Content-Type', 'text/markdown; charset=utf-8');
    res.send(spec);
  });

  app.get("/.well-known/kallido-record-schema.json", (req, res) => {
    res.setHeader("Content-Type", "application/schema+json; charset=utf-8");
    res.setHeader("Cache-Control", "public, max-age=3600");
    res.json(AUDIT_LOG_JSON_SCHEMA);
  });


  app.get("/record/:id.json", publicReadRateLimiter, async (req, res) => {
    try {
      const { id } = req.params;
      
      const [anchor] = await db
        .select()
        .from(anchors)
        .where(eq(anchors.id, id));

      if (!anchor || !anchor.isPublic) {
        return sendError(res, 404, {
          code: "not_found",
          message: "No public record matches this ID"
        });
      }

      if (!anchor.userId) {
        return sendError(res, 404, { code: "not_found", message: "Record not found" });
      }
      const [recordOwner] = await db.select({ isPublicProfile: users.isPublicProfile }).from(users).where(eq(users.id, anchor.userId));
      if (!recordOwner?.isPublicProfile) {
        return sendError(res, 404, { code: "not_found", message: "Record not found" });
      }

      const record = toRecordDetail(anchor);
      res.setHeader("Cache-Control", "private, no-store");
      res.json(record);
    } catch (error) {
      logger.withRequest(req).error("Failed to fetch record JSON");
      sendError(res, 500, { code: "internal_error", message: "Unable to read the record" });
    }
  });

  app.get("/badge/record/:id.svg", publicReadRateLimiter, async (req, res) => {
    try {
      const recordId = req.params.id;

      const [record] = await db
        .select()
        .from(anchors)
        .where(eq(anchors.id, recordId));


      let ownerIsPublic = false;
      if (record && record.isPublic !== false && record.userId) {
        const [badgeOwner] = await db.select({ isPublicProfile: users.isPublicProfile }).from(users).where(eq(users.id, record.userId));
        ownerIsPublic = badgeOwner?.isPublicProfile === true;
      }

      const state = !record || record.isPublic === false || !ownerIsPublic ? "missing"
        : publicRecordStatus(record) === "final" ? "final" : "pending";
      res.set({ "Content-Type": "image/svg+xml", "Cache-Control": "private, no-store" }).send(recordBadge(state));
    } catch (error) {
      logger.withRequest(req).error("Failed to generate badge");
      sendError(res, 500, { message: "Failed to render badge" });
    }
  });

  app.get("/badge/record/:id.md", publicReadRateLimiter, async (req, res) => {
    try {
      const recordId = req.params.id;
      const baseUrl = `https://${req.get("host")}`;
      const badgeUrl = `${baseUrl}/badge/record/${recordId}.svg`;

      const [record] = await db
        .select()
        .from(anchors)
        .where(eq(anchors.id, recordId));

      if (!record || !record.isPublic) {
        return sendError(res, 404, { message: "Record not found" });
      }

      if (!record.userId) {
        return sendError(res, 404, { message: "Record not found" });
      }
      const [mdOwner] = await db.select({ isPublicProfile: users.isPublicProfile }).from(users).where(eq(users.id, record.userId));
      if (!mdOwner?.isPublicProfile) {
        return sendError(res, 404, { message: "Record not found" });
      }

      const derivedExplorerUrl = publicRecordStatus(record) === "final"
        ? getTxExplorerUrl(record.txHash)
        : null;
      const linkUrl = derivedExplorerUrl ?? `${baseUrl}/record/${recordId}`;

      const markdown = `[![Kallido record](${badgeUrl})](${linkUrl})`;
      res.setHeader("Content-Type", "text/plain; charset=utf-8");
      res.setHeader("Cache-Control", "private, no-store");
      res.send(markdown);
    } catch (error) {
      logger.withRequest(req).error("Failed to generate badge markdown");
      sendError(res, 500, { message: "Error generating badge markdown" });
    }
  });

  app.get("/record/:id.md", publicReadRateLimiter, async (req, res) => {
    try {
      const { id } = req.params;
      
      const [anchor] = await db
        .select()
        .from(anchors)
        .where(eq(anchors.id, id));

      if (!anchor || !anchor.isPublic) {
        return sendError(res, 404, { message: "Record not found" });
      }

      if (!anchor.userId) {
        return sendError(res, 404, { message: "Record not found" });
      }
      const [mdRecordOwner] = await db.select({ isPublicProfile: users.isPublicProfile }).from(users).where(eq(users.id, anchor.userId));
      if (!mdRecordOwner?.isPublicProfile) {
        return sendError(res, 404, { message: "Record not found" });
      }

      const baseUrl = `https://${req.get('host')}`;
      const cluster = getNetwork();
      const timestamp = anchor.createdAt?.toISOString() || 'Unknown';
      const txHash = anchor.txHash || null;
      const canonicalId = buildRecordRef(cluster, txHash);
      const isConfirmed = publicRecordStatus(anchor) === "final" && txHash;
      
      const markdown = `# Kallido anchor record

## Entry details

- Name: ${anchor.name}
- Author: ${anchor.author || 'Unspecified'}
- Recorded: ${timestamp}
- Status: ${publicRecordStatus(anchor)}
- Ledger reference: ${canonicalId || 'Awaiting transaction'}
- Finality check: ${isConfirmed ? 'Final' : 'Finality unverified'}

## Check the bytes

Compute SHA-256 locally for the original file and compare the result with ${anchor.hash}.

- Chain: ${getChainName()} (${cluster})
- Transaction: ${txHash || 'Unavailable'}
- Explorer: ${getTxExplorerUrl(anchor.txHash) || 'Unavailable'}

## Other formats

JSON: ${baseUrl}/record/${anchor.id}.json
HTML: ${baseUrl}/record/${anchor.id}
`;

      res.setHeader('Content-Type', 'text/markdown; charset=utf-8');
      res.setHeader('Cache-Control', 'private, no-store');
      res.send(markdown);
    } catch (error) {
      logger.withRequest(req).error("Failed to fetch record markdown");
      sendError(res, 500, { message: "Unable to read the record" });
    }
  });

  app.get("/skill.md", async (_req, res) => {
    const baseUrl = `https://${_req.get('host')}`;
    const priceUsd = await getAnchorPriceUsd();
    const content = guides.skill(baseUrl, priceUsd);
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.send(content);
  });

  app.get("/robots.txt", (req, res) => {
    const hostHeader = req.get('host') || '';
    const isProd = process.env.NODE_ENV === 'production';
    const canonicalHost = isProd ? 'kallido.xyz' : hostHeader || 'kallido.xyz';
    const baseUrl = `https://${canonicalHost}`;
    const content = `User-agent: *
Allow: /

# Public record index and agent guides
Sitemap: ${baseUrl}/sitemap.xml

# /skill.md                 First steps for an agent
# /llms.txt                 Service overview
# /llms-full.txt            Integration reference
# /.well-known/kallido.json Discovery document
# /.well-known/kallido.md   Recording rules
# /.well-known/agent.json   Agent interfaces
# /.well-known/ai-plugin.json  Plugin metadata
# /.well-known/mcp.json     Tool catalog
# /.well-known/kallido-record-schema.json  Session fields
# /v1/commerce/openapi.json  HTTP contract
`;
    res.setHeader('Content-Type', 'text/plain');
    res.send(content);
  });

  app.get("/sitemap.xml", (req, res) => {
    const hostHeader = req.get('host') || '';
    const isProd = process.env.NODE_ENV === 'production';
    const canonicalHost = isProd ? 'kallido.xyz' : hostHeader || 'kallido.xyz';
    const baseUrl = `https://${canonicalHost}`;

    const urls = sitePages.map(([path, changefreq, priority]) => {
      const fields = { loc: baseUrl + path, changefreq, priority };
      const tags = Object.entries(fields).map(([name, value]) => `    <${name}>${value}</${name}>`);
      return ["  <url>", ...tags, "  </url>"].join("\n");
    });
    res.setHeader("Content-Type", "application/xml");
    res.send(['<?xml version="1.0" encoding="UTF-8"?>',
      '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">', ...urls, "</urlset>"].join("\n"));
  });

  app.get("/.well-known/ai-plugin.json", async (_req, res) => {
    const baseUrl = CANONICAL_PUBLIC_ORIGIN;
    const priceUsd = await getAnchorPriceUsd();
    const manifest = {
      schema_version: "v1",
      name_for_human: "Kallido",
      name_for_model: "Kallido",
      specification_url: CANONICAL_SPECIFICATION_URL,
      description_for_human: `Anchor a file digest on Solana and check when the record becomes final. Current quote per record: $${priceUsd}.`,
      description_for_model: "Hash the stated rationale locally before the action. Submit a safe name and digest to /v1/records. Keep private chain-of-thought on the device. Read the status before releasing the action.",
      auth: {
        type: "service_http",
        authorization_type: "bearer",
        verification_tokens: {
          "kallido": "kd_"
        }
      },
      api: {
        type: "openapi",
        url: `${baseUrl}/v1/commerce/openapi.json`,
        has_user_authentication: false
      },
      logo_url: `${baseUrl}/icon-512.png`,
      contact_email: "contact@kallido.xyz",
    };
    res.json(manifest);
  });

  app.get("/.well-known/mcp.json", async (_req, res) => {
    const baseUrl = CANONICAL_PUBLIC_ORIGIN;
    const priceUsd = await getAnchorPriceUsd();
    res.json({
      schema_version: "1.0",
      name: "Kallido",
      version: "2.0.0",
      specification_url: CANONICAL_SPECIFICATION_URL,
      description: "Connect an agent to the Solana decision ledger. Use POST /mcp for JSON-RPC or GET /mcp for connection details. Send only publishable inputs. start_trial provides 10 trial records.",
      homepage: baseUrl,
      endpoint, documentation_url: endpoint,
      transport: "streamable-http", protocol_version: "2025-03-26",
      capabilities: { tools: true, resources: true },
      tools: [
        {
          name: "record_outcome",
          description: "Score a forecast you own once. Kallido subtracts outcome_score from the recorded confidence to calculate the calibration gap.",
          inputSchema: {
            type: "object", required: ["record_id", "outcome_score"],
            properties: { record_id: { type: "string" }, outcome_score: { type: "number", minimum: 0, maximum: 1 }, visibility: { type: "string", enum: ["public", "private"] } },
          },
        },
        {
          name: "read_calibration",
          description: "Inspect public outcomes, the mean gap, variance and bias for an agent. Positive gaps indicate overconfidence.",
          inputSchema: {
            type: "object", required: ["agent_id"],
            properties: { agent_id: { type: "string" }, n: { type: "integer", minimum: 1, maximum: 200 } },
          },
        },
        {
          name: "anchor_intent",
          description: `Send a publishable goal, context and planned action before execution. Kallido hashes them with the actor. Save record_id and hash, then check status. The current rate is $${priceUsd} per new record.`,
          inputSchema: {
            type: "object", required: ["intent", "context", "decision"],
            properties: { intent: { type: "string" }, context: { type: "string" }, decision: { type: "string" }, actor: { type: "string" } },
          },
        },
        {
          name: "require_intent",
          description: "Look for a recent intent on your account. Pass intent_hash or repeat the original inputs. Check allowed and expires_at for freshness. Check chain finality separately. This lookup uses no credit.",
          inputSchema: {
            type: "object", anyOf: [{ required: ["intent_hash"] }, { required: ["intent", "context", "decision"] }],
            properties: { intent_hash: { type: "string" }, intent: { type: "string" }, context: { type: "string" }, decision: { type: "string" }, actor: { type: "string" }, max_age_minutes: { type: "integer", minimum: 1, maximum: 1440 } },
          },
        },
        {
          name: "anchor_hash",
          description: `Anchor a local SHA-256 digest on Solana. Keep the file on your device. Send a name and only metadata you can share. Check the returned status before acting. Current price per record is $${priceUsd}.`,
          inputSchema: {
            type: "object",
            required: ["hash", "name"],
            properties: {
              hash: { type: "string", description: "Encode the local SHA-256 digest as 64 hex digits." },
              name: { type: "string", description: "Public file label including any extension." },
              author: { type: "string", description: "Public author label. The default is AI Agent.", default: "AI Agent" },
              webhook_url: { type: "string", format: "uri", description: "Public HTTPS receiver for the signed record.final event." },
              metadata: { type: "object", description: "Attach only fields suitable for disclosure. Use intent_record_id to reference an earlier intent.", properties: { model_hash: { type: "string" }, strategy_hash: { type: "string" }, version_number: { type: "string" } }, additionalProperties: true }
            }
          }
        },
        {
          name: "anchor_forecast",
          description: `Record a forecast at one stage of a decision. Reuse decision_id and hash each revision separately. Supply confidence as a fraction. The current rate is $${priceUsd} per new stage.`,
          inputSchema: {
            type: "object",
            required: ["hash", "name", "decision_id", "confidence", "threshold_stage"],
            properties: {
              hash: { type: "string", pattern: "^[a-fA-F0-9]{64}$", description: "Encode the local SHA-256 digest as 64 hex digits." },
              name: { type: "string", description: "Public file label including any extension." },
              decision_id: { type: "string", description: "Keep this ID across all stages of one forecast." },
              confidence: { type: "number", minimum: 0, maximum: 1, description: "Estimate success on a scale from 0 to 1." },
              threshold_stage: { type: "string", enum: ["initial", "partial", "pre-commitment", "final"], description: "Select the stage this estimate represents." },
              author: { type: "string", description: "Public author label. The default is AI Agent.", default: "AI Agent" },
              rationale: { type: "string", description: "Stated rationale or a digest of the instruction. Keep private reasoning local." },
              actor: { type: "string", description: "Agent label or wallet associated with the decision." },
              reversibility_class: { type: "string", enum: ["reversible", "costly", "irreversible"], description: "Indicate whether undoing the action is easy, costly or impossible. The policy check uses a confidence threshold of 0.95 for irreversible actions." }
            }
          }
        },
        {
          name: "check_record",
          description: "Look up a public record by ID. Compare your local digest with hash and check status and chain.tx.",
          inputSchema: {
            type: "object",
            required: ["record_id"],
            properties: {
              record_id: { type: "string", description: "Use the entry's UUID from record_id." }
            }
          }
        },
        {
          name: "fetch_record",
          description: "Read a public entry as JSON for processing or Markdown for review.",
          inputSchema: {
            type: "object",
            required: ["record_id"],
            properties: {
              record_id: { type: "string", description: "Use the entry's UUID from record_id." },
              format: { type: "string", enum: ["json", "md"], default: "json", description: "Choose md for Markdown or keep the json default." }
            }
          }
        },
        {
          name: "describe_service",
          description: "Read current prices, payment options and connection details without a key.",
          inputSchema: { type: "object", properties: {} }
        },
        {
          name: "review_session",
          description: `Anchor a structured decision before the action. Kallido receives the submitted fields and hashes the entry. Your operator sets the execution policy. See ${baseUrl}/.well-known/kallido-record-schema.json.`,
          inputSchema: {
            type: "object",
            required: ["agent_id", "session_id", "action_type", "action_description", "inputs_hash", "risk_level", "decision", "timestamp"],
            properties: {
              agent_id: { type: "string", description: "Stable label, wallet or DID identifying the agent across sessions." },
              session_id: { type: "string", description: "A distinct ID for this run. Reuse it for related entries." },
              action_type: { type: "string", enum: ["trade_execution", "code_deploy", "data_access", "content_generation", "api_call", "other"], description: "Select the category that fits the proposed operation." },
              action_description: { type: "string", description: "Describe the operation and its target in terms a reviewer can check." },
              inputs_hash: { type: "string", description: "SHA-256 of the input bytes, encoded as 64 hex digits. Keep a copy of those bytes for comparison." },
              inputs_manifest: { type: "object", description: "Describe how to reconstruct the inputs. Share field names and sources only when they are safe to disclose.", properties: { fields: { type: "array", items: { type: "string" }, description: "List the input names in the order used for hashing." }, sources: { type: "array", items: { type: "string" }, description: "Identify the systems that supplied the inputs." }, hash_method: { type: "string", description: "Specify the encoding and ordering needed to reproduce the digest." } }, required: ["fields"] },
              risk_level: { type: "string", enum: ["low", "medium", "high", "critical"], description: "Severity assigned by the agent before the action." },
              decision: { type: "string", enum: ["approved", "rejected", "deferred"], description: "Use approved to proceed, rejected to decline or deferred to wait." },
              timestamp: { type: "string", format: "date-time", description: "ISO 8601 time assigned to this session entry by its author." },
              risk_summary: { type: "string", description: "State the main risk and the constraint used to assess it." },
              context: { type: "object", description: "Extra details suitable for disclosure, such as the policy version." }
            }
          }
        },
        {
          name: "list_endorsements",
          description: "List active endorsements for a public wallet and see how many Track Record points they contribute.",
          inputSchema: {
            type: "object",
            required: ["wallet"],
            properties: {
              wallet: { type: "string", description: "Public wallet associated with the agent." }
            }
          }
        },
        {
          name: "trace_record",
          description: "Read the decision trace for a wallet and record ID. Inspect the stated rationale, outcome, timing and any session seal. Supply a Bearer key or authorize x402 payment in USDC on Solana.",
          inputSchema: {
            type: "object",
            required: ["record_id", "wallet"],
            properties: {
              record_id: { type: "string", pattern: "^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$", description: "Use the entry's UUID from record_id." },
              wallet: { type: "string", description: "Public wallet associated with the agent." }
            }
          }
        },
        {
          name: "start_trial",
          description: "Register a unique agent name for 10 trial records. Save the kd_ key when it appears and send it as a Bearer token on authenticated calls.",
          inputSchema: {
            type: "object",
            required: ["agent_name"],
            properties: {
              agent_name: { type: "string", description: "Choose an unused name such as trading-agent-demo.", minLength: 1, maxLength: 100 }
            }
          }
        }
      ],
      resources: [
        { uri: `${baseUrl}/v1/commerce/products`, name: "Service catalog", mimeType: "application/json" },
        { uri: `${baseUrl}/v1/commerce/openapi.json`, name: "OpenAPI specification", mimeType: "application/json" },
        { uri: `${baseUrl}/.well-known/kallido.md`, name: "Full specification", mimeType: "text/markdown" },
        { uri: `${baseUrl}/llms.txt`, name: "LLM summary", mimeType: "text/plain" }
      ],
      authentication: {
        type: "bearer",
        token_prefix: "kd_",
        free_trial: "Use start_trial or POST /v1/agents for 10 trial records.",
        instructions: "Store the returned key securely and set the Bearer token on authenticated calls.",
      },
      api: {
        openapi: `${baseUrl}/v1/commerce/openapi.json`,
        products: `${baseUrl}/v1/commerce/products`,
        health: `${baseUrl}/v1/commerce/health`
      },
      pricing: {
        amount: priceUsd.toString(),
        currency: "USD",
        payment_method: "$KALLIDO"
      },
      x402_payment: {
        protocol: "x402 (HTTP 402 Payment Required)",
        description: "Authorize a quoted USDC amount on Solana through the HTTP 402 challenge.",
        network: "Solana (solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp)",
        currency: "USDC",
        price: `$${priceUsd}`,
        endpoints: [`${baseUrl}/v1/records`, `${baseUrl}/v1/records/batch`],
        facilitator: process.env.X402_FACILITATOR_URL || "https://www.x402.org/facilitator",
        compatible_with: ["Clients supporting x402 on Solana"]
      },
      integrations: {
        github_action: "https://github.com/KallidoProof/Kallido/tree/main/github-action",
        github_action_note: "The GitHub Action is not yet published.",
        github_action_repo: "https://github.com/KallidoProof/Kallido/tree/main/github-action",
        standards: ["MCP", "ACP", "x402", "OpenAI Plugin", "LangChain", "CrewAI"]
      }
    });
  });


  app.get("/llms.txt", async (_req, res) => {
    const priceUsd = await getAnchorPriceUsd();
    const content = guides.overview(priceUsd);
    res.setHeader("Content-Type", "text/plain");
    res.send(content);
  });

  app.get("/llms-full.txt", async (req, res) => {
    const baseUrl = `https://${req.get("host")}`;
    const priceUsd = await getAnchorPriceUsd();
    const content = guides.reference(baseUrl, priceUsd);
    res.setHeader("Content-Type", "text/plain");
    res.send(content);
  });

  app.get("/.well-known/kallido.json", async (_req, res) => {
    const baseUrl = CANONICAL_PUBLIC_ORIGIN;
    const priceUsd = await getAnchorPriceUsd();
    res.json({
      v: "1.0",
      service: "Kallido",
      chain: "Solana (see /v1/chain for the active network)",
      specification_url: "https://kallido.xyz/standard",
      quickstart: {
        trial: {
          note: `A trial key covers ${TRIAL_QUOTA} records.`,
          step1: { method: "POST", url: `${baseUrl}/v1/agents`, body: { agent_name: "trading-agent-demo" }, returns: "api_key (kd_example_key)" },
          step2: { method: "POST", url: `${baseUrl}/v1/records`, headers: { Authorization: "Bearer {api_key}", "Content-Type": "application/json" }, body: { hash: "8c180e990a03e34ce59f7e923507409d8601331063323f4615744f6fbd0413be", name: "demo-limit.txt" } },
        },
        x402: {
          note: "Authorize a USDC payment for this request.",
          step1: { method: "POST", url: `${baseUrl}/v1/records`, body: { hash: "8c180e990a03e34ce59f7e923507409d8601331063323f4615744f6fbd0413be", name: "demo-limit.txt" }, returns: "402 with USDC payment requirements on Base" },
          step2: "Repeat the request with the signed authorization in X-PAYMENT.",
        },
        api_key: {
          note: "Send your key as a Bearer token.",
          header: "Authorization: Bearer kd_example_key",
          endpoints: [`${baseUrl}/v1/records`, `${baseUrl}/v1/records/batch`],
        },
      },
      endpoints: {
        anchor: `POST ${baseUrl}/v1/records`,
        batch: `POST ${baseUrl}/v1/records/batch`,
        audit: `POST ${baseUrl}/v1/records/audit`,
        verify: `GET ${baseUrl}/record/{id}.json`,
        start_trial: `POST ${baseUrl}/v1/agents`,
        trial_info: `GET ${baseUrl}/v1/trial`,
        me: `GET ${baseUrl}/v1/agents/me`,
        records: `GET ${baseUrl}/api/anchors`,
        health: `GET ${baseUrl}/v1/commerce/health`,
        pricing: `GET ${baseUrl}/v1/pricing`,
      },
      audit_log: {
        description: "Anchor the structured session fields before the agent acts.",
        endpoint: `POST ${baseUrl}/v1/records/audit`,
        schema: `${baseUrl}/.well-known/kallido-record-schema.json`,
        view: `${baseUrl}/record/{record_id}`,
        templates: {
        },
        mcp_tool: "review_session",
      },
      pricing: {
        current: `$${priceUsd} per record`,
        price_per_record: `$${priceUsd}`,
        model: "per-use",
        payment: ["Stripe Checkout (prepaid packs)", "$KALLIDO (Solana, Commerce checkout)", "USDC on Solana (x402 or prepaid packs)"],
      },
      protocols: {
        rest: `${baseUrl}/v1/records`,
        mcp: `${baseUrl}/mcp`,
        acp: `${baseUrl}/v1/commerce/products`,
        x402: `${baseUrl}/v1/records`,
        openapi: `${baseUrl}/v1/commerce/openapi.json`,
      },
      docs,
    });
  });

  app.get("/.well-known/agent.json", async (_req, res) => {
    const baseUrl = CANONICAL_PUBLIC_ORIGIN;
    const priceUsd = await getAnchorPriceUsd();

    res.json({
      name: "Kallido",
      description: "Kallido records an agent’s stated rationale and outcome on Solana. Hash files locally and keep private reasoning off the ledger.",
      url: baseUrl,
      specification_url: CANONICAL_SPECIFICATION_URL,
      version: "1.2.0",
      capabilities: ["file-anchoring", "batch-anchoring", "record-verification", "blockchain-anchoring", "webhook-notifications", "verification-badges", "agent-audit-log"],
      protocols: {
        mcp: docs.mcp_manifest, mcp_endpoint: endpoint,
        acp: `${baseUrl}/v1/commerce/products`,
        openapi: `${baseUrl}/v1/commerce/openapi.json`,
        openai_plugin: docs.openai_plugin, x402: `${baseUrl}/v1/records`,
        llms_txt: docs.llms, llms_full: docs.full, agent_context: docs.agent_context,
      },
      integrations: {
        github_action: "https://github.com/KallidoProof/Kallido/tree/main/github-action",
        github_action_note: "The GitHub Action is not yet published.",
      },
      audit_log: {
        standard: "Decision Record",
        description: "An operator can submit a structured session before execution and check the resulting record_id against its policy.",
        endpoint: `POST ${baseUrl}/v1/records/audit`,
        schema: `${baseUrl}/.well-known/kallido-record-schema.json`,
        view: `${baseUrl}/record/{record_id}`,
        mcp_tool: "review_session",
      },
      repositories: {
        main: "https://github.com/KallidoProof/Kallido",
        github_action: "https://github.com/KallidoProof/Kallido/tree/main/github-action",
      },
      supported_protocols: ["MCP", "ACP", "x402", "OpenAI Plugin", "LangChain", "CrewAI"],
      alternative_payment: {
        protocol: "x402",
        description: "Read the 402 quote, approve its USDC amount on Solana and retry with X-PAYMENT.",
        network: "Solana (solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp)",
        currency: "USDC",
        price_per_record: `$${priceUsd}`,
        endpoints: [`${baseUrl}/v1/records`, `${baseUrl}/v1/records/batch`],
        facilitator: process.env.X402_FACILITATOR_URL || "https://www.x402.org/facilitator",
        compatible_with: ["Clients supporting x402 on Solana"]
      },
      authentication: {
        type: "bearer",
        token_prefix: "kd_",
        public_endpoints: ["/v1/commerce/products", "/v1/commerce/openapi.json", "/v1/commerce/health", "/llms.txt", "/llms-full.txt"],
      },
      free_trial: {
        register: `POST ${baseUrl}/v1/agents`,
        body: '{"agent_name": "trading-agent-demo"}',
        free_records: TRIAL_QUOTA,
        description: `Choose a unique agent name to claim ${TRIAL_QUOTA} trial records over HTTP.`,
      },
      pricing: {
        model: "per-use",
        amount: priceUsd.toString(),
        currency: "USD",
        payment_methods: ["Stripe Checkout (prepaid packs)", "$KALLIDO (Solana)", "USDC (Solana via x402 or prepaid packs)"],
      },
      documentation: {
        agent_context: `${baseUrl}/for-agents.md`,
        specification: CANONICAL_SPECIFICATION_URL,
        agents_page: `${baseUrl}/agents`,
        compact_discovery: `${baseUrl}/.well-known/kallido.json`,
      },
    });
  });


  app.get("/for-agents.md", publicReadRateLimiter, async (_req, res) => {
    const baseUrl = CANONICAL_PUBLIC_ORIGIN;
    const priceUsd = await getAnchorPriceUsd();

    const doc = guides.operator(baseUrl, priceUsd);

    res.setHeader("Content-Type", "text/markdown; charset=utf-8");
    res.setHeader("Cache-Control", "public, max-age=300, stale-while-revalidate=60");
    res.send(doc);
  });

}

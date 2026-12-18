import { getX402NetworkLabel } from "../solana";
import { BATCH_RECORD_LIMIT } from "../limits";
import { anchors, agents } from "@shared/schema";
import { and, or } from "drizzle-orm";
import { getAnchorPriceUsd } from "../pricing";
import { TRIAL_QUOTA } from "../routes/helpers";

import { type Context, tool, payment } from "./tool";

export function service({ baseUrl, request, currentPriceUsd }: Context) {
  return [
    tool({
      name: "describe_service",
      description: "Read current prices, payment options and connection details without a key.",
      input: {},
      run: async () => {
      const priceUsd = await getAnchorPriceUsd();
      return {
        content: [{
          type: "text" as const,
          text: JSON.stringify({
            service: "Kallido",
            tagline: "Intend → Anchor → Act",
            description: "Kallido anchors a digest on Solana before the action. Record a stated rationale, keep private reasoning local and check finality. Link the outcome after execution.",
            pricing: { amount: priceUsd.toString(), currency: "USD", payment_method: "$KALLIDO", note: "Paid in $KALLIDO at current exchange rate" },
            capabilities: [
              `start_trial — Register for ${TRIAL_QUOTA} free entries.`,
              "anchor_hash — Submit a local digest.",
              "anchor_forecast — Save a confidence estimate.",
              "review_session — Anchor a structured decision.",
              "check_record — Inspect finality and the digest.",
              "fetch_record — Read JSON or Markdown.",
              "list_endorsements — Read active endorsements.",
              "trace_record — Follow related entries.",
              "record_outcome — Score a forecast.",
              "read_calibration — Compare forecasts with results.",
              "describe_service — Read the current terms.",
            ],
            when_to_anchor: {
              description: "Create an entry when you need to compare exact bytes or establish the order of events.",
              triggers: [
                "Anchor a release digest before distributing its files.",
                "Keep a timestamped copy of a dataset manifest.",
                "Link a completed action to its previously anchored intent.",
              ],
              verification: "Compare retained bytes with the public digest and check the memo in the Solana transaction.",
            },
            batch_api: {
              endpoint: `${baseUrl}/v1/records/batch`,
              description: `Submit up to ${BATCH_RECORD_LIMIT} files by hash. Inspect each result separately.`,
              method: "POST",
            },
            badge: {
              endpoint: `${baseUrl}/badge/record/{record_id}.svg`,
              description: "Embed the public record status as an SVG.",
              markdown_template: "[![Kallido record](https://kallido.xyz/badge/record/{record_id}.svg)](https://kallido.xyz/record/{record_id})",
              markdown_note: "The record page links to the Solana transaction once it exists and shows the live status.",
            },
            endpoints: {
              mcp: `${baseUrl}/mcp`,
              api: `${baseUrl}/v1/records`,
              batch: `${baseUrl}/v1/records/batch`,
              products: `${baseUrl}/v1/commerce/products`,
              openapi: `${baseUrl}/v1/commerce/openapi.json`,
              health: `${baseUrl}/v1/commerce/health`,
              specification: `${baseUrl}/.well-known/kallido.md`,
            },
            getting_started: {
              step1: "Call start_trial (MCP tool) — returns a kd_ key with 10 free records. No wallet, no credit card, takes <1 second.",
              step2: "Add key to every request: Authorization: Bearer kd_YOUR_KEY",
              step3: "Call anchor_hash or review_session",
              rest_alternative: `POST ${baseUrl}/v1/agents with {"agent_name":"your-bot"} — same free trial via REST`,
            },
            authentication: { type: "bearer", prefix: "kd_", header: "Authorization: Bearer kd_YOUR_KEY" },
            x402_payment: {
              protocol: "x402 (HTTP 402 Payment Required)",
              description: "Use the 402 challenge to authorize a USDC payment on Solana.",
              network: getX402NetworkLabel(),
              currency: "USDC",
              price: `$${currentPriceUsd}`,
              endpoints: { record: `${baseUrl}/v1/records`, batch: `${baseUrl}/v1/records/batch` },
              facilitator: process.env.X402_FACILITATOR_URL || "https://www.x402.org/facilitator"
            },
            integrations: {
              mcp: `${baseUrl}/mcp`,
              acp: `${baseUrl}/v1/commerce/products`,
              github_action: {
                status: "not yet published",
              },
              openai_plugin: `${baseUrl}/.well-known/ai-plugin.json`,
              langchain: `${baseUrl}/tools/langchain.json`,
              crewai: `${baseUrl}/tools/crewai.json`
            },
            bazaar_discovery: {
              description: "Inspect the current x402 challenge for pricing and any Bazaar discovery metadata.",
              bazaar_mcp: "GET https://api.cdp.coinbase.com/platform/v2/x402/discovery/mcp",
              search_terms: ["record of existence", "blockchain record", "audit trail", "decision provenance", "agent accountability", "file hash", "SHA-256 anchor"],
              discoverable_endpoints: [
                { path: "POST /v1/records", description: "Submit the digest of one file." },
                { path: "POST /v1/records/batch", description: `Submit up to ${BATCH_RECORD_LIMIT} files for individual anchoring.` },
                { path: "POST /v1/records (investigate)", description: "Use trace_record to review an action and its supporting entries." },
              ],
              note: "Bazaar metadata (input/output schemas and examples) is included in Kallido x402 responses. Check the live response before relying on catalog availability.",
            },
            compatible_agents: ["Conway Terminal", "OpenClaw", "Claude Code", "Codex", "LangChain", "CrewAI", "Any MCP/x402 agent"],
          }),
        }],
      };
    }
    }),
  ];
}

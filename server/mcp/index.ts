import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import crypto from "crypto";
import { db } from "../db";
import { apiKeys, agents } from "@shared/schema";
import { eq, sql, and, or } from "drizzle-orm";
import { getAnchorPriceUsd } from "../pricing";
import { logger } from "../logger";
import { ensureDefaultAgent, resolveAgentForApiKey } from "../agent-identity";

import type { McpContext } from "./tool";
import { trial } from "./trial";
import { writes } from "./writes";
import { lookup } from "./lookup";
import { service } from "./service";
import { review } from "./review";
import { outcomes } from "./outcomes";
import { intent } from "./intent";

export async function createMcpServer(ctx: McpContext) {
  const { baseUrl, auth } = ctx;
  const currentPriceUsd = await getAnchorPriceUsd();
  const agentId = auth.valid && auth.userId ? auth.agentId ?? (await ensureDefaultAgent(auth.userId)).id : undefined;
  const server = new McpServer({ name: "kallido", version: "2.0.0" });
  const groups = [trial, writes, lookup, service, review, outcomes, intent];
  for (const group of groups) {
    for (const entry of group({ ...ctx, currentPriceUsd, agentId })) entry.register(server);
  }

  server.resource(
    "specification",
    "kallido://spec/v1",
    { description: "Kallido Specification v1 for intent, outcome and independent verification.", mimeType: "text/markdown" },
    async () => ({
      contents: [{
        uri: "kallido://spec/v1",
        mimeType: "text/markdown",
        text: `# Kallido Specification v1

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

HTML guide: ${baseUrl}/standard
API reference: ${baseUrl}/.well-known/kallido.md`,
      }],
    })
  );

  server.resource(
    "openapi",
    "kallido://openapi",
    { description: "Location of the Commerce OpenAPI document.", mimeType: "application/json" },
    async () => ({
      contents: [{
        uri: "kallido://openapi",
        mimeType: "text/plain",
        text: `Visit ${baseUrl}/v1/commerce/openapi.json for the OpenAPI specification.`,
      }],
    })
  );

  return server;
}

export async function authenticateApiKey(authHeader: string | undefined): Promise<{ valid: boolean; keyHash?: string; apiKeyId?: string; userId?: string; agentId?: string }> {
  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    return { valid: false };
  }

  const rawKey = authHeader.slice(7);
  if (!rawKey.startsWith("kd_")) return { valid: false };
  const keyHash = crypto.createHash("sha256").update(rawKey).digest("hex");
  const [apiKey] = await db.select().from(apiKeys).where(eq(apiKeys.keyHash, keyHash));

  if (!apiKey || !apiKey.isActive) {
    return { valid: false };
  }

  const logicalAgent = await resolveAgentForApiKey(apiKey);

  const touch = { lastUsedAt: new Date(), requestCount: sql`request_count + 1` };
  void db.update(apiKeys).set(touch).where(eq(apiKeys.id, apiKey.id)).execute()
    .catch(error => logger.error("API key stats unavailable", { error: error.message }));
  await db.update(agents).set({ lastSeenAt: new Date() }).where(eq(agents.id, logicalAgent.id))
    .catch(error => logger.error("Agent activity unavailable", { error: error.message }));
  return { valid: true, keyHash, apiKeyId: apiKey.id, userId: apiKey.userId || undefined, agentId: logicalAgent.id };
}

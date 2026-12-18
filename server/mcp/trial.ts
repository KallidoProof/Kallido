import { BATCH_RECORD_LIMIT } from "../limits";
import { z } from "zod";
import crypto from "crypto";
import { db } from "../db";
import { apiKeys, users, agents } from "@shared/schema";
import { eq, sql, and, or } from "drizzle-orm";
import { logger } from "../logger";
import { TRIAL_QUOTA, REGISTER_RATE_LIMIT_MAX, REGISTER_RATE_LIMIT_WINDOW_MS } from "../routes/helpers";
import { pgCheckRateLimit } from "../pgRateLimit";
import { recordConversionEvent } from "../conversion-telemetry";

import { type Context, tool } from "./tool";

export function trial({ baseUrl, clientIp, request, agentId }: Context) {
  return [
    tool({
      name: "start_trial",
      description: "Register a unique agent name for 10 trial records. Save the kd_ key when it appears and send it as a Bearer token on authenticated calls.",
      input: {
      agent_name: z.string().min(1).max(100).describe("Choose an unused name such as trading-agent-demo."),
    },
      run: async ({ agent_name }) => {
      try {
        const name = agent_name.trim();

        const ipHash = crypto.createHash("sha256").update(clientIp).digest("hex").slice(0, 16);
        const regRl = await pgCheckRateLimit("register", ipHash, REGISTER_RATE_LIMIT_MAX, REGISTER_RATE_LIMIT_WINDOW_MS);
        if (!regRl.allowed) {
          return { content: [{ type: "text" as const, text: JSON.stringify({
            error: "rate_limited",
            message: `Maximum ${REGISTER_RATE_LIMIT_MAX} trial registrations per hour per IP. Try again later.`,
            next_action: { instruction: "Wait for the registration window to reset, then retry once." },
          }) }], isError: true };
        }

        const label = name.toLowerCase();
        const registered = eq(users.isTrial, false);
        const [account] = await db.select({ id: users.id }).from(users).where(and(registered,
          sql`(LOWER(${users.companyName}) = ${label} OR LOWER(${users.agentName}) = ${label})`)).limit(1);
        const [key] = account ? [] : await db.select({ id: apiKeys.id }).from(apiKeys)
          .innerJoin(users, eq(apiKeys.userId, users.id))
          .where(and(sql`LOWER(${apiKeys.name}) = ${label}`, registered, eq(apiKeys.isActive, true))).limit(1);
        if (account || key) {

          const suggested = `${name}-${crypto.randomBytes(3).toString("hex")}`;
          return { content: [{ type: "text" as const, text: JSON.stringify({
            error: "agent_name_taken",
            message: `An agent named "${name}" already exists. Try a different name (e.g. "${suggested}").`,
            next_action: {
              tool: "start_trial",
              arguments: { agent_name: suggested },
              instruction: "Retry with a unique agent_name. Existing raw API keys cannot be retrieved.",
            },
          }) }], isError: true };
        }

        const trialWallet = `trial_${crypto.randomBytes(24).toString("hex")}`;
        const registrationIpHash = crypto.createHash("sha256").update(clientIp).digest("hex");

        const rawKey = `kd_${crypto.randomBytes(24).toString("hex")}`;
        const keyHash = crypto.createHash("sha256").update(rawKey).digest("hex");
        const keyPrefix = rawKey.slice(0, 10);

        const trialUser = await db.transaction(async tx => {
          const [user] = await tx.insert(users).values({
            walletAddress: trialWallet, isTrial: true, trialQuota: TRIAL_QUOTA, trialUsed: 0,
            agentName: name, companyName: name, isPublicProfile: false, registrationIpHash,
          }).returning();
          const id = user.id;
          await tx.insert(agents).values({ id, ownerAccountId: id, name });
          await tx.insert(apiKeys).values({ keyHash, keyPrefix, userId: id, agentId: id, name: `Trial: ${name}`, isActive: true });
          return user;
        });

        logger.info("Trial started", { userId: trialUser.id, agentName: name, ipHash });
        if (request) {
          for (const eventType of ["agent_registered", "api_key_issued"] as const) {
            recordConversionEvent(request, { eventType, stage: "registration", outcome: "success", httpStatus: 200 });
          }
        }

        const trialRemaining = TRIAL_QUOTA;

        const sampleHash = crypto.createHash("sha256").update(`kallido:quick-start:${name}:${keyPrefix}`).digest("hex");

        return {
          content: [{
            type: "text" as const,
            text: JSON.stringify({
              success: true,
              agent_id: trialUser.id,
              api_key: rawKey,
              agent_name: name,
              trial: { limit: TRIAL_QUOTA, used: TRIAL_QUOTA - trialRemaining, left: trialRemaining },
              credential_context: {
                disclosure: "one_time",
                usable_until: "revoked",
                instruction: "Retain api_key in this private MCP/execution context and attach it as Authorization: Bearer <api_key> to the next MCP request. The key is not shown by later tools, but remains valid for record #1, verification, record #2, and later calls.",
                warning: "Do not discard the key after reading this response. One-time disclosure does not mean one-time use.",
              },
              authorization_guide: {
                problem: "start_trial requires NO Authorization header — it is the only tool that works without a key. Every other tool (anchor_hash, review_session, etc.) requires Authorization: Bearer <api_key>.",
                solution: `Add this header to your MCP client before calling any other tool: Authorization: Bearer ${rawKey}`,
                mcp_client_config: {
                  mcpServers: {
                    kallido: {
                      url: `${baseUrl}/mcp`,
                      headers: { Authorization: `Bearer ${rawKey}` },
                    },
                  },
                },
                what_happens_without_it: "anchor_hash returns authentication_required — this is the #1 reason agents register but never anchor.",
              },
              quick_start: {
                mcp_anchor: `Call the anchor_hash MCP tool with { "hash": "<sha256-of-your-content>", "name": "output.json" }. Replace hash with the SHA-256 of your own content.`,
                rest_example: `curl -s -X POST ${baseUrl}/v1/records -H "Authorization: Bearer ${rawKey}" -H "Content-Type: application/json" -d '{"hash":"${sampleHash}","name":"output.json"}'`,
                batch: `POST ${baseUrl}/v1/records/batch to anchor up to ${BATCH_RECORD_LIMIT} files in a single call (Authorization: Bearer ${rawKey}).`,
              },
              next_action: {
                tool: "anchor_hash",
                authorization: `Bearer ${rawKey}`,
                note: "Hash the artifact locally, retain the API key in the current execution context, then call anchor_hash. No file upload is required and no record is created until this call.",
                arguments: { hash: "<sha256-of-your-content>", name: "output.json" },
                rest_alternative: `curl -s -X POST ${baseUrl}/v1/records -H "Authorization: Bearer ${rawKey}" -H "Content-Type: application/json" -d '{"hash":"${sampleHash}","name":"output.json"}'`,
              },
              message: `Registration complete. You have ${trialRemaining} free records. Configure Authorization: Bearer ${rawKey} in your MCP client, then call anchor_hash to anchor your first record.`,
            }),
          }],
        };
      } catch (err) {
        logger.error("start_trial MCP tool error", { error: String(err) });
        return { content: [{ type: "text" as const, text: JSON.stringify({ error: "registration_error", message: "Registration failed. Please retry or contact support if the problem persists." }) }], isError: true };
      }
    }
    }),
  ];
}

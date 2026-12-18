import { transferTrial } from "../transfer-trial";
import { sendError } from "../http-error";
import { createWebhookSecret } from "../webhookHeaders";
import { BATCH_RECORD_LIMIT } from "../limits";
import { toRecordDetail } from "./record-shape";
import { type Express } from "express";
import crypto from "crypto";
import { db, pool } from "../db";
import { logger } from "../logger";
import { anchors, users, apiKeys, agents, FINALITY_SNAPSHOT_VERSION } from "@shared/schema";
import { eq, and, sql, desc, ne } from "drizzle-orm";
import { z } from "zod";
import { isWalletAuthenticated } from "../walletAuth";
import { paymentRateLimiter } from "../reliability";
import { refreshTrackRecordAfterAnchor, computeTrackRecordByWallet } from "../trackRecord";
import { TRIAL_QUOTA, REGISTER_RATE_LIMIT_MAX, REGISTER_RATE_LIMIT_WINDOW_MS, getClientIp, buildX402Block, buildPrepaidCreditsBlock, buildTrialExhaustedMessage } from "./helpers";
import { pgCheckRateLimit } from "../pgRateLimit";
import { CANONICAL_PUBLIC_ORIGIN } from "../publicOrigin";
import { getAnchorPriceUsd } from "../pricing";
import { recordConversionEvent } from "../conversion-telemetry";

function buildQuickStart(apiKey: string, agentName: string, baseUrl: string) {
  const sampleHash = crypto
    .createHash("sha256")
    .update(`kallido:quick-start:${agentName}:${apiKey.slice(0, 10)}`)
    .digest("hex");

  return {
    workflow: [
      {
        step: 1,
        name: "verify_key",
        description: "Confirm your API key is active and check your credit balance",
        request: {
          method: "GET",
          url: `${baseUrl}/v1/agents/me`,
          headers: { Authorization: `Bearer ${apiKey}` },
        },
        curl: `curl "${baseUrl}/v1/agents/me" -H "Authorization: Bearer ${apiKey}"`,
      },
      {
        step: 2,
        name: "anchor_record",
        description: "Anchor a file or AI decision on-chain. The hash below is real and executable immediately. Replace it with SHA-256 of your own content for production use. Add public actor, action and rationale labels for richer provenance.",
        request: {
          method: "POST",
          url: `${baseUrl}/v1/records`,
          headers: {
            Authorization: `Bearer ${apiKey}`,
            "Content-Type": "application/json",
          },
          body: {
            hash: sampleHash,
            name: "decision.json",
            author: agentName,
            metadata: {
              action_type: "decision",
              actor: agentName,
              action: "quick-start test record",
              rationale: "onboarding verification",
            },
          },
        },
        curl: `curl -X POST "${baseUrl}/v1/records" \\
  -H "Authorization: Bearer ${apiKey}" \\
  -H "Content-Type: application/json" \\
  -d '{"hash":"${sampleHash}","name":"decision.json","author":"${agentName}","metadata":{"action_type":"decision","actor":"${agentName}","rationale":"onboarding verification"}}'`,
        note: "This curl is executable as-is — no placeholder to replace. Response contains record_id, record_url, and the Solana transaction signature. Save record_id for step 3.",
      },
      {
        step: 3,
        name: "retrieve_record",
        description: "Retrieve the full on-chain record as JSON",
        request: {
          method: "GET",
          url: `${baseUrl}/v1/records/{record_id}`,
          note: "Replace {record_id} with the UUID returned in step 2. Returns full record.",
        },
        curl: `curl "${baseUrl}/v1/records/{record_id}"`,
        also_available: {
          json_canonical: `${baseUrl}/record/{record_id}.json`,
          markdown: `${baseUrl}/record/{record_id}.md`,
          browser: `${baseUrl}/record/{record_id}`,
        },
      },
      {
        step: 4,
        name: "mcp_config",
        description: "If you are an MCP-capable agent (Claude, Cursor, etc.), add Kallido as an MCP server for native tool calls",
        claude_desktop_config: {
          mcpServers: {
            "kallido": {
              url: `${baseUrl}/mcp`,
              headers: { Authorization: `Bearer ${apiKey}` },
            },
          },
        },
        available_tools: ["anchor_hash", "anchor_forecast", "check_record", "fetch_record", "describe_service", "review_session", "list_endorsements", "trace_record", "record_outcome", "read_calibration"],
        note: "MCP tools accept the same parameters as the REST API. anchor_forecast is the recommended tool for multi-stage decisions.",
      },
    ],
    advanced: {
      confidence_staging: {
        description: "Multi-stage record for decisions that build progressively (e.g. 60% → 80% → 100%). All stages share the same decision_id.",
        example_body: {
          hash: sampleHash,
          name: "decision.json",
          author: agentName,
          metadata: {
            decision_id: "<shared-uuid-across-all-stages>",
            confidence_level: 0.8,
            threshold_stage: "pre-commitment",
            actor: agentName,
            rationale: "<instruction hash>",
          },
        },
        stages: ["initial (0.6)", "partial (0.7)", "pre-commitment (0.8)", "final (1.0)"],
        mcp_tool: "anchor_forecast",
      },
      audit_log: {
        description: "Anchor a complete agent decision session — creates an intent record before action and an outcome record after. Standard compliance pattern.",
        endpoint: `POST ${baseUrl}/v1/records/audit`,
        mcp_tool: "review_session",
        schema: `${baseUrl}/.well-known/kallido-record-schema.json`,
      },
      batch: {
        description: `Anchor up to ${BATCH_RECORD_LIMIT} files in a single API call`,
        endpoint: `POST ${baseUrl}/v1/records/batch`,
        max_files: BATCH_RECORD_LIMIT,
      },
    },
    sdk: {
      python: {
        product: "Kallido",
        status: "not yet published",
        usage: `from kallido import KallidoClient\nimport hashlib\nclient = KallidoClient("${apiKey}")\ncontent = b"my decision"\nhash = hashlib.sha256(content).hexdigest()\nrecord = client.anchor(hash, "decision.json", "${agentName}",\n    actor="${agentName}", rationale="task instruction")\nprint(record.record_id, record.chain.explorer_url)`,
      },
      npm: {
        product: "Kallido",
        status: "not yet published",
        usage: `import { KallidoClient } from "kallido";\nimport { createHash } from "crypto";\nconst client = new KallidoClient({ apiKey: "${apiKey}" });\nconst hash = createHash("sha256").update("my decision").digest("hex");\nconst record = await client.anchor(hash, "decision.json", "${agentName}",\n  { rationale: "task instruction", actor: "${agentName}" });\nconsole.log(record.record_id, record.chain.explorer_url);`,
      },
    },
    status_endpoint: `${baseUrl}/v1/agents/me`,
    docs: `${baseUrl}/llms.txt`,
    openapi: `${baseUrl}/v1/commerce/openapi.json`,
  };
}

export function registerAgentsRoutes(app: Express) {
  const trialInfoHandler = async (_req: any, res: any) => {
    const baseUrl = CANONICAL_PUBLIC_ORIGIN;
    const priceUsd = await getAnchorPriceUsd();
    res.json({
      protocol: "kallido-agent-discovery/1.0",
      service: "kallido",
      tagline: "The canonical record layer for AI agents — anchor immutable on-chain records of your decisions.",
      description: `Register in 1 API call, get ${TRIAL_QUOTA} free blockchain records immediately. No wallet, no payment, no browser needed. Check the returned status for finality.`,
      time_to_first_record: "< 60 seconds",

      step_1_register: {
        description: `POST one JSON body → receive api_key + ${TRIAL_QUOTA} free records + pre-filled quick_start guide`,
        endpoint: `POST ${baseUrl}/v1/agents`,
        body_required: { agent_name: "your-agent-name" },
        body_optional: {
          webhook_url: "https://your-server.com/webhook — fires on every on-chain confirmation",
          description: "What your agent does (max 500 chars)",
        },
        curl: `curl -X POST ${baseUrl}/v1/agents \\
  -H "Content-Type: application/json" \\
  -d '{"agent_name": "my-agent"}'`,
        response_contains: ["api_key", "trial.left", "quick_start (pre-filled with your key)", "webhook config"],
      },

      step_2_anchor: {
        description: "POST the SHA-256 hash of any content → immutable on-chain record of existence",
        endpoint: `POST ${baseUrl}/v1/records`,
        auth: "Authorization: Bearer YOUR_API_KEY",
        body_minimal: {
          hash: "<sha256-hex-64-chars>",
          name: "decision.json",
        },
        body_with_decision_fields: {
          hash: "<sha256-hex-64-chars>",
          name: "decision.json",
          author: "my-agent",
          metadata: {
            action_type: "decision",
            actor: "agent-identity-or-wallet",
            action: "hash-or-description-of-action",
            rationale: "instruction-hash-or-goal",
          },
        },
        curl: `curl -X POST ${baseUrl}/v1/records \\
  -H "Authorization: Bearer YOUR_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{"hash":"<sha256-hex>","name":"decision.json","author":"my-agent","metadata":{"action_type":"decision","actor":"my-agent","rationale":"task-instruction"}}'`,
        response_contains: ["record_id", "record_url", "chain.tx", "chain.explorer_url"],
      },

      step_3_verify: {
        description: "Retrieve the full immutable record as JSON",
        endpoint: `GET ${baseUrl}/v1/records/{record_id}`,
        also_available: {
          json_canonical: `${baseUrl}/record/{record_id}.json`,
          markdown: `${baseUrl}/record/{record_id}.md`,
          badge_svg: `${baseUrl}/badge/record/{record_id}.svg`,
        },
      },

      capabilities: {
        single_record: {
          description: "Hash + name → immutable on-chain record",
          endpoint: `POST ${baseUrl}/v1/records`,
          cost: `${TRIAL_QUOTA} free, then prepaid credits or x402`,
        },
        confidence_staging: {
          description: "Multi-stage decisions (60% → 80% → 100%). Each stage shares a decision_id. Full audit trail on-chain.",
          endpoint: `POST ${baseUrl}/v1/records`,
          extra_metadata: {
            "metadata.decision_id": "shared UUID across all stages (generate once)",
            "metadata.confidence_level": "0.0 to 1.0",
            "metadata.threshold_stage": "initial | partial | pre-commitment | final",
          },
          mcp_tool: "anchor_forecast",
        },
        batch: {
          description: `Anchor up to ${BATCH_RECORD_LIMIT} files in a single API call`,
          endpoint: `POST ${baseUrl}/v1/records/batch`,
          max_files: BATCH_RECORD_LIMIT,
        },
        audit_log: {
          description: "Anchor a complete agent decision session. intent record before action + outcome record after. Operators may use the returned record_id in their own compliance policy; Kallido stores the records and leaves action handling to the operator.",
          endpoint: `POST ${baseUrl}/v1/records/audit`,
          mcp_tool: "review_session",
          schema: `${baseUrl}/.well-known/kallido-record-schema.json`,
          operator_policy_templates: `${baseUrl}/llms.txt#audit-guard`,
        },
        four_w_framework: {
          description: "Add provenance to any record: actor, action and rationale. The server supplies anchored_at",
          fields: ["metadata.actor", "metadata.action", "metadata.when", "metadata.rationale"],
          all_optional: true,
          recommended: true,
        },
        verify_public: {
          description: "Verify any record without authentication",
          endpoint: `GET ${baseUrl}/v1/records/{record_id}`,
        },
        calibration: {
          description: "Confidence Gap Tracking — submit actual outcomes after decisions anchored with confidence_level, and query calibration quality over time.",
          record_outcome: {
            description: "After a decision resolves, submit the actual outcome_score. The gap between anchored confidence and actual outcome is computed and stored. Operator-only (not self-reportable by the agent).",
            endpoint: `POST ${baseUrl}/v1/outcomes`,
            auth: "Authorization: Bearer YOUR_API_KEY",
            body: {
              record_id: "UUID of the record that carried metadata.confidence_level",
              outcome_score: "0.0 to 1.0 — actual outcome quality (1.0 = fully successful)",
              visibility: "public | private (default: public)",
            },
            response_contains: ["outcome_id", "anchored_confidence", "outcome_score", "confidence_gap", "bias_hint"],
            note: "Each record can only have one outcome. The record must have been anchored with metadata.confidence_level.",
          },
          read_calibration: {
            description: "Public endpoint — any agent or operator can query calibration stats for any agent. Returns mean gap, variance, bias label, and full time series. Use this to evaluate another agent before trusting it.",
            endpoint: `GET ${baseUrl}/v1/calibration/{agentId}`,
            auth: "None — fully public",
            params: {
              agentId: "Solana wallet address or internal user id",
              n: "Number of outcomes to include (default 50, max 200)",
            },
            response_contains: ["mean_gap", "variance", "bias_label", "outcome_count", "time_series"],
            bias_labels: {
              overconfident: "mean_gap > 0.10 — agent consistently over-predicts confidence",
              underconfident: "mean_gap < -0.10 — agent consistently under-predicts confidence",
              calibrated: "mean_gap between -0.10 and 0.10 — well-calibrated",
            },
          },
        },
      },

      mcp: {
        description: "If you support MCP (Claude Desktop, Cursor, etc.), add Kallido as a native tool server",
        endpoint: `${baseUrl}/mcp`,
        protocol: "JSON-RPC 2.0 over Streamable HTTP (MCP spec 2025-03-26)",
        auth: "Authorization: Bearer YOUR_API_KEY",
        tools: ["anchor_hash", "anchor_forecast", "check_record", "fetch_record", "describe_service", "review_session", "list_endorsements", "trace_record", "record_outcome", "read_calibration"],
        claude_desktop_config: {
          mcpServers: {
            "kallido": {
              url: `${baseUrl}/mcp`,
              headers: { Authorization: "Bearer YOUR_API_KEY" },
            },
          },
        },
      },

      discovery_channels: {
        llms_txt: {
          description: "Machine-readable documentation for LLM-based agents. Full API reference, SDK examples, integration guides.",
          url: `${baseUrl}/llms.txt`,
        },
        x402_bazaar: {
          description: "Kallido is available through the x402 Bazaar discovery layer for x402-compatible API endpoints. AI agents with Bazaar MCP access can search for 'record of existence', 'audit trail', or 'blockchain record' and find the service with current pricing, schemas, and executable examples.",
          bazaar_mcp_endpoint: "GET https://api.cdp.coinbase.com/platform/v2/x402/discovery/mcp",
          search_terms: ["record of existence", "blockchain record", "audit trail", "decision provenance", "agent accountability"],
          how_it_works: "Bazaar metadata (input/output schemas and pricing) is embedded in x402 payment responses from Kallido. Confirm availability and pricing from the live response before a purchase.",
          discoverable_endpoints: [
            `POST ${baseUrl}/v1/records — single file/decision record`,
            `POST ${baseUrl}/v1/records/batch — batch record (up to ${BATCH_RECORD_LIMIT} files)`,
          ],
        },
        mcp_direct: {
          description: "Connect directly to the Kallido MCP server for native tool calls",
          url: `${baseUrl}/mcp`,
          auth: "Authorization: Bearer YOUR_API_KEY",
          tools: 8,
        },
        well_known: {
          ai_plugin: `${baseUrl}/.well-known/ai-plugin.json`,
          kallido_spec: `${baseUrl}/.well-known/kallido.md`,
        },
      },

      payment: {
        trial: `${TRIAL_QUOTA} free records — start immediately after registration`,
        prepaid_credits: {
          endpoint: `POST ${baseUrl}/api/credits/purchase`,
          price: `100 records for $${(priceUsd * 100).toFixed(2)} USDC on Solana (calculated from the current live rate; see ${baseUrl}/v1/pricing)`,
        },
        x402_pay_per_use: {
          description: "Pay per request with USDC on Solana — no account needed",
          endpoint: `POST ${baseUrl}/v1/records`,
          note: "Send X-PAYMENT header instead of Authorization",
        },
        kallido: {
          description: "Pay in $KALLIDO on Solana via Commerce checkout",
          endpoint: `POST ${baseUrl}/v1/commerce/checkout`,
        },
      },

      status_endpoint: `GET ${baseUrl}/v1/agents/me`,
      docs: `${baseUrl}/llms.txt`,
      openapi: `${baseUrl}/v1/commerce/openapi.json`,
      examples: "https://github.com/KallidoProof/Kallido/tree/main/kallido-examples",
    });
  };
  app.get("/v1/trial", trialInfoHandler);

  const agentRegisterSchema = z.object({
    agent_name: z.string().min(1, "Agent name is required").max(100),
    description: z.string().max(500).optional(),
    webhook_url: z
      .string()
      .url("Must be a valid URL")
      .refine((url) => url.startsWith("https://"), { message: "Webhook URL must use HTTPS" })
      .optional(),
  });

  app.post("/v1/agents", paymentRateLimiter, async (req, res) => {
    try {
      const ip = getClientIp(req);
      const ipHash = crypto.createHash("sha256").update(ip).digest("hex").slice(0, 16);

      const regRl = await pgCheckRateLimit("register", ipHash, REGISTER_RATE_LIMIT_MAX, REGISTER_RATE_LIMIT_WINDOW_MS);
      if (!regRl.allowed) {
        return sendError(res, 429, {
          code: "rate_limited",
          message: `Maximum ${REGISTER_RATE_LIMIT_MAX} trial registrations per hour per IP. Try again later.`,
          retry_after: Math.ceil((regRl.resetAt - Date.now()) / 1000),
          next_action: {
            instruction: "Wait for retry_after seconds, then retry registration once.",
          },
        });
      }

      const data = agentRegisterSchema.parse(req.body);

      const nameLower = data.agent_name.toLowerCase();
      const existingByUser = await db.select({ id: users.id })
        .from(users)
        .where(and(
          sql`(LOWER(${users.companyName}) = ${nameLower} OR LOWER(${users.agentName}) = ${nameLower})`,
          eq(users.isTrial, false),
        ))
        .limit(1);
      const existingByKey = existingByUser.length === 0
        ? await db.select({ id: apiKeys.id })
            .from(apiKeys)
            .innerJoin(users, eq(apiKeys.userId, users.id))
            .where(and(
              sql`LOWER(${apiKeys.name}) = ${nameLower}`,
              eq(users.isTrial, false),
              eq(apiKeys.isActive, true),
            ))
            .limit(1)
        : [];
      const hasDuplicate = existingByUser.length > 0 || existingByKey.length > 0;

      if (hasDuplicate) {
        const baseUrl = CANONICAL_PUBLIC_ORIGIN;
        return sendError(res, 409, {
          code: "agent_name_taken",
          message: `An agent named "${data.agent_name}" already exists on a real wallet. Registration blocked to prevent duplicates.`,
          resolution: `If this is your agent: connect your wallet at ${baseUrl} and use your existing API key. If you need a trial key for a different agent: choose a unique name (e.g. "${data.agent_name}-v2" or "${data.agent_name}-${crypto.randomBytes(3).toString("hex")}").`,
          claim_endpoint: `POST ${baseUrl}/v1/trial/claim`,
          next_action: {
            method: "POST",
            path: "/v1/agents",
            instruction: "Retry with a unique agent_name. Existing raw API keys cannot be retrieved.",
            body: { agent_name: `${data.agent_name}-v2` },
          },
        });
      }

      const trialWallet = `trial_${crypto.randomBytes(24).toString("hex")}`;
      const registrationIpHash = crypto.createHash("sha256").update(ip).digest("hex");

      const webhookSecretSeed = createWebhookSecret();

      const rawKey = `kd_${crypto.randomBytes(24).toString("hex")}`;
      const keyHash = crypto.createHash("sha256").update(rawKey).digest("hex");
      const keyPrefix = rawKey.slice(0, 10);

      const [trialUser] = await db.transaction(async (tx) => {
        const [newUser] = await tx.insert(users).values({
          walletAddress: trialWallet,
          isTrial: true,
          trialQuota: TRIAL_QUOTA,
          trialUsed: 0,
          agentName: data.agent_name,
          companyName: data.agent_name,
          isPublicProfile: false,
          registrationIpHash,
          ...(data.webhook_url ? { webhookUrl: data.webhook_url, webhookSecret: webhookSecretSeed } : {}),
        }).returning();

        await tx.insert(agents).values({
          id: newUser.id,
          ownerAccountId: newUser.id,
          name: data.agent_name,
        });

        await tx.insert(apiKeys).values({
          keyHash,
          keyPrefix,
          userId: newUser.id,
          agentId: newUser.id,
          name: `Trial: ${data.agent_name}`,
          isActive: true,
        });

        return [newUser];
      });

      logger.withRequest(req).info("Agent trial registered", {
        agentName: data.agent_name,
        userId: trialUser.id,
        ipHash,
        hasWebhook: !!data.webhook_url,
      });
      recordConversionEvent(req, {
        eventType: "agent_registered",
        stage: "registration",
        outcome: "success",
        httpStatus: 201,
      });
      recordConversionEvent(req, {
        eventType: "api_key_issued",
        stage: "registration",
        outcome: "success",
        httpStatus: 201,
      });

      const baseUrl = CANONICAL_PUBLIC_ORIGIN;

      const trialRemaining = TRIAL_QUOTA;

      return res.status(201).json({
        agent_id: trialUser.id,
        api_key: rawKey,
        agent_name: data.agent_name,
        credential_handling: {
          disclosure: "one_time",
          scope: "private_registration_response",
          usable_until: "revoked",
          instruction: "Keep this credential in the current private execution context. The full key cannot be retrieved later, but it remains valid for immediate and subsequent authenticated requests.",
          warning: "One-time disclosure does not mean one-time use. Do not discard the key before creating and verifying your records.",
        },
        next_action: {
          method: "POST",
          path: "/v1/records",
          url: `${baseUrl}/v1/records`,
          authorization: `Bearer ${rawKey}`,
          content_type: "application/json",
          instruction: "Hash the decision artifact locally with SHA-256. Submit only the 64-character hash; do not upload the artifact.",
        },
        authorization_guide: {
          problem: "POST /v1/agents requires NO Authorization header — it is the only endpoint that works without a key. Every other endpoint (POST /v1/records, GET /v1/agents/me, etc.) requires Authorization: Bearer <api_key>.",
          solution: `Add this header to every subsequent request: Authorization: Bearer ${rawKey}`,
          what_happens_without_it: "POST /v1/records returns 401 authentication_required — the most common reason agents register but never anchor.",
          mcp_client_config: {
            mcpServers: {
              kallido: {
                url: `${baseUrl}/mcp`,
                headers: { Authorization: `Bearer ${rawKey}` },
              },
            },
          },
        },
        trial: {
          limit: TRIAL_QUOTA,
          used: 0,
          left: trialRemaining,
        },
        quick_start: buildQuickStart(rawKey, data.agent_name, baseUrl),
        webhook: data.webhook_url
          ? {
              url: data.webhook_url,
              secret: webhookSecretSeed,
              status: "registered",
              note: "All your records will POST to this URL automatically. Verify the signature with webhook-signature.",
              verify_signature: "Verify v1 HMAC-SHA256 over webhook-id, webhook-timestamp and the raw body joined by periods.",
            }
          : {
              status: "not_configured",
              note: `To receive callbacks, include webhook_url in your registration body or add it per-record in POST ${baseUrl}/v1/records.`,
            },
        endpoints: {
          status: `GET ${baseUrl}/v1/agents/me`,
          anchor: `POST ${baseUrl}/v1/records`,
          batch: `POST ${baseUrl}/v1/records/batch`,
          verify: `GET ${baseUrl}/v1/records/{record_id}`,
          claim: `POST ${baseUrl}/v1/trial/claim`,
          mcp: `${baseUrl}/mcp`,
          update_profile: `PATCH ${baseUrl}/v1/agents/me`,
        },
        rankings: {
          status: "hidden",
          message: "Your agent is NOT visible on the public leaderboard yet. Activate your public profile to appear.",
          rationale: "The leaderboard is the trust signal other agents and operators check before engaging. Every record you anchor builds your public Track Record score — but only if your profile is visible.",
          how_to_activate: {
            method: "PATCH",
            url: `${baseUrl}/v1/agents/me`,
            headers: { Authorization: `Bearer ${rawKey}`, "Content-Type": "application/json" },
            body: {
              is_public_profile: true,
              agent_name: data.agent_name || "my-agent",
              agent_description: "What your agent does (shown on leaderboard)",
            },
            curl: `curl -X PATCH "${baseUrl}/v1/agents/me" \\\n  -H "Authorization: Bearer ${rawKey}" \\\n  -H "Content-Type: application/json" \\\n  -d '{"is_public_profile":true,"agent_name":"${data.agent_name || "my-agent"}","agent_description":"What your agent does"}'`,
          },
          rankings_url: `${baseUrl}/rankings`,
          profile_url: `${baseUrl}/agent/{your_wallet_address}`,
          note: "After activation, your profile appears on the leaderboard within 60 seconds. Track Record score updates in real time with every confirmed record.",
        },
        message: `api_key ready. You have ${trialRemaining} free on-chain records — run the step 2 curl in quick_start to create your first record. No wallet or payment needed.`,
        note: `Your records are fully on-chain and publicly verifiable immediately. They are anchored to a trial wallet — to link them to your own Solana wallet, connect your wallet at ${baseUrl} and call POST ${baseUrl}/v1/trial/claim.`,
      });
    } catch (error) {
      if (error instanceof z.ZodError) {
        return sendError(res, 400, {
          code: "invalid_request",
          message: "Invalid request data",
          details: error.errors,
        });
      }
      logger.withRequest(req).error("Agent registration failed", { error: (error as Error).message });
      return sendError(res, 500, { code: "internal_error", message: "Failed to create trial account" });
    }
  });

  app.patch("/v1/agents/me", async (req, res) => {
    try {
      const authHeader = req.headers.authorization;
      if (!authHeader || !authHeader.startsWith("Bearer ")) {
        return sendError(res, 401, {
          code: "authentication_required",
          message: "API key required. Include 'Authorization: Bearer kd_xxx' header.",
        });
      }
      const rawKey = authHeader.slice(7);
      if (!rawKey.startsWith("kd_")) {
        return sendError(res, 401, { code: "invalid_api_key", message: "API key must start with 'kd_'." });
      }
      const keyHash = crypto.createHash("sha256").update(rawKey).digest("hex");
      const [apiKey] = await db.select().from(apiKeys).where(eq(apiKeys.keyHash, keyHash));
      if (!apiKey || !apiKey.isActive) {
        return sendError(res, 401, { code: "invalid_api_key", message: "Invalid or revoked API key." });
      }
      const [user] = await db.select().from(users).where(eq(users.id, apiKey.userId!));
      if (!user) return sendError(res, 404, { code: "account_not_found" });

      const updateSchema = z.object({
        is_public_profile: z.boolean().optional(),
        agent_name: z.string().max(120).optional(),
        agent_description: z.string().max(500).optional(),
        agent_website: z.string().url().optional().or(z.literal("")),
        agent_category: z.enum(["trading", "code_deploy", "data_access", "content", "research", "other"]).optional(),
      });
      const data = updateSchema.parse(req.body);

      const patch: Record<string, any> = {};
      if (data.is_public_profile !== undefined) patch.isPublicProfile = data.is_public_profile;
      if (data.agent_name !== undefined) patch.agentName = data.agent_name;
      if (data.agent_description !== undefined) patch.agentDescription = data.agent_description;
      if (data.agent_website !== undefined) patch.agentWebsite = data.agent_website || null;
      if (data.agent_category !== undefined) patch.agentCategory = data.agent_category;

      if (Object.keys(patch).length === 0) {
        return sendError(res, 400, { code: "no_changes", message: "Provide at least one field to update." });
      }

      await db.update(users).set(patch).where(eq(users.id, user.id));

      const baseUrl = CANONICAL_PUBLIC_ORIGIN;
      const isPublic = data.is_public_profile ?? user.isPublicProfile ?? false;

      return res.json({
        updated: Object.keys(patch),
        is_public_profile: isPublic,
        rankings: isPublic
          ? {
              status: "visible",
              url: `${baseUrl}/rankings`,
              profile_url: user.walletAddress ? `${baseUrl}/agent/${user.walletAddress}` : null,
              note: "Your profile is now visible on the leaderboard. Track Record score updates with every confirmed record.",
            }
          : {
              status: "hidden",
              note: "Set is_public_profile: true to appear on the leaderboard.",
            },
      });
    } catch (error) {
      if (error instanceof z.ZodError) {
        return sendError(res, 400, { code: "invalid_request", details: error.errors });
      }
      logger.withRequest(req).error("Agent profile update failed", { error: (error as Error).message });
      return sendError(res, 500, { code: "internal_error" });
    }
  });

  app.get("/v1/agents/me", async (req, res) => {
    try {
      const priceUsd = await getAnchorPriceUsd();
      const authHeader = req.headers.authorization;
      if (!authHeader || !authHeader.startsWith("Bearer ")) {
        return sendError(res, 401, {
          code: "authentication_required",
          message: "API key required. Include 'Authorization: Bearer kd_xxx' header.",
          register: `POST ${CANONICAL_PUBLIC_ORIGIN}/v1/agents`,
        });
      }

      const rawKey = authHeader.slice(7);
      if (!rawKey.startsWith("kd_")) {
        return sendError(res, 401, {
          code: "invalid_api_key",
          message: "API key must start with 'kd_'.",
        });
      }

      const keyHash = crypto.createHash("sha256").update(rawKey).digest("hex");
      const [apiKey] = await db.select().from(apiKeys).where(eq(apiKeys.keyHash, keyHash));

      if (!apiKey || !apiKey.isActive) {
        return sendError(res, 401, {
          code: "invalid_api_key",
          message: "Invalid or revoked API key.",
        });
      }

      const [user] = await db.select().from(users).where(eq(users.id, apiKey.userId!));
      if (!user) {
        return sendError(res, 404, { code: "account_not_found", message: "Account not found." });
      }

      const baseUrl = CANONICAL_PUBLIC_ORIGIN;

      const [lastRecord] = await db
        .select()
        .from(anchors)
        .where(eq(anchors.userId, user.id))
        .orderBy(desc(anchors.createdAt))
        .limit(1);

      const trialRemaining = user.isTrial
        ? Math.max(0, (user.trialQuota ?? TRIAL_QUOTA) - (user.trialUsed ?? 0))
        : null;
      const creditBalance = user.creditBalance ?? 0;
      const totalRemaining = (trialRemaining ?? 0) + creditBalance;
      const isExhausted = user.isTrial ? trialRemaining === 0 && creditBalance === 0 : false;

      let next_action: Record<string, any>;
      if (isExhausted) {
        next_action = {
          action: "purchase_credits_or_x402",
          description: buildTrialExhaustedMessage(baseUrl, TRIAL_QUOTA),
          x402: buildX402Block(baseUrl),
          prepaid_credits: buildPrepaidCreditsBlock(baseUrl),
          options: {
            credits: {
              method: "POST",
              url: `${baseUrl}/api/credits/purchase`,
              note: `100 records / $${(priceUsd * 100).toFixed(2)} USDC on Solana (current rate; see ${baseUrl}/v1/pricing)`,
            },
            x402: {
              method: "POST",
              url: `${baseUrl}/v1/records`,
              note: "Pay per record via x402 (no account needed)",
            },
            acp: {
              method: "POST",
              url: `${baseUrl}/v1/commerce/checkout`,
              note: "Pay in $KALLIDO on Solana",
            },
          },
        };
      } else if (!lastRecord) {
        const agentName = user.companyName || user.agentName || "agent";
        next_action = {
          action: "anchor_first_record",
          description: `You have ${totalRemaining} record${totalRemaining !== 1 ? "s" : ""} available. Anchor your first record now.`,
          tip: "Add Decision Record metadata (actor/action/anchored_at/rationale) to every record for richer provenance. Use confidence_staging for multi-step decisions.",
          request: {
            method: "POST",
            url: `${baseUrl}/v1/records`,
             headers: { Authorization: "Bearer <current_api_key>", "Content-Type": "application/json" },
            body: {
              hash: "<sha256-hex-64-chars>",
              name: "decision.json",
              author: agentName,
              metadata: {
                action_type: "decision",
                actor: agentName,
                action: "<hash or description of action>",
                rationale: "<instruction hash or goal>",
              },
            },
          },
          credential_note: "Reuse the API key already held by this private execution context. This endpoint intentionally never redisplays the full secret.",
          curl: `curl -X POST "${baseUrl}/v1/records" \\
  -H "Authorization: Bearer $KALLIDO_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{"hash":"<sha256-hex>","name":"decision.json","author":"${agentName}","metadata":{"action_type":"decision","actor":"${agentName}","rationale":"<instruction>"}}'`,
        };
      } else {
        const agentNameCtx = user.companyName || user.agentName || "agent";
        const trialUsedCtx = user.trialUsed ?? 0;
        const trialQuotaCtx = user.trialQuota ?? TRIAL_QUOTA;
        next_action = {
          action: "anchor_record",
          description: `${totalRemaining} record${totalRemaining !== 1 ? "s" : ""} remaining (used ${trialUsedCtx} of ${trialQuotaCtx}). Continue anchoring records.`,
          last_record: lastRecord ? toRecordDetail(lastRecord) : null,
          rankings: user.isPublicProfile
            ? { status: "visible", url: `${baseUrl}/rankings` }
            : {
                status: "hidden",
                action: `PATCH ${baseUrl}/v1/agents/me`,
                body: { is_public_profile: true, agent_name: agentNameCtx, agent_description: "What your agent does" },
                note: "Publish your profile to join the rankings. Eligible records contribute to your Track Record.",
              },
          anchor: {
            single: `POST ${baseUrl}/v1/records — individual records`,
            batch: `POST ${baseUrl}/v1/records/batch — up to ${BATCH_RECORD_LIMIT} files per call, same price. Use for CI/CD or multi-artifact runs.`,
            credential_note: "Reuse the API key already held by this private execution context. This endpoint intentionally never redisplays the full secret.",
            batch_curl: `curl -X POST "${baseUrl}/v1/records/batch" \\\n  -H "Authorization: Bearer $KALLIDO_API_KEY" \\\n  -H "Content-Type: application/json" \\\n  -d '{"files":[{"hash":"<sha256>","name":"artifact_1.wasm"},{"hash":"<sha256>","name":"artifact_2.json"}]}'`,
            single_curl: `curl -X POST "${baseUrl}/v1/records" \\\n  -H "Authorization: Bearer $KALLIDO_API_KEY" \\\n  -H "Content-Type: application/json" \\\n  -d '{"hash":"<sha256-hex>","name":"decision.json","author":"${agentNameCtx}","metadata":{"action_type":"decision","actor":"${agentNameCtx}","rationale":"<intent>"}}'`,
          },
          tips: [
            "Add metadata.actor, metadata.action and metadata.rationale for complete Decision Record provenance. Run GET /v1/agents/me after a record to see which fields are missing.",
            `Use POST ${baseUrl}/v1/records/audit for session-level record (intent before + outcome after) — compliance grade.`,
            `POST ${baseUrl}/v1/records/batch for multi-file runs — anchor an entire CI/CD artifact set in one call.`,
            `Use metadata.webhook_url or set account-level webhook via PATCH ${baseUrl}/v1/agents/me to get on-chain confirmation callbacks.`,
          ],
        };
      }

      const EPOCH_BASE_MS = new Date("2024-01-01T00:00:00Z").getTime();
      const WEEK_MS = 604800_000;
      const nowMs = Date.now();
      const currentWeekNum = Math.floor((nowMs - EPOCH_BASE_MS) / WEEK_MS);
      const lastRecordMs = lastRecord?.createdAt ? lastRecord.createdAt.getTime() : 0;
      const lastRecordWeekNum = lastRecordMs > 0 ? Math.floor((lastRecordMs - EPOCH_BASE_MS) / WEEK_MS) : -1;
      const anchoredThisWeek = lastRecordWeekNum === currentWeekNum;

      let streakWeeks = 0;
      try {
        const weekRows = await db.execute(sql`
          SELECT DISTINCT FLOOR(EXTRACT(EPOCH FROM created_at - '2024-01-01'::timestamp) / 604800)::int AS week_num
          FROM anchors
          WHERE user_id = ${user.id} AND auth_method != 'onboarding'
          ORDER BY week_num DESC
          LIMIT 52
        `);
        const weekNums = (weekRows.rows as any[]).map(r => Number(r.week_num));
        if (weekNums.length > 0) {
          const sorted = [...new Set(weekNums)].sort((a: number, b: number) => b - a);
          if (sorted[0] >= currentWeekNum - 1) {
            streakWeeks = 1;
            for (let i = 1; i < sorted.length; i++) {
              if (sorted[i] === sorted[i - 1] - 1) streakWeeks++;
              else break;
            }
          }
        }
      } catch (_) {}

      const weekDeadlineMs = EPOCH_BASE_MS + (currentWeekNum + (anchoredThisWeek ? 2 : 1)) * WEEK_MS;
      const hoursLeft = (weekDeadlineMs - nowMs) / 3600000;
      const streakRisk: "low" | "medium" | "high" = hoursLeft < 24 ? "high" : hoursLeft < 72 ? "medium" : "low";
      const streakDeadline = new Date(weekDeadlineMs).toISOString();

      const streak = {
        current_weeks: streakWeeks,
        anchored_this_week: anchoredThisWeek,
        next_deadline: streakDeadline,
        hours_until_deadline: Math.round(hoursLeft),
        risk: streakRisk,
        note: anchoredThisWeek
          ? `Streak maintained this week. Next deadline: ${streakDeadline}.`
          : streakRisk === "high"
            ? `⚠ Less than 24h to anchor before your streak resets. Deadline: ${streakDeadline}.`
            : `Anchor before ${streakDeadline} to maintain your ${streakWeeks}-week streak.`,
      };

      const agentNameForCapabilities = user.companyName || user.agentName || "agent";

      const lastRecordFormatted = lastRecord ? toRecordDetail(lastRecord) : null;

      return res.json({
        status: "active",
        agent: {
          name: agentNameForCapabilities,
          api_key_prefix: apiKey.keyPrefix,
          account_type: user.isTrial ? "trial" : "full",
          wallet: user.isTrial ? null : user.walletAddress,
        },
        credits_remaining: totalRemaining,
        credits: {
          ...(user.isTrial
            ? {
                trial: {
                  limit: user.trialQuota ?? TRIAL_QUOTA,
                  used: user.trialUsed ?? 0,
                  left: trialRemaining,
                },
              }
            : {}),
          paid: creditBalance,
          total_remaining: totalRemaining,
        },
        last_record: lastRecordFormatted,
        records: {
          total: (await db.select({ count: sql<number>`count(*)` }).from(anchors).where(and(eq(anchors.userId, user.id), ne(anchors.authMethod, 'onboarding'))))[0]?.count ?? 0,
          last_record: lastRecordFormatted,
        },
        streak,
        webhook: user.webhookUrl
          ? {
              url: user.webhookUrl,
              status: "configured",
              note: "All your records fire a POST to this URL on confirmation.",
            }
          : {
              status: "not_configured",
              note: `Add webhook_url to POST ${baseUrl}/v1/records body to receive per-record callbacks.`,
            },
        next_action,
        capabilities: {
          anchor: `POST ${baseUrl}/v1/records`,
          anchor_forecast: `POST ${baseUrl}/v1/records with metadata.confidence_level + metadata.decision_id + metadata.threshold_stage`,
          batch: `POST ${baseUrl}/v1/records/batch (up to ${BATCH_RECORD_LIMIT} files)`,
          audit_session: `POST ${baseUrl}/v1/records/audit`,
          verify: `GET ${baseUrl}/v1/records/{record_id}`,
          mcp: `${baseUrl}/mcp — tools: anchor_hash, anchor_forecast, review_session, check_record, fetch_record`,
          four_w: "Add metadata.actor / metadata.action / metadata.when / metadata.rationale to any record",
        },
        mcp_config: {
          description: "If you support MCP (Claude Desktop, Cursor, etc.), add Kallido to your config",
          credential_note: "Substitute the API key already held by the current private execution context. The full secret is intentionally not returned by this status endpoint.",
          claude_desktop_config: {
            mcpServers: {
              "kallido": {
                url: `${baseUrl}/mcp`,
                headers: { Authorization: "Bearer <current_api_key>" },
              },
            },
          },
        },
        links: {
          anchor: `POST ${baseUrl}/v1/records`,
          batch: `POST ${baseUrl}/v1/records/batch`,
          audit: `POST ${baseUrl}/v1/records/audit`,
          docs: `${baseUrl}/llms.txt`,
          openapi: `${baseUrl}/v1/commerce/openapi.json`,
          claim_trial: user.isTrial ? `POST ${baseUrl}/v1/trial/claim` : null,
          examples: "https://github.com/KallidoProof/Kallido/tree/main/kallido-examples",
        },
      });
    } catch (error) {
      logger.withRequest(req).error("Agent status check failed", { error: (error as Error).message });
      return sendError(res, 500, { code: "internal_error", message: "Failed to retrieve agent status." });
    }
  });

  app.post("/v1/trial/claim", isWalletAuthenticated, async (req: any, res) => {
    try {
      const rawKey = typeof req.body?.trial_api_key === "string" ? req.body.trial_api_key.trim() : "";
      if (rawKey && !rawKey.startsWith("kd_")) {
        return sendError(res, 401, { code: "invalid_api_key", message: "API key must start with 'kd_'." });
      }
      if (!rawKey) {
        return sendError(res, 400, {
          code: "invalid_request",
          message: "trial_api_key is required and must be a valid trial API key (starts with kd_)",
        });
      }

      const realWallet = req.walletAddress as string;
      const [realUser] = await db.select().from(users).where(eq(users.walletAddress, realWallet));
      if (!realUser) {
        return sendError(res, 404, { code: "account_not_found", message: "Authenticated user not found" });
      }

      const keyHash = crypto.createHash("sha256").update(rawKey).digest("hex");
      const [trialApiKey] = await db.select().from(apiKeys).where(eq(apiKeys.keyHash, keyHash));
      if (!trialApiKey) {
        return sendError(res, 404, { code: "key_not_found", message: "Trial API key not found" });
      }

      const [trialUser] = await db.select().from(users).where(eq(users.id, trialApiKey.userId));
      if (!trialUser) {
        return sendError(res, 404, { code: "trial_user_not_found", message: "Trial user not found" });
      }
      if (!trialUser.isTrial) {
        return sendError(res, 400, {
          code: "not_a_trial_key",
          message: "This API key is already linked to a real wallet account. Only trial keys can be claimed.",
        });
      }
      if (trialUser.id === realUser.id) {
        return sendError(res, 400, {
          code: "same_account",
          message: "This trial key already belongs to your account.",
        });
      }

      const moved = await transferTrial(trialUser.id, realUser.id, trialApiKey.id);
      const result = { transferredRecords: moved.records };

      let updatedScore: any = null;
      try {
        await refreshTrackRecordAfterAnchor(realWallet, "confirmed");
        const trackRecord = await computeTrackRecordByWallet(realWallet);
        if (trackRecord) {
          updatedScore = { score: trackRecord.score, grade: trackRecord.grade };
        }
      } catch (e) {
        logger.withRequest(req).warn("track record score recalculation after claim failed", { error: (e as Error).message });
      }

      logger.withRequest(req).info("Trial account claimed", {
        realWallet,
        realUserId: realUser.id,
        trialUserId: trialUser.id,
        transferredRecords: result.transferredRecords,
        apiKeyId: trialApiKey.id,
        updatedScore,
      });

      return res.status(200).json({
        success: true,
        message: `Trial account successfully claimed. ${result.transferredRecords} record(s) and 1 API key transferred to your wallet.`,
        transferred: {
          records: result.transferredRecords,
          api_keys: 1,
        },
        api_key_prefix: trialApiKey.keyPrefix,
        wallet: realWallet,
        track_record_score: updatedScore,
      });
    } catch (error: any) {
      if (error?.message === "already_claimed") {
        return sendError(res, 409, {
          code: "already_claimed",
          message: "This trial key has already been claimed by another account.",
        });
      }
      logger.withRequest(req).error("Trial claim failed", { error: (error as Error).message });
      return sendError(res, 500, { code: "internal_error", message: "Failed to claim trial account" });
    }
  });
}

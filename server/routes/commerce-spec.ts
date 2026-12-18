import { RECORD_REF_PATTERN } from "@shared/chain-format";
import type { Express } from "express";
import { publicReadRateLimiter } from "../reliability";
import { CANONICAL_PUBLIC_ORIGIN } from "../publicOrigin";
import { BATCH_RECORD_LIMIT } from "../limits";
import { getAnchorPriceUsd } from "../pricing";
import { toOpenApi30 } from "../openapiCompatibility";
import { WEBHOOK_HEADERS } from "../webhookHeaders";

export function commerceSpec(priceUsd: number) {
  const baseUrl = CANONICAL_PUBLIC_ORIGIN;
  const status = { type: "string", enum: ["final", "pending", "failed"] };
  const publicKeys = ["record_id", "hash", "name", "status", "record_url", "chain"];
  const properties = {
    record_id: { type: "string", format: "uuid" },
    record_ref: { type: "string", pattern: RECORD_REF_PATTERN },
    hash: { type: "string", pattern: "^[0-9a-f]{64}$" },
    name: { type: "string" },
    record_url: { type: "string", format: "uri" },
    status,
    chain: {
      type: "object", additionalProperties: false,
      required: ["id", "name", "cluster", "tx", "explorer_url", "status"],
      properties: {
        id: { type: "string", description: "CAIP-2 chain id, e.g. solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp" }, name: { type: "string" },
        cluster: { type: "string", enum: ["mainnet", "devnet", "localnet"] },
        tx: { type: "string", nullable: true },
        explorer_url: { type: "string", format: "uri", nullable: true }, status,
      },
    },
  };
  const trial = {
    type: "object", required: ["limit", "used", "left"],
    properties: { limit: { type: "integer" }, used: { type: "integer" }, left: { type: "integer" } },
  };
  const writeResponse = (description: string) => ({
    description, content: { "application/json": { schema: { $ref: "#/components/schemas/RecordWriteResult" } } },
  });
  const readOperation = (operationId: string, key: string) => ({
    operationId, security: [],
    parameters: [{ name: key, in: "path", required: true, schema: { type: "string" } }],
    responses: {
      "200": { description: "Public record", content: { "application/json": { schema: { $ref: "#/components/schemas/RecordDetail" } } } },
      "404": { description: "Record unavailable" },
    },
  });
  const openApiSpec = {
    openapi: "3.1.0",
    info: {
      title: "Kallido Commerce",
      description: "API for AI agents to anchor files on Solana. Create immutable records of file ownership with a simple API call. Supports x402 payment protocol (HTTP 402) as an alternative to API key auth — send requests to POST /v1/records or POST /v1/records/batch without an API key, receive 402 with payment requirements, sign the USDC payment on Solana, and resend with X-PAYMENT header.",
      version: "1.1.0",
      contact: {
        name: "Kallido Support",
        url: baseUrl,
      },
    },
    servers: [{ url: baseUrl, description: "Production server" }],
    security: [{ apiKey: [] }],
    components: {
      securitySchemes: {
        apiKey: {
          type: "http",
          scheme: "bearer",
          description: "API key in format: kd_xxx... Obtain from /v1/keys endpoint",
        },
      },
      schemas: {
        Product: {
          type: "object",
          properties: {
            id: { type: "string", example: "anchor", description: "Canonical product ID." },
            name: { type: "string", example: "Kallido Record" },
            description: { type: "string" },
            pricing: {
              type: "object",
              properties: {
                type: { type: "string", enum: ["fixed", "variable"] },
                amount: { type: "string", example: priceUsd.toString() },
                currency: { type: "string", example: "USD" },
              },
            },
            inputs: { type: "object", additionalProperties: { type: "string" } },
            outputs: { type: "object", additionalProperties: { type: "string" } },
          },
        },
        CheckoutRequest: {
          type: "object",
          required: ["product_id", "inputs"],
          properties: {
            product_id: { type: "string", example: "anchor", description: "Use anchor." },
            inputs: {
              type: "object",
              required: ["hash", "name"],
              properties: {
                hash: { type: "string", description: "SHA-256 hash of the file (64 hex chars)", example: "a1b2c3d4e5f678901234567890123456789012345678901234567890123456ab" },
                name: { type: "string", example: "document.pdf" },
                author: { type: "string", example: "AI Agent" },
                metadata: { type: "object", description: "Optional JSON metadata. Supports model_hash, strategy_hash, version_number, and any custom fields. Searchable via GET /v1/records/search.", properties: { model_hash: { type: "string" }, strategy_hash: { type: "string" }, version_number: { type: "string" } }, additionalProperties: true },
              },
            },
            payer_wallet: { type: "string", example: "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU", description: "Required for non-admin checkout: the Solana wallet that will send payment." },
            payer_wallet_signature: { type: "string", example: "base58, 64-byte ed25519 signature", description: "Required for non-admin checkout. Sign Kallido checkout v1\nproduct: anchor\nhash: <hash>\npayer: <payer_wallet> with the payer wallet (signMessage)." },
            buyer: {
              type: "object",
              properties: {
                type: { type: "string", enum: ["agent", "user"] },
                id: { type: "string" },
              },
            },
          },
        },
        CheckoutResponse: {
          type: "object",
          properties: {
            checkout_id: { type: "string", format: "uuid" },
            product_id: { type: "string" },
            amount: { type: "string", description: "Price in USD" },
            currency: { type: "string" },
            status: { type: "string", enum: ["pending", "ready"] },
            execution: {
              type: "object",
              description: "Pay by calling transfer(pay_to, amount_base_units) on the $KALLIDO ERC-20 token from payer_wallet, then POST /v1/commerce/confirm.",
              properties: {
                type: { type: "string", enum: ["spl_token_transfer"] },
                mode: { type: "string", enum: ["direct"] },
                chain_id: { type: "string", example: "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp", description: "CAIP-2 identifier of the Solana cluster" },
                network: { type: "string", enum: ["mainnet", "devnet", "localnet"], example: "mainnet" },
                token: { type: "string", nullable: true, description: "$KALLIDO mint address" },
                token_symbol: { type: "string", example: "KALLIDO" },
                token_decimals: { type: "integer", nullable: true, example: 18 },
                pay_to: { type: "string", nullable: true, description: "Kallido treasury wallet; pay its associated token account" },
                amount_base_units: { type: "string", description: "$KALLIDO amount in base units (1 $KALLIDO = 10^decimals); \"0\" for admin-exempt checkouts" },
                payer_wallet: { type: "string", nullable: true, description: "Wallet that must sign the transfer; null for admin-exempt checkouts" },
                instructions: { type: "string" },
              },
            },
            expires_at: { type: "string", format: "date-time" },
          },
        },
        ConfirmRequest: {
          type: "object",
          required: ["checkout_id", "tx_hash"],
          properties: {
            checkout_id: { type: "string", format: "uuid" },
            tx_hash: { type: "string", description: "Solana transaction signature (base58)" },
          },
        },
        ConfirmResponse: {
          type: "object",
          properties: {
            status: { type: "string", enum: ["confirmed", "pending", "failed"] },
            checkout_id: { type: "string" },
            tx_hash: { type: "string" },
            record_id: { type: "string" },
            sheet_url: { type: "string", format: "uri" },
            record_url: { type: "string", format: "uri" },
            explorer_url: { type: "string", format: "uri" },
            message: { type: "string" },
          },
        },
        PaymentVerificationError: { $ref: "#/components/schemas/Error" },
        Error: {
          type: "object", required: ["error"],
          properties: { error: {
            type: "object", required: ["code", "message"], additionalProperties: true,
            properties: {
              code: { type: "string", pattern: "^[a-z][a-z0-9_]*$", example: "invalid_request" },
              message: { type: "string" }, param: { type: "string" },
              retry_after: { type: "integer", minimum: 0 }, record_id: { type: "string" },
            },
          } },
        },
        RecordDetail: {
          type: "object", additionalProperties: false,
          required: [...publicKeys, "anchored_at", "author", "metadata"],
          properties: { ...properties, anchored_at: { type: "string", format: "date-time", nullable: true },
            author: { type: "string", nullable: true }, metadata: { type: "object", nullable: true } },
        },
        RecordWriteResult: {
          type: "object", additionalProperties: false, required: [...publicKeys, "existing"],
          properties: { ...properties, existing: { type: "boolean" }, trial,
            webhook: {
              type: "object", required: ["url", "secret"], additionalProperties: false,
              description: "Returned once on creation when webhook_url is supplied.",
              properties: { url: { type: "string", format: "uri" }, secret: { type: "string" } },
            },
          },
        },
        RecordFinalWebhook: {
          type: "object", additionalProperties: false, required: ["type", "timestamp", "data"],
          properties: { type: { type: "string", enum: ["record.final"] }, timestamp: { type: "string", format: "date-time" }, data: { $ref: "#/components/schemas/RecordDetail" } },
        },
      },
    },
    "x-webhooks": {
      "record.final": {
        description: "Outbound HTTPS POST to the webhook_url supplied by the subscriber after record finality. At-least-once delivery; deduplicate by the verified delivery ID. The secret returned in webhook.secret signs each attempt. Implement a receiver at your URL (see docs/agent-integration.md); this is not a callable /record.final API path.",
        post: {
          operationId: "recordFinalWebhook",
          security: [],
          parameters: [
            { in: "header", name: WEBHOOK_HEADERS.id, required: true, schema: { type: "string" }, description: "Stable event ID across retries." },
            { in: "header", name: WEBHOOK_HEADERS.timestamp, required: true, schema: { type: "string" }, description: "Unix seconds within 300 seconds of the receiver clock." },
            { in: "header", name: WEBHOOK_HEADERS.signature, required: true, schema: { type: "string" }, description: "v1, followed by base64 HMAC-SHA256 over id.timestamp.rawBody using the decoded whsec_ key." },
          ],
          requestBody: {
            required: true,
            content: { "application/json": { schema: { $ref: "#/components/schemas/RecordFinalWebhook" } } },
          },
          responses: { "2XX": { description: "Subscriber acknowledges the notification." } },
        },
      },
    },
    paths: {
      "/v1/commerce/products": {
        get: {
          operationId: "listProducts",
          summary: "Discover available products",
          description: "Returns list of record products available for purchase. No authentication required.",
          security: [],
          responses: {
            "200": {
              description: "List of products",
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    properties: {
                      protocol: { type: "string", example: "Commerce" },
                      version: { type: "string", example: "1.0" },
                      provider: { type: "string", example: "kallido" },
                      chain: { type: "string", example: "Solana" },
                      products: { type: "array", items: { $ref: "#/components/schemas/Product" } },
                    },
                  },
                },
              },
            },
          },
        },
      },
      "/v1/commerce/checkout": {
        post: {
          operationId: "createCheckout",
          summary: "Create checkout session",
          description: "Reserve a 20-minute quote for a hash. Each account can create ten quotes per hour. Repeating an open checkout returns its original quote.",
          requestBody: {
            required: true,
            content: { "application/json": { schema: { $ref: "#/components/schemas/CheckoutRequest" } } },
          },
          responses: {
            "200": { description: "Existing open quote for this account and hash",
              content: { "application/json": { schema: { $ref: "#/components/schemas/CheckoutResponse" } } } },
            "429": { description: "Hourly checkout limit. Wait error.retry_after seconds." },
            "201": {
              description: "Checkout created",
              content: { "application/json": { schema: { $ref: "#/components/schemas/CheckoutResponse" } } },
            },
            "401": { description: "API key required" },
            "409": { description: "An existing record returns error.code record_exists and error.record_id." },
          },
        },
      },
      "/v1/commerce/confirm": {
        post: {
          operationId: "confirmCheckout",
          summary: "Confirm transaction",
          description: "After signing and broadcasting transaction, confirm to receive record ID and URLs. This endpoint is idempotent: if the checkout is already confirmed, re-submitting returns 200 with the existing record data (safe to retry after a network timeout).",
          requestBody: {
            required: true,
            content: { "application/json": { schema: { $ref: "#/components/schemas/ConfirmRequest" } } },
          },
          responses: {
            "200": {
              description: "Record confirmed (or idempotent re-submit of an already-confirmed checkout)",
              content: { "application/json": { schema: { $ref: "#/components/schemas/ConfirmResponse" } } },
            },
            "402": {
              description: "Payment must match the treasury, token, amount and signing wallet for this quote.",
              content: { "application/json": { schema: { $ref: "#/components/schemas/PaymentVerificationError" } } },
            },
            "401": { description: "API key required" },
            "404": { description: "Checkout not found" },
            "409": { description: "Payment reused, checkout bound to another transfer, or hash already recorded. If another checkout recorded the hash first, error.code is hash_taken and the verified payment is added to the account as one record credit." },
            "410": { description: "The unpaid quote expired" },
          },
        },
      },
      "/v1/commerce/checkout/{checkoutId}": {
        get: {
          operationId: "getCheckout",
          summary: "Get checkout status",
          description: "Check the status of an existing checkout session.",
          parameters: [
            { name: "checkoutId", in: "path", required: true, schema: { type: "string" } },
          ],
          responses: {
            "200": { description: "Checkout status" },
            "404": { description: "Checkout not found" },
          },
        },
      },
      "/mcp": {
        post: {
          summary: "MCP Server (JSON-RPC 2.0)",
          description: "Model Context Protocol server endpoint. Accepts JSON-RPC 2.0 requests over Streamable HTTP. Supports methods: initialize, tools/list, tools/call, resources/list, resources/read. Tools: start_trial (no auth, start here), anchor_hash, anchor_forecast, check_record, fetch_record, describe_service, review_session, list_endorsements, trace_record. Resources: kallido://spec/v1, kallido://openapi. Stateless (no session management). Protocol version: 2025-03-26.",
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  required: ["jsonrpc", "method"],
                  properties: {
                    jsonrpc: { type: "string", example: "2.0" },
                    id: { type: "integer", example: 1 },
                    method: { type: "string", enum: ["initialize", "tools/list", "tools/call", "resources/list", "resources/read"], example: "initialize" },
                    params: { type: "object", description: "Method-specific parameters" },
                  },
                },
              },
            },
          },
          responses: {
            "200": {
              description: "JSON-RPC 2.0 response",
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    properties: {
                      jsonrpc: { type: "string", example: "2.0" },
                      id: { type: "integer" },
                      result: { type: "object", description: "Method-specific result" },
                    },
                  },
                },
              },
            },
            "401": { description: "Invalid or missing API key (for authenticated methods like tools/call)" },
          },
        },
      },
      "/v1/records/status": {
        get: {
          operationId: "getRecordStatuses", security: [],
          parameters: [{ name: "ids", in: "query", required: true, description: "Up to 50 comma-separated record IDs", schema: { type: "string" } }],
          responses: {
            "200": { description: "One entry per distinct ID in request order", content: { "application/json": {
              schema: { type: "object", required: ["records"], properties: { records: { type: "array", items: { oneOf: [
                { $ref: "#/components/schemas/RecordDetail" },
                { type: "object", required: ["record_id", "status"], properties: { record_id: { type: "string" }, status: { type: "string", enum: ["not_found"] } } },
              ] } } } },
            } } },
          },
        },
      },
      "/v1/explorer/records": {
        get: {
          operationId: "listExplorerRecords", security: [],
          parameters: [
            { name: "q", in: "query", schema: { type: "string" } },
            { name: "status", in: "query", schema: { type: "string", enum: ["all", "pending", "final", "failed"] } },
            { name: "limit", in: "query", schema: { type: "integer" } },
            { name: "cursor", in: "query", schema: { type: "string" } },
          ],
          responses: {
            "200": { description: "Public records and their Explorer summaries", content: { "application/json": {
              schema: {
                type: "object", required: ["items", "summaries", "next_cursor", "query", "network"],
                properties: {
                  items: { type: "array", items: { $ref: "#/components/schemas/RecordDetail" } },
                  summaries: { type: "object", additionalProperties: { type: "object" } },
                  next_cursor: { type: "string", nullable: true },
                  query: { type: "object", nullable: true }, network: { type: "object" },
                },
              },
            } } },
          },
        },
      },
      "/v1/records/{id}": { get: readOperation("getRecord", "id") },
      "/v1/records/by-hash/{hash}": { get: readOperation("getRecordByHash", "hash") },
      "/v1/records": {
        post: {
          operationId: "createRecord",
          summary: "Anchor a file (simplified)",
          description: "Single-call endpoint for AI agents. Creates a blockchain record by recording the SHA-256 hash on Solana. No checkout flow needed.",
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  required: ["hash", "name"],
                  properties: {
                    hash: { type: "string", description: "SHA-256 hash of the file (64 hex chars)", example: "a1b2c3d4e5f678901234567890123456789012345678901234567890123456ab" },
                    name: { type: "string", example: "document.pdf" },
                    author: { type: "string", example: "AI Agent", description: "Optional author name" },
                    metadata: { type: "object" }, confidence: { type: "number", minimum: 0, maximum: 1 },
                    decision_id: { type: "string" },
                    webhook_url: { type: "string", format: "uri", description: "Optional HTTPS URL to receive a POST notification when the record is confirmed on-chain. Payload includes record_id, hash, record_url, blockchain details. Signed with webhook-signature (HMAC-SHA256).", example: "https://your-agent.example.com/webhooks/kallido" },
                  },
                },
              },
            },
          },
          responses: {
            "201": writeResponse("Record created"),
            "200": writeResponse("Hash already anchored"),
            "400": { description: "Invalid request data" },
            "401": { description: "API key required" },
            "429": { description: "Rate limit exceeded" },
          },
        },
      },
      "/v1/records/audit": {
        post: {
          operationId: "reviewSession",
          summary: "Anchor a session record",
          description: "Anchor a summary of an agent's work session on Solana before a sensitive action such as a trade, a deploy or a data export. The response carries a record_id; the operator decides what its own workflow does with it. Schema: /.well-known/kallido-record-schema.json",
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  required: ["agent_id", "session_id", "action_type", "action_description", "inputs_hash", "risk_level", "decision", "timestamp"],
                  properties: {
                    agent_id: { type: "string", description: "Identifier of the agent making the decision", example: "trading-bot-v2" },
                    session_id: { type: "string", description: "Unique session identifier (UUID)", example: "sess_20260227_001" },
                    action_type: { type: "string", enum: ["trade_execution", "code_deploy", "data_access", "content_generation", "api_call", "other"] },
                    action_description: { type: "string", description: "Human-readable description of the action", example: "Buy 0.5 ETH at market price on Uniswap v3" },
                    inputs_hash: { type: "string", description: "SHA-256 of all inputs analyzed (64 hex chars)", example: "a1b2c3d4e5f678901234567890123456789012345678901234567890123456ab" },
                    inputs_manifest: { type: "object", description: "Optional declaration of what inputs_hash covers (field names, sources, hash method) — enables regulatory audit without revealing values", properties: { fields: { type: "array", items: { type: "string" }, description: "Input field names included in the hash" }, sources: { type: "array", items: { type: "string" }, description: "Data sources consulted" }, hash_method: { type: "string", description: "How the hash was computed" } }, required: ["fields"] },
                    risk_level: { type: "string", enum: ["low", "medium", "high", "critical"] },
                    decision: { type: "string", enum: ["approved", "rejected", "deferred"] },
                    timestamp: { type: "string", format: "date-time", example: "2026-02-27T23:00:00Z" },
                    risk_summary: { type: "string", description: "Optional brief risk analysis" },
                    context: { type: "object", description: "Optional additional context" },
                  },
                },
              },
            },
          },
          responses: {
            "201": {
              description: "Audit log anchored on blockchain",
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    properties: {
                      record_id: { type: "string", format: "uuid" },
                      record_url: { type: "string", format: "uri" },
                      chain: { $ref: "#/components/schemas/RecordDetail/properties/chain" },
                      decision: { type: "string" },
                      risk_level: { type: "string" },
                      inputs_hash: { type: "string" },
                      inputs_manifest: { type: "object", description: "Present when submitted — declares what the inputs_hash covers" },
                    },
                  },
                },
              },
            },
            "400": { description: "Invalid session record" },
            "401": { description: "API key required" },
            "429": { description: "Rate limit exceeded" },
          },
        },
      },
      "/v1/agents": {
        post: {
          operationId: "registerAgent",
          summary: "Register a free trial agent",
          description: "Get a free API key instantly — 10 blockchain records included. No wallet, no payment, no credit card required. This is the recommended first step for AI agents integrating with Kallido.",
          security: [],
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  required: ["agent_name"],
                  properties: {
                    agent_name: { type: "string", minLength: 1, maxLength: 100, description: "A unique name for your agent", example: "my-trading-bot" },
                    webhook_url: { type: "string", format: "uri", description: "Optional HTTPS webhook URL to receive record notifications", example: "https://your-agent.example.com/webhooks/kallido" },
                  },
                },
              },
            },
          },
          responses: {
            "201": {
              description: "Trial registration successful — API key returned immediately",
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    properties: {
                      api_key: { type: "string", description: "kd_ prefixed API key — use as Bearer token in Authorization header", example: "kd_abc123..." },
                      agent_name: { type: "string" },
                      trial,
                      anchor_endpoint: { type: "string", format: "uri", description: "Use this URL to anchor files: POST /v1/records with Authorization: Bearer kd_YOUR_KEY" },
                      message: { type: "string" },
                    },
                  },
                },
              },
            },
            "400": { description: "Invalid request (agent_name missing or malformed)" },
            "409": { description: "Agent name already registered" },
            "429": { description: "Too many registrations from this IP" },
          },
        },
      },
      "/v1/agents/me": {
        get: {
          operationId: "getMyAgent",
          summary: "Check agent trial status",
          description: "Returns the remaining trial quota and usage statistics for the authenticated agent.",
          responses: {
            "200": {
              description: "Agent status",
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    properties: {
                      agent_name: { type: "string" },
                      is_trial: { type: "boolean" },
                      credits: { type: "object", properties: { trial } },
                      credit_balance: { type: "integer", description: "Prepaid credit balance (post-trial)" },
                    },
                  },
                },
              },
            },
            "401": { description: "API key required" },
          },
        },
      },
      "/v1/records/batch": {
        post: {
          operationId: "createRecordBatch",
          summary: "Batch anchor multiple files",
          description: `Anchor up to ${BATCH_RECORD_LIMIT} files in a single request. Each file is recorded individually on Solana. Consumes one credit per file. Returns an array of record results.`,
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  required: ["files"],
                  properties: {
                    author: { type: "string" },
                    files: {
                      type: "array",
                      maxItems: BATCH_RECORD_LIMIT,
                      description: "Array of files to anchor",
                      items: {
                        type: "object",
                        required: ["hash", "name"],
                        properties: {
                          hash: { type: "string", description: "SHA-256 hash (64 hex chars)", example: "a1b2c3d4e5f678901234567890123456789012345678901234567890123456ab" },
                          name: { type: "string", example: "report.pdf" },
                          metadata: { type: "object", description: "Optional key-value metadata (searchable)", additionalProperties: true },
                        },
                      },
                    },
                    webhook_url: { type: "string", format: "uri", description: "Optional HTTPS URL to receive notifications for each anchored file" },
                  },
                },
              },
            },
          },
          responses: {
            "201": {
              description: "Per-item results in request order",
              content: { "application/json": { schema: {
                type: "object", required: ["batch_id", "total", "created", "existing", "results"],
                properties: {
                  batch_id: { type: "string" }, total: { type: "integer" }, created: { type: "integer" },
                  existing: { type: "integer" }, trial, credits: { type: "object" },
                  results: { type: "array", items: { oneOf: [
                    { $ref: "#/components/schemas/RecordWriteResult" },
                    { type: "object", required: ["hash", "name", "status", "reason"], properties: {
                      hash: { type: "string" }, name: { type: "string" }, status: { type: "string", enum: ["failed"] }, reason: { type: "string" },
                    } },
                  ] } },
                },
              } } },
            },
            "400": { description: "Invalid request (too many files, missing fields)" },
            "401": { description: "API key required" },
            "402": { description: "Payment required — trial exhausted or no credits (x402 protocol response body includes payment instructions)" },
            "429": { description: "Rate limit exceeded" },
          },
        },
      },
    },
  };

  const convertNullableSchemas = (value: unknown): void => {
    if (!value || typeof value !== "object") return;
    if (Array.isArray(value)) {
      value.forEach(convertNullableSchemas);
      return;
    }
    const node = value as Record<string, unknown>;
    if (node.nullable === true) {
      if (typeof node.type === "string") node.type = [node.type, "null"];
      else throw new Error("OpenAPI nullable schema without a type");
      if (Array.isArray(node.enum)) node.enum = [...node.enum, null];
      delete node.nullable;
    }
    Object.values(node).forEach(convertNullableSchemas);
  };
  for (const [path, methods] of Object.entries(openApiSpec.paths)) {
    for (const operation of Object.values(methods)) {
      for (const [status, response] of Object.entries(operation.responses)) {
        if (Number(status) < 400 || (status === "402" && path.startsWith("/v1/records"))) continue;
        if (typeof response === "object" && response !== null) Object.assign(response, { content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } } });
      }
    }
  }
  convertNullableSchemas(openApiSpec.components);
  convertNullableSchemas(openApiSpec.paths);
  const canonical = { ...openApiSpec, webhooks: openApiSpec["x-webhooks"] };
  return canonical;
}

export function registerCommerceSpec(app: Express) {
  app.get(["/v1/openapi.json", "/v1/commerce/openapi.json", "/v1/commerce/openapi-3.0.json"], publicReadRateLimiter, async (req, res) => {
    const spec = commerceSpec(await getAnchorPriceUsd());
    res.json(req.path.endsWith("openapi-3.0.json") ? toOpenApi30(spec) : spec);
  });

  app.get("/v1/commerce/health", (req, res) => {
    res.json({
      status: "operational",
      service: "kallido",
      version: "1.0",
      timestamp: new Date().toISOString(),
      endpoints: {
        products: "/v1/commerce/products",
        checkout: "/v1/commerce/checkout",
        confirm: "/v1/commerce/confirm",
        openapi: "/v1/commerce/openapi.json",
      }
    });
  });
}

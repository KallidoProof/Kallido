import { BATCH_RECORD_LIMIT } from "./limits";
import { x402ResourceServer } from "@x402/express";
import { ExactSvmScheme } from "@x402/svm/exact/server";
import { HTTPFacilitatorClient } from "@x402/core/server";
import { bazaarResourceServerExtension, declareDiscoveryExtension } from "@x402/extensions/bazaar";
import type { Request, Response } from "express";
import { logger } from "./logger";
import { getAnchorPriceUsd } from "./pricing";
import { getChainId, getChainName, getNetwork, getX402Network } from "./solana";

export { getX402Network };


let resourceServer: any = null;
let _rsPayTo = "";
let _rsNetwork = "";
let _rsFacilitatorUrl = "";

function getResourceServer() {
  const payTo        = process.env.X402_PAY_TO         || "";
  const network      = getX402Network();
  const facilitatorUrl = process.env.X402_FACILITATOR_URL || "https://www.x402.org/facilitator";

  if (
    !resourceServer ||
    _rsPayTo !== payTo ||
    _rsNetwork !== network ||
    _rsFacilitatorUrl !== facilitatorUrl
  ) {
    const facilitatorClient = new HTTPFacilitatorClient({ url: facilitatorUrl });
    resourceServer = new x402ResourceServer(facilitatorClient)
      .register(network as `${string}:${string}`, new ExactSvmScheme());
    try {
      resourceServer.registerExtension(bazaarResourceServerExtension);
    } catch {
    }
    _rsPayTo          = payTo;
    _rsNetwork        = network;
    _rsFacilitatorUrl = facilitatorUrl;
  }
  return resourceServer;
}

const BAZAAR_RECORD = declareDiscoveryExtension({
  bodyType: "json",
  input: {
    hash: "a1b2c3d4...64-char-sha256-hex",
    name: "decision.json",
    author: "my-agent",
    metadata: { actor: "agent-name", action: "approved tx #123", rationale: "criteria met" },
  },
  inputSchema: {
    properties: {
      hash: { type: "string", description: "SHA-256 hash of content (64 hex chars)", minLength: 64, maxLength: 64 },
      name: { type: "string", description: "Human-readable name or label" },
      author: { type: "string", description: "Name of the anchoring agent or system" },
      metadata: {
        type: "object",
        description: "Decision Record provenance: actor/action/anchored_at/rationale + optional decision_id and confidence_level",
        properties: {
          actor: { type: "string", description: "Agent or system performing the action" },
          action: { type: "string", description: "Description or hash of the action" },
          rationale: { type: "string", description: "Instruction hash or goal identifier" },
          decision_id: { type: "string", description: "Shared UUID for multi-stage confidence tracking" },
          confidence_level: { type: "number", description: "0.0–1.0 confidence score at record time" },
        },
      },
    },
    required: ["hash", "name"],
  },
  output: {
    example: {
      record_id: "d93e5449-2d4a-4f8c-a2e4-25feaad98048",
      status: "pending", existing: false, name: "report.txt", hash: "a".repeat(64),
      record_url: "https://kallido.xyz/record/d93e5449-2d4a-4f8c-a2e4-25feaad98048",
      chain: { id: getChainId(), name: getChainName(), cluster: getNetwork(), tx: null, explorer_url: null, status: "pending" },
    },
    schema: {
      properties: {
        record_id: { type: "string" }, record_ref: { type: "string" },
        status: { type: "string", enum: ["pending", "final", "failed"] },
        hash: { type: "string" }, name: { type: "string" },
        record_url: { type: "string" }, existing: { type: "boolean" },
        chain: { type: "object", required: ["id", "name", "tx", "explorer_url", "status"] },
      },
      required: ["record_id", "status", "hash", "name", "record_url", "chain", "existing"],
    },
  },
});

const BAZAAR_BATCH = declareDiscoveryExtension({
  bodyType: "json",
  input: {
    files: [
      { hash: "sha256-hex-1", name: "file1.txt" },
      { hash: "sha256-hex-2", name: "file2.txt" },
    ],
    author: "my-agent",
  },
  inputSchema: {
    properties: {
      files: {
        type: "array",
        description: "Array of files to anchor in one transaction",
        items: {
          type: "object",
          properties: {
            hash: { type: "string", minLength: 64, maxLength: 64 },
            name: { type: "string" },
          },
          required: ["hash", "name"],
        },
        maxItems: BATCH_RECORD_LIMIT,
      },
      author: { type: "string" },
    },
    required: ["files"],
  },
  output: {
    example: {
      batch_id: "batch-uuid", total: 1, created: 1, existing: 0,
      results: [{
        record_id: "uuid-1", name: "file1.txt", hash: "a".repeat(64),
        status: "pending", existing: false, record_url: "https://kallido.xyz/record/uuid-1",
        chain: { id: getChainId(), name: getChainName(), cluster: getNetwork(), tx: null, explorer_url: null, status: "pending" },
      }],
    },
    schema: {
      properties: {
        batch_id: { type: "string" }, total: { type: "integer" },
        created: { type: "integer" }, existing: { type: "integer" },
        results: { type: "array", items: { type: "object" } },
      },
      required: ["batch_id", "total", "created", "existing", "results"],
    },
  },
});

const BAZAAR_INVESTIGATE = declareDiscoveryExtension({
  bodyType: "json",
  input: { decision_id: "shared-uuid-used-across-all-stages" },
  inputSchema: {
    properties: {
      decision_id: { type: "string", description: "Shared UUID used across all confidence stages for this decision" },
    },
    required: ["decision_id"],
  },
  output: {
    example: {
      decision_id: "shared-uuid",
      stages: [
        { record_id: "uuid-1", confidence_level: 0.6, threshold_stage: "initial", timestamp: "..." },
        { record_id: "uuid-2", confidence_level: 0.85, threshold_stage: "pre-commitment", timestamp: "..." },
        { record_id: "uuid-3", confidence_level: 1.0, threshold_stage: "final", timestamp: "..." },
      ],
      final_confidence: 1.0,
      blockchain_anchored: true,
    },
    schema: {
      properties: {
        decision_id: { type: "string" },
        stages: { type: "array", description: "All confidence checkpoints anchored for this decision" },
        final_confidence: { type: "number", description: "Last recorded confidence level (0–1)" },
        blockchain_anchored: { type: "boolean" },
      },
      required: ["decision_id", "stages"],
    },
  },
});

export function isX402Configured(): boolean {
  return !!(process.env.X402_PAY_TO);
}

export async function getPaymentRequirements(route: "record" | "batch" | "investigate") {
  const payTo  = process.env.X402_PAY_TO  || "";
  const network = getX402Network();
  const priceUsd = await getAnchorPriceUsd();
  const price = `$${priceUsd.toFixed(2)}`;
  const bazaarMeta = route === "batch" ? BAZAAR_BATCH : route === "investigate" ? BAZAAR_INVESTIGATE : BAZAAR_RECORD;
  return {
    scheme: "exact",
    price,
    network,
    payTo,
    maxTimeoutSeconds: 60,
    description: route === "batch"
      ? `Kallido batch record — anchor up to ${BATCH_RECORD_LIMIT} files/decisions in one on-chain transaction`
      : route === "investigate"
        ? "Kallido Decision Record incident investigation — reconstruct full agent decision audit trail by decision_id"
        : "Kallido single file/decision record — anchor a SHA-256 hash on Solana with optional Decision Record provenance",
    extensions: bazaarMeta,
  };
}

export async function build402Response(req: Request, route: "record" | "batch" | "investigate") {
  return build402PayloadFromUrl(`https://${req.get("host")}`, route);
}

export async function build402PayloadFromUrl(baseUrl: string, route: "record" | "batch" | "investigate") {
  const requirements = await getPaymentRequirements(route);
  const resource = route === "investigate"
    ? `${baseUrl}/mcp`
    : `${baseUrl}/v1/records${route === "batch" ? "/batch" : ""}`;
  return {
    x402Version: 1,
    accepts: [requirements],
    pricing_url: `${baseUrl}/v1/pricing`,
    pricing_note: "The displayed x402 amount is the current live rate from /v1/pricing, not a fixed published price.",
    resource,
    description: requirements.description,
    mimeType: "application/json",
    free_trial: {
      register: `POST ${baseUrl}/v1/agents`,
      body: '{"agent_name": "your-agent-name"}',
      free_records: 10,
      hint: "No wallet or payment needed. Register for 10 free records via a single HTTP call.",
    },
  };
}

type X402Check = { valid: boolean; error?: string; settle?: () => Promise<unknown> };

async function checkX402Payment(paymentHeader: string, host: string | undefined, route: "record" | "batch" | "investigate"): Promise<X402Check> {
  if (!isX402Configured()) return { valid: false, error: "x402 not configured" };
  try {
    const server = getResourceServer();
    const requirements = await getPaymentRequirements(route);
    const resource = route === "investigate"
      ? `https://${host}/mcp`
      : `https://${host}/v1/records${route === "batch" ? "/batch" : ""}`;
    const paymentPayload = JSON.parse(Buffer.from(paymentHeader, "base64").toString("utf-8"));
    const terms = { ...requirements, resource, asset: "USDC" };
    const result = await server.verify(paymentPayload, terms);
    if (!result?.isValid) return { valid: false, error: "Payment verification failed" };
    return { valid: true, settle: () => server.settle(paymentPayload, terms) };
  } catch (err: any) {
    logger.error("Verification error", { component: "x402", error: err.message });
    return { valid: false, error: `Payment verification error: ${err.message}` };
  }
}

async function settleNow(check: X402Check): Promise<{ valid: boolean; error?: string }> {
  if (!check.valid || !check.settle) return { valid: false, error: check.error };
  try {
    await check.settle();
    return { valid: true };
  } catch (settleErr: any) {
    logger.error("Settlement failed — request rejected", { component: "x402", error: settleErr.message });
    return { valid: false, error: `Payment settlement failed: ${settleErr.message}` };
  }
}

// Charge only when a new record is delivered.
function settleOnSuccess(res: Response, settle: () => Promise<unknown>) {
  const send = res.json.bind(res);
  res.json = ((body: unknown) => {
    // An error reply or an already existing record delivers nothing new, so the payment stays unsettled.
    const result = body as { existing?: unknown; created?: number } | null;
    if (res.statusCode >= 300 || result?.existing === true || result?.created === 0) return send(body);
    settle().then(() => send(body), (settleErr: any) => {
      logger.error("Settlement failed after the record was written", { component: "x402", error: settleErr?.message });
      res.status(402);
      send({ error: { code: "payment_failed", message: `Payment settlement failed: ${settleErr?.message}` } });
    });
    return res;
  }) as Response["json"];
}

/** Verifies an X-PAYMENT header. With `res`, settlement waits for a successful response; without it, it settles at once. */
export async function verifyX402Payment(req: Request, route: "record" | "batch" | "investigate", res?: Response): Promise<{ valid: boolean; error?: string }> {
  if (!isX402Configured()) return { valid: false, error: "x402 not configured" };
  const paymentHeader = req.headers["x-payment"] as string;
  if (!paymentHeader) return { valid: false, error: "No X-PAYMENT header" };
  const check = await checkX402Payment(paymentHeader, req.get("host"), route);
  if (!res || !check.valid || !check.settle) return settleNow(check);
  settleOnSuccess(res, check.settle);
  return { valid: true };
}

export async function verifyX402PaymentRaw(paymentHeader: string, host: string, route: "record" | "batch" | "investigate"): Promise<{ valid: boolean; error?: string }> {
  return settleNow(await checkX402Payment(paymentHeader, host, route));
}

export async function getInvestigatePaymentRequirements(host: string) {
  const requirements = await getPaymentRequirements("investigate");
  return {
    x402Version: 1,
    accepts: [requirements],
    resource: `https://${host}/mcp`,
    description: requirements.description,
    mimeType: "application/json",
  };
}

export async function send402Response(res: Response, req: Request, route: "record" | "batch" | "investigate") {
  const body = await build402Response(req, route);
  res.status(402).json({ ...body, error: "payment_required", message: "Payment required to anchor this record." });
}

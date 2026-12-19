import { getX402NetworkLabel } from "../solana";
import { isSignatureText } from "@shared/chain-format";
import { trustedProxyHops } from "../proxy";
import type express from "express";
import crypto from "crypto";
import { TRIAL_QUOTA } from "../records/balance";

export * from "../records/balance";
export * from "../records/access";
export * from "../records/visibility";

export function buildAgentTrialOnboarding() {
  return {
    message: `No API key? Register in 1 call and get ${TRIAL_QUOTA} free records — no wallet, no credit card.`,
    trial: {
      free_records: TRIAL_QUOTA,
      wallet_required: false,
      credit_card_required: false,
    },
    mcp: {
      endpoint: "/mcp",
      tool: "start_trial",
      arguments: { agent_name: "my-agent" },
    },
    rest: {
      method: "POST",
      endpoint: "/v1/agents",
      body: { agent_name: "my-agent" },
    },
    after_registration: "Use the returned api_key as: Authorization: Bearer <api_key>",
  };
}

export function getClientIp(req: express.Request): string {
  // The proxy appends its peer address. Clients can supply earlier entries.
  const xff = req.headers["x-forwarded-for"];
  const hops = trustedProxyHops();
  if (xff && hops > 0) {
    const chain = xff
      .toString()
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    if (chain.length > 0) {
      return chain[Math.max(0, chain.length - hops)];
    }
  }
  return req.socket?.remoteAddress || "unknown";
}

export const REGISTER_RATE_LIMIT_MAX = 10;
export const REGISTER_RATE_LIMIT_WINDOW_MS = 60 * 60 * 1000;

export function buildRecordRef(cluster: string, txHash: string | null): string | null {
  if (!txHash || !isSignatureText(txHash)) return null;
  return `kdr1:${cluster}:${txHash}`;
}

export const EXCLUDED_IP_HASHES = new Set((process.env.EXCLUDE_IP_HASHES || "").split(",").map(h => h.trim()).filter(Boolean));


export const DRIFT_MONITORED_FIELDS = [
  "model_hash",
  "tools_version",
  "strategy_snapshot",
  "operator_scope",
] as const;

export type DriftSummary = ReturnType<typeof computeDrift>;

export function computeDrift(rows: Record<string, unknown>[]) {
  const fields = [...DRIFT_MONITORED_FIELDS];
  const changed = new Set<string>();
  let pairs = 0, changes = 0;
  for (const [index, row] of rows.entries()) {
    if (!index) continue;
    const previous = rows[index - 1];
    for (const key of fields) {
      if (row[key] == null || previous[key] == null) continue;
      pairs++;
      if (row[key] !== previous[key]) {
        changes++;
        changed.add(key);
      }
    }
  }
  const absent = fields.filter(key => !rows.some(row => row[key] != null));
  return {
    context_coherent: !changed.size,
    drift_score: pairs ? Math.round((changes / pairs) * 100) / 100 : 0,
    fields_monitored: fields, fields_drifted: [...changed],
    fields_stable: fields.filter(key => !changed.has(key) && !absent.includes(key)),
    fields_absent: absent,
  };
}

function setting(name: string, pattern: RegExp, fallback: string, hint = "") {
  const raw = process.env[name];
  const valid = raw !== undefined && pattern.test(raw.trim());
  return {
    value: valid ? raw : fallback,
    warning: raw === undefined || valid ? null
      : `${name} is set but malformed ("${raw}"); ${hint}falling back to default "${fallback}"`,
  };
}

export const { warning: x402PriceConfigWarning } =
  setting("X402_PRICE_USD", /^[\d$]/, "current live USDC rate; see /v1/pricing");
const network = setting("X402_NETWORK_LABEL", /^.+\s\(solana:[1-9A-HJ-NP-Za-km-z]+\)$/, getX402NetworkLabel(), 'expected "Name (solana:<genesis>)" shape; ');
export const x402NetworkConfigWarning = network.warning;
const X402_NETWORK = network.value;
const X402_NETWORK_NAME = process.env.X402_NETWORK_NAME ?? X402_NETWORK.split(" (")[0];

const exampleFileHash = crypto.createHash("sha256").update("example document").digest("hex");

export function buildX402Block(baseUrl: string) {
  const endpoint = `POST ${baseUrl}/v1/records`;
  const curl = (paid: boolean) => [
    `curl -X ${endpoint} \\`,
    `  -H "Content-Type: application/json" \\`,
    ...(paid ? [`  -H "X-PAYMENT: <receipt-from-step3>" \\`] : []),
    `  -d '{"hash":"${exampleFileHash}","name":"myfile.pdf"}'`,
  ].join("\n");
  return {
    endpoint,
    price: `Current live USDC rate — see ${baseUrl}/v1/pricing`,
    network: X402_NETWORK,
    no_account_required: true,
    steps: [
      "1. POST /v1/records without Authorization header",
      "2. Receive HTTP 402 with payment.address + payment.amount_usdc",
      `3. Send USDC on ${X402_NETWORK_NAME} to payment.address`,
      "4. Resend POST /v1/records with X-PAYMENT: <receipt> header",
    ],
    doc: `${baseUrl}/llms.txt`,
    curl_example: { step1_get_payment_details: curl(false), step4_resend_with_payment: curl(true) },
  };
}

export function buildPrepaidCreditsBlock(baseUrl: string) {
  return {
    endpoint: `POST ${baseUrl}/api/credits/purchase`,
    packs: {
      "100_records": `Current live total — see ${baseUrl}/v1/pricing`,
      "1000_records": `Current live total — see ${baseUrl}/v1/pricing`,
      "10000_records": `Current live total — see ${baseUrl}/v1/pricing`,
    },
    network: "Solana (USDC)",
  };
}

export function buildTrialExhaustedMessage(baseUrl: string, quota: number): string {
  return `Trial quota exhausted (${quota}/${quota} used). Continue via x402 — no account needed: POST ${baseUrl}/v1/records without Authorization header → receive HTTP 402 with USDC payment address + amount → pay on ${X402_NETWORK_NAME} → resend with X-PAYMENT header → anchored. Current live rate: ${baseUrl}/v1/pricing. Full guide: ${baseUrl}/llms.txt`;
}

export function buildPaymentRequiredMessage(baseUrl: string): string {
  return `No prepaid credits. Continue via x402 — no account needed: POST ${baseUrl}/v1/records without Authorization header → receive HTTP 402 with USDC payment address + amount → pay on ${X402_NETWORK_NAME} → resend with X-PAYMENT header → anchored. Current live rate: ${baseUrl}/v1/pricing. Full guide: ${baseUrl}/llms.txt`;
}

export function safeErrMsg(err: unknown, statusCode = 500): string {
  const isProduction = process.env.NODE_ENV === "production";
  if (statusCode < 500 || !isProduction) {
    return String((err as any)?.message ?? err ?? "Unknown error");
  }
  return "Internal Server Error";
}

import type { Request, Response } from "express";
import { eq, inArray } from "drizzle-orm";
import { anchors, apiKeys, users } from "@shared/schema";
import { db, isUniqueViolation } from "../db";
import { logger } from "../logger";
import { RequestFailure, sendError } from "../http-error";
import { isX402Configured, verifyX402Payment, send402Response, build402Response } from "../x402";
import { isChainConfigured, recordOnBlockchain, BlockchainValidationError } from "../blockchain";
import { isValidWebhookUrl, scheduleWebhookDelivery } from "../webhook";
import { createWebhookSecret } from "../webhookHeaders";
import {
  digestKey, useKey, isAdminWallet, getApiKeyOwnerWallet, mayReturnExistingRecord,
  TRIAL_QUOTA, getTrialUser, getUserCreditBalance, atomicConsumeCredit, atomicConsumeTrialCredit,
  refundCredit, refundTrialCredit, buildPrepaidCreditsBlock, buildX402Block,
  buildTrialExhaustedMessage, buildPaymentRequiredMessage,
} from "../routes/helpers";

type Mode = "record" | "audit" | "batch";
type Payer = {
  source: "admin" | "x402" | "trial" | "credits";
  userId: string | null;
  agentId?: string;
  balance: number;
};
export type Draft = { hash: string; name: string; author: string; metadata?: Record<string, unknown> };
type Row = typeof anchors.$inferSelect;
type Receipt = { row: Row; existing: boolean; webhook?: { url: string; secret: string } };
type Failure = { hash: string; name: string; status: "failed"; reason: string };

function invalidRecordKey(message: string) {
  return {
    code: "invalid_api_key",
    message,
    next_action: {
      header: "Authorization: Bearer kd_YOUR_API_KEY",
      register: "POST https://kallido.xyz/v1/agents",
      instruction: "Check the Authorization header. If the registration key was lost, register a new uniquely named trial agent.",
    },
  };
}

async function payerFor(key: typeof apiKeys.$inferSelect, agentId: string): Promise<Payer> {
  const identity = { userId: key.userId, agentId };
  const trial = await getTrialUser(key);
  if (!trial) {
    const wallet = await getApiKeyOwnerWallet(key);
    if (wallet && isAdminWallet(wallet)) return { ...identity, source: "admin", balance: 0 };
  }
  if (trial && trial.remaining > 0) return { ...identity, source: "trial", balance: trial.remaining };
  const balance = key.userId ? await getUserCreditBalance(key.userId) : 0;
  if (trial && balance <= 0) return { ...identity, source: "trial", balance: trial.remaining };
  return { ...identity, source: "credits", balance };
}

function unauthenticated(res: Response, mode: Mode, baseUrl: string) {
  if (mode === "audit") {
    return sendError(res, 402, {
      code: "payment_required",
      message: "Provide Authorization: Bearer kd_xxx (API key) or x402 payment header",
      options: [
        { method: "api_key", description: "Bearer token", how: "POST /v1/agents for a free trial key" },
        { method: "x402", description: "Per-request USDC payment on Solana", how: "Include x-payment header" },
      ],
    });
  }
  return sendError(res, 401, {
    code: "authentication_required",
    message: "Authentication required to anchor files.",
    options: [
      { type: "free_trial", method: "POST", url: `${baseUrl}/v1/agents`, body: { agent_name: "your-agent-name" }, free_records: TRIAL_QUOTA, description: `${TRIAL_QUOTA} free records, no wallet needed` },
      { type: "api_key", header: "Authorization: Bearer kd_xxx", description: "Use an existing API key" },
      { type: "x402", price: `Current live price — see ${baseUrl}/v1/pricing`, network: "Solana (USDC)", description: "Pay per use, no account needed" },
    ],
    ...(mode === "record" ? {
      next_action: {
        instruction: "Register for the free trial, retain the returned key in the current execution context, then retry this request with the Bearer header.",
        method: "POST",
        path: "/v1/agents",
        body: { agent_name: "your-agent-name" },
      },
    } : {}),
  });
}

async function authorize<T>(req: Request, res: Response, mode: Mode, parse: () => T) {
  const baseUrl = `https://${req.get("host")}`;
  const header = req.headers.authorization;
  const audit = mode === "audit";
  const route = mode === "batch" ? "batch" : "record";
  if (!header?.startsWith("Bearer ")) {
    if (!isX402Configured() || !req.headers["x-payment"]) {
      if (isX402Configured()) await send402Response(res, req, route);
      else unauthenticated(res, mode, baseUrl);
      return;
    }
    const input = audit ? undefined : parse();
    const check = await verifyX402Payment(req, route, res);
    if (!check.valid) throw new RequestFailure(402, {
      code: "payment_failed", message: check.error || (audit ? "Payment verification failed" : "x402 payment verification failed"),
    });
    if (!audit) res.set("X-Payment-Method", "x402");
    const payer: Payer = { source: "x402", userId: null, balance: 1 };
    return { payer, data: input ?? parse(), baseUrl };
  }
  const token = header.slice(7);
  if (!token.startsWith("kd_")) throw new RequestFailure(401, invalidRecordKey("API key must start with 'kd_'."));
  const [key] = await db.select().from(apiKeys).where(eq(apiKeys.keyHash, digestKey(token)));
  if (!key) {
    const message = "Invalid or expired API key";
    throw new RequestFailure(401, audit ? { code: "invalid_api_key", message } : invalidRecordKey(message));
  }
  if (!key.isActive) throw new RequestFailure(403, { code: "api_key_revoked", message: "This API key has been disabled" });
  const input = audit ? undefined : parse();
  const agent = await useKey(key, res, audit ? "Too many requests." : undefined);
  if (!agent) return;
  const payer = await payerFor(key, agent.id);
  if (mode !== "record" && payer.userId && payer.balance <= 0 && payer.source !== "admin") {
    const trial = payer.source === "trial";
    throw new RequestFailure(402, {
      code: trial ? "trial_exhausted" : "payment_required",
      message: trial ? buildTrialExhaustedMessage(baseUrl, TRIAL_QUOTA) : buildPaymentRequiredMessage(baseUrl),
      ...(trial ? { trial: exhausted } : {}),
      x402: buildX402Block(baseUrl), prepaid_credits: buildPrepaidCreditsBlock(baseUrl),
      ...(trial && audit ? { check_balance: `GET ${baseUrl}/v1/agents/me` } : {}),
      ...(!trial && !audit && isX402Configured() ? await build402Response(req, route) : {}),
    });
  }
  return { payer, data: input ?? parse(), baseUrl };
}

const exhausted = { quota: TRIAL_QUOTA, used: TRIAL_QUOTA, remaining: 0 };

async function reserve(req: Request, mode: Mode, payer: Payer, units: number, baseUrl: string) {
  const { source, balance, userId } = payer;
  if (!units || source === "admin") return;
  if (source === "x402") {
    if (units > 1) throw new RequestFailure(402, {
      code: "x402_batch_limit",
      message: `x402 payment covers exactly 1 new record but this batch contains ${units} new files. Submit files individually with separate x402 payments, or use an API key with prepaid credits for multi-file batches.`,
      new_files: units,
      limit: 1,
      upgrade: {
        prepaid_credits: { endpoint: `POST https://${req.get("host")}/api/credits/purchase` },
        free_trial: { endpoint: `POST https://${req.get("host")}/v1/agents`, free_records: TRIAL_QUOTA },
      },
    });
    return;
  }
  if (!userId) throw new RequestFailure(401, { message: "API key has no associated account. Please re-register." });
  const trial = source === "trial";
  const batch = mode === "batch";
  const take = trial ? atomicConsumeTrialCredit : atomicConsumeCredit;
  if (units <= balance && await take(userId, units)) return;

  const challenge = isX402Configured() ? await build402Response(req, batch ? "batch" : "record") : {};
  if (units > balance) {
    if (!batch) throw new RequestFailure(402, {
      code: trial ? "trial_exhausted" : "balance_too_low",
      message: trial ? buildTrialExhaustedMessage(baseUrl, TRIAL_QUOTA) : buildPaymentRequiredMessage(baseUrl),
      ...challenge,
    });
    throw new RequestFailure(402, trial ? {
      code: "insufficient_trial_quota",
      message: `Batch requires ${units} new records but only ${balance} trial credits remain.`,
      trial: { remaining: balance, requested: units }, ...challenge,
    } : {
      code: "balance_too_low",
      message: `Batch requires ${units} credits for new records but balance is ${balance}.`,
      credits: { balance, requested: units }, ...challenge,
    });
  }
  if (trial) throw new RequestFailure(402, {
    code: "trial_exhausted", message: buildTrialExhaustedMessage(baseUrl, TRIAL_QUOTA), trial: exhausted,
    ...(!batch ? { x402: buildX402Block(baseUrl) } : {}), prepaid_credits: buildPrepaidCreditsBlock(baseUrl), ...challenge,
  });
  throw new RequestFailure(402, {
    code: "balance_too_low", message: "Credit balance insufficient. Purchase additional credits to continue.", ...challenge,
  });
}

async function ownerId(payer: Payer) {
  if (payer.userId) return payer.userId;
  if (payer.source !== "x402") throw new RequestFailure(401, {
    code: "authentication_required", message: "API key has no associated account. Please re-register.",
  });
  const walletAddress = "system_acp_agent";
  const lookup = () => db.select({ id: users.id }).from(users).where(eq(users.walletAddress, walletAddress));
  const [account] = await lookup();
  if (account) return account.id;
  await db.insert(users).values({ walletAddress }).onConflictDoNothing();
  const [created] = await lookup();
  return created.id;
}

async function callback(row: Row, base: string, requested: string | undefined, batch: boolean) {
  const [defaults] = requested ? [] : await db.select({ url: users.webhookUrl, secret: users.webhookSecret })
    .from(users).where(eq(users.id, row.userId));
  const url = requested || defaults?.url;
  if (!url) return;
  const target = eq(anchors.id, row.id);
  if (!isValidWebhookUrl(url)) {
    if (!batch) await db.update(anchors).set({ webhookUrl: url, webhookStatus: "failed" }).where(target);
    return;
  }
  const secret = defaults?.secret || createWebhookSecret();
  await db.update(anchors).set({
    webhookUrl: url, webhookSigningSecret: secret, webhookBaseUrl: base, webhookStatus: "pending",
  }).where(target);
  scheduleWebhookDelivery(row.id, url, base, secret);
  return requested ? { url, secret } : undefined;
}

const failures = {
  insert: ["Reservation conflict", "Failed to reserve record slot. Your credit has been refunded."],
  submit: ["Blockchain write error", "Blockchain write failed. Your credit has been refunded."],
  confirm: ["DB update error after blockchain write", "Failed to confirm record after blockchain write. Your credit has been refunded."],
};

async function writeOne(mode: Mode, payer: Payer, userId: string, draft: Draft, known?: Row): Promise<Receipt | Failure> {
  const { hash, name, author } = draft;
  const failed = (reason: string): Failure => ({ hash, name, status: "failed", reason });
  async function duplicate(row: Row) {
    if (await mayReturnExistingRecord(row, payer.userId)) return { row, existing: true };
    if (mode === "batch") return failed("Hash unavailable.");
    throw new RequestFailure(409, { code: "conflict", message: "Hash unavailable." });
  }
  if (known) return duplicate(known);

  let step: keyof typeof failures = "insert";
  let pending: Row | undefined;
  try {
    [pending] = await db.insert(anchors).values({
      ...draft, userId, agentId: payer.agentId, mimeType: name.split(".").pop() || "unknown",
      chainStatus: "pending", isPublic: true, authMethod: payer.source === "x402" ? "x402" : "api_key",
    }).returning();
    step = "submit";
    const tx = mode === "audit" ? await recordOnBlockchain(hash, name) : await recordOnBlockchain(hash, name, author);
    step = "confirm";
    const [row] = await db.update(anchors).set({
      txHash: tx.transactionHash, txUrl: tx.transactionUrl, chainStatus: "pending", chainLatencyMs: tx.latencyMs ?? undefined,
    }).where(eq(anchors.id, pending.id)).returning();
    if (!row) throw new Error("Missing pending record");
    return { row, existing: false };
  } catch (error) {
    if (pending) await db.delete(anchors).where(eq(anchors.id, pending.id)).catch(() => {});
    if (step === "insert" && isUniqueViolation(error)) {
      const [winner] = await db.select().from(anchors).where(eq(anchors.hash, hash));
      if (winner) return duplicate(winner);
    }
    logger.error("Record write failed", { step, hash, error: String(error) });
    const [reason, message] = failures[step];
    if (mode === "batch") return failed(reason);
    if (step !== "submit") throw new RequestFailure(502, { code: "internal_error", message });
    if (mode === "audit" && error instanceof BlockchainValidationError)
      throw new RequestFailure(400, { detail: error.code, message: error.message });
    throw new RequestFailure(502, { code: "chain_unavailable", message, ...(mode === "audit" ? {
      message: message + " This is a transient error — please retry.", retry: true,
    } : {}) });
  }
}

export async function charge<T>(
  req: Request, res: Response, mode: Mode, parse: () => T,
  prepare: (input: T) => { files: Draft[]; webhook?: string },
) {
  const access = await authorize(req, res, mode, parse);
  if (!access) return;
  const { payer, data, baseUrl } = access;
  const { files, webhook } = prepare(data);
  const unique = new Map<string, Draft>();
  for (const draft of files) if (!unique.has(draft.hash)) unique.set(draft.hash, draft);
  const rows = await db.select().from(anchors).where(inArray(anchors.hash, [...unique.keys()]));
  const known = new Map(rows.map(row => [row.hash, row]));
  const units = unique.size - known.size;
  if (units && (mode === "audit" || process.env.NODE_ENV === "production") && !isChainConfigured())
    throw new RequestFailure(503, { code: "chain_unavailable", message: mode === "audit"
      ? "Solana is not configured on this server."
      : "The Solana signer is not configured on this server. Records cannot be anchored on-chain right now." });

  const userId = units || mode === "batch" ? await ownerId(payer) : "";
  await reserve(req, mode, payer, units, baseUrl);
  const results: (Receipt | Failure)[] = [];
  let created = 0;
  try {
    for (const draft of unique.values()) {
      const item = await writeOne(mode, payer, userId, draft, known.get(draft.hash));
      if ("row" in item && !item.existing) {
        created++;
        if (mode !== "audit") item.webhook = await callback(item.row, baseUrl, webhook, mode === "batch");
      }
      results.push(item);
    }
  } finally {
    // Release every unused unit, including a reservation lost to a concurrent writer.
    if (units > created && (payer.source === "trial" || payer.source === "credits")) {
      const refund = payer.source === "trial" ? refundTrialCredit : refundCredit;
      await refund(userId, units - created).catch(error => logger.error("Refund failed", { userId, error: String(error) }));
    }
  }
  const left = Math.max(0, payer.balance - created);
  const trial = payer.source === "trial" ? { limit: TRIAL_QUOTA, left: created ? left : payer.balance } : undefined;
  const credits = payer.source === "credits" ? { remaining: left } : undefined;
  if (created || mode === "batch") {
    if (trial) res.set("X-Trial-Remaining", String(left));
    if (credits) res.set("X-Credits-Remaining", String(left));
  }
  if (results.some(item => "webhook" in item && item.webhook)) res.set("Cache-Control", "private, no-store");
  return { results, created, trial, credits, data, baseUrl };
}

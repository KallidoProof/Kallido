import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { isX402Configured, build402PayloadFromUrl } from "../x402";
import { getTrialUser, getUserCreditBalance, atomicConsumeCredit, atomicConsumeTrialCredit, isAdminWallet, getApiKeyOwnerWallet, TRIAL_QUOTA, buildX402Block, buildPrepaidCreditsBlock, buildTrialExhaustedMessage, buildPaymentRequiredMessage } from "../routes/helpers";

import type { Request } from "express";

export interface McpContext {
  baseUrl: string;
  auth: { valid: boolean; keyHash?: string; apiKeyId?: string; userId?: string; agentId?: string };
  xPaymentHeader?: string;
  host: string;
  clientIp: string;
  request?: Request;
}

export type Context = McpContext & { agentId?: string; currentPriceUsd: number };

type ToolText = { content: { type: "text"; text: string }[]; isError?: boolean };

export function tool<I extends z.ZodRawShape>(definition: {
  name: string; description: string; input: I;
  run: (args: z.objectOutputType<I, z.ZodTypeAny>) => Promise<ToolText | undefined>;
}) {
  const { name, description, input, run } = definition;
  const handler = async (args: z.objectOutputType<I, z.ZodTypeAny>) =>
    (await run(args)) ?? mcpErr({ error: "internal_error", message: "No result" });
  return { ...definition, register: (server: McpServer) => server.tool(name, description, input, handler as never) };
}

export function mcpErr(payload: Record<string, unknown>): { content: [{ type: "text"; text: string }]; isError: true } {
  return { content: [{ type: "text" as const, text: JSON.stringify(payload) }], isError: true };
}

export async function mcpTrialExhausted(baseUrl: string, extra?: Record<string, unknown>) {
  const x402 = isX402Configured() ? await build402PayloadFromUrl(baseUrl, "record") : {};
  return mcpErr({ error: "trial_exhausted", message: buildTrialExhaustedMessage(baseUrl, TRIAL_QUOTA), prepaid_credits: buildPrepaidCreditsBlock(baseUrl), ...x402, ...extra });
}

export async function mcpInsufficientCredits(baseUrl: string, extra?: Record<string, unknown>) {
  const x402 = isX402Configured() ? await build402PayloadFromUrl(baseUrl, "record") : {};
  return mcpErr({ error: "balance_too_low", message: "Credit balance insufficient. Purchase additional credits to continue.", prepaid_credits: buildPrepaidCreditsBlock(baseUrl), ...x402, ...extra });
}

export async function mcpPaymentRequired(baseUrl: string, extra?: Record<string, unknown>) {
  const x402 = isX402Configured() ? await build402PayloadFromUrl(baseUrl, "record") : {};
  return mcpErr({ error: "payment_required", message: buildPaymentRequiredMessage(baseUrl), x402: buildX402Block(baseUrl), prepaid_credits: buildPrepaidCreditsBlock(baseUrl), ...x402, ...extra });
}

export async function payment(userId: string, base: string, wallet?: string | null) {
  const trial = await getTrialUser({ userId });
  const owner = trial ? null : wallet === undefined ? await getApiKeyOwnerWallet({ userId }) : wallet;
  if ((trial && trial.remaining > 0) || (owner && isAdminWallet(owner))) return { trial, credits: null };
  const balance = await getUserCreditBalance(userId);
  if (balance > 0) return { trial, credits: { userId, balance } };
  return { error: await (trial ? mcpTrialExhausted(base) : mcpPaymentRequired(base)) };
}

export async function debit(plan: { trial: { userId: string } | null; credits: { userId: string } | null }, base: string) {
  if (plan.credits) {
    if (!await atomicConsumeCredit(plan.credits.userId)) return mcpInsufficientCredits(base);
  } else if (plan.trial && !await atomicConsumeTrialCredit(plan.trial.userId)) return mcpTrialExhausted(base);
}

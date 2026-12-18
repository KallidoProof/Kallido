import { sendError } from "../http-error";
import express from "express";
import crypto from "crypto";
import { db } from "../db";
import { logger } from "../logger";
import { apiKeys, agents } from "@shared/schema";
import { eq, and, gte } from "drizzle-orm";
import { pgCheckRateLimit } from "../pgRateLimit";
import { resolveAgentForApiKey } from "../agent-identity";

export const RATE_LIMIT_MAX_VALUE = 100;
export const checkRateLimit = (id: string) => pgCheckRateLimit("apikey", id, RATE_LIMIT_MAX_VALUE, 60_000);

type Key = typeof apiKeys.$inferSelect;
export function digestKey(raw: string) {
  return crypto.createHash("sha256").update(raw).digest("hex");
}

export async function useKey(apiKey: Key, res: express.Response, message = "Too many requests. Please slow down.") {
  const { allowed, remaining, resetAt } = await checkRateLimit(apiKey.id);
  res.set({
    "X-RateLimit-Limit": String(RATE_LIMIT_MAX_VALUE),
    "X-RateLimit-Remaining": String(remaining),
    "X-RateLimit-Reset": String(Math.floor(resetAt / 1000)),
  });
  if (!allowed) {
    sendError(res, 429, { code: "rate_limited", message, retry_after: Math.ceil((resetAt - Date.now()) / 1000) });
    return;
  }
  const agent = await resolveAgentForApiKey(apiKey);
  await db.update(agents).set({ lastSeenAt: new Date() }).where(eq(agents.id, agent.id));
  const usage = { lastUsedAt: new Date(), requestCount: (apiKey.requestCount || 0) + 1 };
  void db.update(apiKeys).set(usage).where(eq(apiKeys.id, apiKey.id)).execute()
    .catch(error => logger.error("Failed to update API key stats", { error: error.message }));
  return agent;
}

export async function validateApiKey(req: express.Request, res: express.Response, next: express.NextFunction) {
  const authHeader = req.headers.authorization;

  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    return sendError(res, 401, {
      code: "authentication_required",
      message: "API key required. Include 'Authorization: Bearer kd_xxx' header",
    });
  }

  const rawKey = authHeader.slice(7);
  if (!rawKey.startsWith("kd_")) {
    return sendError(res, 401, { code: "invalid_api_key", message: "API key must start with 'kd_'." });
  }
  const keyHash = digestKey(rawKey);

  let [apiKey] = await db.select().from(apiKeys).where(eq(apiKeys.keyHash, keyHash));

  if (!apiKey) {
    const [rotatedKey] = await db.select().from(apiKeys).where(
      and(eq(apiKeys.previousKeyHash, keyHash), gte(apiKeys.previousKeyExpiresAt, new Date()))
    );
    if (rotatedKey) {
      apiKey = rotatedKey;
      res.setHeader("Deprecation", "true");
      res.setHeader("Sunset", rotatedKey.previousKeyExpiresAt!.toISOString());
    }
  }

  if (!apiKey) {
    return sendError(res, 401, {
      code: "invalid_api_key",
      message: "Invalid or expired API key",
    });
  }

  if (!apiKey.isActive) {
    return sendError(res, 403, {
      code: "api_key_revoked",
      message: "This API key has been disabled",
    });
  }

  const agent = await useKey(apiKey, res);
  if (!agent) return;
  Object.assign(req, { apiKey, agent, agentId: agent.id });
  next();
}

export function isAdminWallet(walletAddress: string): boolean {
  // Solana addresses are case-sensitive base58: compare them exactly.
  const adminWallets = (process.env.ADMIN_WALLETS || "").split(",").map(w => w.trim()).filter(Boolean);
  return adminWallets.includes(walletAddress.trim());
}

export function requireAdmin(req: express.Request, res: express.Response, next: express.NextFunction) {
  const wallet = (req.session as { walletAddress?: string })?.walletAddress;
  if (wallet && isAdminWallet(wallet)) return next();
  return sendError(res, 403, { message: "Forbidden: admin access required" });
}

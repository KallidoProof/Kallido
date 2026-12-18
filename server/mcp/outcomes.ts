import { CALIBRATION_CACHE_TTL_MS } from "../limits";
import { z } from "zod";
import { db, isUniqueViolation, pool } from "../db";
import { anchors, users, agentOutcomes } from "@shared/schema";
import { eq, and, or } from "drizzle-orm";
import { logger } from "../logger";
import { pgCheckRateLimit } from "../pgRateLimit";
import type { Request } from "express";

import { type Context, tool, mcpErr } from "./tool";

const calibrationCache = new Map<string, { body: object; cachedAt: number }>();
const calibrationInFlight = new Map<string, Promise<object>>();

const CALIBRATION_IP_LIMIT = 20;
const CALIBRATION_IP_WINDOW_MS = 60_000;

const RECORD_OUTCOME_KEY_LIMIT = 10;
const RECORD_OUTCOME_KEY_WINDOW_MS = 5 * 60_000;

async function calibration(agent_id: string, n: number): Promise<object> {
  const [user] = await db.select({ id: users.id, walletAddress: users.walletAddress, agentName: users.agentName })
    .from(users)
    .where(or(eq(users.id, agent_id), eq(users.walletAddress, agent_id)))
    .limit(1);

  if (!user) {
    return { error: "agent_not_found", message: `No agent found with id or wallet: ${agent_id}` };
  }

  const { rows } = await pool.query<{
    confidence_gap: string; anchored_confidence: string; outcome_score: string; submitted_at: Date; anchor_id: string;
  }>(`SELECT confidence_gap, anchored_confidence, outcome_score, submitted_at, anchor_id
      FROM agent_outcomes WHERE user_id = $1 AND visibility = 'public'
      ORDER BY submitted_at DESC LIMIT $2`, [user.id, n]);
  const account = { agent_id: user.id, wallet_address: user.walletAddress, agent_name: user.agentName, outcome_count: rows.length };
  if (!rows.length) return { ...account, calibration: null, message: "No public outcome data yet for this agent." };
  const time_series = rows.map(r => ({
    submitted_at: r.submitted_at, record_id: r.anchor_id, anchored_confidence: parseFloat(r.anchored_confidence),
    outcome_score: parseFloat(r.outcome_score), confidence_gap: parseFloat(r.confidence_gap),
  }));
  const round = (v: number) => Math.round(v * 10_000) / 10_000;
  const mean_gap = round(time_series.reduce((sum, r) => sum + r.confidence_gap, 0) / rows.length);
  const deviations = time_series.reduce((sum, r) => sum + (r.confidence_gap - mean_gap) ** 2, 0);
  const variance = rows.length > 1 ? round(deviations / (rows.length - 1)) : 0;
  const bias_label = mean_gap > .1 ? "overconfident" : mean_gap < -.1 ? "underconfident" : "calibrated";
  return { ...account, calibration: { mean_gap, variance, bias_label }, time_series };
}

async function cachedCalibration(id: string, n: number) {
  const key = `${id}:${n}`;
  const hit = calibrationCache.get(key);
  if (hit && Date.now() - hit.cachedAt < CALIBRATION_CACHE_TTL_MS) return hit.body;
  let task = calibrationInFlight.get(key);
  if (!task) {
    task = calibration(id, n).then(body => {
      if (!("error" in body)) calibrationCache.set(key, { body, cachedAt: Date.now() });
      return body;
    }).finally(() => calibrationInFlight.delete(key));
    calibrationInFlight.set(key, task);
  }
  return task;
}

export function outcomes({ auth, clientIp }: Context) {
  return [
    tool({
      name: "record_outcome",
      description: "Score a forecast you own once. Kallido subtracts outcome_score from the recorded confidence to calculate the calibration gap.",
      input: {
      record_id: z.string().min(1).describe("Use the entry's UUID from record_id."),
      outcome_score: z.number().min(0).max(1).describe("Rate the observed result from 0 (failure) to 1 (success)."),
      visibility: z.enum(["public", "private"]).default("public").describe("Choose private to exclude the outcome from public calibration."),
    },
      run: async ({ record_id, outcome_score, visibility }) => {
      if (!auth.valid || !auth.userId) {
        return {
          content: [{ type: "text" as const, text: JSON.stringify({ error: "authentication_required", message: "No API key? Call start_trial (free, no wallet needed) to get 10 free records instantly. Or include Authorization: Bearer kd_YOUR_KEY header." }) }],
          isError: true,
        };
      }

      const submitRl = await pgCheckRateLimit(
        "mcp_record_outcome",
        auth.apiKeyId ? String(auth.apiKeyId) : (auth.userId ?? "unknown"),
        RECORD_OUTCOME_KEY_LIMIT,
        RECORD_OUTCOME_KEY_WINDOW_MS,
      );
      if (!submitRl.allowed) {
        const retryAfterSec = Math.ceil((submitRl.resetAt - Date.now()) / 1000);
        return {
          content: [{ type: "text" as const, text: JSON.stringify({ error: "rate_limited", message: `Too many outcome submissions. Retry after ${retryAfterSec}s.`, retry_after: retryAfterSec }) }],
          isError: true,
        };
      }

      try {
        const [record] = await db.select().from(anchors).where(eq(anchors.id, record_id)).limit(1);
        if (!record) {
          return { content: [{ type: "text" as const, text: JSON.stringify({ error: "record_not_found", message: `No record found with record_id: ${record_id}` }) }], isError: true };
        }
        if (record.userId !== auth.userId) {
          return { content: [{ type: "text" as const, text: JSON.stringify({ error: "access_denied", message: "You can only submit outcomes for records anchored by your own API key." }) }], isError: true };
        }

        const meta = (record.metadata as Record<string, any>) ?? {};
        const rawAnchored = meta.confidence_level;
        if (rawAnchored === undefined || rawAnchored === null) {
          return { content: [{ type: "text" as const, text: JSON.stringify({ error: "confidence_level_missing", message: "This record has no metadata.confidence_level. Confidence gap tracking requires a record anchored with confidence_level." }) }], isError: true };
        }
        const anchoredNum = Number(rawAnchored);
        if (!Number.isFinite(anchoredNum) || anchoredNum < 0 || anchoredNum > 1) {
          return { content: [{ type: "text" as const, text: JSON.stringify({ error: "confidence_level_invalid", message: `The record's metadata.confidence_level (${rawAnchored}) is not a valid number between 0.0 and 1.0.` }) }], isError: true };
        }

        const confidenceGap = Math.round((anchoredNum - outcome_score) * 10000) / 10000;
        const biasHint = confidenceGap > 0.10 ? "overconfident" : confidenceGap < -0.10 ? "underconfident" : "calibrated";

        const [inserted] = await db.insert(agentOutcomes).values({
          anchorId: record.id,
          userId: auth.userId,
          anchoredConfidence: anchoredNum,
          outcomeScore: outcome_score,
          confidenceGap,
          visibility,
        }).returning();

        return { content: [{ type: "text" as const, text: JSON.stringify({ outcome_id: inserted.id, record_id: record.id, anchored_confidence: anchoredNum, outcome_score, confidence_gap: confidenceGap, bias_hint: biasHint, visibility: inserted.visibility, submitted_at: inserted.submittedAt }) }] };
      } catch (err: any) {
        if (isUniqueViolation(err)) {
          return { content: [{ type: "text" as const, text: JSON.stringify({ error: "outcome_already_submitted", message: "An outcome has already been submitted for this record." }) }], isError: true };
        }
        logger.error("MCP record_outcome failed", { error: String(err) });
        return { content: [{ type: "text" as const, text: JSON.stringify({ error: "internal_error", message: "Failed to submit outcome" }) }], isError: true };
      }
    }
    }),
    tool({
      name: "read_calibration",
      description: "Inspect public outcomes, the mean gap, variance and bias for an agent. Positive gaps indicate overconfidence.",
      input: {
      agent_id: z.string().min(1).describe("Look up the wallet or internal user ID."),
      n: z.number().int().min(1).max(200).default(50).describe("Use the latest 50 outcomes by default. The limit is 200."),
    },
      run: async ({ agent_id, n }) => {
      const quota = await pgCheckRateLimit("mcp_calibration", clientIp, CALIBRATION_IP_LIMIT, CALIBRATION_IP_WINDOW_MS);
      if (!quota.allowed) {
        const retry_after = Math.ceil((quota.resetAt - Date.now()) / 1000);
        return mcpErr({ error: "rate_limited", message: `Too many calibration requests. Retry after ${retry_after}s.`, retry_after });
      }
      try {
        const body = await cachedCalibration(agent_id, n);
        return { content: [{ type: "text" as const, text: JSON.stringify(body) }], ...("error" in body ? { isError: true } : {}) };

      } catch (err: any) {
        logger.error("MCP read_calibration failed", { error: String(err) });
        return { content: [{ type: "text" as const, text: JSON.stringify({ error: "internal_error", message: "Failed to fetch calibration data" }) }], isError: true };
      }
    }
    }),
  ];
}

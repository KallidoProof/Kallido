import { type Express } from "express";
import { anchors, users } from "@shared/schema";
import { eq, sql, and, type SQL } from "drizzle-orm";
import { db } from "../db";
import { logger } from "../logger";
import { sendError } from "../http-error";
import { publicSearchRateLimiter } from "../reliability";
import { toRecordDetail } from "../routes/record-shape";

export function registerSearch(app: Express) {
  app.get("/v1/records/search", publicSearchRateLimiter, async (req, res) => {
    try {
      const { model_hash, strategy_hash, key, value, wallet, limit: limitStr, offset: offsetStr } = req.query;
      const limit = Math.min(parseInt(limitStr as string) || 20, 100);
      const MAX_SEARCH_OFFSET = 10_000;
      const requestedOffset = Math.max(parseInt(offsetStr as string) || 0, 0);
      if (requestedOffset > MAX_SEARCH_OFFSET) {
        return sendError(res, 400, {
          code: "offset_too_large",
          message: `offset must be <= ${MAX_SEARCH_OFFSET}`,
        });
      }
      const offset = requestedOffset;

      const SEARCH_VALUE_MAX = 256;
      const SEARCHABLE_KEYS = new Set(["decision_id", "model_hash", "strategy_hash"]);
      const over = (v: unknown, cap: number) => typeof v === "string" && v.length > cap;
      if ([model_hash, strategy_hash, value].some(v => over(v, SEARCH_VALUE_MAX)) || over(wallet, 128)) {
        return sendError(res, 400, { code: "invalid_request", message: `Search values must be at most ${SEARCH_VALUE_MAX} characters` });
      }
      if (key !== undefined && (typeof key !== "string" || !SEARCHABLE_KEYS.has(key))) {
        return sendError(res, 400, {
          code: "invalid_request",
          message: `key must be one of: ${Array.from(SEARCHABLE_KEYS).join(", ")}`,
        });
      }

      const sqlConditions: SQL[] = [];

      const filters = { decision_id: sql`${anchors.metadata}->>'decision_id'`,
        model_hash: sql`${anchors.metadata}->>'model_hash'`, strategy_hash: sql`${anchors.metadata}->>'strategy_hash'` };
      if (model_hash) sqlConditions.push(sql`${filters.model_hash} = ${String(model_hash)}`);
      if (strategy_hash) sqlConditions.push(sql`${filters.strategy_hash} = ${String(strategy_hash)}`);
      if (key && value) sqlConditions.push(sql`${filters[key as keyof typeof filters]} = ${String(value)}`);
      if (wallet) {
        sqlConditions.push(eq(users.walletAddress, String(wallet)));
      }

      const hasMetadataFilter = !!(model_hash || strategy_hash || (key && value));

      if (sqlConditions.length === 0) {
        return sendError(res, 400, {
          code: "filter_missing",
          message: "Provide at least one search parameter: model_hash, strategy_hash, key+value, or wallet",
        });
      }

      if (hasMetadataFilter) {
        sqlConditions.push(sql`${anchors.metadata} IS NOT NULL`);
      }

      sqlConditions.push(eq(anchors.isPublic, true));
      sqlConditions.push(eq(users.isPublicProfile, true));

      const whereClause = and(...sqlConditions);

      const COUNT_CAP = 1000;
      const countResult = await db
        .select({ total: sql<number>`count(*)::int` })
        .from(sql`(SELECT 1 FROM ${anchors} LEFT JOIN ${users} ON ${anchors.userId} = ${users.id} WHERE ${whereClause!} LIMIT ${COUNT_CAP + 1}) AS capped`);

      const totalRaw = countResult[0]?.total || 0;
      const totalCapped = totalRaw > COUNT_CAP;
      const total = totalCapped ? COUNT_CAP : totalRaw;

      const rows = await db
        .select({
          id: anchors.id,
          name: anchors.name,
          author: anchors.author,
          hash: anchors.hash,
          metadata: anchors.metadata,
          chainStatus: anchors.chainStatus,
          txHash: anchors.txHash,
          finalizedAt: anchors.finalizedAt,
          createdAt: anchors.createdAt,
          walletAddress: users.walletAddress,
        })
        .from(anchors)
        .leftJoin(users, eq(anchors.userId, users.id))
        .where(whereClause!)
        .orderBy(sql`${anchors.createdAt} DESC`)
        .limit(limit)
        .offset(offset);

      return res.json({
        results: rows.map(row => ({ ...toRecordDetail(row), wallet: row.walletAddress })),
        total,
        total_capped: totalCapped,
        limit,
        offset,
      });
    } catch (error) {
      logger.error("Record search failed", { error: (error as Error).message });
      return sendError(res, 500, { code: "internal_error", message: "Search failed" });
    }
  });
}

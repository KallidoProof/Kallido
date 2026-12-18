import { sendError } from "../http-error";
import { toRecordDetail } from "./record-shape";
import { type Express } from "express";
import { and, desc, eq, sql, type SQL } from "drizzle-orm";
import { db } from "../db";
import { logger } from "../logger";
import { anchors, users } from "@shared/schema";
import { publicReadRateLimiter } from "../reliability";
import {
  MEMO_PROGRAM_ID,
  explorerAddressUrl,
  getChainId,
  getExplorerBaseUrl,
  getNetwork,
  getOperatorSigner,
  isTestCluster,
} from "../solana";
import {
  classifyExplorerQuery,
  decodeExplorerCursor,
  encodeExplorerCursor,
  explorerChannel,
  isExplorerStatus,
  parseExplorerLimit,
  type ExplorerCursor,
} from "../explorer-query";

export function registerExplorerRoutes(app: Express) {
  app.get("/v1/explorer/records", publicReadRateLimiter, async (req, res) => {
    try {
      const limit = parseExplorerLimit(req.query.limit);

      const status = typeof req.query.status === "string" ? req.query.status : "all";
      if (!isExplorerStatus(status)) {
        return sendError(res, 400, { code: "status_invalid", message: "status must be one of: all, final, pending, failed" });
      }

      let cursor: ExplorerCursor | null = null;
      if (req.query.cursor !== undefined) {
        cursor = decodeExplorerCursor(req.query.cursor);
        if (!cursor) return sendError(res, 400, { code: "cursor_invalid" });
      }

      const conditions: SQL[] = [
        eq(anchors.isPublic, true),
        eq(users.isPublicProfile, true),
        sql`(${anchors.authMethod} IS NULL OR ${anchors.authMethod} != 'onboarding')`,
      ];

      const qRaw = typeof req.query.q === "string" ? req.query.q.trim() : "";
      let query: ReturnType<typeof classifyExplorerQuery> = null;
      if (qRaw) {
        if (qRaw.length > 128) return sendError(res, 400, { code: "query_invalid" });
        query = classifyExplorerQuery(qRaw);
        if (!query) {
          return sendError(res, 400, {
            code: "query_invalid",
            message: "Search by record ID, SHA-256 file hash, transaction signature or wallet address.",
          });
        }
        if (query.kind === "hash") conditions.push(eq(anchors.hash, query.value));
        if (query.kind === "tx_hash") conditions.push(eq(anchors.txHash, query.value));
        if (query.kind === "wallet") conditions.push(eq(users.walletAddress, query.value));
        if (query.kind === "record_id") conditions.push(sql`lower(${anchors.id}) = ${query.value}`);
      }

      if (status === "failed") conditions.push(eq(anchors.chainStatus, "failed"));
      if (status === "final") {
        conditions.push(sql`${anchors.chainStatus} IS NOT DISTINCT FROM 'confirmed' AND ${anchors.finalizedAt} IS NOT NULL AND COALESCE(${anchors.txHash} ~ '^[1-9A-HJ-NP-Za-km-z]{86,88}$', false)`);
      }
      if (status === "pending") {
        conditions.push(sql`(${anchors.chainStatus} IS DISTINCT FROM 'failed') AND NOT (${anchors.chainStatus} IS NOT DISTINCT FROM 'confirmed' AND ${anchors.finalizedAt} IS NOT NULL AND COALESCE(${anchors.txHash} ~ '^[1-9A-HJ-NP-Za-km-z]{86,88}$', false))`);
      }

      if (cursor) {
        conditions.push(sql`(${anchors.createdAt}, ${anchors.id}) < (${cursor.t}::timestamp, ${cursor.id})`);
      }

      const rows = await db
        .select({
          id: anchors.id,
          hash: anchors.hash,
          name: anchors.name,
          metadata: anchors.metadata,
          txHash: anchors.txHash,
          chainStatus: anchors.chainStatus,
          finalizedAt: anchors.finalizedAt,
          finalityEvidence: anchors.finalityEvidence,
          author: anchors.author,
          authMethod: anchors.authMethod,
          createdAt: anchors.createdAt,
          cursorTs: sql<string>`${anchors.createdAt}::text`,
          walletAddress: users.walletAddress,
          agentName: users.agentName,
        })
        .from(anchors)
        .innerJoin(users, eq(users.id, anchors.userId))
        .where(and(...conditions))
        .orderBy(desc(anchors.createdAt), desc(anchors.id))
        .limit(limit + 1);

      const page = rows.slice(0, limit);
      const last = page[page.length - 1];
      const nextCursor = rows.length > limit && last ? encodeExplorerCursor({ t: last.cursorTs, id: last.id }) : null;

      const operator = await getOperatorSigner();
      res.setHeader("Cache-Control", "public, max-age=10");
      res.json({
        items: page.map(row => toRecordDetail(row)),
        summaries: Object.fromEntries(page.map(row => {
          const evidence = row.finalityEvidence as { slot?: unknown } | null;
          return [row.id, {
            slot: typeof evidence?.slot === "number" ? evidence.slot : null,
            agent: { name: row.author || row.agentName, wallet: row.walletAddress },
            channel: explorerChannel(row.authMethod),
          }];
        })),
        next_cursor: nextCursor,
        query: query ? { kind: query.kind } : null,
        network: {
          chain_id: getChainId(),
          cluster: getNetwork(),
          testnet: isTestCluster(),
          explorer: getExplorerBaseUrl(),
          memo_program: MEMO_PROGRAM_ID,
          signer_address: operator?.address ?? null,
          signer_url: operator ? explorerAddressUrl(operator.address) : null,
        },
      });
    } catch (err: any) {
      logger.error("Explorer list error", { error: err?.message });
      sendError(res, 500, { message: "Internal server error" });
    }
  });
}

import { sendError } from "../http-error";
import { type Express } from "express";
import { pool } from "../db";
import { isWalletAuthenticated } from "../walletAuth";

const HISTORICAL_LABEL = "Historical agent / unknown attribution";
const RECORD_SUMMARY_LIMIT = 20;

function iso(value: unknown): string | null {
  return value ? new Date(value as string | Date).toISOString() : null;
}

export function fleetHealth(
  lastSeenAt: Date | string | null,
  failedInTrailing24Hours: number,
  pendingOlderThan15Minutes: number,
  now = Date.now(),
) {
  if (failedInTrailing24Hours > 0) {
    return { health: "red", reasons: ["failed_record_within_24h"] };
  }
  const stale = !lastSeenAt || new Date(lastSeenAt).getTime() < now - 24 * 60 * 60 * 1000;
  if (stale || pendingOlderThan15Minutes > 0) {
    return {
      health: "orange",
      reasons: [
        ...(stale ? [lastSeenAt ? "last_seen_over_24h" : "no_last_seen_at"] : []),
        ...(pendingOlderThan15Minutes > 0 ? ["pending_record_over_15m"] : []),
      ],
    };
  }
  return { health: "green", reasons: [] };
}

async function sessionAccountId(req: any): Promise<string | null> {
  const walletAddress: string | undefined = req.walletAddress || req.session?.walletAddress;
  if (!walletAddress) return null;
  const result = await pool.query<{ id: string }>(
    "SELECT id FROM users WHERE wallet_address = $1 LIMIT 1",
    [walletAddress],
  );
  return result.rows[0]?.id ?? null;
}

export function registerFleetOverviewRoutes(app: Express) {
  app.get("/v1/fleets/overview", isWalletAuthenticated, async (req: any, res) => {
    try {
      const ownerAccountId = await sessionAccountId(req);
      if (!ownerAccountId) {
        return sendError(res, 401, { code: "authentication_required", message: "No account for this session wallet" });
      }

      const result = await pool.query<any>(`
        WITH effective_agents AS (
          SELECT id, name, owner_account_id, created_at, last_seen_at
          FROM agents
          WHERE owner_account_id = $1
          UNION ALL
          SELECT u.id,
            COALESCE(NULLIF(BTRIM(u.agent_name), ''), NULLIF(BTRIM(u.company_name), ''), 'Default agent'),
            u.id, u.created_at, NULL::timestamp
          FROM users u
          WHERE u.id = $1
            AND NOT EXISTS (SELECT 1 FROM agents a WHERE a.id = u.id)
        ),
        agent_records AS (
          SELECT c.agent_id,
            COUNT(*)::int AS total,
            COUNT(*) FILTER (WHERE c.chain_status = 'pending' OR (c.chain_status = 'confirmed' AND c.finalized_at IS NULL))::int AS pending,
            COUNT(*) FILTER (WHERE c.chain_status = 'confirmed' AND c.finalized_at IS NOT NULL)::int AS confirmed,
            COUNT(*) FILTER (WHERE c.chain_status = 'failed')::int AS failed,
            COUNT(*) FILTER (WHERE c.chain_status = 'failed'
              AND c.created_at >= NOW() - INTERVAL '24 hours')::int AS failed_24h,
            COUNT(*) FILTER (WHERE (c.chain_status = 'pending' OR (c.chain_status = 'confirmed' AND c.finalized_at IS NULL))
              AND c.created_at < NOW() - INTERVAL '15 minutes')::int AS pending_over_15m,
            MAX(c.created_at) AS last_record_at,
            (ARRAY_AGG(c.id ORDER BY c.created_at DESC))[1] AS last_record_id,
            (ARRAY_AGG(CASE WHEN c.chain_status = 'confirmed' AND c.finalized_at IS NULL THEN 'pending' ELSE c.chain_status END ORDER BY c.created_at DESC))[1] AS last_record_status
          FROM anchors c
          INNER JOIN effective_agents effective_agent
            ON effective_agent.id = c.agent_id
            AND c.user_id = effective_agent.owner_account_id
          GROUP BY c.agent_id
        ),
        historical AS (
          SELECT COUNT(*)::int AS total,
            COUNT(*) FILTER (WHERE chain_status = 'pending' OR (chain_status = 'confirmed' AND finalized_at IS NULL))::int AS pending,
            COUNT(*) FILTER (WHERE chain_status = 'confirmed' AND finalized_at IS NOT NULL)::int AS confirmed,
            COUNT(*) FILTER (WHERE chain_status = 'failed')::int AS failed,
            MAX(created_at) AS last_record_at,
            (ARRAY_AGG(id ORDER BY created_at DESC))[1] AS last_record_id,
            (ARRAY_AGG(CASE WHEN chain_status = 'confirmed' AND finalized_at IS NULL THEN 'pending' ELSE chain_status END ORDER BY created_at DESC))[1] AS last_record_status
          FROM anchors
          WHERE user_id = $1 AND agent_id IS NULL
        )
        SELECT a.id, a.name, a.owner_account_id, a.created_at, a.last_seen_at,
          COALESCE(p.total, 0) AS total, COALESCE(p.pending, 0) AS pending,
          COALESCE(p.confirmed, 0) AS confirmed, COALESCE(p.failed, 0) AS failed,
          COALESCE(p.failed_24h, 0) AS failed_24h,
          COALESCE(p.pending_over_15m, 0) AS pending_over_15m, p.last_record_at,
          p.last_record_id, p.last_record_status,
          h.total AS historical_total, h.pending AS historical_pending,
          h.confirmed AS historical_confirmed, h.failed AS historical_failed,
          h.last_record_at AS historical_last_record_at,
          h.last_record_id AS historical_last_record_id,
          h.last_record_status AS historical_last_record_status
        FROM effective_agents a
        LEFT JOIN agent_records p ON p.agent_id = a.id
        CROSS JOIN historical h
        WHERE a.owner_account_id = $1
        ORDER BY a.created_at ASC, a.id ASC
      `, [ownerAccountId]);

      const historical = result.rows[0];
      const agents: any[] = result.rows.map((row: any) => {
        const { health, reasons } = fleetHealth(
          row.last_seen_at,
          Number(row.failed_24h),
          Number(row.pending_over_15m),
        );
        return {
          agent_id: row.id,
          name: row.name,
          owner_account_id: row.owner_account_id,
          created_at: iso(row.created_at),
          last_seen_at: iso(row.last_seen_at),
          health,
          reasons,
          record_totals: { total: Number(row.total), pending: Number(row.pending), confirmed: Number(row.confirmed), failed: Number(row.failed) },
          status_counts: { pending: Number(row.pending), confirmed: Number(row.confirmed), failed: Number(row.failed) },
          last_record_at: iso(row.last_record_at),
          last_record: row.last_record_id ? { record_id: row.last_record_id, status: row.last_record_status, created_at: iso(row.last_record_at) } : null,
        };
      });
      const historicalTotal = Number(historical?.historical_total ?? 0);
      if (historicalTotal > 0) {
        agents.push({
          agent_id: null,
          name: HISTORICAL_LABEL,
          owner_account_id: ownerAccountId,
          created_at: null,
          last_seen_at: null,
          health: null,
          reasons: ["historical_unattributed"],
          record_totals: { total: historicalTotal, pending: Number(historical.historical_pending), confirmed: Number(historical.historical_confirmed), failed: Number(historical.historical_failed) },
          status_counts: { pending: Number(historical.historical_pending), confirmed: Number(historical.historical_confirmed), failed: Number(historical.historical_failed) },
          last_record_at: iso(historical.historical_last_record_at),
          last_record: {
            record_id: historical.historical_last_record_id,
            status: historical.historical_last_record_status,
            created_at: iso(historical.historical_last_record_at),
          },
        });
      }
      const realAgents = agents.filter((agent) => agent.agent_id !== null);
      return res.json({
        generated_at: new Date().toISOString(),
        health_rules: {
          red: "A record failed within the past day.",
          orange: "Last activity is unknown or over a day old, or a record has been pending for over 15 minutes.",
          green: "Otherwise.",
          precedence: ["red", "orange", "green"],
        },
        summary: {
          total_agents: realAgents.length,
          green: realAgents.filter((agent) => agent.health === "green").length,
          orange: realAgents.filter((agent) => agent.health === "orange").length,
          red: realAgents.filter((agent) => agent.health === "red").length,
          historical_unattributed_records: historicalTotal,
        },
        agents,
      });
    } catch (error) {
      return sendError(res, 500, { code: "internal_error", message: "Failed to load fleet overview" });
    }
  });

  app.get("/v1/fleets/agents/:agentId/summary", isWalletAuthenticated, async (req: any, res) => {
    try {
      const ownerAccountId = await sessionAccountId(req);
      if (!ownerAccountId) {
        return sendError(res, 401, { code: "authentication_required", message: "No account for this session wallet" });
      }

      const result = await pool.query<any>(`
        WITH owned_agent AS (
          SELECT id, name, owner_account_id, created_at, last_seen_at
          FROM agents
          WHERE id = $2 AND owner_account_id = $1
          UNION ALL
          SELECT u.id,
            COALESCE(NULLIF(BTRIM(u.agent_name), ''), NULLIF(BTRIM(u.company_name), ''), 'Default agent'),
            u.id, u.created_at, NULL::timestamp
          FROM users u
          WHERE u.id = $1 AND u.id = $2
            AND NOT EXISTS (SELECT 1 FROM agents a WHERE a.id = u.id)
        ),
        counts AS (
          SELECT COUNT(*)::int AS total,
            COUNT(*) FILTER (WHERE c.chain_status = 'pending' OR (c.chain_status = 'confirmed' AND c.finalized_at IS NULL))::int AS pending,
            COUNT(*) FILTER (WHERE c.chain_status = 'confirmed' AND c.finalized_at IS NOT NULL)::int AS confirmed,
            COUNT(*) FILTER (WHERE c.chain_status = 'failed')::int AS failed,
            COUNT(*) FILTER (WHERE c.chain_status = 'failed'
              AND c.created_at >= NOW() - INTERVAL '24 hours')::int AS failed_24h,
            COUNT(*) FILTER (WHERE (c.chain_status = 'pending' OR (c.chain_status = 'confirmed' AND c.finalized_at IS NULL))
              AND c.created_at < NOW() - INTERVAL '15 minutes')::int AS pending_over_15m
          FROM anchors c
          INNER JOIN owned_agent a ON a.id = c.agent_id AND c.user_id = a.owner_account_id
        ),
        historical AS (
          SELECT COUNT(*)::int AS total,
            COUNT(*) FILTER (WHERE chain_status = 'pending' OR (chain_status = 'confirmed' AND finalized_at IS NULL))::int AS pending,
            COUNT(*) FILTER (WHERE chain_status = 'confirmed' AND finalized_at IS NOT NULL)::int AS confirmed,
            COUNT(*) FILTER (WHERE chain_status = 'failed')::int AS failed
          FROM anchors
          WHERE user_id = $1 AND agent_id IS NULL
        )
        SELECT a.*, counts.*, historical.total AS historical_total,
          historical.pending AS historical_pending,
          historical.confirmed AS historical_confirmed,
          historical.failed AS historical_failed
        FROM owned_agent a
        CROSS JOIN counts
        CROSS JOIN historical
      `, [ownerAccountId, req.params.agentId]);

      const agent = result.rows[0];
      if (!agent) {
        return sendError(res, 404, { code: "not_found", message: "Agent not found" });
      }

      const records = await pool.query<any>(`
        WITH owned_agent AS (
          SELECT id, owner_account_id
          FROM agents
          WHERE id = $2 AND owner_account_id = $1
          UNION ALL
          SELECT u.id, u.id
          FROM users u
          WHERE u.id = $1 AND u.id = $2
            AND NOT EXISTS (SELECT 1 FROM agents a WHERE a.id = u.id)
        )
        SELECT c.id,
          CASE WHEN c.chain_status = 'confirmed' AND c.finalized_at IS NULL
            THEN 'pending' ELSE c.chain_status END AS status,
          c.created_at, c.updated_at
        FROM anchors c
        INNER JOIN owned_agent a ON a.id = c.agent_id
          AND a.owner_account_id = $1
          AND c.user_id = a.owner_account_id
        WHERE c.agent_id = $2
        ORDER BY c.created_at DESC, c.id DESC
        LIMIT $3
      `, [ownerAccountId, req.params.agentId, RECORD_SUMMARY_LIMIT]);

      const { health, reasons } = fleetHealth(
        agent.last_seen_at,
        Number(agent.failed_24h),
        Number(agent.pending_over_15m),
      );
      res.set("Cache-Control", "private, no-store");
      return res.json({
        generated_at: new Date().toISOString(),
        agent: {
          agent_id: agent.id,
          name: agent.name,
          owner_account_id: agent.owner_account_id,
          last_seen_at: iso(agent.last_seen_at),
          health,
          reasons,
        },
        counts: {
          total: Number(agent.total),
          pending: Number(agent.pending),
          confirmed: Number(agent.confirmed),
          failed: Number(agent.failed),
          failed_within_24h: Number(agent.failed_24h),
          pending_over_15m: Number(agent.pending_over_15m),
        },
        historical_unattributed: {
          total: Number(agent.historical_total),
          pending: Number(agent.historical_pending),
          confirmed: Number(agent.historical_confirmed),
          failed: Number(agent.historical_failed),
          explanation: "These historical records have no agent attribution and are not assigned to this or any other agent.",
        },
        recent_records: records.rows.map((record: any) => ({
          record_id: record.id,
          status: record.status,
          created_at: iso(record.created_at),
          updated_at: iso(record.updated_at),
        })),
        privacy_note: "This summary contains record states and timestamps only. It does not expose private record content or chain-of-thought.",
      });
    } catch (error) {
      return sendError(res, 500, { code: "internal_error", message: "Failed to load record summary" });
    }
  });
}
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { expect, test as base, type APIRequestContext, type Page } from "@playwright/test";
import { pool } from "../../server/db";
import type { TrackRecord } from "../../server/trackRecord";
import { FINALITY_SNAPSHOT_VERSION } from "../../shared/schema";
import { createAccount, digest, removeAccounts, txHash, type Account } from "../../tests/support";

const { sign } = createRequire(import.meta.url)("cookie-signature") as {
  sign(id: string, secret: string): string;
};

class Agent {
  readonly session = randomUUID();
  readonly profile: string;
  readonly stats: string;
  refreshAfterCleanup = false;

  constructor(readonly page: Page, readonly user: Account, readonly name: string, readonly publicApi: APIRequestContext) {
    this.profile = "/agent/" + user.wallet;
    this.stats = "/v1/track-record/" + user.wallet;
  }

  async signIn(role: "owner" | "admin") {
    const walletAddress = role === "owner" ? this.user.wallet :
      process.env.ADMIN_WALLETS?.split(",").map(value => value.trim()).find(Boolean);
    const secret = process.env.SESSION_SECRET;
    if (!secret || !walletAddress) throw new Error("Check SESSION_SECRET and ADMIN_WALLETS");
    const cookie = { httpOnly: true, originalMaxAge: 3_600_000, sameSite: "lax", path: "/" };
    await pool.query("INSERT INTO sessions(sid, sess, expire) VALUES ($1, $2, NOW() + INTERVAL '1 hour')",
      [this.session, JSON.stringify({ cookie, walletAddress })]);
    const url = process.env.PLAYWRIGHT_BASE_URL || "http://localhost:5000";
    const value = encodeURIComponent("s:" + sign(this.session, secret));
    await this.page.context().addCookies([{ name: "connect.sid", url, value, sameSite: "Lax", httpOnly: true }]);
  }

  async anchor(state: "confirmed" | "pending" = "confirmed", confidence?: number) {
    const final = state === "confirmed";
    const metadata = confidence === undefined ? null : JSON.stringify({ confidence_level: confidence });
    const result = await pool.query<{ id: string }>(
      `INSERT INTO anchors(name, hash, user_id, is_public, metadata, chain_status, finalized_at, tx_hash)
       VALUES ('dispatch.json', $1, $2, TRUE, $3::jsonb, $4, $5, $6) RETURNING id`,
      [digest(), this.user.id, metadata, state, final ? new Date() : null, final ? txHash() : null]);
    return result.rows[0].id;
  }

  async confirm(id: string) {
    await pool.query("UPDATE anchors SET finalized_at=NOW(), tx_hash=$1, chain_status='confirmed' WHERE id=$2", [txHash(), id]);
  }

  async save(points: { age: number; data: TrackRecord }[]) {
    await pool.query(
      `INSERT INTO track_record_snapshots
       (wallet_address, snapshot_date, level, score, anchor_total, rank, active_endorsements, record_data, finality_version)
       SELECT $1, CURRENT_DATE - age, data->>'grade', (data->>'score')::int, (data->>'anchors_total')::int,
         COALESCE((data->>'rank')::int, 0), COALESCE((data->>'activeEndorsements')::int, 0), data, $3
       FROM jsonb_to_recordset($2::jsonb) AS points(age int, data jsonb)`,
      [this.user.wallet, JSON.stringify(points), FINALITY_SNAPSHOT_VERSION]);
  }

  async get<T>(path: string): Promise<T> {
    const response = await this.publicApi.get(path);
    expect(response.status(), path).toBe(200);
    return response.json();
  }

  async refresh() {
    const response = await this.page.request.post("/api/admin/track-record/refresh");
    expect(response.status()).toBe(200);
    expect(await response.json()).toMatchObject({ success: true });
  }
}

export const test = base.extend<{ agent: Agent }>({
  agent: async ({ page, request }, use) => {
    const name = "Dispatch " + randomUUID().slice(0, 8);
    const user = await createAccount({ name, publicProfile: true });
    const agent = new Agent(page, user, name, request);
    try {
      await use(agent);
    } finally {
      try {
        await pool.query("DELETE FROM track_record_snapshots WHERE wallet_address=$1", [user.wallet]);
        await pool.query("DELETE FROM agent_outcomes WHERE user_id=$1", [user.id]);
        await pool.query("DELETE FROM anchors WHERE user_id=$1", [user.id]);
        await removeAccounts();
        if (agent.refreshAfterCleanup) await agent.refresh();
      } finally {
        await pool.query("DELETE FROM sessions WHERE sid=$1", [agent.session]);
      }
    }
  },
});

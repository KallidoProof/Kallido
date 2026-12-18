import { afterAll, beforeEach, expect } from "vitest";
import { pool } from "../../server/db";
import { createAccount, digest, removeAccounts, resetRateLimits, txHash, type AccountOptions } from "../support";

export { pool, digest, txHash };
export const sample = () => ({ name: "dispatch.json", hash: digest() });
export const label = () => "dispatch-" + digest().slice(0, 11);
export const source = label();
export const rpc = (name: string, args: object) => ({
  method: "tools/call", id: 7, jsonrpc: "2.0", params: { arguments: args, name },
});
export const accept = "application/json, text/event-stream";
export function toolResult(body: { result: { content: { text: string }[]; isError?: boolean } }, failed = false) {
  expect(Boolean(body.result.isError), JSON.stringify(body)).toBe(failed);
  return JSON.parse(body.result.content[0].text);
}

const owners = new Set<string>();
const registrations = new Set<string>();

export function registration() {
  const agent_name = label();
  registrations.add(agent_name);
  return { agent_name };
}

export async function account(options?: AccountOptions) {
  const owner = await createAccount(options);
  owners.add(owner.id);
  return owner;
}

export async function seed(userId: string, options: {
  visible?: boolean; metadata?: object; time?: Date; name?: string; state?: string; tx?: string | null;
} = {}) {
  const { visible = true, metadata = {}, time = new Date(), name = sample().name, state = "confirmed", tx = txHash() } = options;
  const hash = digest();
  const result = await pool.query<{ id: string }>(
    `INSERT INTO anchors (user_id, name, hash, created_at, is_public, metadata, chain_status, finalized_at, tx_hash, auth_method)
     VALUES ($1,$2,$3,$4,$5,$6,$7,CASE WHEN $7::varchar = 'confirmed' THEN $4::timestamp END,$8,'api_key') RETURNING id`,
    [userId, name, hash, time, visible, metadata, state, tx],
  );
  return { id: result.rows[0].id, hash, name, tx };
}

export async function balance(id: string) {
  const { rows } = await pool.query<{ credit_balance: number; trial_used: number }>(
    "SELECT credit_balance, trial_used FROM users WHERE id=$1", [id]);
  return rows[0];
}

beforeEach(async () => { await resetRateLimits(); });
afterAll(async () => {
  const names = [...registrations];
  const registered = await pool.query<{ id: string }>("SELECT id FROM users WHERE agent_name=ANY($1)", [names]);
  for (const row of registered.rows) owners.add(row.id);
  if (owners.size) {
    await pool.query(`DELETE FROM track_record_snapshots WHERE wallet_address IN
      (SELECT wallet_address FROM users WHERE id=ANY($1))`, [[...owners]]);
    await pool.query(`DELETE FROM conversion_events WHERE dedup_key IN
      (SELECT 'record-verification:' || id FROM anchors WHERE user_id=ANY($1))`, [[...owners]]);
  }
  await pool.query("DELETE FROM conversion_events WHERE utm_source=$1", [source]);
  await pool.query("DELETE FROM visits WHERE utm_source=$1", [source]);
  if (names.length) await pool.query("DELETE FROM users WHERE agent_name=ANY($1)", [names]);
  await removeAccounts();
  await resetRateLimits();
});

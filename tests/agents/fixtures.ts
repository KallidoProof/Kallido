import { afterAll, beforeAll, expect } from "vitest";
import { pool } from "../../server/db";
import {
  createAccount, digest, removeAccounts, resetRateLimits, signIn, txHash,
  type Account, type AccountOptions, type Reply,
} from "../support";

export const tag = () => "lab" + digest().slice(0, 12);
const accounts: string[] = [];

export async function person(options: AccountOptions = {}) {
  const account = await createAccount({ name: tag(), publicProfile: true, ...options });
  accounts.push(account.id);
  return account;
}

export async function session(options?: AccountOptions) {
  const account = await person(options);
  return { ...account, cookie: await signIn(account) };
}

export function prepare(...limits: string[]) {
  const reset = async () => {
    for (const prefix of limits) await resetRateLimits(prefix);
  };
  beforeAll(reset);
  afterAll(async () => {
    await reset();
    const users = await pool.query<{ wallet_address: string }>("SELECT wallet_address FROM users WHERE id=ANY($1)", [accounts]);
    const wallets = users.rows.map(row => row.wallet_address);
    const keys = await pool.query<{ id: string }>("SELECT id FROM api_keys WHERE user_id=ANY($1)", [accounts]);
    for (const key of keys.rows) await resetRateLimits(key.id);
    await pool.query("DELETE FROM sessions WHERE sess->>'walletAddress' = ANY($1)", [wallets]);
    await pool.query("DELETE FROM endorsements WHERE subject_wallet = ANY($1)", [wallets]);
    await pool.query("DELETE FROM agent_incidents WHERE wallet_address = ANY($1)", [wallets]);
    await pool.query("DELETE FROM track_record_snapshots WHERE wallet_address = ANY($1)", [wallets]);
    await removeAccounts();
  });
}

interface Entry {
  at?: Date;
  status?: "pending" | "failed" | "confirmed";
  visible?: boolean;
  method?: string;
  metadata?: Record<string, unknown>;
  agent?: string;
  hash?: string;
}

export const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000);

export async function record(owner: Account, input: Entry = {}) {
  const { status = "confirmed", hash = digest(), at = ago(1), method = "api_key" } = input;
  const tx = txHash();
  const result = await pool.query<{ id: string }>(
    `INSERT INTO anchors (user_id, name, hash, created_at, chain_status, finalized_at, tx_hash,
      is_public, auth_method, metadata, agent_id, finality_evidence)
     VALUES ($1,'estimate.csv',$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`,
    [owner.id, hash, at, status, status === "confirmed" ? at : null, tx, input.visible ?? true,
      method, input.metadata ?? {}, input.agent ?? null, status === "confirmed" ? { slot: 720042 } : null]);
  return { id: result.rows[0].id, hash, tx, at };
}

export async function intent(owner: Account, at: Date, options: { lazy?: boolean; hash?: string } = {}) {
  const item = await record(owner, { at, hash: options.hash, metadata: { type: "alignment_check" } });
  if (!options.lazy) {
    await pool.query("INSERT INTO alignment_checks(user_id,anchor_id,intent_hash,created_at) VALUES ($1,$2,$3,$4)",
      [owner.id, item.id, item.hash, at]);
  }
  return item;
}

export function privateReply(reply: Reply<unknown>, status: number) {
  expect(reply.status).toBe(status);
  expect(reply.headers.get("cache-control")).toMatch(/^private,\s*no-store$/);
}

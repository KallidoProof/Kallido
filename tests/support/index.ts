import crypto from "node:crypto";
import bs58 from "bs58";
import { createSignInMessage } from "../../shared/signin";
import { pool } from "../../server/db";
import { getNetwork } from "../../server/solana";

export const BASE_URL = process.env.TEST_BASE_URL ?? "http://127.0.0.1:5000";

/** A random lowercase SHA-256 hex digest. */
export const digest = () => crypto.randomBytes(32).toString("hex");
/** A random well-formed Solana transaction signature (64 bytes, base58). */
export const txHash = () => bs58.encode(crypto.randomBytes(64));

/** An ed25519 keypair with a base58 Solana address. */
export interface Wallet {
  address: string;
  /** 64-byte secret key (seed + public key), the form Solana tools store. */
  secretKey: Uint8Array;
  /** Signs UTF-8 text the way wallets' signMessage does; returns base58. */
  sign(message: string): string;
}

export function createWallet(): Wallet {
  const { privateKey, publicKey } = crypto.generateKeyPairSync("ed25519");
  const seed = privateKey.export({ format: "der", type: "pkcs8" }).subarray(-32);
  const pub = publicKey.export({ format: "der", type: "spki" }).subarray(-32);
  return {
    address: bs58.encode(pub),
    secretKey: Uint8Array.from([...seed, ...pub]),
    sign: (message) => bs58.encode(crypto.sign(null, Buffer.from(message, "utf8"), privateKey)),
  };
}

/** A random valid Solana address with no key behind it. */
export const walletAddress = () => createWallet().address;

export interface Account {
  id: string;
  wallet: string;
  key: string;
  signer: Wallet;
}

export interface AccountOptions {
  name?: string;
  credits?: number;
  trial?: { quota: number; used?: number };
  publicProfile?: boolean;
}

const created = new Set<string>();

/** Inserts an account with one active API key. Remove it with `removeAccounts()`. */
export async function createAccount(options: AccountOptions = {}): Promise<Account> {
  const signer = createWallet();
  const wallet = signer.address;
  const key = "kd_" + crypto.randomBytes(24).toString("hex");
  const { rows } = await pool.query<{ id: string }>(
    `INSERT INTO users (wallet_address, agent_name, credit_balance, is_trial, trial_quota, trial_used, is_public_profile)
     VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
    [wallet, options.name ?? null, options.credits ?? 0, Boolean(options.trial), options.trial?.quota ?? 0,
      options.trial?.used ?? 0, options.publicProfile ?? false],
  );
  const id = rows[0].id;
  created.add(id);
  await pool.query("INSERT INTO api_keys (key_hash, key_prefix, user_id, name) VALUES ($1, $2, $3, 'test key')",
    [crypto.createHash("sha256").update(key).digest("hex"), key.slice(0, 10), id]);
  return { id, wallet, key, signer };
}

/** Deletes every account made by `createAccount()` in this file, with its rows. */
export async function removeAccounts() {
  const ids = [...created];
  if (!ids.length) return;
  await pool.query("DELETE FROM commerce_checkouts WHERE user_id = ANY($1)", [ids]);
  await pool.query("DELETE FROM users WHERE id = ANY($1)", [ids]);
  created.clear();
}

/** Clears rate-limit counters whose key contains `fragment` (all counters when omitted). */
export async function resetRateLimits(fragment?: string) {
  if (fragment) await pool.query("DELETE FROM rate_limit_counters WHERE bucket LIKE $1", ["%" + fragment + "%"]);
  else await pool.query("DELETE FROM rate_limit_counters");
}

export interface Reply<T = any> {
  status: number;
  headers: Headers;
  body: T;
}

export interface CallOptions {
  method?: string;
  key?: string;
  cookie?: string;
  body?: unknown;
  headers?: Record<string, string>;
}

/** Sends a request to the running server. JSON bodies are parsed; other bodies are returned as text. */
export async function call<T = any>(path: string, options: CallOptions = {}): Promise<Reply<T>> {
  const headers: Record<string, string> = { Origin: BASE_URL, ...options.headers };
  if (options.key) headers.Authorization = "Bearer " + options.key;
  if (options.cookie) headers.Cookie = options.cookie;
  if (options.body !== undefined) headers["Content-Type"] = "application/json";
  const response = await fetch(BASE_URL + path, {
    method: options.method ?? (options.body === undefined ? "GET" : "POST"),
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
  const text = await response.text();
  const json = (response.headers.get("content-type") ?? "").includes("json");
  return { status: response.status, headers: response.headers, body: (json && text ? JSON.parse(text) : text) as T };
}

/** Signs in with the account's wallet and returns the session cookie. */
export async function signIn(account: Account): Promise<string> {
  const challenge = await fetch(BASE_URL + "/api/auth/nonce");
  const nonceCookie = challenge.headers.get("set-cookie")!.split(";")[0];
  const { nonce } = await challenge.json();
  const message = signInMessage(account.signer.address, nonce);
  const login = await fetch(BASE_URL + "/api/auth/wallet/sync", {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: BASE_URL, Cookie: nonceCookie },
    body: JSON.stringify({ message, signature: account.signer.sign(message) }),
  });
  if (login.status !== 200) throw new Error("sign-in failed: " + login.status + " " + await login.text());
  return login.headers.get("set-cookie")!.split(";")[0];
}

/** Sign In With Solana text for this server, valid for five minutes. */
export function signInMessage(address: string, nonce: string, overrides: Partial<Parameters<typeof createSignInMessage>[0]> = {}) {
  return createSignInMessage({
    domain: new URL(BASE_URL).host, address, statement: "Sign in to Kallido", uri: BASE_URL, version: "1",
    chainId: getNetwork(), nonce, issuedAt: new Date().toISOString(),
    expirationTime: new Date(Date.now() + 300_000).toISOString(), ...overrides,
  });
}

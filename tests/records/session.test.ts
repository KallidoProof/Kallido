import type { Request } from "express";
import { afterEach, expect, it, vi } from "vitest";
import { getClientIp } from "../../server/routes/helpers";
import { trustedProxyHops } from "../../server/proxy";
import { getAcceptedHosts, getAcceptedOrigins, issueSignInNonce, verifySignIn } from "../../server/walletLogin";
import { BASE_URL, call, signIn, signInMessage, type Account } from "../support";
import { account, digest, pool } from "./fixtures";

const sync = "/api/auth/wallet/sync";
const foreign = "https://unrelated.example";
const sessions = new Set<string>();
function remember(headers: Headers) {
  const cookie = headers.get("set-cookie")!.split(";")[0];
  sessions.add(decodeURIComponent(cookie.slice(cookie.indexOf("=") + 1)).split(".")[0].slice(2));
  return cookie;
}

afterEach(async () => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  if (sessions.size) await pool.query("DELETE FROM sessions WHERE sid=ANY($1)", [[...sessions]]);
  sessions.clear();
});

function message(user: Account, nonce: string, patch: object = {}) {
  return signInMessage(user.signer.address, nonce, { expirationTime: undefined, ...patch });
}

async function challenge(user: Account, patch: object = {}) {
  const { headers, body } = await call("/api/auth/nonce");
  const cookie = remember(headers);
  const text = message(user, body.nonce, patch);
  return { cookie, body: { message: text, signature: user.signer.sign(text) } };
}

it("returns the stored profile on login and session lookup without exposing the secret or IP hash", async () => {
  const user = await account({ publicProfile: true });
  const secret = digest();
  await pool.query(`UPDATE users SET agent_category='finance', agent_description='Reconciles fares',
    registration_ip_hash=$2, webhook_secret=$3 WHERE id=$1`, [user.id, digest(), secret]);
  const attempt = await challenge(user);
  const signed = await call(sync, attempt);
  expect(signed.status).toBe(200);
  const cookie = remember(signed.headers);
  const me = await call("/api/auth/me", { cookie });
  expect(me.status).toBe(200);
  for (const profile of [signed.body, me.body]) {
    expect(profile).toMatchObject({ walletAddress: user.wallet, isAdmin: false, isPublicProfile: true,
      agentDescription: "Reconciles fares", agentCategory: "finance" });
    expect(profile).not.toHaveProperty("registrationIpHash");
    expect(profile).not.toHaveProperty("webhookSecret");
    expect(JSON.stringify(profile)).not.toContain(secret);
  }
  expect((await call(sync, attempt)).status).toBe(401);
});

it("blocks a foreign logout origin and invalidates the session after local logout", async () => {
  const cookie = await signIn(await account());
  const logout = (Origin: string) => call("/api/auth/logout", { method: "POST", cookie, headers: { Origin } });
  expect((await logout(foreign)).status).toBe(403);
  expect((await call("/api/auth/me", { cookie })).status).toBe(200);
  expect((await logout(BASE_URL)).status).toBe(200);
  expect((await call("/api/auth/me", { cookie })).status).toBe(401);
});

it.each([
  ["wrong_chain", { chainId: "solana:other" }], ["domain_not_accepted", { domain: "wrong.example" }],
  ["uri_not_accepted", { uri: foreign }], ["nonce_mismatch", { nonce: "differentNonce" }],
  ["issued_at_out_of_range", { issuedAt: new Date(Date.now() - 700000).toISOString() }],
  ["message_expired", { expirationTime: new Date(Date.now() - 30000).toISOString() }],
] as const)("rejects an otherwise signed request with %s", async (reason, patch) => {
  const response = await call(sync, await challenge(await account(), patch));
  expect(response.status).toBe(401);
  expect(response.body.error.reason).toBe(reason);
});

it("rejects unsigned wallet addresses with or without a bearer token", async () => {
  const { wallet } = await account();
  for (const key of [undefined, "invalid"]) {
    const response = await call(sync, { key, body: { walletAddress: wallet } });
    expect(response.status).toBe(401);
    expect(response.body.error.message).toMatch(/\S/);
  }
});

it("checks signature ownership, challenge age and single use even without an RPC", async () => {
  const owner = await account();
  const other = await account();
  vi.stubEnv("PUBLIC_BASE_URL", BASE_URL);
  vi.stubGlobal("fetch", async () => new Response("unavailable", { status: 400 }));
  const session = {};
  await expect(verifySignIn(session, 5, "12")).rejects.toThrow("invalid_message");
  async function signed(signer = owner) {
    const text = message(owner, issueSignInNonce(session));
    return { text, signature: signer.signer.sign(text) };
  }
  const valid = await signed();
  const verify = () => verifySignIn(session, valid.text, valid.signature);
  await expect(verify()).resolves.toBe(owner.signer.address);
  await expect(verify()).rejects.toThrow("nonce_missing_or_expired");
  const wrong = await signed(other);
  await expect(verifySignIn(session, wrong.text, wrong.signature)).rejects.toThrow("bad_signature");
  const altered = await signed();
  await expect(verifySignIn(session, altered.text.replace(BASE_URL, BASE_URL + "/changed"), altered.signature))
    .rejects.toThrow("bad_signature");
  const truncated = await signed();
  await expect(verifySignIn(session, truncated.text, "1234")).rejects.toThrow(/signature/);
  const stale = await signed();
  await expect(verifySignIn(session, stale.text, stale.signature, Date.now() + 601000)).rejects.toThrow("nonce_missing_or_expired");
});

it("requires explicit production origins and adds loopback only in development", () => {
  vi.stubEnv("NODE_ENV", "production");
  vi.stubEnv("KALLIDO_ALLOWED_ORIGINS", "");
  vi.stubEnv("PUBLIC_BASE_URL", "");
  expect(getAcceptedOrigins).toThrow(/PUBLIC_BASE_URL/);
  vi.stubEnv("PUBLIC_BASE_URL", foreign);
  vi.stubEnv("KALLIDO_ALLOWED_ORIGINS", "https://desk.example, https://desk.example/");
  expect(getAcceptedHosts()).toEqual(["desk.example", "unrelated.example"]);
  vi.stubEnv("NODE_ENV", "development");
  vi.stubEnv("PORT", "5322");
  expect(getAcceptedOrigins()).toEqual(["https://desk.example", foreign, "http://localhost:5322", "http://127.0.0.1:5322"]);
});

it("selects the client address by proxy depth and rejects invalid settings", () => {
  const ips = ["192.0.2.14", "192.0.2.15", "192.0.2.16"];
  const req = { socket: { remoteAddress: ips[0] }, headers: { "x-forwarded-for": ips[2] + ", " + ips[1] } } as unknown as Request;
  for (const hops of [undefined, "0", "2"]) {
    vi.stubEnv("TRUST_PROXY_HOPS", hops);
    expect(getClientIp(req)).toBe(ips[Number(hops ?? 1)]);
  }
  for (const setting of ["0.25", "-2"]) {
    vi.stubEnv("TRUST_PROXY_HOPS", setting);
    expect(trustedProxyHops).toThrow(/nonnegative integer/);
  }
});

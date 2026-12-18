// Helpers shared by the end-to-end scripts that run against a local Kallido
// server (http://localhost:5000) and scripts/solana-devnode.mjs.
import { createRequire } from "module";
const require = createRequire(new URL("../../package.json", import.meta.url));
const crypto = require("crypto");
const bs58 = require("bs58").default ?? require("bs58");

export const BASE = process.env.KALLIDO_URL || "http://localhost:5000";
export const RPC = process.env.SOLANA_IT_RPC || "http://127.0.0.1:8899";
export const sha = (s) => crypto.createHash("sha256").update(s).digest("hex");

let passed = 0, failed = 0;
export const ok = (name, cond, extra = "") => { cond ? passed++ : failed++; console.log(cond ? "  PASS" : "  FAIL", name, extra); };
export const summary = () => { console.log(`\nRESULT: ${passed} passed, ${failed} failed`); if (failed) process.exitCode = 1; };

/** ed25519 keypair with a base58 address and a 64-byte secret key (seed ‖ public key). */
export function wallet() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
  const pub = Buffer.from(publicKey.export({ format: "jwk" }).x, "base64url");
  const seed = Buffer.from(privateKey.export({ format: "jwk" }).d, "base64url");
  return {
    address: bs58.encode(pub),
    secretKey: Uint8Array.from([...seed, ...pub]),
    sign: (message) => bs58.encode(crypto.sign(null, Buffer.from(message, "utf8"), privateKey)),
  };
}

export async function rpc(method, params = []) {
  const res = await fetch(RPC, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
  const body = await res.json();
  if (body.error) throw new Error(`${method}: ${body.error.message}`);
  return body.result;
}

export async function settled(signature, wanted = ["confirmed", "finalized"]) {
  for (let i = 0; i < 100; i++) {
    const { value: [status] } = await rpc("getSignatureStatuses", [[signature]]);
    if (status && wanted.includes(status.confirmationStatus)) return status;
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error("transaction did not settle: " + signature);
}

/** HTTP client with its own cookie jar. */
export function client() {
  let cookie = "";
  return async (path, opts = {}) => {
    const res = await fetch(BASE + path, {
      ...opts,
      headers: { "content-type": "application/json", "x-forwarded-proto": "https", origin: BASE, ...(cookie ? { cookie } : {}), ...(opts.headers || {}) },
    });
    const set = res.headers.getSetCookie?.() || [];
    if (set.length) cookie = set.map((c) => c.split(";")[0]).join("; ");
    const text = await res.text();
    let body; try { body = JSON.parse(text); } catch { body = text.slice(0, 200); }
    return { status: res.status, body };
  };
}

/** Sign In With Solana against the running server. */
export async function login(api, w) {
  const n = await api("/api/auth/nonce");
  const host = new URL(BASE).host;
  const message = [
    `${host} wants you to sign in with your Solana account:`, w.address, "", n.body.statement, "",
    `URI: ${BASE}`, "Version: 1", `Chain ID: ${n.body.chain_id}`, `Nonce: ${n.body.nonce}`, `Issued At: ${new Date().toISOString()}`,
  ].join("\n");
  const res = await api("/api/auth/wallet/sync", { method: "POST", body: JSON.stringify({ message, signature: w.sign(message) }) });
  return { ...res, message, signature: w.sign(message), nonce: n };
}

export async function waitFinal(api, recordId, seconds = 40) {
  for (let i = 0; i < seconds; i++) {
    await new Promise((r) => setTimeout(r, 1000));
    const v = await api(`/v1/records/${recordId}`);
    if (v.body.status === "final") return { seconds: i + 1, record: v.body };
    if (v.body.status === "failed") return null;
  }
  return null;
}

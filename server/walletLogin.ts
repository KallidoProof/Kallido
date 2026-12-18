import bs58 from "bs58";
import crypto from "crypto";
import { getPublicKeyFromAddress, signatureBytes, verifySignature, address as toAddress } from "@solana/kit";
import { parseSignInMessage } from "@shared/signin";
import { getNetwork, isSolanaAddress } from "./solana";

export function getAcceptedOrigins(): string[] {
  const origins = new Set<string>();
  for (const entry of [...(process.env.KALLIDO_ALLOWED_ORIGINS ?? "").split(","), process.env.PUBLIC_BASE_URL]) {
    const value = entry?.trim();
    if (!value) continue;
    const url = new URL(value);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.pathname !== "/" || url.search || url.hash) {
      throw new Error("PUBLIC_BASE_URL and KALLIDO_ALLOWED_ORIGINS must contain HTTP origins");
    }
    origins.add(url.origin);
  }
  if (process.env.NODE_ENV !== "production") {
    const port = process.env.PORT || "5000";
    origins.add(`http://localhost:${port}`);
    origins.add(`http://127.0.0.1:${port}`);
  } else if (!origins.size) {
    throw new Error("Set PUBLIC_BASE_URL or KALLIDO_ALLOWED_ORIGINS before starting the server");
  }
  return [...origins];
}

export function getAcceptedHosts(): string[] {
  return getAcceptedOrigins().map((o) => new URL(o).host);
}

export const SIGN_IN_MAX_AGE_MS = 10 * 60_000;

export function issueSignInNonce(session: any): string {
  const nonce = crypto.randomBytes(16).toString("hex");
  session.signInNonce = nonce;
  session.signInNonceIssuedAt = Date.now();
  return nonce;
}

export class SignInError extends Error {
  constructor(readonly reason: string) {
    super(reason);
    this.name = "SignInError";
  }
}

function decodeSignature(signature: string): Uint8Array | null {
  try {
    const bytes = /^[1-9A-HJ-NP-Za-km-z]+$/.test(signature)
      ? bs58.decode(signature)
      : Uint8Array.from(Buffer.from(signature, "base64"));
    return bytes.length === 64 ? bytes : null;
  } catch {
    return null;
  }
}

const time = (value: string | undefined) => {
  if (!value) return undefined;
  const t = Date.parse(value);
  return Number.isFinite(t) ? t : NaN;
};

/** Verifies a signed Sign In With Solana message against the session nonce; returns the base58 address. */
export async function verifySignIn(session: any, message: unknown, signature: unknown, now = Date.now()): Promise<string> {
  const expectedNonce: string | undefined = session?.signInNonce;
  const issuedAt: number | undefined = session?.signInNonceIssuedAt;
  // Consume the challenge even when signature verification fails.
  if (session) {
    delete session.signInNonce;
    delete session.signInNonceIssuedAt;
  }
  if (typeof message !== "string" || message.length > 4096) throw new SignInError("invalid_message");
  const sig = typeof signature === "string" && signature.length <= 128 ? decodeSignature(signature) : null;
  if (!sig) throw new SignInError("invalid_signature_format");
  if (!expectedNonce || !issuedAt || now - issuedAt > SIGN_IN_MAX_AGE_MS) throw new SignInError("nonce_missing_or_expired");

  const parsed = parseSignInMessage(message);
  if (!parsed?.address || !parsed.domain || !parsed.nonce || !parsed.chainId || !parsed.uri) throw new SignInError("malformed_message");
  if (!isSolanaAddress(parsed.address)) throw new SignInError("malformed_message");
  if (parsed.nonce !== expectedNonce) throw new SignInError("nonce_mismatch");
  if (!getAcceptedHosts().includes(parsed.domain)) throw new SignInError("domain_not_accepted");
  let uriOrigin = "";
  try { uriOrigin = new URL(parsed.uri).origin; } catch { throw new SignInError("malformed_message"); }
  if (!getAcceptedOrigins().includes(uriOrigin)) throw new SignInError("uri_not_accepted");
  if (parsed.chainId !== getNetwork()) throw new SignInError("wrong_chain");
  if (parsed.version !== "1") throw new SignInError("unsupported_version");
  const issued = time(parsed.issuedAt);
  if (!issued || issued > now + 60_000 || now - issued > SIGN_IN_MAX_AGE_MS) throw new SignInError("issued_at_out_of_range");
  const expires = time(parsed.expirationTime);
  if (expires !== undefined && !(expires >= now)) throw new SignInError("message_expired");
  const notBefore = time(parsed.notBefore);
  if (notBefore !== undefined && !(notBefore <= now)) throw new SignInError("message_not_yet_valid");

  let valid = false;
  try {
    const key = await getPublicKeyFromAddress(toAddress(parsed.address));
    valid = await verifySignature(key, signatureBytes(sig), new TextEncoder().encode(message));
  } catch {
    valid = false;
  }
  if (!valid) throw new SignInError("bad_signature");
  return parsed.address;
}

/** True when `signature` (base58 or base64) is the wallet's ed25519 signature of the UTF-8 `message`. */
export async function verifyWalletSignature(wallet: string, message: string, signature: unknown): Promise<boolean> {
  if (!isSolanaAddress(wallet) || typeof signature !== "string" || signature.length > 128) return false;
  const sig = decodeSignature(signature);
  if (!sig) return false;
  try {
    const key = await getPublicKeyFromAddress(toAddress(wallet));
    return await verifySignature(key, signatureBytes(sig), new TextEncoder().encode(message));
  } catch {
    return false;
  }
}

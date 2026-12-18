import bs58 from "bs58";
import {
  address,
  createKeyPairSignerFromBytes,
  createSolanaRpc,
  isAddress,
  type Address,
  type KeyPairSigner,
} from "@solana/kit";

export type SolanaCluster = "mainnet" | "devnet" | "localnet";

export const MEMO_PROGRAM_ID = "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr";
export const TOKEN_PROGRAM_ID = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
export const TOKEN_2022_PROGRAM_ID = "TokenzQdBNbLqP5VEhdkAS5EPFLC1PHnBqCXEpPxuEb";

/** CAIP-2 identifiers: the genesis hash prefix of each public cluster. */
const CAIP2: Record<SolanaCluster, string> = {
  mainnet: "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp",
  devnet: "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1",
  localnet: "solana:localnet",
};

const PUBLIC_RPC: Record<SolanaCluster, string> = {
  mainnet: "https://api.mainnet-beta.solana.com",
  devnet: "https://api.devnet.solana.com",
  localnet: "http://127.0.0.1:8899",
};

const CLUSTER_LABEL: Record<SolanaCluster, string> = {
  mainnet: "Solana",
  devnet: "Solana Devnet",
  localnet: "Solana Localnet",
};

export function getCluster(): SolanaCluster {
  const raw = (process.env.SOLANA_CLUSTER || "mainnet").trim().toLowerCase();
  if (raw === "mainnet" || raw === "mainnet-beta") return "mainnet";
  if (raw === "devnet" || raw === "localnet") return raw;
  throw new Error(`SOLANA_CLUSTER must be mainnet, devnet or localnet, got ${process.env.SOLANA_CLUSTER}`);
}

export function isTestCluster(): boolean {
  return getCluster() !== "mainnet";
}

/** Short network label used in public responses. */
export function getNetwork(): SolanaCluster {
  return getCluster();
}

export function getChainId(): string {
  return CAIP2[getCluster()];
}

export function getChainName(): string {
  return CLUSTER_LABEL[getCluster()];
}

export function getRpcUrl(): string {
  return process.env.SOLANA_RPC_URL?.trim() || PUBLIC_RPC[getCluster()];
}

/** RPC endpoint that is safe to hand to browsers (never the private one with an API key). */
/** The Solana Foundation's public endpoint for the configured cluster. */
export function getOfficialRpcUrl(): string {
  return PUBLIC_RPC[getCluster()];
}

/** Origins the browser may query directly (CSP connect-src): the advertised RPC and the official one. */
export function browserRpcOrigins(): string[] {
  const origins = new Set<string>();
  for (const url of [getPublicRpcUrl(), getOfficialRpcUrl()]) {
    try { origins.add(new URL(url).origin); } catch { /* ignore a malformed override */ }
  }
  return [...origins];
}

export function getPublicRpcUrl(): string {
  return process.env.SOLANA_PUBLIC_RPC_URL?.trim() || PUBLIC_RPC[getCluster()];
}

export function getExplorerBaseUrl(): string {
  return (process.env.SOLANA_EXPLORER_URL?.trim() || "https://explorer.solana.com").replace(/\/+$/, "");
}

function clusterQuery(): string {
  const cluster = getCluster();
  if (cluster === "mainnet") return "";
  if (cluster === "devnet") return "?cluster=devnet";
  return `?cluster=custom&customUrl=${encodeURIComponent(getPublicRpcUrl())}`;
}

export function explorerTxUrl(signature: string): string {
  return `${getExplorerBaseUrl()}/tx/${signature}${clusterQuery()}`;
}

export function explorerAddressUrl(account: string): string {
  return `${getExplorerBaseUrl()}/address/${account}${clusterQuery()}`;
}

const BASE58 = /^[1-9A-HJ-NP-Za-km-z]+$/;

export function isSolanaAddress(value: unknown): value is string {
  return typeof value === "string" && value.length >= 32 && value.length <= 44 && BASE58.test(value) && isAddress(value);
}

/** Transaction signatures are 64 bytes, base58 encoded (87 or 88 characters). */
export function isTransactionSignature(value: unknown): value is string {
  if (typeof value !== "string" || value.length < 86 || value.length > 88 || !BASE58.test(value)) return false;
  try {
    return bs58.decode(value).length === 64;
  } catch {
    return false;
  }
}

export function toAddress(value: string): Address {
  return address(value);
}

let rpc: ReturnType<typeof createSolanaRpc> | null = null;
let operator: Promise<KeyPairSigner> | null = null;

export function getRpc() {
  if (!rpc) rpc = createSolanaRpc(getRpcUrl());
  return rpc;
}

export function parseSecretKey(raw: string): Uint8Array {
  const value = raw.trim();
  const bytes = value.startsWith("[")
    ? Uint8Array.from(JSON.parse(value) as number[])
    : bs58.decode(value);
  if (bytes.length !== 64) throw new Error("KALLIDO_OPERATOR_SECRET_KEY must hold a 64-byte Solana keypair");
  return bytes;
}

export function getOperatorSigner(): Promise<KeyPairSigner> | null {
  const raw = process.env.KALLIDO_OPERATOR_SECRET_KEY;
  if (!raw) return null;
  if (!operator) operator = createKeyPairSignerFromBytes(parseSecretKey(raw));
  return operator;
}

export function isChainConfigured(): boolean {
  return !!(getRpcUrl() && process.env.KALLIDO_OPERATOR_SECRET_KEY);
}

export function resetSolanaClientsForTests(): void {
  rpc = null;
  operator = null;
}

const USDC_MINT: Record<SolanaCluster, string> = {
  mainnet: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
  devnet: "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU",
  localnet: "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU",
};

export function getUsdcMint(): string {
  return process.env.USDC_MINT?.trim() || USDC_MINT[getCluster()];
}

/** Memo text written for every record. The digest is the part a verifier must find. */
export const MEMO_PREFIX = "kallido:v1:";

export function buildRecordMemo(fileHash: string, meta: string): string {
  return `${MEMO_PREFIX}${fileHash.toLowerCase()}${meta ? `|${meta}` : ""}`;
}

export function memoDigest(memo: string): string | null {
  if (!memo.startsWith(MEMO_PREFIX)) return null;
  const digest = memo.slice(MEMO_PREFIX.length, MEMO_PREFIX.length + 64);
  return /^[0-9a-f]{64}$/.test(digest) ? digest : null;
}

/** x402 settles in USDC on the cluster the records are written to (localnet pays on devnet), unless X402_NETWORK overrides it. */
export function getX402Network(): string {
  return process.env.X402_NETWORK?.trim() || (getCluster() === "mainnet" ? CAIP2.mainnet : CAIP2.devnet);
}

export function getX402NetworkLabel(): string {
  const network = getX402Network();
  return `${network === CAIP2.mainnet ? "Solana" : "Solana Devnet"} (${network})`;
}

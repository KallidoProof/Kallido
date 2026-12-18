import crypto from "crypto";
import {
  AccountRole,
  address,
  appendTransactionMessageInstructions,
  createTransactionMessage,
  getBase58Decoder,
  getBase64EncodedWireTransaction,
  getSignatureFromTransaction,
  pipe,
  setTransactionMessageFeePayerSigner,
  setTransactionMessageLifetimeUsingBlockhash,
  signTransactionMessageWithSigners,
  type Instruction,
  type KeyPairSigner,
} from "@solana/kit";
import { recordTransaction } from "./metrics";
import { logger } from "./logger";
import {
  MEMO_PROGRAM_ID,
  buildRecordMemo,
  explorerTxUrl,
  getOperatorSigner,
  getRpc,
  isChainConfigured as solanaConfigured,
  isTransactionSignature,
} from "./solana";

export function getTxExplorerUrl(txHash: string | null | undefined): string | null {
  if (!txHash) return null;
  return explorerTxUrl(txHash);
}

export function isChainConfigured(): boolean {
  return solanaConfigured();
}

/** Upper bound for the name/author part of the memo; the whole transaction must stay under 1232 bytes. */
export const MAX_ONCHAIN_PAYLOAD_BYTES = 512;

function buildMeta(name?: string, author?: string): string {
  const parts: string[] = [];
  if (name) parts.push(`name:${name}`);
  if (author) parts.push(`author:${author}`);
  return parts.join("|");
}

export function computeOnchainPayloadBytes(_fileHash: string, name?: string, author?: string): number {
  return Buffer.byteLength(buildMeta(name, author), "utf8");
}

export type BlockchainValidationCode = "payload_too_large" | "hash_anchored" | "hash_invalid";

export class BlockchainValidationError extends Error {
  readonly code: BlockchainValidationCode;
  constructor(code: BlockchainValidationCode, message: string) {
    super(message);
    this.name = "BlockchainValidationError";
    this.code = code;
  }
}

export type BlockchainRecordResult = {
  transactionHash: string;
  transactionUrl: string;
  latencyMs?: number;
};

type BlockchainAdapter = (fileHash: string, name?: string, author?: string) => Promise<BlockchainRecordResult>;

let testBlockchainAdapter: BlockchainAdapter | null = null;

export function setTestBlockchainAdapter(adapter: BlockchainAdapter | null): void {
  if (process.env.NODE_ENV !== "test") {
    throw new Error("The test blockchain adapter is only available when NODE_ENV=test");
  }
  testBlockchainAdapter = adapter;
}

/** Produces stable, well-formed signatures without touching a cluster. */
export function createDeterministicTestBlockchainAdapter(): BlockchainAdapter {
  return async (fileHash, name, author) => {
    const digest = crypto.createHash("sha512")
      .update(JSON.stringify({ fileHash, name: name ?? null, author: author ?? null }))
      .digest();
    const transactionHash = getBase58Decoder().decode(digest);
    return { transactionHash, transactionUrl: explorerTxUrl(transactionHash), latencyMs: 0 };
  };
}

export function validatedMeta(name?: string, author?: string) {
  const meta = buildMeta(name, author);
  const metaBytes = Buffer.byteLength(meta, "utf8");
  if (metaBytes > MAX_ONCHAIN_PAYLOAD_BYTES) {
    throw new BlockchainValidationError(
      "payload_too_large",
      `On-chain metadata exceeds ${MAX_ONCHAIN_PAYLOAD_BYTES} bytes (got ${metaBytes}). Shorten name or author.`,
    );
  }
  return meta;
}

function u64le(value: bigint): Uint8Array {
  const out = new Uint8Array(8);
  new DataView(out.buffer).setBigUint64(0, value, true);
  return out;
}

const COMPUTE_BUDGET_PROGRAM_ID = address("ComputeBudget111111111111111111111111111111");

/** The memo program costs about 18k compute units plus ~320 per byte of text (measured on mainnet). */
export function memoComputeUnits(memo: string): number {
  return Math.min(1_400_000, Math.ceil((20_000 + 340 * Buffer.byteLength(memo, "utf8")) * 1.1));
}

/** Compute limit sized to the memo; optional priority fee SOLANA_PRIORITY_MICROLAMPORTS per unit. */
function computeBudgetInstructions(memo: string): Instruction[] {
  const limit = new Uint8Array(5);
  limit[0] = 2;
  new DataView(limit.buffer).setUint32(1, memoComputeUnits(memo), true);
  const out: Instruction[] = [{ programAddress: COMPUTE_BUDGET_PROGRAM_ID, data: limit }];
  const price = BigInt(Math.max(0, Math.floor(Number(process.env.SOLANA_PRIORITY_MICROLAMPORTS) || 0)));
  if (price > 0n) out.push({ programAddress: COMPUTE_BUDGET_PROGRAM_ID, data: Uint8Array.from([3, ...u64le(price)]) });
  return out;
}

export function memoInstruction(text: string, signer: KeyPairSigner): Instruction {
  return {
    programAddress: address(MEMO_PROGRAM_ID),
    accounts: [{ address: signer.address, role: AccountRole.READONLY_SIGNER, signer } as never],
    data: new TextEncoder().encode(text),
  };
}

/** Builds and signs the memo transaction; returns the wire form and its signature. */
export async function buildMemoTransaction(memo: string, signer: KeyPairSigner) {
  const { value: blockhash } = await getRpc().getLatestBlockhash({ commitment: "confirmed" }).send();
  const message = pipe(
    createTransactionMessage({ version: 0 }),
    (m) => setTransactionMessageFeePayerSigner(signer, m),
    (m) => setTransactionMessageLifetimeUsingBlockhash(blockhash, m),
    (m) => appendTransactionMessageInstructions([...computeBudgetInstructions(memo), memoInstruction(memo, signer)], m),
  );
  const signed = await signTransactionMessageWithSigners(message);
  return { wire: getBase64EncodedWireTransaction(signed), signature: getSignatureFromTransaction(signed) as string };
}

export async function recordOnBlockchain(fileHash: string, name?: string, author?: string): Promise<BlockchainRecordResult> {
  if (testBlockchainAdapter) return testBlockchainAdapter(fileHash, name, author);

  if (!/^[0-9a-fA-F]{64}$/.test(fileHash)) {
    throw new BlockchainValidationError("hash_invalid", "fileHash must be 64 hex characters (SHA-256)");
  }
  const meta = validatedMeta(name, author);

  if (!isChainConfigured()) {
    if (process.env.NODE_ENV === "production") {
      logger.error("Solana signer not configured in production — refusing to simulate", { component: "blockchain" });
      throw new Error("Solana signer not configured. Cannot anchor records on-chain.");
    }
    logger.warn("Solana not configured, using simulation mode", { component: "blockchain" });
    const simulatedHash = `sim_${Date.now()}_${fileHash.substring(0, 8)}`;
    return { transactionHash: simulatedHash, transactionUrl: explorerTxUrl(simulatedHash) };
  }

  const signer = await getOperatorSigner()!;
  const memo = buildRecordMemo(fileHash, meta);
  const started = Date.now();
  try {
    const { wire, signature } = await buildMemoTransaction(memo, signer);
    await getRpc().sendTransaction(wire, { encoding: "base64", preflightCommitment: "confirmed", maxRetries: 5n }).send();
    const latencyMs = Date.now() - started;
    recordTransaction(true, latencyMs);
    return { transactionHash: signature, transactionUrl: explorerTxUrl(signature), latencyMs };
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    recordTransaction(false, Date.now() - started);
    logger.error("Solana transaction error", { component: "blockchain", error: message });
    throw new Error(`Failed to record on blockchain: ${message}`);
  }
}

/** Relays a transaction the client signed itself (base64 wire format). */
export async function broadcastSignedTransaction(signedTx: unknown): Promise<{ txHash: string; explorerUrl: string }> {
  const raw = typeof signedTx === "string" ? signedTx : (signedTx as { raw?: string } | null)?.raw;
  if (!raw || !/^[A-Za-z0-9+/]+={0,2}$/.test(raw)) {
    throw new Error("Failed to broadcast transaction: expected a base64 signed transaction");
  }
  try {
    const txHash = await getRpc().sendTransaction(raw as never, { encoding: "base64", preflightCommitment: "confirmed" }).send();
    return { txHash, explorerUrl: explorerTxUrl(txHash) };
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    logger.error("Broadcast error", { component: "blockchain", error: message });
    throw new Error(`Failed to broadcast transaction: ${message}`);
  }
}

export async function verifyTransaction(txHash: string): Promise<{ success: boolean; data?: unknown }> {
  if (!isTransactionSignature(txHash)) return { success: false };
  try {
    const { value } = await getRpc().getSignatureStatuses([txHash as never], { searchTransactionHistory: true }).send();
    const status = value[0];
    return { success: !!status && status.err === null, data: status };
  } catch (error) {
    logger.error("Transaction verification error", { component: "blockchain", error: error instanceof Error ? error.message : String(error) });
    return { success: false };
  }
}

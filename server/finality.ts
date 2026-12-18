import bs58 from "bs58";
import { db } from "./db";
import { anchors, users } from "@shared/schema";
import { and, eq, isNotNull } from "drizzle-orm";
import { logger } from "./logger";
import { refreshTrackRecordAfterAnchor } from "./trackRecord";
import { recordOnBlockchain, isChainConfigured } from "./blockchain";
import {
  MEMO_PROGRAM_ID, getChainId, getOperatorSigner, getRpc, getRpcUrl, explorerTxUrl,
  isTransactionSignature, memoDigest,
} from "./solana";

export type ChainFinality = "confirmed" | "pending" | "failed" | "unavailable";
export type HistoricalFinalityResult = ChainFinality | "missing";

export type Commitment = "confirmed" | "finalized";
export function getCommitment(): Commitment {
  return process.env.SOLANA_COMMITMENT === "confirmed" ? "confirmed" : "finalized";
}

export interface RecordFinalityEvidence {
  source: "solana-rpc";
  rpcHost: string;
  chainId: string;
  checkedAt: string;
  commitment: Commitment;
  transactionHash: string;
  transactionStatus: "success" | "failed";
  slot: number;
  blockTime: number | null;
  signer: string | null;
  expectedFileHash: string;
  payload: string;
  payloadMatches: boolean;
  payloadValidation: "matched" | "mismatch" | "unverified_acp" | "not_checked";
}

export interface RecordFinalityLookup {
  result: HistoricalFinalityResult;
  reason: string | null;
  evidence: RecordFinalityEvidence | null;
}

export function getRecordFinalityApiUrl(): string {
  try { return new URL(getRpcUrl()).origin; } catch { return "unconfigured"; }
}

export function publicRecordStatus(record: {
  chainStatus: string | null;
  txHash: string | null;
  finalizedAt: Date | null;
}): "final" | "pending" | "failed" {
  if (record.chainStatus === "failed") return "failed";
  return record.chainStatus === "confirmed" && record.finalizedAt &&
    isTransactionSignature(record.txHash) ? "final" : "pending";
}

export async function lookupRecordFinality(
  hash: string | null,
  fileHash: string,
  authMethod?: string | null,
): Promise<ChainFinality> {
  const lookup = await lookupRecordFinalityDetails(hash, fileHash, authMethod);
  return lookup.result === "missing" ? "pending" : lookup.result;
}

type RawTransaction = {
  slot: bigint | number;
  blockTime: bigint | number | null;
  meta: { err: unknown } | null;
  transaction: {
    message: {
      accountKeys: string[];
      instructions: { programIdIndex: number; data: string }[];
    };
  };
};

/** Memo texts written by this transaction, in instruction order. */
export function memosOf(tx: RawTransaction): string[] {
  const keys = tx.transaction.message.accountKeys;
  const decoder = new TextDecoder("utf-8", { fatal: false });
  return tx.transaction.message.instructions
    .filter((ix) => keys[ix.programIdIndex] === MEMO_PROGRAM_ID)
    .map((ix) => decoder.decode(bs58.decode(ix.data)));
}

export async function lookupRecordFinalityDetails(
  hash: string | null,
  fileHash: string,
  _authMethod?: string | null,
): Promise<RecordFinalityLookup> {
  if (!hash || !isTransactionSignature(hash)) {
    return { result: "missing", reason: hash ? "invalid_tx" : "tx_missing", evidence: null };
  }
  const rpc = getRpc();
  const commitment = getCommitment();
  try {
    const { value: [status] } = await rpc.getSignatureStatuses([hash as never], { searchTransactionHistory: true }).send();
    if (!status) return { result: "missing", reason: "transaction_not_found", evidence: null };
    const reached = status.confirmationStatus === "finalized" ||
      (commitment === "confirmed" && status.confirmationStatus === "confirmed");
    if (!reached && status.err === null) {
      return { result: "pending", reason: `not_${commitment}`, evidence: null };
    }

    const tx = await rpc.getTransaction(hash as never, {
      commitment: reached ? commitment : "confirmed",
      encoding: "json",
      maxSupportedTransactionVersion: 0,
    }).send() as unknown as RawTransaction | null;
    if (!tx) return { result: "pending", reason: "transaction_not_indexed", evidence: null };

    if (tx.meta?.err) {
      return { result: "failed", reason: "transaction_failed_on_chain", evidence: buildEvidence(hash, fileHash, tx, "", false, "not_checked") };
    }

    const expected = fileHash.toLowerCase().replace(/^0x/, "");
    const memo = memosOf(tx).find((text) => memoDigest(text) === expected) ?? "";
    const operator = getOperatorSigner();
    const signer = tx.transaction.message.accountKeys[0] ?? null;
    const signerMatches = !operator || signer === (await operator).address;
    const evidence = buildEvidence(hash, fileHash, tx, memo, !!memo && signerMatches);
    if (!memo || !signerMatches) {
      return { result: "failed", reason: memo ? "record_signer_mismatch" : "record_payload_mismatch", evidence };
    }
    return { result: "confirmed", reason: null, evidence };
  } catch (error) {
    logger.warn("Record finality lookup unavailable; will retry", {
      component: "record-finality", hash, error: String(error),
    });
    return { result: "unavailable", reason: "chain_api_unavailable", evidence: null };
  }
}

function buildEvidence(
  hash: string,
  fileHash: string,
  tx: RawTransaction,
  payload: string,
  payloadMatches: boolean,
  payloadValidation?: RecordFinalityEvidence["payloadValidation"],
): RecordFinalityEvidence {
  return {
    source: "solana-rpc",
    rpcHost: getRecordFinalityApiUrl(),
    chainId: getChainId(),
    checkedAt: new Date().toISOString(),
    commitment: getCommitment(),
    transactionHash: hash,
    transactionStatus: tx.meta?.err ? "failed" : "success",
    slot: Number(tx.slot),
    blockTime: tx.blockTime === null ? null : Number(tx.blockTime),
    signer: tx.transaction.message.accountKeys[0] ?? null,
    expectedFileHash: fileHash,
    payload: payload.slice(0, 2048),
    payloadMatches,
    payloadValidation: payloadValidation ?? (payloadMatches ? "matched" : "mismatch"),
  };
}

/** A blockhash expires after ~150 slots; a signature still unknown after this is treated as dropped. */
const firstMissingAt = new Map<string, number>();
const dropAfterMs = () => Math.max(30_000, Number(process.env.SOLANA_REBROADCAST_AFTER_MS) || 120_000);

async function resendDropped(row: { id: string; txHash: string | null; hash: string; name: string; author: string | null }) {
  const key = row.txHash ?? "";
  const seen = firstMissingAt.get(key);
  if (!seen) { firstMissingAt.set(key, Date.now()); return; }
  if (Date.now() - seen < dropAfterMs() || !isChainConfigured()) return;
  firstMissingAt.delete(key);
  try {
    const written = await recordOnBlockchain(row.hash, row.name, row.author ?? undefined);
    await db.update(anchors).set({ txHash: written.transactionHash, txUrl: explorerTxUrl(written.transactionHash), updatedAt: new Date() })
      .where(and(eq(anchors.id, row.id), eq(anchors.chainStatus, "pending"), eq(anchors.txHash, key)));
    logger.warn("Dropped record transaction resent", { component: "record-finality", recordId: row.id });
  } catch (error) {
    logger.error("Resending dropped record transaction failed", { component: "record-finality", recordId: row.id, error: String(error) });
  }
}

let polling = false;
export async function pollRecordFinality(): Promise<void> {
  if (polling) return;
  polling = true;
  try {
    const rows = await db.select({
      id: anchors.id, txHash: anchors.txHash,
      hash: anchors.hash, authMethod: anchors.authMethod,
      userId: anchors.userId, name: anchors.name, author: anchors.author,
    }).from(anchors).where(and(
      eq(anchors.chainStatus, "pending"),
      isNotNull(anchors.txHash),
    )).orderBy(anchors.updatedAt, anchors.id).limit(50);
    for (const row of rows) {
      const lookup = await lookupRecordFinalityDetails(row.txHash, row.hash, row.authMethod);
      if (lookup.reason === "transaction_not_found" && row.authMethod !== "commerce") await resendDropped(row);
      else if (row.txHash) firstMissingAt.delete(row.txHash);
      const result = lookup.result === "missing" ? "pending" : lookup.result;
      const [updated] = await db.update(anchors).set({
        updatedAt: new Date(),
        ...(result === "confirmed" || result === "failed" ? { chainStatus: result } : {}),
        ...(result === "confirmed" ? { finalizedAt: new Date() } : {}),
        ...(result === "confirmed" && lookup.evidence ? { finalityEvidence: lookup.evidence } : {}),
      }).where(and(
        eq(anchors.id, row.id),
        eq(anchors.chainStatus, "pending"),
        eq(anchors.txHash, row.txHash!),
      )).returning({ id: anchors.id });
      if (updated && result === "confirmed") {
        try {
          const [owner] = await db.select({ walletAddress: users.walletAddress })
            .from(users).where(eq(users.id, row.userId));
          if (owner) await refreshTrackRecordAfterAnchor(owner.walletAddress, "confirmed");
        } catch (error) {
          logger.error("Finalized record track record refresh failed", {
            component: "record-finality", recordId: row.id, error: String(error),
          });
        }
      }
      if (updated && (result === "confirmed" || result === "failed")) {
        void import("./webhook")
          .then(({ schedulePersistedWebhookDelivery }) => schedulePersistedWebhookDelivery(row.id))
          .catch(error => logger.error("Finalized record webhook scheduling failed", {
            component: "record-finality", recordId: row.id, error: String(error),
          }));
      }
    }
  } catch (error) {
    logger.error("Record finality poll failed", { component: "record-finality", error: String(error) });
  } finally {
    polling = false;
  }
}

export function startRecordFinalityPoller(): void {
  const recoverPendingCallbacks = () => {
    void import("./webhook")
      .then(({ recoverPendingWebhookDeliveries }) => recoverPendingWebhookDeliveries())
      .catch(error => logger.error("Pending webhook recovery failed", {
        component: "record-finality", error: String(error),
      }));
    void import("./recordCallbackAlerts")
      .then(({ recoverPendingRecordCallbackAlerts }) => recoverPendingRecordCallbackAlerts())
      .catch(error => logger.error("Pending operator alert recovery failed", {
        component: "record-finality", error: error instanceof Error ? error.name : "unknown",
      }));
  };
  const pollMs = Math.max(1_000, Number(process.env.SOLANA_FINALITY_POLL_MS) || 3_000);
  let ticks = 0;
  const recoverEvery = Math.max(1, Math.round(15_000 / pollMs));
  const timer = setInterval(() => {
    if (++ticks % recoverEvery === 0) recoverPendingCallbacks();
    void pollRecordFinality();
  }, pollMs);
  timer.unref();
  recoverPendingCallbacks();
  void pollRecordFinality();
}
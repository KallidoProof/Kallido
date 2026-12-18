import bs58 from "bs58";

/**
 * Checks a record against Solana directly from the browser: the page asks a
 * public RPC node, never the Kallido API, so the result does not depend on us.
 */

export type CheckState = "ok" | "bad" | "unknown";
export interface CheckStep {
  id: "found" | "succeeded" | "memo" | "signer" | "finality";
  label: string;
  state: CheckState;
  detail: string;
}
export interface LedgerCheckResult {
  steps: CheckStep[];
  verdict: CheckState;
  memo: string | null;
  slot: number | null;
  blockTime: number | null;
}

interface RpcTransaction {
  slot: number;
  blockTime: number | null;
  meta: { err: unknown } | null;
  transaction: {
    message: {
      accountKeys: string[];
      instructions: { programIdIndex: number; data: string }[];
    };
  };
}

export interface Expected {
  hash: string;
  signer: string | null;
  memoProgram: string;
}

/** The memo text of the first instruction sent to the memo program. */
export function memoOf(tx: RpcTransaction, memoProgram: string): string | null {
  const { accountKeys, instructions } = tx.transaction.message;
  for (const ix of instructions) {
    if (accountKeys[ix.programIdIndex] !== memoProgram) continue;
    try {
      return new TextDecoder("utf-8", { fatal: true }).decode(bs58.decode(ix.data));
    } catch {
      return null;
    }
  }
  return null;
}

/** The fingerprint a Kallido memo commits to: `kallido:v1:<hash>` optionally followed by `|…`. */
export function memoHash(memo: string): string | null {
  const match = /^kallido:v1:([0-9a-f]{64})(?:\||$)/.exec(memo);
  return match ? match[1] : null;
}

const short = (value: string) => (value.length > 14 ? `${value.slice(0, 6)}…${value.slice(-6)}` : value);

export function inspect(tx: RpcTransaction | null, status: string | null, expected: Expected): LedgerCheckResult {
  const steps: CheckStep[] = [];
  if (!tx) {
    steps.push({ id: "found", label: "Transaction found", state: "bad", detail: "The node has no transaction with this signature." });
    return { steps, verdict: "bad", memo: null, slot: null, blockTime: null };
  }
  const when = tx.blockTime ? new Date(tx.blockTime * 1000).toISOString().replace(".000Z", "Z") : "time not reported";
  steps.push({ id: "found", label: "Transaction found", state: "ok", detail: `Slot ${tx.slot.toLocaleString("en-US")} · ${when}` });

  const failed = tx.meta?.err != null;
  steps.push({ id: "succeeded", label: "Executed without errors", state: failed ? "bad" : "ok",
    detail: failed ? "Solana reports this transaction as failed." : "The memo instruction ran and was kept in the block." });

  const memo = memoOf(tx, expected.memoProgram);
  const committed = memo ? memoHash(memo) : null;
  const matches = committed === expected.hash.toLowerCase();
  steps.push({ id: "memo", label: "Memo carries this fingerprint", state: matches ? "ok" : "bad",
    detail: !memo ? "No memo instruction in this transaction." : matches ? `kallido:v1:${short(committed!)} equals the record hash.` : "The memo commits to a different fingerprint." });

  const signer = tx.transaction.message.accountKeys[0] ?? null;
  steps.push(!expected.signer
    ? { id: "signer", label: "Signed by Kallido", state: "unknown", detail: `Signed by ${signer ? short(signer) : "an unknown key"}; this deployment publishes no signer to compare.` }
    : { id: "signer", label: "Signed by Kallido", state: signer === expected.signer ? "ok" : "bad",
      detail: signer === expected.signer ? `Signer ${short(signer)} is the published Kallido key.` : `Signer ${signer ? short(signer) : "unknown"} is not the published Kallido key.` });

  steps.push({ id: "finality", label: "Final on Solana",
    state: status === "finalized" ? "ok" : "unknown",
    detail: status === "finalized" ? "Finalized: this block can no longer be rolled back."
      : status === "confirmed" ? "Confirmed by a supermajority; finalization follows in about 13 seconds."
      : "The node did not report a commitment level." });

  const verdict: CheckState = steps.some((s) => s.state === "bad") ? "bad" : steps.every((s) => s.state === "ok") ? "ok" : "unknown";
  return { steps, verdict, memo, slot: tx.slot, blockTime: tx.blockTime };
}

async function rpc<T>(url: string, method: string, params: unknown[], signal?: AbortSignal): Promise<T> {
  const res = await fetch(url, { method: "POST", signal, headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
  if (!res.ok) throw new Error(`RPC answered HTTP ${res.status}`);
  const body = await res.json();
  if (body.error) throw new Error(body.error.message || "RPC error");
  return body.result as T;
}

export async function checkOnLedger(rpcUrl: string, signature: string, expected: Expected, signal?: AbortSignal): Promise<LedgerCheckResult> {
  const [tx, statuses] = await Promise.all([
    rpc<RpcTransaction | null>(rpcUrl, "getTransaction", [signature, { encoding: "json", commitment: "confirmed", maxSupportedTransactionVersion: 0 }], signal),
    rpc<{ value: ({ confirmationStatus?: string } | null)[] }>(rpcUrl, "getSignatureStatuses", [[signature], { searchTransactionHistory: true }], signal),
  ]);
  return inspect(tx, statuses?.value?.[0]?.confirmationStatus ?? null, expected);
}

import { logger } from "./logger";
import { getRpc, isSolanaAddress, isTransactionSignature } from "./solana";

export interface VerificationResult {
  verified: boolean;
  error?: string;
  status?: string;
  receiver?: string;
  sender?: string;
  value?: string;
  data?: string;
  blockNumber?: string;
  timestamp?: number;
}

export interface VerifyOptions {
  /** SPL mint address; when set, the payment must be a token transfer of this mint. */
  tokenAddress?: string;
}

type TokenBalance = { accountIndex: number; mint: string; owner?: string; uiTokenAmount: { amount: string } };
type ParsedKey = string | { pubkey: string; signer?: boolean };
type ParsedTransaction = {
  slot: bigint | number;
  blockTime: bigint | number | null;
  meta: {
    err: unknown;
    preBalances: (bigint | number)[];
    postBalances: (bigint | number)[];
    preTokenBalances?: TokenBalance[];
    postTokenBalances?: TokenBalance[];
    logMessages?: string[];
  } | null;
  transaction: { message: { accountKeys: ParsedKey[] } };
};

const keyOf = (k: ParsedKey) => (typeof k === "string" ? k : k.pubkey);

/** Net change of `mint` held by token accounts owned by `owner` within one transaction. */
export function tokenDelta(meta: NonNullable<ParsedTransaction["meta"]>, mint: string, owner: string): bigint {
  const sum = (rows: TokenBalance[] | undefined) => (rows ?? [])
    .filter((b) => b.mint === mint && b.owner === owner)
    .reduce((total, b) => total + BigInt(b.uiTokenAmount.amount), 0n);
  return sum(meta.postTokenBalances) - sum(meta.preTokenBalances);
}

export async function verifyTransactionOnChain(
  txHash: string,
  expectedReceiver: string,
  expectedMinValue: string,
  options: VerifyOptions = {},
): Promise<VerificationResult> {
  if (!isTransactionSignature(txHash)) {
    return { verified: false, error: "Transaction not found on blockchain" };
  }
  const rpc = getRpc();
  try {
    const { value: [status] } = await rpc.getSignatureStatuses([txHash as never], { searchTransactionHistory: true }).send();
    if (!status) return { verified: false, error: "Transaction not found on blockchain" };
    if (status.err === null && status.confirmationStatus === "processed") {
      return { verified: false, error: "pending", status: "pending" };
    }

    const tx = await rpc.getTransaction(txHash as never, {
      commitment: "confirmed",
      encoding: "jsonParsed",
      maxSupportedTransactionVersion: 0,
    }).send() as unknown as ParsedTransaction | null;
    if (!tx || !tx.meta) return { verified: false, error: "pending", status: "pending" };

    const keys = tx.transaction.message.accountKeys.map(keyOf);
    const sender = keys[0];
    const base = {
      sender,
      blockNumber: String(tx.slot),
      timestamp: tx.blockTime === null ? undefined : Number(tx.blockTime),
    };

    if (tx.meta.err) {
      return { verified: false, error: `Transaction failed on chain: ${JSON.stringify(tx.meta.err)}`, status: "failed", ...base };
    }

    const expectedValue = BigInt(expectedMinValue || "0");

    if (options.tokenAddress) {
      if (!isSolanaAddress(options.tokenAddress) || !isSolanaAddress(expectedReceiver)) {
        return { verified: false, error: "Server misconfiguration: invalid token or receiver address", status: "success", ...base };
      }
      const paid = tokenDelta(tx.meta, options.tokenAddress, expectedReceiver);
      if (paid <= 0n) {
        return { verified: false, error: `No token transfer to ${expectedReceiver} found in transaction`, status: "success", receiver: expectedReceiver, value: "0", ...base };
      }
      if (paid < expectedValue) {
        return { verified: false, error: `Insufficient payment: expected ${expectedValue}, got ${paid}`, status: "success", receiver: expectedReceiver, value: paid.toString(), ...base };
      }
      logger.info("Token payment verified on-chain", { component: "verifyTransaction", txHash, paid: paid.toString() });
      return { verified: true, status: "success", receiver: expectedReceiver, value: paid.toString(), ...base };
    }

    const index = keys.indexOf(expectedReceiver);
    if (index < 0) {
      return { verified: false, error: `Transaction receiver mismatch: expected ${expectedReceiver}`, status: "success", ...base };
    }
    const received = BigInt(tx.meta.postBalances[index]) - BigInt(tx.meta.preBalances[index]);
    if (received <= 0n || received < expectedValue) {
      return { verified: false, error: `Insufficient payment: expected ${expectedValue}, got ${received > 0n ? received : 0n}`, status: "success", receiver: expectedReceiver, value: String(received > 0n ? received : 0n), ...base };
    }
    logger.info("Transaction verified successfully on-chain", { component: "verifyTransaction", txHash, sender, receiver: expectedReceiver, value: received.toString() });
    return { verified: true, status: "success", receiver: expectedReceiver, value: received.toString(), ...base };
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    logger.error("Transaction verification error", { component: "verifyTransaction", txHash, error: message });
    return { verified: false, error: `Verification failed: ${message}` };
  }
}

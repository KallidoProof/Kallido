import { vi } from "vitest";
import bs58 from "bs58";
import { resetSolanaClientsForTests } from "../../server/solana";
import { createWallet } from "../support";

export const operator = createWallet();
export const stranger = createWallet();
export const endpoint = "https://rpc.example.invalid";
const MEMO = "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr";
type Query = { id: number; method: string; params: unknown[] };

/** Routes every RPC call through `reply`; the configured operator is `operator`. */
export function network(reply: (method: string, params: unknown[]) => unknown) {
  vi.stubEnv("SOLANA_CLUSTER", "devnet");
  vi.stubEnv("SOLANA_RPC_URL", endpoint);
  vi.stubEnv("SOLANA_COMMITMENT", "confirmed");
  vi.stubEnv("KALLIDO_OPERATOR_SECRET_KEY", JSON.stringify([...operator.secretKey]));
  resetSolanaClientsForTests();
  const transport = vi.fn(async (_url: unknown, init: RequestInit) => {
    const req: Query | Query[] = JSON.parse(String(init.body));
    async function answer({ method, params, id }: Query) {
      const result = await reply(method, params);
      return { id, jsonrpc: "2.0", result: result ?? null };
    }
    return Response.json(Array.isArray(req) ? await Promise.all(req.map(answer)) : await answer(req));
  });
  vi.stubGlobal("fetch", transport);
  return transport;
}
export function clearNetwork() {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  resetSolanaClientsForTests();
}

export function status(state: "processed" | "confirmed" | "finalized" | null, failed = false) {
  return { context: { slot: 90 }, value: [state && { slot: 82, confirmations: null, err: failed ? { InstructionError: [0, "Custom"] } : null, confirmationStatus: state }] };
}

/** A landed memo transaction in `json` encoding, signed by `signer`. */
export function memoTransaction(signature: string, memo: string, signer = operator.address, failed = false) {
  return {
    slot: 82, blockTime: 1_800_000_000, version: 0,
    meta: { err: failed ? { InstructionError: [0, "Custom"] } : null, fee: 5000, preBalances: [1, 1], postBalances: [1, 1],
      preTokenBalances: [], postTokenBalances: [], logMessages: [], loadedAddresses: { writable: [], readonly: [] } },
    transaction: {
      signatures: [signature],
      message: {
        accountKeys: [signer, MEMO],
        header: { numRequiredSignatures: 1, numReadonlySignedAccounts: 0, numReadonlyUnsignedAccounts: 1 },
        recentBlockhash: bs58.encode(Buffer.alloc(32, 7)),
        instructions: [{ programIdIndex: 1, accounts: [0], data: bs58.encode(Buffer.from(memo, "utf8")) }],
      },
    },
  };
}

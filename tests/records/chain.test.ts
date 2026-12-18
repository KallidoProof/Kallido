import { afterEach, expect, it } from "vitest";
import { lookupRecordFinality, lookupRecordFinalityDetails, publicRecordStatus } from "../../server/finality";
import { digest, txHash } from "../support";
import { clearNetwork, memoTransaction, network, status, stranger } from "./rpc";

afterEach(clearNetwork);
const hash = digest();
const tx = txHash();
const memo = (h = hash) => `kallido:v1:${h}|name:ticket`;
const lookup = () => lookupRecordFinalityDetails(tx, hash);

it("distinguishes malformed references from absent transactions and RPC outages", async () => {
  const calls = network(() => status(null));
  for (const value of [null, hash]) {
    const report = await lookupRecordFinalityDetails(value, hash);
    expect(report.reason).toBe(value ? "invalid_tx" : "tx_missing");
  }
  expect(calls).not.toHaveBeenCalled();
  expect(await lookup()).toMatchObject({ result: "missing", reason: "transaction_not_found" });
  expect(await lookupRecordFinality(tx, hash, "api_key")).toBe("pending");
  calls.mockRejectedValue(new Error("offline"));
  expect(await lookup()).toMatchObject({ result: "unavailable", reason: "chain_api_unavailable" });
});

it("requires a successful transaction carrying the matching memo signed by the operator", async () => {
  const cases = [
    [memoTransaction(tx, memo(digest())), "record_payload_mismatch"],
    [memoTransaction(tx, memo(), stranger.address), "record_signer_mismatch"],
    [memoTransaction(tx, memo(), undefined, true), "transaction_failed_on_chain"],
  ] as const;
  for (const [body, reason] of cases) {
    network((method) => method === "getSignatureStatuses" ? status("confirmed") : body);
    const details = await lookup();
    expect(details).toMatchObject({ result: "failed", reason });
  }
  network((method) => method === "getSignatureStatuses" ? status("confirmed") : memoTransaction(tx, memo()));
  expect(await lookup()).toMatchObject({ result: "confirmed", evidence: { slot: 82, blockTime: 1_800_000_000,
    source: "solana-rpc", chainId: "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1", commitment: "confirmed",
    payload: memo(), payloadValidation: "matched", payloadMatches: true } });
  for (const txHashValue of [tx, hash]) {
    expect(publicRecordStatus({ chainStatus: "confirmed", txHash: txHashValue, finalizedAt: new Date() }))
      .toBe(txHashValue === tx ? "final" : "pending");
  }
});

it("waits for the requested commitment and for the transaction to be indexed", async () => {
  let state: "processed" | "confirmed" = "processed";
  let indexed = false;
  network((method) => method === "getSignatureStatuses" ? status(state) : indexed ? memoTransaction(tx, memo()) : null);
  expect(await lookup()).toMatchObject({ result: "pending", reason: "not_confirmed" });
  state = "confirmed";
  expect(await lookup()).toMatchObject({ result: "pending", reason: "transaction_not_indexed" });
  indexed = true;
  expect((await lookup()).result).toBe("confirmed");
});

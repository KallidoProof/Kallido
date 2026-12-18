import {
  address, appendTransactionMessageInstructions, createKeyPairSignerFromBytes, createTransactionMessage,
  getBase64EncodedWireTransaction, pipe, setTransactionMessageFeePayerSigner,
  setTransactionMessageLifetimeUsingBlockhash, signTransactionMessageWithSigners,
} from "@solana/kit";
import { findAssociatedTokenPda, getCreateAssociatedTokenIdempotentInstruction, getTransferCheckedInstruction } from "@solana-program/token";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import * as solana from "../../server/solana";
import { broadcastSignedTransaction, computeOnchainPayloadBytes, recordOnBlockchain, verifyTransaction } from "../../server/blockchain";
import { lookupRecordFinality, lookupRecordFinalityDetails, publicRecordStatus } from "../../server/finality";
import { verifyTransactionOnChain } from "../../server/verifyTransaction";
import * as prices from "../../server/kallidoPrice";
import { createWallet, digest, txHash } from "../support";

/** Runs against scripts/solana-devnode.mjs (or solana-test-validator); skipped without SOLANA_IT_RPC. */
const rpc = process.env.SOLANA_IT_RPC;
const TOKEN_2022 = "TokenzQdBNbLqP5VEhdkAS5EPFLC1PHnBqCXEpPxuEb";

describe.skipIf(!rpc)("local Solana node", () => {
  const operator = createWallet();
  const payer = createWallet();
  const call = async (method: string, params: unknown[] = []) => {
    const r = await fetch(rpc!, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
    const body = await r.json();
    if (body.error) throw new Error(body.error.message);
    return body.result;
  };
  async function settled(signature: string, wanted = "finalized") {
    for (let i = 0; i < 100; i++) {
      const { value: [status] } = await call("getSignatureStatuses", [[signature]]);
      if (status?.confirmationStatus === wanted) return status;
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error("transaction did not settle: " + signature);
  }

  beforeAll(async () => {
    expect(["localhost", "127.0.0.1", "[::1]"]).toContain(new URL(rpc!).hostname);
    vi.stubEnv("SOLANA_CLUSTER", "localnet");
    vi.stubEnv("SOLANA_RPC_URL", rpc);
    vi.stubEnv("SOLANA_COMMITMENT", "finalized");
    vi.stubEnv("SOLANA_EXPLORER_URL", "https://explorer.example.test");
    vi.stubEnv("KALLIDO_OPERATOR_SECRET_KEY", JSON.stringify([...operator.secretKey]));
    solana.resetSolanaClientsForTests();
    for (const wallet of [operator, payer]) await call("requestAirdrop", [wallet.address, 2_000_000_000]);
  });

  afterAll(() => {
    vi.unstubAllEnvs();
    solana.resetSolanaClientsForTests();
    prices.clearPriceSamplesForTests();
  });

  it("links a memo transaction, its signer and finality to one digest", async () => {
    const hash = digest();
    const memo = `kallido:v1:${hash}|name:lot.csv|author:dispatch`;
    expect(computeOnchainPayloadBytes(hash, "lot.csv", "dispatch")).toBe(Buffer.byteLength("name:lot.csv|author:dispatch"));
    const { transactionHash: tx, transactionUrl } = await recordOnBlockchain(hash, "lot.csv", "dispatch");
    expect(solana.isTransactionSignature(tx)).toBe(true);
    expect(transactionUrl).toMatch(new RegExp(`^https://explorer\\.example\\.test/tx/${tx}\\?cluster=custom`));
    await settled(tx);
    expect((await verifyTransaction(tx)).success).toBe(true);
    expect(await lookupRecordFinalityDetails(tx, hash)).toMatchObject({ result: "confirmed",
      evidence: { payload: memo, payloadMatches: true, signer: operator.address, chainId: "solana:localnet", commitment: "finalized" } });
    expect(await lookupRecordFinality(tx, hash, "web")).toBe("confirmed");
    expect(publicRecordStatus({ chainStatus: "confirmed", finalizedAt: new Date(), txHash: tx })).toBe("final");
    expect(await lookupRecordFinalityDetails(tx, digest())).toMatchObject({ result: "failed", reason: "record_payload_mismatch" });
    expect((await lookupRecordFinalityDetails(txHash(), hash)).result).toBe("missing");
    const before = (await call("getBalance", [operator.address])).value;
    for (const [value, name, code] of [["bad", "", "hash_invalid"], [digest(), "é".repeat(256), "payload_too_large"]]) {
      await expect(recordOnBlockchain(value, name)).rejects.toMatchObject({ name: "BlockchainValidationError", code });
    }
    expect((await call("getBalance", [operator.address])).value).toBe(before);
  });

  it("sends consecutive records without any nonce bookkeeping", async () => {
    const sent = [];
    for (let i = 0; i < 3; i++) sent.push((await recordOnBlockchain(digest())).transactionHash);
    expect(new Set(sent).size).toBe(3);
    for (const tx of sent) expect((await settled(tx)).err).toBeNull();
  });

  it("checks a Token-2022 payment's receiver and amount after broadcasting signed bytes", async () => {
    const mint = createWallet().address;
    await call("devnode_createMint", [mint, 6, TOKEN_2022]);
    await call("devnode_mintTo", [payer.address, mint, 50_000_000]);
    const signer = await createKeyPairSignerFromBytes(payer.secretKey);
    const tokenProgram = address(TOKEN_2022);
    const [source] = await findAssociatedTokenPda({ owner: signer.address, mint: address(mint), tokenProgram });
    const [destination] = await findAssociatedTokenPda({ owner: address(operator.address), mint: address(mint), tokenProgram });
    const { value: blockhash } = await call("getLatestBlockhash");
    const amount = 17_000_000n;
    const signed = await signTransactionMessageWithSigners(pipe(
      createTransactionMessage({ version: 0 }),
      (m) => setTransactionMessageFeePayerSigner(signer, m),
      (m) => setTransactionMessageLifetimeUsingBlockhash({ blockhash: blockhash.blockhash, lastValidBlockHeight: BigInt(blockhash.lastValidBlockHeight) }, m),
      (m) => appendTransactionMessageInstructions([
        getCreateAssociatedTokenIdempotentInstruction({ payer: signer, ata: destination, owner: address(operator.address), mint: address(mint), tokenProgram }),
        getTransferCheckedInstruction({ source, mint: address(mint), destination, authority: signer, amount, decimals: 6 }, { programAddress: tokenProgram }),
      ], m),
    ));
    const payment = await broadcastSignedTransaction(getBase64EncodedWireTransaction(signed));
    await settled(payment.txHash, "confirmed");
    const check = (to: string, minimum: bigint) => verifyTransactionOnChain(payment.txHash, to, String(minimum), { tokenAddress: mint });
    expect(await check(operator.address, amount)).toMatchObject({ verified: true, sender: payer.address });
    expect(await check(operator.address, amount + 1n)).toMatchObject({ verified: false, error: expect.stringMatching(/Insufficient payment/) });
    expect((await check(payer.address, amount)).verified).toBe(false);
    expect((await verifyTransactionOnChain(txHash(), operator.address, "0")).error).toMatch(/not found on blockchain/);
    await expect(broadcastSignedTransaction({ raw: "not base64!" })).rejects.toThrow(/base64 signed transaction/);
  });

  it("prices a record from a pump.fun bonding curve", async () => {
    const mint = createWallet().address;
    await call("devnode_createMint", [mint, 6, TOKEN_2022]);
    // 30 SOL against 1,000,000,000 tokens: 3e-8 SOL per token.
    await call("devnode_setBondingCurve", [mint, 30_000_000_000, 1_000_000_000_000_000]);
    vi.stubEnv("KALLIDO_MINT", mint);
    vi.stubEnv("KALLIDO_PRICE_MODE", "pump");
    vi.stubEnv("KALLIDO_TWAP_MIN_SAMPLES", "3");
    prices.setQuoteUsdFetcherForTests(async () => 200);
    prices.clearPriceSamplesForTests();
    for (let i = 0; i < 3; i++) prices.recordPriceSample(await prices.readSpotPriceInSol());
    expect(await prices.getKallidoDecimals()).toBe(6);
    expect(await prices.getKallidoTokenProgram()).toBe(TOKEN_2022);
    const quote = await prices.quoteKallido(0.01);
    expect(quote.mode).toBe("pump");
    // $0.01 / (3e-8 SOL × $200) ≈ 1666.67 KALLIDO
    expect(Number(quote.amountBaseUnits) / 1e6).toBeCloseTo(1666.67, 1);
  });
});

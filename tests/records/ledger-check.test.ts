import bs58 from "bs58";
import { describe, expect, it } from "vitest";
import { inspect, memoHash } from "../../client/src/lib/ledgerCheck";
import { createWallet, digest } from "../support";

const MEMO = "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr";
const operator = createWallet().address;

function tx(memo: string | null, { signer = operator, err = null as unknown } = {}) {
  const keys = [signer, MEMO];
  return {
    slot: 312_400_118, blockTime: 1_765_000_000, meta: { err },
    transaction: { message: { accountKeys: keys,
      instructions: memo === null ? [] : [{ programIdIndex: 1, data: bs58.encode(Buffer.from(memo, "utf8")) }] } },
  };
}
const states = (r: ReturnType<typeof inspect>) => Object.fromEntries(r.steps.map((s) => [s.id, s.state]));

describe("browser ledger check", () => {
  const hash = digest();
  const expected = { hash, signer: operator, memoProgram: MEMO };

  it("verifies a finalized memo signed by the operator", () => {
    const result = inspect(tx(`kallido:v1:${hash}|name:plan.md|author:desk`), "finalized", expected);
    expect(states(result)).toEqual({ found: "ok", succeeded: "ok", memo: "ok", signer: "ok", finality: "ok" });
    expect(result).toMatchObject({ verdict: "ok", slot: 312_400_118, memo: `kallido:v1:${hash}|name:plan.md|author:desk` });
  });

  it("leaves the verdict open until the block is finalized", () => {
    expect(inspect(tx(`kallido:v1:${hash}`), "confirmed", expected).verdict).toBe("unknown");
  });

  it("rejects another fingerprint, another signer, a failed transaction or no memo", () => {
    expect(states(inspect(tx(`kallido:v1:${digest()}`), "finalized", expected)).memo).toBe("bad");
    expect(states(inspect(tx(`kallido:v1:${hash}`, { signer: createWallet().address }), "finalized", expected)).signer).toBe("bad");
    expect(states(inspect(tx(`kallido:v1:${hash}`, { err: { InstructionError: [0, "Custom"] } }), "finalized", expected)).succeeded).toBe("bad");
    expect(inspect(tx(null), "finalized", expected)).toMatchObject({ verdict: "bad", memo: null });
    expect(inspect(null, null, expected)).toMatchObject({ verdict: "bad", steps: [{ id: "found", state: "bad" }] });
  });

  it("accepts only the exact v1 prefix and a full lowercase digest", () => {
    expect(memoHash(`kallido:v1:${hash}`)).toBe(hash);
    expect(memoHash(`kallido:v1:${hash}|name:x`)).toBe(hash);
    for (const memo of [`kallido:v1:${hash}x`, `kallido:v2:${hash}`, `xkallido:v1:${hash}`, `kallido:v1:${hash.toUpperCase()}`]) {
      expect(memoHash(memo)).toBeNull();
    }
  });

  it("reports the signer as unchecked when no signer is published", () => {
    const result = inspect(tx(`kallido:v1:${hash}`), "finalized", { ...expected, signer: null });
    expect(states(result).signer).toBe("unknown");
    expect(result.verdict).toBe("unknown");
  });
});

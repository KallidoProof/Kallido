import { afterEach, expect, it, vi } from "vitest";
import bs58 from "bs58";
import * as rate from "../../server/kallidoPrice";
import { walletAddress } from "../support";
import { clearNetwork, network } from "./rpc";

afterEach(() => {
  rate.clearPriceSamplesForTests();
  clearNetwork();
});

it("rounds fractions up even at small rates and bounds the tolerance", () => {
  const unit = 10n ** 18n;
  for (const n of [2n, 3n, 17n]) {
    expect(rate.usdToBaseUnits(0.01, Number(n) / 1e9, 18)).toBe((unit * 10000000n + n - 1n) / n);
  }
  expect(rate.usdToBaseUnits(0.01, 0.005, 18)).toBe(2n * unit);
  expect(() => rate.usdToBaseUnits(0.01, 0, 18)).toThrow();
  vi.stubEnv("KALLIDO_PRICE_TOLERANCE", undefined);
  expect(rate.minAcceptedBaseUnits(200n)).toBe(180n);
  vi.stubEnv("KALLIDO_PRICE_TOLERANCE", "0.8");
  expect(rate.minAcceptedBaseUnits(200n)).toBe(100n);
});

it("refuses an unset fixed price and an immature pool", async () => {
  vi.stubEnv("KALLIDO_PRICE_MODE", "fixed");
  vi.stubEnv("KALLIDO_FIXED_USD", "0.025");
  expect(await rate.getKallidoUsd()).toEqual({ mode: "fixed", kallidoUsd: 0.025 });
  vi.stubEnv("KALLIDO_FIXED_USD", "");
  await expect(rate.getKallidoUsd()).rejects.toThrow(/KALLIDO_FIXED_USD/);
  vi.stubEnv("KALLIDO_PRICE_MODE", "pump");
  vi.stubEnv("KALLIDO_TWAP_MIN_SAMPLES", "4");
  for (const price of [4, 400, 6]) rate.recordPriceSample(price);
  expect(rate.medianPriceInQuote()).toBeNull();
  await expect(rate.getKallidoUsd()).rejects.toThrow(/warming up/);
  rate.recordPriceSample(3);
  expect(rate.medianPriceInQuote()).toEqual({ price: 5, samples: 4 });
});

function curve(virtualSol: bigint, virtualToken: bigint, complete = false) {
  const data = Buffer.alloc(81);
  data.writeBigUInt64LE(virtualToken, 8);
  data.writeBigUInt64LE(virtualSol, 16);
  data.writeBigUInt64LE(virtualToken, 24);
  data.writeBigUInt64LE(virtualSol, 32);
  data.writeBigUInt64LE(10n ** 15n, 40);
  data[48] = complete ? 1 : 0;
  return data;
}

function poolAccount(mint: string, baseVault: string, quoteVault: string) {
  const data = Buffer.alloc(211);
  data.set(bs58.decode(mint), 43);
  data.set(bs58.decode("So11111111111111111111111111111111111111112"), 75);
  data.set(bs58.decode(baseVault), 139);
  data.set(bs58.decode(quoteVault), 171);
  return data;
}

it("reads the pump.fun curve, then the PumpSwap pool after graduation, and quotes in base units", async () => {
  const mint = walletAddress();
  const pool = walletAddress();
  const [baseVault, quoteVault] = [walletAddress(), walletAddress()];
  const curveAddress = await rate.bondingCurveAddress(mint as never);
  let graduated = false;
  const reads: string[] = [];
  network((method, params) => {
    const key = String(params[0]);
    reads.push(method + ":" + key);
    if (method === "getAccountInfo" && key === mint) {
      return { context: { slot: 1 }, value: { owner: "TokenzQdBNbLqP5VEhdkAS5EPFLC1PHnBqCXEpPxuEb", lamports: 1, executable: false, rentEpoch: 0, space: 82,
        data: { program: "spl-token-2022", parsed: { type: "mint", info: { decimals: 6 } }, space: 82 } } };
    }
    const bytes = key === curveAddress ? curve(30n * 10n ** 9n, 10n ** 15n, graduated) : key === pool ? poolAccount(mint, baseVault, quoteVault) : null;
    if (method === "getAccountInfo") {
      return { context: { slot: 1 }, value: bytes && { owner: rate.PUMP_PROGRAM_ID, lamports: 1, executable: false, rentEpoch: 0, space: bytes.length, data: [bytes.toString("base64"), "base64"] } };
    }
    if (method === "getTokenAccountBalance") {
      const [amount, decimals] = key === baseVault ? ["200000000000000", 6] : ["40000000000", 9];
      return { context: { slot: 1 }, value: { amount, decimals, uiAmount: null, uiAmountString: "" } };
    }
    throw new Error(method);
  });
  vi.stubEnv("KALLIDO_MINT", mint);
  vi.stubEnv("KALLIDO_TWAP_MIN_SAMPLES", "3");
  vi.stubEnv("KALLIDO_PRICE_MODE", "pump");
  rate.setQuoteUsdFetcherForTests(async () => 150);
  for (let i = 0; i < 3; i++) {
    const spot = await rate.readSpotPriceInSol();
    // 30 SOL of virtual reserves against 1,000,000,000 tokens.
    expect(spot).toBeCloseTo(3e-8, 15);
    rate.recordPriceSample(spot);
  }
  expect(reads).toContain("getAccountInfo:" + curveAddress);
  expect(await rate.getKallidoDecimals()).toBe(6);
  expect(await rate.getKallidoTokenProgram()).toBe("TokenzQdBNbLqP5VEhdkAS5EPFLC1PHnBqCXEpPxuEb");
  const quote = await rate.quoteKallido(0.01);
  expect(quote.mode).toBe("pump");
  // $0.01 / (3e-8 SOL × $150) = 2222.2… KALLIDO, rounded up to whole base units.
  expect(Number(quote.amountBaseUnits) / 1e6).toBeCloseTo(2222.2223, 3);

  graduated = true;
  await expect(rate.readSpotPriceInSol()).rejects.toThrow(/KALLIDO_PUMPSWAP_POOL/);
  vi.stubEnv("KALLIDO_PUMPSWAP_POOL", pool);
  // 40 SOL against 200,000,000 KALLIDO in the pool vaults.
  expect(await rate.readSpotPriceInSol()).toBeCloseTo(2e-7, 15);
  vi.stubEnv("KALLIDO_PUMPSWAP_POOL", walletAddress());
  await expect(rate.readSpotPriceInSol()).rejects.toThrow(/pool not found/);
});

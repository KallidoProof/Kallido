import { address, getAddressEncoder, getBase58Decoder, getProgramDerivedAddress, type Address } from "@solana/kit";
import { getRpc, isSolanaAddress } from "./solana";
import { logger } from "./logger";

/** pump.fun launch program (bonding curve) and its AMM for graduated tokens. */
export const PUMP_PROGRAM_ID = "6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P";
export const PUMP_AMM_PROGRAM_ID = "pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA";
const SOL_DECIMALS = 9;

export type KallidoPriceMode = "pump" | "fixed";

export function getKallidoTokenAddress(): Address | null {
  const a = process.env.KALLIDO_MINT;
  return a && isSolanaAddress(a) ? address(a) : null;
}

export function getKallidoPriceMode(): KallidoPriceMode {
  if (process.env.KALLIDO_PRICE_MODE === "fixed") return "fixed";
  if (process.env.KALLIDO_PRICE_MODE === "pump") return "pump";
  return getKallidoTokenAddress() && !process.env.KALLIDO_FIXED_USD ? "pump" : "fixed";
}

let mintCache: { mint: string; decimals: number; program: string } | null = null;

async function readMint(): Promise<{ decimals: number; program: string }> {
  const mint = getKallidoTokenAddress();
  if (!mint) throw new Error("KALLIDO_MINT not configured");
  if (mintCache?.mint === mint) return mintCache;
  const { value } = await getRpc().getAccountInfo(mint, { encoding: "jsonParsed" }).send();
  const decimals = (value?.data as { parsed?: { info?: { decimals?: number } } } | undefined)?.parsed?.info?.decimals;
  if (typeof decimals !== "number" || !value) throw new Error("KALLIDO_MINT is not an SPL mint");
  mintCache = { mint, decimals, program: value.owner };
  return mintCache;
}

export async function getKallidoDecimals(): Promise<number> {
  return (await readMint()).decimals;
}

/** Token program that owns the mint: pump.fun issues Token-2022 mints, older tokens use the classic program. */
export async function getKallidoTokenProgram(): Promise<string> {
  return (await readMint()).program;
}

export async function bondingCurveAddress(mint: Address): Promise<Address> {
  const [pda] = await getProgramDerivedAddress({
    programAddress: address(PUMP_PROGRAM_ID),
    seeds: ["bonding-curve", getAddressEncoder().encode(mint)],
  });
  return pda;
}

export interface BondingCurveState {
  virtualTokenReserves: bigint;
  virtualSolReserves: bigint;
  realTokenReserves: bigint;
  realSolReserves: bigint;
  tokenTotalSupply: bigint;
  complete: boolean;
}

/** Layout: 8-byte discriminator, five u64 reserves/supply fields, then the `complete` flag. */
export function decodeBondingCurve(data: Uint8Array): BondingCurveState {
  if (data.length < 49) throw new Error("bonding curve account too short");
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const u64 = (offset: number) => view.getBigUint64(offset, true);
  return {
    virtualTokenReserves: u64(8),
    virtualSolReserves: u64(16),
    realTokenReserves: u64(24),
    realSolReserves: u64(32),
    tokenTotalSupply: u64(40),
    complete: data[48] === 1,
  };
}

/** SOL per whole token implied by the curve's virtual reserves. */
export function curvePriceInSol(state: BondingCurveState, tokenDecimals: number): number {
  if (state.virtualTokenReserves === 0n) throw new Error("bonding curve has no token reserves");
  const sol = Number(state.virtualSolReserves) / 10 ** SOL_DECIMALS;
  const tokens = Number(state.virtualTokenReserves) / 10 ** tokenDecimals;
  return sol / tokens;
}

/** PumpSwap pool: discriminator(8) bump(1) index(2) creator(32) base_mint(32) quote_mint(32) lp_mint(32) base_vault(32) quote_vault(32). */
export function decodePoolVaults(data: Uint8Array): { baseMint: string; quoteMint: string; baseVault: string; quoteVault: string } {
  if (data.length < 203) throw new Error("pool account too short");
  const read = (offset: number) => getBase58Decoder().decode(data.subarray(offset, offset + 32));
  return { baseMint: read(43), quoteMint: read(75), baseVault: read(139), quoteVault: read(171) };
}

async function accountBytes(account: Address): Promise<Uint8Array | null> {
  const { value } = await getRpc().getAccountInfo(account, { encoding: "base64" }).send();
  if (!value) return null;
  return Uint8Array.from(Buffer.from((value.data as [string, string])[0], "base64"));
}

async function poolPriceInSol(pool: Address, mint: Address): Promise<number> {
  const data = await accountBytes(pool);
  if (!data) throw new Error("PumpSwap pool not found");
  const vaults = decodePoolVaults(data);
  if (vaults.baseMint !== mint) throw new Error("PumpSwap pool does not trade KALLIDO as its base token");
  const rpc = getRpc();
  const [base, quote] = await Promise.all([
    rpc.getTokenAccountBalance(address(vaults.baseVault)).send(),
    rpc.getTokenAccountBalance(address(vaults.quoteVault)).send(),
  ]);
  const baseUi = Number(base.value.amount) / 10 ** base.value.decimals;
  const quoteUi = Number(quote.value.amount) / 10 ** quote.value.decimals;
  if (!(baseUi > 0)) throw new Error("PumpSwap pool has no KALLIDO liquidity");
  return quoteUi / baseUi;
}

/** Spot KALLIDO price in SOL: the bonding curve while trading on pump.fun, the PumpSwap pool after graduation. */
export async function readSpotPriceInSol(): Promise<number> {
  const mint = getKallidoTokenAddress();
  if (!mint) throw new Error("KALLIDO_MINT not configured");
  const pool = process.env.KALLIDO_PUMPSWAP_POOL;
  const curveData = await accountBytes(await bondingCurveAddress(mint));
  if (curveData) {
    const curve = decodeBondingCurve(curveData);
    if (!curve.complete) return curvePriceInSol(curve, await getKallidoDecimals());
  }
  if (pool && isSolanaAddress(pool)) return poolPriceInSol(address(pool), mint);
  throw new Error(curveData ? "KALLIDO graduated from the bonding curve; set KALLIDO_PUMPSWAP_POOL" : "KALLIDO bonding curve not found");
}

let solUsdCache: { usd: number; at: number } | null = null;
let solUsdFetcher: () => Promise<number> = async () => {
  const r = await fetch("https://api.coingecko.com/api/v3/simple/price?ids=solana&vs_currencies=usd", { signal: AbortSignal.timeout(5000) });
  if (!r.ok) throw new Error(`CoinGecko HTTP ${r.status}`);
  const usd = (await r.json())?.solana?.usd;
  if (typeof usd !== "number" || !(usd > 0)) throw new Error("invalid CoinGecko price");
  return usd;
};

export function setQuoteUsdFetcherForTests(fn: () => Promise<number>) {
  solUsdFetcher = fn;
  solUsdCache = null;
}

export async function getQuoteUsd(): Promise<number> {
  if (solUsdCache && Date.now() - solUsdCache.at < 5 * 60_000) return solUsdCache.usd;
  try {
    const usd = await solUsdFetcher();
    solUsdCache = { usd, at: Date.now() };
    return usd;
  } catch (e) {
    if (solUsdCache && Date.now() - solUsdCache.at < 60 * 60_000) return solUsdCache.usd;
    throw new Error(`SOL/USD price unavailable: ${(e as Error).message}`);
  }
}

type Sample = { at: number; priceInQuote: number };
const samples: Sample[] = [];
const windowMs = () => Number(process.env.KALLIDO_TWAP_WINDOW_MS) || 30 * 60_000;
const minSamples = () => Math.max(1, Number(process.env.KALLIDO_TWAP_MIN_SAMPLES) || 5);

export function recordPriceSample(priceInQuote: number, at = Date.now()) {
  if (!(priceInQuote > 0) || !Number.isFinite(priceInQuote)) return;
  samples.push({ at, priceInQuote });
  const cutoff = at - windowMs();
  while (samples.length && samples[0].at < cutoff) samples.shift();
}

export function clearPriceSamplesForTests() {
  samples.length = 0;
  mintCache = null;
}

export function medianPriceInQuote(now = Date.now()): { price: number; samples: number } | null {
  const inWindow = samples.filter((s) => s.at >= now - windowMs()).map((s) => s.priceInQuote).sort((a, b) => a - b);
  if (inWindow.length < minSamples()) return null;
  const mid = Math.floor(inWindow.length / 2);
  const price = inWindow.length % 2 ? inWindow[mid] : (inWindow[mid - 1] + inWindow[mid]) / 2;
  return { price, samples: inWindow.length };
}

let sampler: NodeJS.Timeout | null = null;
export function startKallidoPriceSampler(): void {
  if (sampler || getKallidoPriceMode() !== "pump") return;
  const every = Math.max(10_000, Number(process.env.KALLIDO_TWAP_SAMPLE_MS) || 60_000);
  const tick = async () => {
    try {
      recordPriceSample(await readSpotPriceInSol());
    } catch (e) {
      logger.warn("KALLIDO price sample failed", { component: "kallido-price", error: (e as Error).message });
    }
  };
  void tick();
  sampler = setInterval(tick, every);
  sampler.unref();
}

export interface KallidoQuote {
  priceUsd: number;
  amountBaseUnits: string;
  kallidoUsd: number;
  decimals: number;
  token: Address;
  mode: KallidoPriceMode;
  samples?: number;
}

export async function getKallidoUsd(): Promise<{ kallidoUsd: number; mode: KallidoPriceMode; samples?: number }> {
  if (getKallidoPriceMode() === "fixed") {
    const v = Number(process.env.KALLIDO_FIXED_USD);
    if (!(v > 0)) throw new Error("KALLIDO_FIXED_USD must be a positive number in fixed price mode");
    return { kallidoUsd: v, mode: "fixed" };
  }
  const m = medianPriceInQuote();
  if (!m) throw new Error("KALLIDO price warming up: not enough price samples yet");
  return { kallidoUsd: m.price * (await getQuoteUsd()), mode: "pump", samples: m.samples };
}

export async function quoteKallido(priceUsd: number): Promise<KallidoQuote> {
  const token = getKallidoTokenAddress();
  if (!token) throw new Error("KALLIDO_MINT not configured");
  const decimals = await getKallidoDecimals();
  const { kallidoUsd, mode, samples: n } = await getKallidoUsd();
  const amount = usdToBaseUnits(priceUsd, kallidoUsd, decimals);
  return { priceUsd, amountBaseUnits: amount.toString(), kallidoUsd, decimals, token, mode, samples: n };
}

export function usdToBaseUnits(priceUsd: number, kallidoUsd: number, decimals: number): bigint {
  if (!(kallidoUsd > 0) || !Number.isFinite(kallidoUsd)) throw new Error("invalid KALLIDO/USD");
  const usdFp = BigInt(Math.round(priceUsd * 1e12)) * 10n ** 6n;
  // kallidoUsd × 1e18 keeps precision for very small prices
  const rateFp = BigInt(Math.max(1, Math.round(Number(kallidoUsd.toPrecision(15)) * 1e18)));
  const num = usdFp * 10n ** BigInt(decimals);
  return (num + rateFp - 1n) / rateFp;
}

export function minAcceptedBaseUnits(quotedBaseUnits: bigint): bigint {
  const tol = Math.min(0.5, Math.max(0, Number(process.env.KALLIDO_PRICE_TOLERANCE ?? 0.1)));
  const bps = BigInt(Math.round((1 - tol) * 10_000));
  return (quotedBaseUnits * bps) / 10_000n;
}

export function getKallidoTreasury(): Address | null {
  const a = process.env.KALLIDO_TREASURY_ADDRESS;
  return a && isSolanaAddress(a) ? address(a) : null;
}

export function isKallidoPaymentConfigured(): boolean {
  return !!(getKallidoTokenAddress() && getKallidoTreasury());
}

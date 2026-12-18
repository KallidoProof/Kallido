import { getAnchorPriceUsd } from "./pricing";
import { getRpc, getUsdcMint, isTransactionSignature } from "./solana";
import { tokenDelta } from "./verifyTransaction";

export interface CreditPackage {
  id: string;
  name: string;
  description: string;
  records: number;
  price_usdc: string;
  price_usdc_raw: string;
  price_per_record: string;
}

export interface CreditPackageDefinition {
  id: string;
  name: string;
  description: string;
  records: number;
}

export const CREDIT_PACKAGES: CreditPackageDefinition[] = [
  {
    id: "starter",
    name: "Starter",
    description: "100 records — ideal for small agents or testing at scale",
    records: 100,
  },
  {
    id: "pro",
    name: "Pro",
    description: "1,000 records — for production agents with regular output",
    records: 1000,
  },
  {
    id: "business",
    name: "Business",
    description: "10,000 records — high-volume agents",
    records: 10000,
  },
];

function formatUsdc(value: number): string {
  return value.toFixed(6).replace(/\.?0+$/, "");
}

async function buildPackages(): Promise<CreditPackage[]> {
  const currentPriceUsd = await getAnchorPriceUsd();
  return CREDIT_PACKAGES.map((pkg) => {
    const totalUsd = currentPriceUsd * pkg.records;
    return {
      ...pkg,
      price_usdc: formatUsdc(totalUsd),
      price_usdc_raw: Math.round(totalUsd * 1_000_000).toString(),
      price_per_record: `$${formatUsdc(currentPriceUsd)} (current live rate; see /v1/pricing)`,
    };
  });
}

export async function getPackage(id: string): Promise<CreditPackage | null> {
  return (await buildPackages()).find((p) => p.id === id) ?? null;
}

export interface EffectiveCreditPackage extends CreditPackage {
  promo_active: boolean;
}

export async function getEffectivePackages(_totalRecords: number): Promise<EffectiveCreditPackage[]> {
  return (await buildPackages()).map((pkg) => ({ ...pkg, promo_active: false }));
}

export async function getEffectivePackage(id: string, _totalRecords: number): Promise<EffectiveCreditPackage | null> {
  return (await getEffectivePackages(0)).find((p) => p.id === id) ?? null;
}

type ParsedPayment = {
  blockTime: bigint | number | null;
  meta: Parameters<typeof tokenDelta>[0] & { err: unknown };
  transaction: { message: { accountKeys: (string | { pubkey: string; signer?: boolean })[] } };
};

/** Confirms a USDC transfer to `payTo` of at least `minAmountRaw`, signed by `fromAddress` when given. */
export async function verifyUsdcPayment(
  txHash: string,
  payTo: string,
  minAmountRaw: string,
  fromAddress?: string,
): Promise<{ valid: boolean; error?: string; txTimestamp?: Date }> {
  if (!isTransactionSignature(txHash)) return { valid: false, error: "Invalid Solana transaction signature" };
  try {
    const tx = await getRpc().getTransaction(txHash as never, {
      commitment: "confirmed", encoding: "jsonParsed", maxSupportedTransactionVersion: 0,
    }).send() as unknown as ParsedPayment | null;
    if (!tx?.meta) return { valid: false, error: "Transaction not found on Solana" };
    if (tx.meta.err) return { valid: false, error: "Transaction failed on chain" };

    const mint = getUsdcMint();
    const received = tokenDelta(tx.meta, mint, payTo);
    if (received <= 0n) return { valid: false, error: `No USDC transfer to ${payTo} found in tx` };
    if (fromAddress) {
      const signers = tx.transaction.message.accountKeys
        .filter((k) => typeof k !== "string" && k.signer)
        .map((k) => (k as { pubkey: string }).pubkey);
      if (!signers.includes(fromAddress) || tokenDelta(tx.meta, mint, fromAddress) >= 0n) {
        return { valid: false, error: `USDC sender does not match expected payer ${fromAddress}` };
      }
    }
    if (received < BigInt(minAmountRaw)) return { valid: false, error: `Insufficient USDC: expected ${minAmountRaw}, got ${received}` };
    const txTimestamp = tx.blockTime === null ? new Date() : new Date(Number(tx.blockTime) * 1000);
    return { valid: true, txTimestamp };
  } catch (err: any) {
    return { valid: false, error: `Verification error: ${err.message}` };
  }
}

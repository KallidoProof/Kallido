import { logger } from "./logger";
import { db } from "./db";
import { anchors } from "@shared/schema";
import { count, and, eq, isNull, not } from "drizzle-orm";

export const FLAT_PRICE_USD = 0.01;


let cachedTotalCount: { count: number; timestamp: number } | null = null;
const COUNT_CACHE_DURATION_MS = 60 * 1000;

export async function getTotalAnchorCount(): Promise<number> {
  if (cachedTotalCount && Date.now() - cachedTotalCount.timestamp < COUNT_CACHE_DURATION_MS) {
    return cachedTotalCount.count;
  }

  try {
    const isUnpaidAcpReservation = and(
      eq(anchors.authMethod, "commerce"),
      eq(anchors.chainStatus, "pending"),
      isNull(anchors.txHash),
    );
    const result = await db
      .select({ value: count() })
      .from(anchors)
      .where(not(isUnpaidAcpReservation!));
    const totalCount = result[0]?.value ?? 0;
    cachedTotalCount = { count: totalCount, timestamp: Date.now() };
    return totalCount;
  } catch (error) {
    logger.error("Failed to fetch total record count", { component: "pricing" });
    if (cachedTotalCount) {
      logger.info("Using cached record count as fallback", { component: "pricing" });
      return cachedTotalCount.count;
    }
    return 0;
  }
}

export async function getAnchorPriceUsd(): Promise<number> {
  return FLAT_PRICE_USD;
}

export async function getAnchorPriceKallido(): Promise<{
  priceUsd: number;
  priceKallido: string;
  kallidoUsdRate: number;
  decimals: number;
  token: string;
  priceMode: string;
}> {
  const { quoteKallido } = await import("./kallidoPrice");
  const q = await quoteKallido(FLAT_PRICE_USD);
  return { priceUsd: q.priceUsd, priceKallido: q.amountBaseUnits, kallidoUsdRate: q.kallidoUsd, decimals: q.decimals, token: q.token, priceMode: q.mode };
}

export async function getPricingInfo(): Promise<{
  current_price_usd: number;
  total_records: number;
  tiers: Array<{ min: number; max: number | null; price_usd: number }>;
  current_tier: { min: number; max: number | null; price_usd: number };
  next_tier: null;
  records_until_next_tier: null;
}> {
  const totalCount = await getTotalAnchorCount();

  return {
    current_price_usd: FLAT_PRICE_USD,
    total_records: totalCount,
    tiers: [{ min: 0, max: null, price_usd: FLAT_PRICE_USD }],
    current_tier: { min: 0, max: null, price_usd: FLAT_PRICE_USD },
    next_tier: null,
    records_until_next_tier: null,
  };
}

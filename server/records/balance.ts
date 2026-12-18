import { and, eq, gte, sql } from "drizzle-orm";
import { users } from "@shared/schema";
import { db } from "../db";

export const TRIAL_QUOTA = 10;
type Account = { userId?: string | null };

async function account(key: Account) {
  if (!key?.userId) return;
  const [row] = await db.select({
    wallet: users.walletAddress, trial: users.isTrial, quota: users.trialQuota, used: users.trialUsed,
  }).from(users).where(eq(users.id, key.userId));
  return row;
}

export async function getApiKeyOwnerWallet(key: Account) {
  return (await account(key))?.wallet || null;
}

export async function getTrialUser(key: Account) {
  const row = await account(key);
  if (!row?.trial || !key.userId) return null;
  return { isTrial: true, remaining: (row.quota || 0) - (row.used || 0), userId: key.userId };
}

export async function getUserCreditBalance(userId: string): Promise<number> {
  const [user] = await db.select({ creditBalance: users.creditBalance }).from(users).where(eq(users.id, userId));
  return user?.creditBalance ?? 0;
}

async function reserve(id: string, units: number, trial: boolean) {
  const enough = trial
    ? sql`COALESCE(trial_quota, ${TRIAL_QUOTA}) - COALESCE(trial_used, 0) >= ${units}`
    : gte(users.creditBalance, units);
  const changes = trial
    ? { trialUsed: sql`COALESCE(trial_used, 0) + ${units}` }
    : { creditBalance: sql`credit_balance - ${units}` };
  const rows = await db.update(users).set(changes)
    .where(and(eq(users.id, id), enough)).returning({ id: users.id });
  return rows.length > 0;
}

export const atomicConsumeTrialCredit = (id: string, units = 1) => reserve(id, units, true);
export const atomicConsumeCredit = (id: string, units = 1) => reserve(id, units, false);
export const refundCredit = (id: string, units = 1) => addCredits(id, units);

export async function addCredits(userId: string, amount: number): Promise<void> {
  await db.update(users)
    .set({ creditBalance: sql`credit_balance + ${amount}` })
    .where(eq(users.id, userId));
}

export async function refundTrialCredit(userId: string, count: number = 1): Promise<void> {
  await db.update(users)
    .set({ trialUsed: sql`GREATEST(0, COALESCE(trial_used, 0) - ${count})` })
    .where(eq(users.id, userId));
}

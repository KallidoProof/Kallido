import { db, pool } from "./db";
import { users, FINALITY_SNAPSHOT_VERSION } from "@shared/schema";
import { eq, sql } from "drizzle-orm";
import { mismatchWindowHours } from "./alignment-mismatch";
import { logger } from "./logger";
import { getLeaderboardRefreshHealth, recordLeaderboardRefreshFailure, recordLeaderboardRefreshSuccess, recordRankingsSnapshot, recordTrackRecordReadThroughSnapshotFailure, recordTrackRecordReadThroughSnapshotSuccess } from "./alerts";

import { computeRecordScore, getGrade, type Grade, type PublicTrackRecord } from "@shared/track-record";
export { getGrade };
export type { Grade };

export interface TrackRecord extends PublicTrackRecord {
  activeEndorsements: number;
  incidents: { minor: number; major: number; proposed: number };
}
interface Candidate {
  id: string; wallet_address: string;
  agent_name: string | null; agent_category: string | null;
  agent_description: string | null; agent_website: string | null;
}
function finalAnchor(alias: string) {
  return `${alias}.chain_status = 'confirmed' AND ${alias}.finalized_at IS NOT NULL AND ${alias}.is_public AND ${alias}.auth_method IS DISTINCT FROM 'onboarding'`;
}

export async function readEndorsementSignals(wallets: string[], now: Date) {
  const result = await pool.query<{ id: string; subject_wallet: string; endorser_wallet: string; score: number; circular: boolean }>(
    `WITH active AS (
       SELECT id, endorser_wallet, subject_wallet FROM endorsements
       WHERE status = 'active' AND (expires_at IS NULL OR expires_at > $2)
     )
     SELECT e.*, COALESCE(s.score, 0) AS score, EXISTS (
       SELECT 1 FROM active first_hop WHERE first_hop.endorser_wallet = e.subject_wallet
       AND (first_hop.subject_wallet = e.endorser_wallet OR EXISTS (
         SELECT 1 FROM active second_hop WHERE second_hop.endorser_wallet = first_hop.subject_wallet
           AND second_hop.subject_wallet = e.endorser_wallet
       ))
     ) AS circular
     FROM active e JOIN users u ON u.wallet_address = e.endorser_wallet AND u.is_public_profile
     LEFT JOIN LATERAL (
       SELECT score FROM track_record_snapshots WHERE wallet_address = e.endorser_wallet
         AND finality_version = ${FINALITY_SNAPSHOT_VERSION}
       ORDER BY snapshot_date DESC LIMIT 1
     ) s ON true
     WHERE e.subject_wallet = ANY($1) AND EXISTS (
       SELECT 1 FROM anchors a WHERE a.user_id = u.id AND ${finalAnchor("a")} OFFSET 2
     ) ORDER BY e.id`, [wallets, now]);
  return result.rows;
}

async function computeRecords(people: Candidate[], now = new Date()): Promise<Map<string, TrackRecord>> {
  if (!people.length) return new Map();
  const ids = people.map(person => person.id);
  const wallets = people.map(person => person.wallet_address);
  const [activity, alignment, endorsements, incidents] = await Promise.all([
    pool.query<{ user_id: string; n: number; recent: number; weeks: number; first_at: Date; last_at: Date }>(
      `SELECT user_id, count(*)::int AS n,
         count(*) FILTER (WHERE created_at >= $2::timestamp - interval '30 days')::int AS recent,
         count(DISTINCT date_trunc('week', created_at)) FILTER (
           WHERE created_at >= date_trunc('week', $2::timestamp) - interval '11 weeks')::int AS weeks,
         min(created_at) AS first_at, max(created_at) AS last_at
       FROM anchors a WHERE user_id = ANY($1) AND ${finalAnchor("a")} AND created_at <= $2
       GROUP BY user_id`, [ids, now]),
    pool.query<{ user_id: string; pairs: number; aligned: number; expired: number; mismatches: number }>(
      `SELECT c.user_id, count(o.id)::int AS pairs,
         count(o.id) FILTER (WHERE o.created_at BETWEEN c.created_at AND c.created_at + interval '1 hour')::int AS aligned,
         count(*) FILTER (WHERE c.created_at <= $2::timestamp - $3::double precision * interval '1 hour')::int AS expired,
         count(*) FILTER (WHERE c.created_at <= $2::timestamp - $3::double precision * interval '1 hour' AND c.mismatch_at IS NOT NULL)::int AS mismatches
       FROM alignment_checks c JOIN anchors i ON i.id = c.anchor_id AND i.user_id = c.user_id AND ${finalAnchor("i")}
       LEFT JOIN anchors o ON o.id = c.linked_anchor_id AND o.user_id = c.user_id AND ${finalAnchor("o")}
       WHERE c.user_id = ANY($1) GROUP BY c.user_id`, [ids, now, mismatchWindowHours()]),
    readEndorsementSignals(wallets, now),
    pool.query<{ wallet_address: string; minor: number; major: number; proposed: number }>(
      `SELECT wallet_address, count(*) FILTER (WHERE status='confirmed' AND type='minor')::int AS minor,
         count(*) FILTER (WHERE status='confirmed' AND type='major')::int AS major,
         count(*) FILTER (WHERE status='proposed')::int AS proposed
       FROM agent_incidents WHERE wallet_address = ANY($1) GROUP BY wallet_address`, [wallets]),
  ]);
  const activities = new Map(activity.rows.map(row => [row.user_id, row]));
  const alignments = new Map(alignment.rows.map(row => [row.user_id, row]));
  const incidentCounts = new Map(incidents.rows.map(row => [row.wallet_address, row]));
  const incoming = new Map<string, typeof endorsements>();
  for (const item of endorsements) {
    const group = incoming.get(item.subject_wallet) ?? [];
    group.push(item);
    incoming.set(item.subject_wallet, group);
  }
  const elapsed = (at?: Date) => at ? (now.getTime() - new Date(at).getTime()) / 86400000 : Infinity;
  return new Map(people.map(person => {
    const a = activities.get(person.id);
    const links = alignments.get(person.id);
    const edges = incoming.get(person.wallet_address) ?? [];
    const { minor = 0, major = 0, proposed = 0 } = incidentCounts.get(person.wallet_address) ?? {};
    const calculated = computeRecordScore({
      total: a?.n ?? 0, recent: a?.recent ?? 0, weeks: a?.weeks ?? 0,
      daysFirst: elapsed(a?.first_at), daysLast: elapsed(a?.last_at),
      pairs: links?.pairs ?? 0, aligned: links?.pairs ? links.aligned / links.pairs : 0,
      mismatch: links?.expired ? links.mismatches / links.expired : 0,
      endorsements: edges, minor, major,
    });
    return [person.id, { ...calculated, wallet: person.wallet_address, rank: null,
      anchors_total: a?.n ?? 0, anchors_30d: a?.recent ?? 0, active_weeks_12: a?.weeks ?? 0,
      first_anchor_at: a ? new Date(a.first_at).toISOString() : null,
      last_anchor_at: a ? new Date(a.last_at).toISOString() : null,
      updated_at: now.toISOString(), activeEndorsements: edges.length, incidents: { minor, major, proposed } }];
  }));
}

export async function computeTrackRecord(userId: string): Promise<TrackRecord> {
  const { rows } = await pool.query<Candidate>("SELECT id, wallet_address FROM users WHERE id = $1", [userId]);
  if (!rows.length) throw new Error("Agent not found");
  return (await computeRecords(rows)).get(userId)!;
}

const TRACK_RECORD_CACHE_MAX_ENTRIES = 5000;
const TRACK_RECORD_CACHE_TTL_MS = 60_000;
const trackRecordCache = new Map<string, { value: TrackRecord | null; cachedAt: number; revision: string | null }>();
const trackRecordReadThroughInFlight = new Map<string, Promise<TrackRecord | null>>();

const TRACK_RECORD_LOCK_LOCAL_CONCURRENCY = 4;
let activeTrackRecordLocks = 0;
const trackRecordLockWaiters: Array<() => void> = [];

async function withWalletTrackRecordLock<T>(walletAddress: string, work: () => Promise<T>): Promise<T> {
  if (activeTrackRecordLocks >= TRACK_RECORD_LOCK_LOCAL_CONCURRENCY) {
    await new Promise<void>((resolve) => trackRecordLockWaiters.push(resolve));
  }
  activeTrackRecordLocks++;
  try {
    for (let attempt = 0; attempt < 200; attempt++) {
      const outcome = await db.transaction(async (tx) => {
        const result = await tx.execute(sql`SELECT pg_try_advisory_xact_lock(hashtext('track-record-snapshot'), hashtext(${walletAddress})) AS acquired`);
        if (!result.rows[0]?.acquired) return { acquired: false as const };
        return { acquired: true as const, value: await work() };
      });
      if (outcome.acquired) return outcome.value;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error("Timed out waiting for Track Record snapshot lock");
  } finally {
    activeTrackRecordLocks--;
    trackRecordLockWaiters.shift()?.();
  }
}

async function loadTrackRecordSnapshot(walletAddress: string): Promise<{ value: TrackRecord; revision: string } | null> {
  const snap = await pool.query<{ record_data: unknown; revision: string }>(
    `SELECT record_data || jsonb_build_object('rank', NULLIF(rank, 0)) AS record_data, xmin::text AS revision
     FROM track_record_snapshots
     WHERE wallet_address = $1
       AND finality_version = ${FINALITY_SNAPSHOT_VERSION}
       AND record_data IS NOT NULL
     ORDER BY snapshot_date DESC LIMIT 1`,
    [walletAddress],
  );
  const row = snap.rows[0];
  return row ? { value: row.record_data as TrackRecord, revision: row.revision } : null;
}

function setTrackRecordCache(key: string, value: TrackRecord | null, revision: string | null = null) {
  if (trackRecordCache.size >= TRACK_RECORD_CACHE_MAX_ENTRIES) {
    const oldestKey = trackRecordCache.keys().next().value;
    if (oldestKey !== undefined) trackRecordCache.delete(oldestKey);
  }
  trackRecordCache.set(key, { value, cachedAt: Date.now(), revision });
}

async function readRank(wallet: string): Promise<number | null> {
  const result = await pool.query<{ rank: number }>(
    `SELECT (entry->>'rank')::int AS rank FROM rankings_snapshot, jsonb_array_elements(entries) AS entry
     WHERE id = 1 AND finality_version = ${FINALITY_SNAPSHOT_VERSION} AND entry->>'wallet' = $1`, [wallet]);
  return result.rows[0]?.rank ?? null;
}

async function computeAndSnapshotTrackRecordByWallet(walletAddress: string, requireSnapshot = false): Promise<TrackRecord | null> {
  const [user] = await db
    .select({ id: users.id, isPublicProfile: users.isPublicProfile })
    .from(users)
    .where(eq(users.walletAddress, walletAddress));

  if (!user?.isPublicProfile) {
    return null;
  }

  const trackRecord = await computeTrackRecord(user.id);
  trackRecord.rank = await readRank(walletAddress);

  try {
    await pool.query(
      `INSERT INTO track_record_snapshots
         (wallet_address, score, level, anchor_total, active_endorsements, rank, snapshot_date, record_data, finality_version)
       VALUES ($1, $2, $3, $4, $5, NULLIF(($6::jsonb->>'rank')::int, 0), CURRENT_DATE, $6::jsonb, ${FINALITY_SNAPSHOT_VERSION})
       ON CONFLICT (wallet_address, snapshot_date) DO UPDATE SET
         rank                = EXCLUDED.rank,
         score               = EXCLUDED.score,
         level               = EXCLUDED.level,
         anchor_total          = EXCLUDED.anchor_total,
         active_endorsements = EXCLUDED.active_endorsements,
         record_data     = EXCLUDED.record_data,
         finality_version    = ${FINALITY_SNAPSHOT_VERSION}`,
      [
        walletAddress,
        trackRecord.score,
        trackRecord.grade,
        trackRecord.anchors_total,
        trackRecord.activeEndorsements ?? 0,
        JSON.stringify(trackRecord),
      ],
    );
    if (!requireSnapshot) recordTrackRecordReadThroughSnapshotSuccess();
  } catch (error) {
    if (requireSnapshot) throw error;
    recordTrackRecordReadThroughSnapshotFailure(error);
    logger.warn("Track record read-through snapshot write failed", {
      component: "trust-read-through",
      wallet: walletAddress,
      error: String(error),
    });
  }

  setTrackRecordCache(walletAddress, trackRecord);
  return trackRecord;
}

export async function refreshTrackRecordAfterAnchor(
  walletAddress: string,
  status: "confirmed" | "pending" | "failed",
): Promise<void> {
  if (status !== "confirmed") return;

  const inFlight = trackRecordReadThroughInFlight.get(walletAddress);
  if (inFlight) await inFlight;
  trackRecordCache.delete(walletAddress);
  await withWalletTrackRecordLock(walletAddress, () => computeAndSnapshotTrackRecordByWallet(walletAddress, true));
}

async function currentSnapshot(wallet: string) {
  const local = trackRecordCache.get(wallet);
  // A different worker can replace a snapshot before our TTL expires.
  if (local?.revision && Date.now() - local.cachedAt < TRACK_RECORD_CACHE_TTL_MS) {
    const { rows } = await pool.query<{ revision: string }>(
      `SELECT xmin::text AS revision FROM track_record_snapshots
       WHERE wallet_address = $1 AND finality_version = ${FINALITY_SNAPSHOT_VERSION}
         AND record_data IS NOT NULL ORDER BY snapshot_date DESC LIMIT 1`, [wallet],
    ).catch(() => ({ rows: [] }));
    if (rows[0]?.revision === local.revision) return local.value;
  }
  trackRecordCache.delete(wallet);
  const snapshot = await loadTrackRecordSnapshot(wallet).catch(() => null);
  if (!snapshot) return null;
  setTrackRecordCache(wallet, snapshot.value, snapshot.revision);
  return snapshot.value;
}

export async function computeTrackRecordByWallet(walletAddress: string): Promise<TrackRecord | null> {
  const hit = await currentSnapshot(walletAddress);
  if (hit) return hit;
  const inFlight = trackRecordReadThroughInFlight.get(walletAddress);
  if (inFlight) return inFlight;

  const computation = withWalletTrackRecordLock(walletAddress, async () => {
    const snapshot = await loadTrackRecordSnapshot(walletAddress);
    if (snapshot) {
      setTrackRecordCache(walletAddress, snapshot.value, snapshot.revision);
      return snapshot.value;
    }
    return computeAndSnapshotTrackRecordByWallet(walletAddress);
  }).catch((error) => {
    logger.warn("Track record read-through computation failed", {
      component: "trust-read-through",
      wallet: walletAddress,
      error: error?.message ?? String(error),
    });
    return null;
  });
  trackRecordReadThroughInFlight.set(walletAddress, computation);
  try {
    return await computation;
  } finally {
    if (trackRecordReadThroughInFlight.get(walletAddress) === computation) {
      trackRecordReadThroughInFlight.delete(walletAddress);
    }
  }
}

export type CalibrationLabel = "calibrated" | "overconfident" | "underconfident";

export interface LeaderboardEntry extends TrackRecord {
  walletAddress: string;
  agentName: string | null;
  agentCategory: string | null;
  agentDescription: string | null;
  agentWebsite: string | null;
  scoreDelta7d: number;
  rank: number;
  previousGrade: Grade | null;
  calibrationLabel: CalibrationLabel | null;
}

export interface LeaderboardFilters {
  page?: number;
  limit?: number;
  category?: string;
  search?: string;
  endorsedOnly?: boolean;
  calibratedOnly?: boolean;
  calibrationFilter?: "calibrated" | "overconfident" | "underconfident";
  sortBy?: "score" | "records" | "streak" | "endorsements" | "calibration";
}

export interface LeaderboardResult {
  entries: LeaderboardEntry[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
  updatedAt: string | null;
}

let leaderboardCache: { allEntries: LeaderboardEntry[]; cachedAt: number; computedAt: number } | null = null;

async function computeAllLeaderboardEntries(): Promise<LeaderboardEntry[]> {
  const { rows } = await pool.query<Candidate>(
    "SELECT id, wallet_address, agent_name, agent_category, agent_description, agent_website FROM users WHERE is_public_profile AND wallet_address NOT LIKE 'trial_%'");
  const wallets = rows.map(row => row.wallet_address);
  const [records, oldScores, previousGrades, calibration] = await Promise.all([
    computeRecords(rows), getOldScoreBatch(wallets, new Date(Date.now() - 7 * 86400000)),
    getPreviousLevelBatch(wallets), computeCalibrationLabelBatch(),
  ]);
  const entries = rows.flatMap(row => {
    const record = records.get(row.id)!;
    if (!record.anchors_total) return [];
    return [{ ...record, rank: 0, walletAddress: row.wallet_address, agentName: row.agent_name,
      agentCategory: row.agent_category, agentDescription: row.agent_description, agentWebsite: row.agent_website,
      scoreDelta7d: record.score - (oldScores.get(row.wallet_address) ?? record.score),
      previousGrade: previousGrades.get(row.wallet_address) ?? null, calibrationLabel: calibration.get(row.id) ?? null }];
  });
  entries.sort((a, b) => b.score - a.score || a.wallet.localeCompare(b.wallet));
  return entries.slice(0, 200).map((entry, index) => ({ ...entry, rank: index + 1 }));
}

const TRACK_RECORD_REFRESH_INTERVAL_MS  = 5 * 60 * 1000;
const TRACK_RECORD_REFRESH_CONCURRENCY  = 5;
const SCHEDULER_STARTUP_JITTER   = 20_000;

const scheduler = { component: "track-record-scheduler" };

function exclusiveCycle(task: () => Promise<void>, onError: (error: unknown) => void | Promise<void>) {
  let running = false;
  return async () => {
    if (running) return;
    running = true;
    try {
      await task();
    } catch (error) {
      await onError(error);
    } finally {
      running = false;
    }
  };
}

async function refreshProfiles() {
  const start = Date.now();
  const { rows } = await pool.query<{ wallet_address: string }>(
    `SELECT wallet_address FROM users WHERE is_public_profile AND wallet_address NOT LIKE 'trial_%'
     ORDER BY wallet_address`,
  );
  let failed = 0;
  for (let offset = 0; offset < rows.length; offset += TRACK_RECORD_REFRESH_CONCURRENCY) {
    const group = rows.slice(offset, offset + TRACK_RECORD_REFRESH_CONCURRENCY);
    const results = await Promise.allSettled(group.map(r => refreshTrackRecordAfterAnchor(r.wallet_address, "confirmed")));
    results.forEach((result, i) => {
      if (result.status !== "rejected") return;
      failed++;
      logger.warn("Profile refresh failed", { ...scheduler, wallet: group[i].wallet_address, error: String(result.reason) });
    });
  }
  logger.info("Profile refresh complete", {
    ...scheduler, total: rows.length, succeeded: rows.length - failed, failed, durationMs: Date.now() - start,
  });
}

async function publishRankings() {
  const cycleStart = Date.now();
  const entries = await computeAllLeaderboardEntries();
  const computedAt = Date.now();
  await pool.query(
    `WITH published AS (INSERT INTO rankings_snapshot (id, entries, computed_at, finality_version)
     VALUES (1, $1::jsonb, NOW(), ${FINALITY_SNAPSHOT_VERSION})
     ON CONFLICT (id) DO UPDATE
       SET entries     = EXCLUDED.entries,
           computed_at = EXCLUDED.computed_at,
           finality_version = ${FINALITY_SNAPSHOT_VERSION}
     RETURNING entries), positions AS (
       SELECT item->>'wallet' AS wallet, (item->>'rank')::int AS rank
       FROM published, jsonb_array_elements(entries) item
     ), changes AS (
       SELECT s.wallet_address, p.rank FROM track_record_snapshots s
       LEFT JOIN positions p ON p.wallet = s.wallet_address
       WHERE s.snapshot_date = CURRENT_DATE AND s.finality_version = ${FINALITY_SNAPSHOT_VERSION}
         AND s.rank IS DISTINCT FROM p.rank
     )
     UPDATE track_record_snapshots s SET rank = c.rank,
       record_data = s.record_data || jsonb_build_object('rank', c.rank)
     FROM changes c WHERE s.wallet_address = c.wallet_address AND s.snapshot_date = CURRENT_DATE`,
    [JSON.stringify(entries)],
  );
  leaderboardCache = { allEntries: entries, cachedAt: Date.now(), computedAt };
  recordLeaderboardRefreshSuccess(computedAt);
  logger.info("Rankings refresh cycle complete", {
    component: "track-record-scheduler",
    entries: entries.length,
    durationMs: Date.now() - cycleStart,
  });
}

export const runTrackRecordRefreshCycle = exclusiveCycle(refreshProfiles, error => {
  logger.error("Profile refresh failed", { ...scheduler, error: String(error) });
});
export const runLeaderboardRefreshCycle = exclusiveCycle(publishRankings, async error => {
  await recordLeaderboardRefreshFailure(error);
  logger.error("Rankings refresh failed", { ...scheduler, databaseError: getLeaderboardRefreshHealth().last_database_error });
});

async function readRankings() {
  const { rows: [snapshot] } = await pool.query<{ entries: LeaderboardEntry[]; computed_at: string }>(
    `SELECT entries, computed_at FROM rankings_snapshot WHERE id = 1 AND finality_version = ${FINALITY_SNAPSHOT_VERSION}`,
  );
  if (!snapshot) return [];
  const stamp = new Date(snapshot.computed_at).getTime();
  const cachedAt = Date.now();
  leaderboardCache = { allEntries: snapshot.entries, cachedAt, computedAt: Number.isFinite(stamp) ? stamp : cachedAt };
  if (Number.isFinite(stamp)) recordRankingsSnapshot(stamp);
  return snapshot.entries;
}

export async function warmCachesFromSnapshots() {
  try {
    const entries = await readRankings();
    logger.info("Rankings loaded", { ...scheduler, entries: entries.length });
  } catch (error) {
    logger.warn("Rankings unavailable", { ...scheduler, error: String(error) });
  }
}

export function startTrackRecordRefreshScheduler() {
  const jobs = [runLeaderboardRefreshCycle, runTrackRecordRefreshCycle];
  setTimeout(async () => {
    for (const job of jobs) await job();
    for (const job of jobs) setInterval(job, TRACK_RECORD_REFRESH_INTERVAL_MS);
  }, Math.floor(Math.random() * SCHEDULER_STARTUP_JITTER));
}

const biasOrder: Record<CalibrationLabel, number> = { calibrated: 0, underconfident: 1, overconfident: 2 };
const biasRank = (entry: LeaderboardEntry) => entry.calibrationLabel ? biasOrder[entry.calibrationLabel] ?? 3 : 3;
const numericScore = (entry: LeaderboardEntry) => Number.isFinite(entry.score) ? entry.score : 0;
const sorters: Record<NonNullable<LeaderboardFilters["sortBy"]>, (a: LeaderboardEntry, b: LeaderboardEntry) => number> = {
  score: () => 0,
  records: (a, b) => b.anchors_total - a.anchors_total,
  streak: (a, b) => b.active_weeks_12 - a.active_weeks_12,
  endorsements: (a, b) => b.activeEndorsements - a.activeEndorsements,
  calibration: (a, b) => biasRank(a) - biasRank(b) || numericScore(b) - numericScore(a),
};

export async function getLeaderboard(filters: LeaderboardFilters = {}): Promise<LeaderboardResult> {
  const page = Math.max(1, filters.page || 1);
  const limit = Math.min(100, Math.max(1, filters.limit || 50));
  const all = leaderboardCache && Date.now() - leaderboardCache.cachedAt < TRACK_RECORD_CACHE_TTL_MS
    ? leaderboardCache.allEntries : await readRankings().catch(() => []);
  const search = filters.search?.toLowerCase();
  const entries = all.filter(entry => {
    if (filters.category && entry.agentCategory !== filters.category) return false;
    if (filters.endorsedOnly && !entry.activeEndorsements) return false;
    if (search && ![entry.walletAddress, entry.agentName].some(value => value?.toLowerCase().includes(search))) return false;
    return filters.calibrationFilter ? filters.calibrationFilter === entry.calibrationLabel
      : !filters.calibratedOnly || entry.calibrationLabel !== null;
  });
  if (filters.sortBy && Object.hasOwn(sorters, filters.sortBy)) entries.sort(sorters[filters.sortBy]);

  const total = entries.length;
  const totalPages = Math.max(1, Math.ceil(total / limit));
  const start = (page - 1) * limit;
  const paged = entries.slice(start, start + limit);

  const updatedAt = leaderboardCache ? new Date(leaderboardCache.computedAt).toISOString() : null;

  return { entries: paged, total, page, limit, totalPages, updatedAt };
}

function calibrationLabelFromMean(gap: number): CalibrationLabel {
  return gap > 0.1 ? "overconfident" : gap < -0.1 ? "underconfident" : "calibrated";
}

const publicOutcomes = sql`FROM agent_outcomes ao JOIN users u ON ao.user_id = u.id WHERE ao.visibility = 'public'`;
async function computeCalibrationLabelBatch() {
  const labels = new Map<string, CalibrationLabel>();
  try {
    const { rows } = await db.execute(sql`SELECT ao.user_id, avg(ao.confidence_gap) AS gap
      ${publicOutcomes} AND u.is_public_profile AND u.wallet_address NOT LIKE 'trial_%' GROUP BY ao.user_id`);
    for (const item of rows) labels.set(String(item.user_id), calibrationLabelFromMean(Number(item.gap)));
  } catch (error) {
    logger.error("Cannot load calibration labels", { ...scheduler, error: String(error) });
  }
  return labels;
}

async function getOldScoreBatch(wallets: string[], cutoff: Date): Promise<Map<string, number>> {
  if (wallets.length === 0) return new Map();
  try {
    const result = await pool.query<{ wallet_address: string; score: string }>(
      `SELECT DISTINCT ON (wallet_address) wallet_address, score
       FROM track_record_snapshots
       WHERE wallet_address = ANY($1) AND snapshot_date <= $2 AND finality_version = ${FINALITY_SNAPSHOT_VERSION}
       ORDER BY wallet_address, snapshot_date DESC`,
      [wallets, cutoff.toISOString().split("T")[0]],
    );
    return new Map(result.rows.map(row => [row.wallet_address, Number(row.score)]));
  } catch {
    return new Map();
  }
}

async function getPreviousLevelBatch(wallets: string[]): Promise<Map<string, Grade>> {
  if (wallets.length === 0) return new Map();
  try {
    const result = await pool.query<{ wallet_address: string; level: string }>(
      `SELECT wallet_address, level
       FROM (
         SELECT wallet_address, level,
                ROW_NUMBER() OVER (PARTITION BY wallet_address ORDER BY snapshot_date DESC) AS rn
         FROM track_record_snapshots
         WHERE wallet_address = ANY($1) AND finality_version = ${FINALITY_SNAPSHOT_VERSION}
       ) ranked
       WHERE rn = 2`,
      [wallets],
    );
    return new Map(result.rows.map(row => [row.wallet_address, row.level as Grade]));
  } catch {
    return new Map();
  }
}

export interface CalibrationSummary {
  meanGap: number;
  biasLabel: CalibrationLabel;
  outcomeCount: number;
}

const CALIBRATION_CACHE_TTL_MS = 5 * 60 * 1000;
type PendingSummary = { expires: number; result: Promise<CalibrationSummary | null> };
const summaries = new Map<string, PendingSummary>();

async function readSummary(wallet: string) {
  const { rows: [row] } = await db.execute(sql`SELECT avg(ao.confidence_gap)::float AS gap, count(*)::int AS n
    ${publicOutcomes} AND u.wallet_address = ${wallet}`);
  const outcomeCount = Number(row?.n ?? 0);
  const meanGap = Number(row?.gap);
  return outcomeCount ? { meanGap, biasLabel: calibrationLabelFromMean(meanGap), outcomeCount } : null;
}

export function getCalibrationSummaryByWallet(wallet: string): Promise<CalibrationSummary | null> {
  const hit = summaries.get(wallet);
  if (hit && hit.expires > Date.now()) return hit.result;
  const entry: PendingSummary = {
    expires: Infinity,
    result: readSummary(wallet).then(summary => {
      entry.expires = Date.now() + CALIBRATION_CACHE_TTL_MS;
      return summary;
    }, () => {
      summaries.delete(wallet);
      return null;
    }),
  };
  summaries.set(wallet, entry);
  return entry.result;
}

export function generateTrackRecordBadgeSvg(level: Grade, score: number, endorsementCount = 0, incidentCount = 0, calibrationLabel?: string | null): string {
  const levelColor = { New: "#818186", Established: "#3B6E00", Proven: "#3B6E00", Exemplary: "#3B6E00" }[level];
  const levelColorDark = adjustColor(levelColor, -30);

  const labelText = "Kallido";
  const rightLabel = `track record ${level}${endorsementCount > 0 ? " ✦" : ""}`;
  const rightScore = String(score);
  const h = 28, r = 6, midY = h / 2, textY = midY + 4;
  const lPad = 11, iconW = 8, labelStart = lPad + iconW + 7;
  const brand = labelText.length * 6.8;
  const labelWidth = Math.round(labelStart + brand + lPad);
  const labelCx = Math.round(labelStart + brand / 2);
  const rightLabelStartX = labelWidth + 12;
  const titleWidth = rightLabel.length * 6.5 + 8;
  const scoreStartX = Math.round(rightLabelStartX + titleWidth);
  const rightWidth = Math.round(24 + titleWidth + rightScore.length * 6);
  const totalWidth = labelWidth + rightWidth;
  const gradient = (id: string, top: string, bottom: string) => `    <linearGradient id="${id}" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="${top}"/>
      <stop offset="100%" stop-color="${bottom}"/>
    </linearGradient>`;
  const font = "font-family=\"'Segoe UI','Helvetica Neue',Arial,sans-serif\"";
  const box = `width="${totalWidth}" height="${h}"`;

  return `<svg xmlns="http://www.w3.org/2000/svg" ${box} role="img" aria-label="kallido trust: ${level} ${score}">
  <title>kallido · ${level} · ${score}</title>
  <defs>
${gradient("lbg", "#252525", "#181818")}
${gradient("rst", levelColor, levelColorDark)}
    <clipPath id="cr">
      <rect ${box} rx="${r}"/>
    </clipPath>
  </defs>
  <g clip-path="url(#cr)">
    <rect ${box} fill="url(#lbg)"/>
    <rect x="${labelWidth}" width="${rightWidth}" height="${h}" fill="url(#rst)"/>
  </g>
  <rect ${box} rx="${r}" fill="none" stroke="rgba(255,255,255,0.1)" stroke-width="1"/>
  <circle cx="${lPad + iconW / 2}" cy="${midY}" r="4" fill="${levelColor}"/>
  <text x="${labelCx}" y="${textY}" fill="rgba(255,255,255,0.92)" text-anchor="middle"
        ${font} font-weight="700" font-size="11"
        letter-spacing="0.6" text-rendering="geometricPrecision">${labelText}</text>
  <text x="${rightLabelStartX}" y="${textY}" fill="rgba(255,255,255,0.97)" text-anchor="start"
        ${font} font-weight="700" font-size="11"
        text-rendering="geometricPrecision">${rightLabel}</text>
  <text x="${scoreStartX}" y="${textY}" fill="rgba(255,255,255,0.65)" text-anchor="start"
        ${font} font-weight="400" font-size="10"
        text-rendering="geometricPrecision">${rightScore}</text>
</svg>`;
}

export function _setLeaderboardCacheForTesting(entries: LeaderboardEntry[]): void {
  leaderboardCache = { allEntries: entries, cachedAt: Date.now(), computedAt: Date.now() };
}

export function _resetLeaderboardCacheForTesting(): void {
  leaderboardCache = null;
}

export function _resetTrackRecordCacheForTesting(walletAddress?: string): void {
  if (walletAddress) {
    trackRecordCache.delete(walletAddress);
    trackRecordReadThroughInFlight.delete(walletAddress);
  } else {
    trackRecordCache.clear();
    trackRecordReadThroughInFlight.clear();
  }
}

function adjustColor(hex: string, amount: number): string {
  const num = parseInt(hex.replace("#", ""), 16);
  const r = Math.max(0, Math.min(255, (num >> 16) + amount));
  const g = Math.max(0, Math.min(255, ((num >> 8) & 0x00ff) + amount));
  const b = Math.max(0, Math.min(255, (num & 0x0000ff) + amount));
  return `#${((r << 16) | (g << 8) | b).toString(16).padStart(6, "0")}`;
}

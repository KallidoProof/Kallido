import "./isolated";
import { expect, it } from "vitest";
import { pool } from "../../server/db";
import { FINALITY_SNAPSHOT_VERSION } from "@shared/schema";
import {
  getLeaderboard, runLeaderboardRefreshCycle, runTrackRecordRefreshCycle, computeTrackRecordByWallet,
  _resetLeaderboardCacheForTesting, _setLeaderboardCacheForTesting, type LeaderboardEntry,
} from "../../server/trackRecord";
import { snapshot } from "./ratings";
import { ago, intent, person, record } from "./fixtures";

it("keeps the published scores, ranks and update time until refresh", async () => {
  const user = await person();
  for (let i = 0; i < 6; i++) {
    const anchor = await intent(user, ago(240 + i));
    if (i === 5) await pool.query("UPDATE alignment_checks SET mismatch_at=now() WHERE anchor_id=$1", [anchor.id]);
    else {
      const result = await record(user, { at: ago(230) });
      await pool.query("UPDATE alignment_checks SET linked_anchor_id=$2 WHERE anchor_id=$1", [anchor.id, result.id]);
    }
  }
  const start = Date.now();
  await runTrackRecordRefreshCycle();
  await runLeaderboardRefreshCycle();
  const profile = await computeTrackRecordByWallet(user.wallet);
  const warm = await getLeaderboard();
  expect(profile).toMatchObject({ rank: 1, components: { alignment: 10 }, penalties: { mismatch: -1.3 } });
  expect(warm.entries).toMatchObject([{ rank: 1, wallet: user.wallet, score: profile!.score,
    grade: profile!.grade, components: profile!.components, penalties: profile!.penalties }]);
  expect(Date.parse(warm.updatedAt!)).toBeGreaterThanOrEqual(start);
  expect(Date.parse(warm.updatedAt!)).toBeLessThanOrEqual(Date.now());
  await record(user);
  _resetLeaderboardCacheForTesting();
  const cold = await getLeaderboard();
  expect(cold.entries).toEqual(warm.entries);
  expect(cold.entries[0].anchors_total).toBe(11);
  const row = await pool.query<{ computed_at: Date; finality_version: number }>("SELECT * FROM rankings_snapshot");
  expect(row.rows[0].finality_version).toBe(FINALITY_SNAPSHOT_VERSION);
  expect(cold.updatedAt).toBe(row.rows[0].computed_at.toISOString());
  await pool.query("DELETE FROM rankings_snapshot");
  expect(await getLeaderboard()).toEqual(cold);
  _resetLeaderboardCacheForTesting();
  expect((await getLeaderboard()).entries).toEqual([]);
  await runLeaderboardRefreshCycle();
  expect((await getLeaderboard()).entries[0].anchors_total).toBe(12);
});

it("intersects labels, name or address and category before slicing the sorted result", async () => {
  const entry = (index: number, calibrationLabel: LeaderboardEntry["calibrationLabel"], score: number,
    agentCategory: string | null = "Retail", name = "North"): LeaderboardEntry => ({
    ...snapshot("address-" + index, score), agentDescription: null, agentWebsite: null, scoreDelta7d: 0, previousGrade: null,
    walletAddress: "address-" + index, agentName: name + index, agentCategory, calibrationLabel, score,
    rank: index, activeEndorsements: index % 2, anchors_total: index, active_weeks_12: index,
  });
  const data = [
    entry(1, null, 98), entry(2, "calibrated", 12), entry(3, "overconfident", 75),
    entry(4, "underconfident", 41), entry(5, "calibrated", 87), entry(6, "calibrated", 8, null),
    entry(7, "calibrated", 34, "Retail", "South"), entry(8, "overconfident", 21, "Energy"),
    entry(9, null, 99), entry(10, "calibrated", NaN), entry(11, "calibrated", NaN),
  ];
  const filters = { category: "Retail", search: "nOrTH", sortBy: "calibration" } as const;
  const ranks = async (extra: Parameters<typeof getLeaderboard>[0] = {}) =>
    (await getLeaderboard({ ...filters, ...extra })).entries.map(row => row.rank);
  _setLeaderboardCacheForTesting([]);
  expect(await getLeaderboard(filters)).toMatchObject({ total: 0, totalPages: 1, entries: [] });
  _setLeaderboardCacheForTesting([data[0]]);
  expect(await ranks({ calibratedOnly: true })).toEqual([]);
  _setLeaderboardCacheForTesting(data);
  expect(await ranks()).toEqual([5,2,10,11,4,3,9,1]);
  expect(await ranks({ calibratedOnly: true })).toEqual([5,2,10,11,4,3]);
  expect(await ranks({ calibrationFilter: "overconfident", calibratedOnly: true })).toEqual([3]);
  expect(await ranks({ calibrationFilter: "underconfident" })).toEqual([4]);
  expect(await ranks({ search: "ADDRESS-7", calibrationFilter: "calibrated" })).toEqual([7]);
  expect(await ranks({ search: "", calibrationFilter: "calibrated" })).toEqual([5,7,2,10,11]);
  expect(await ranks({ endorsedOnly: true })).toEqual([5,11,3,9,1]);
  for (const calibrationFilter of ["calibrated", "overconfident", "underconfident"] as const) {
    const subset = { calibrationFilter, calibratedOnly: true, search: "", category: undefined };
    expect(await ranks({ ...subset, search: "absent" })).toEqual([]);
    expect(await ranks(subset)).toEqual(data.filter(row => row.calibrationLabel === calibrationFilter)
      .sort((a,b) => (b.score || 0) - (a.score || 0)).map(row => row.rank));
  }
  expect(await ranks({ category: "Energy", calibrationFilter: "calibrated" })).toEqual([]);
  expect(await ranks({ category: "Science" })).toEqual([]);
  for (const limit of [2,3,4]) {
    const page = (page: number) => getLeaderboard({ ...filters, calibrationFilter: "calibrated", page, limit });
    const first = await page(1);
    expect(first).toMatchObject({ total: 4, totalPages: Math.ceil(4 / limit) });
    expect([...first.entries, ...(await page(2)).entries].map(row => row.rank)).toEqual([5,2,10,11]);
  }
  const unscored = entry(12, "calibrated", 0);
  Reflect.deleteProperty(unscored, "score");
  _setLeaderboardCacheForTesting([unscored, { ...data[1], score: 92 }, data[4]]);
  expect(await ranks()).toEqual([2,5,12]);
  _resetLeaderboardCacheForTesting();
});

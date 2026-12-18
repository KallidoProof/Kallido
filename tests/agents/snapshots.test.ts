import { expect, it } from "vitest";
import { FINALITY_SNAPSHOT_VERSION } from "@shared/schema";
import { pool } from "../../server/db";
import { computeTrackRecord, computeTrackRecordByWallet, refreshTrackRecordAfterAnchor } from "../../server/trackRecord";
import { call } from "../support";
import { person, prepare, record } from "./fixtures";

prepare();

it("publishes only final changes to an already warm server in another process", async () => {
  const account = await person();
  const wallet = account.wallet;
  const read = async () => {
    const reply = await call("/v1/track-record/" + wallet);
    expect(reply.status).toBe(200);
    return reply.body;
  };
  const saved = async () => (await pool.query(
    "SELECT xmin::text AS revision, record_data FROM track_record_snapshots WHERE wallet_address=$1", [wallet])).rows;
  const initial = await Promise.all([read(), computeTrackRecordByWallet(wallet), read()]);
  for (const view of initial) expect(view).toMatchObject({ wallet, score: 0, anchors_total: 0 });
  const first = await saved();
  expect(first).toHaveLength(1);
  expect(first[0].record_data).toMatchObject({ updated_at: initial[0].updated_at });
  const item = await record(account, { status: "pending" });
  for (const state of ["pending", "failed", "confirmed"] as const) {
    await pool.query("UPDATE anchors SET chain_status=$1, finalized_at=$2 WHERE id=$3",
      [state, state === "confirmed" ? new Date() : null, item.id]);
    await refreshTrackRecordAfterAnchor(wallet, state);
    if (state !== "confirmed") {
      expect(await saved()).toEqual(first);
      expect(await read()).toEqual(initial[0]);
    }
  }
  const [next] = await saved();
  expect(next.revision).not.toBe(first[0].revision);
  await record(account);
  expect((await computeTrackRecord(account.id)).anchors_total).toBe(2);
  for (const view of [await read(), await computeTrackRecordByWallet(wallet)]) {
    expect(view).toMatchObject({ anchors_total: 1, score: 7, updated_at: expect.any(String) });
    expect(next.record_data).toMatchObject(view);
  }
});

it("discounts each two or three party loop once while keeping independent weight", async () => {
  const peers = await Promise.all(Array.from({ length: 5 }, () => person()));
  for (const peer of peers) for (let i = 0; i < 3; i++) await record(peer);
  const [a, b, c, d, outside] = peers.map(peer => peer.wallet);
  await pool.query("INSERT INTO track_record_snapshots(wallet_address,score,level,finality_version) VALUES ($1,80,'Exemplary',$2)",
    [outside, FINALITY_SNAPSHOT_VERSION]);
  for (const edge of [[a,b], [b,a], [b,c], [c,a], [outside,a], [outside,d]]) {
    await pool.query(`INSERT INTO endorsements(endorser_wallet,subject_wallet,endorser_name,domain,framework,title)
      VALUES ($1,$2,'Observer','data','review','Reliability')`, edge);
  }
  const scores = await Promise.all(peers.map(peer => computeTrackRecord(peer.id)));
  expect(scores.map(s => [s.activeEndorsements, s.components.endorsements]))
    .toEqual([[3,5], [1,0.5], [1,0.5], [1,4], [0,0]]);
});

it("rechecks the snapshot after acquiring the wallet lock and adopts a concurrent revision", async () => {
  const account = await person();
  const wallet = account.wallet;
  const { db } = await import("../../server/db");
  const { sql } = await import("drizzle-orm");
  const { snapshot } = await import("./ratings");
  let reply!: ReturnType<typeof computeTrackRecordByWallet>;
  await db.transaction(async tx => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('track-record-snapshot'),hashtext(${wallet}))`);
    reply = computeTrackRecordByWallet(wallet);
    await tx.execute(sql`INSERT INTO track_record_snapshots(wallet_address,score,record_data,finality_version)
      VALUES (${wallet},58,${JSON.stringify(snapshot(wallet, 58))}::jsonb,${FINALITY_SNAPSHOT_VERSION})`);
  });
  expect(await reply).toMatchObject({ wallet, score: 58 });
  await pool.query("UPDATE track_record_snapshots SET score=63,record_data=$2 WHERE wallet_address=$1", [wallet, snapshot(wallet, 63)]);
  expect(await computeTrackRecordByWallet(wallet)).toMatchObject({ wallet, score: 63 });
});

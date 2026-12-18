import { expect, it } from "vitest";
import { pool } from "../../server/db";
import { call, walletAddress, type Account } from "../support";
import { ago, intent, person, prepare, record, tag } from "./fixtures";

prepare();
const inspect = (params: string) => call("/v1/fleets/alignment?" + params);

async function group() {
  const slug = tag();
  const owner = await person();
  const prefix = walletAddress().slice(0, 14);
  const { rows } = await pool.query<{ id: string }>("INSERT INTO fleets(name,slug,owner_user_id) VALUES ('Garden',$1,$2) RETURNING id",
    [slug, owner.id]);
  const join = async (publicProfile = true, member = true) => {
    const user = await person({ publicProfile });
    const wallet = prefix + user.wallet.slice(prefix.length);
    await pool.query("UPDATE users SET wallet_address=$1 WHERE id=$2", [wallet, user.id]);
    if (member) await pool.query("INSERT INTO fleet_members(fleet_id,wallet_address,record_method) VALUES ($1,$2,'api_key')",
      [rows[0].id, wallet]);
    return { ...user, wallet };
  };
  return { slug, join, fleet: "fleet=" + slug, org: "org=" + prefix };
}

it("requires a single valid, sufficiently specific selector", async () => {
  for (const [params, code] of [["org=7xKX&fleet=web", "ambiguous_fleet_selector"], ["fleet=!", "fleet_slug_invalid"],
    ["", "org_prefix_invalid"], ["org=7xK", "org_prefix_invalid"], ["org=0OIl", "org_prefix_invalid"]])
    expect(await inspect(params)).toMatchObject({ status: 400, body: { error: { code } } });
  expect(await inspect("fleet=" + tag())).toMatchObject({ status: 404, body: { error: { code: "fleet_not_found" } } });
});

it("counts public members, excludes pending intents and weights alignment by linked records", async () => {
  const { join, slug, fleet, org } = await group();
  const member = await join();
  const hidden = await join(false);
  const outsider = await join(true, false);
  const timestamp = ago(60);
  await intent(member, timestamp);
  const asOf = (ms: number) => "&_asOf=" + new Date(timestamp.getTime() + ms).toISOString();
  for (const query of [fleet, org]) {
    const before = (await inspect(query + asOf(3599000))).body;
    expect(before.fleet).toMatchObject({ alignment_rate: null, pending_count: 1, mismatch_count: 0 });
    expect(before.agents[0]).toMatchObject({ pending_count: 1, wallet_address: member.wallet });
    expect((await inspect(query + asOf(3600000))).body.fleet).toMatchObject({ alignment_rate: 0, pending_count: 0, mismatch_count: 1 });
  }
  async function pair(user: Account, delay: number, score: number) {
    const start = await intent(user, ago(110));
    const end = await record(user, { at: ago(110 - delay) });
    await pool.query("UPDATE alignment_checks SET linked_anchor_id=$2,alignment_score=$3 WHERE anchor_id=$1", [start.id, end.id, score]);
  }
  const peer = await join();
  await pair(member, 10, 80);
  await pair(peer, 68, 65);
  await pair(peer, 30, 95);
  await pair(hidden, 20, 100);
  await intent(outsider, ago(100));
  const result = await inspect(fleet);
  expect(result).toMatchObject({ status: 200, body: { fleet_slug: slug, fleet_name: "Garden", fleet: {
    agent_count: 2, total_member_count: 2, total_anchors: 4, linked_count: 3, alignment_rate: 50,
    avg_alignment_score: 80, fleet_score: 59, mismatch_count: 1,
  } } });
  expect(result.body.agents).toEqual(expect.arrayContaining([member, peer].map(account =>
    expect.objectContaining({ wallet_address: account.wallet, agent_name: expect.any(String), alignment_rate: 50, avg_alignment_score: 80 }))));
  expect(JSON.stringify(result.body)).not.toMatch(/"(id|user_id|fleet_id|record_method|added_at|api_key|signature|owner_wallet)"/);
  expect(JSON.stringify(result.body)).not.toContain(outsider.wallet);
  const expanded = (await inspect(org)).body;
  expect(expanded.fleet).toMatchObject({ agent_count: 3, total_member_count: 3, total_anchors: 5 });
  expect(JSON.stringify(expanded)).not.toContain(hidden.wallet);
});

it("marks sampling only once a fifty-first public profile qualifies", async () => {
  const { join, org, fleet } = await group();
  for (let n = 0; n < 49; n++) await join();
  for (const total of [50,51]) {
    await join();
    for (const query of [org, fleet]) {
      const { body } = await inspect(query);
      expect(body.agents).toHaveLength(50);
      expect(body.fleet).toMatchObject({ agent_count: 50, total_member_count: total, truncated: total > 50,
        score_basis: { sampled_agents: 50, total_agents: total } });
      expect(body.fleet.score_formula.includes("sampled")).toBe(total > 50);
    }
  }
});

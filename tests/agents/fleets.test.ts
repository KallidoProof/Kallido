import { expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { db, pool } from "../../server/db";
import { call, type CallOptions } from "../support";
import { person, prepare, session, tag } from "./fixtures";

prepare();
const root = "/v1/fleets";
const create = (cookie: string, name: string, slug?: string) => call(root, { cookie, body: { name, slug } });

it("scopes every change and listing to the session owner and keeps slugs stable", async () => {
  const a = await session();
  const b = await session();
  const id = tag();
  const slug = "route-" + id;
  const fleet = root + "/" + slug;
  const first = await create(a.cookie, "Route " + id);
  expect(first).toMatchObject({ status: 201, body: { fleet: { slug, members: [] } } });
  expect(await create(b.cookie, "East", id)).toMatchObject({ status: 201, body: { fleet: { slug: id } } });
  expect(await create(b.cookie, "West", slug)).toMatchObject({ status: 409, body: { error: { code: "slug_taken" } } });
  for (const [name, invalid] of [["x", id], ["Test", "_bad"]])
    expect((await create(a.cookie, name, invalid)).status).toBe(400);
  const rename = (body: object) => call(fleet, { cookie: a.cookie, method: "PATCH", body });
  for (const bad of [{}, { name: "" }, { name: "x" }, { name: "r".repeat(81) }])
    expect(await rename(bad)).toMatchObject({ status: 400, body: { error: { code: "invalid_request" } } });
  for (const name of ["AZ", "W".repeat(80)]) expect(await rename({ name }))
    .toMatchObject({ status: 200, body: { fleet: { name, slug, id: first.body.fleet.id } } });
  const changes: [string, CallOptions][] = [
    ["", { method: "PATCH", body: { name: "Rain" } }], ["/members", { body: { wallet_address: a.wallet } }],
    ["/members/" + a.wallet, { method: "DELETE" }], ["", { method: "DELETE" }],
  ];
  for (const [suffix, options] of changes) {
    expect((await call(fleet + suffix, options)).status).toBe(401);
    expect(await call(fleet + suffix, { ...options, cookie: b.cookie })).toMatchObject({
      status: 403, body: { error: { code: "not_fleet_owner" } },
    });
    expect(await call(root + "/" + tag() + suffix, { ...options, cookie: a.cookie }))
      .toMatchObject({ status: 404, body: { error: { code: "fleet_not_found" } } });
  }
  expect((await call(root)).status).toBe(401);
  expect((await call(root, { body: { name: "Cloud" } })).status).toBe(401);
  for (const [cookie, expected] of [[a.cookie, slug], [b.cookie, id]]) {
    expect((await call(root, { cookie })).body.fleets).toMatchObject([{ slug: expected, members: [] }]);
  }
});

it("checks membership evidence, tolerates repeats and deletes remaining members with their fleet", async () => {
  const { cookie, wallet } = await session();
  const signer = await person();
  const api = await person();
  const slug = tag();
  const fleet = (await create(cookie, "Bots", slug)).body.fleet;
  const url = root + "/" + slug;
  const add = (wallet_address: string, evidence = {}) =>
    call(url + "/members", { cookie, body: { wallet_address, ...evidence } });
  const remove = () => call(url + "/members/" + wallet, { cookie, method: "DELETE" });
  expect((await remove()).status).toBe(404);
  expect(await add(wallet)).toMatchObject({ status: 201, body: { member: { record_method: "owner_wallet" } } });
  expect((await add(wallet)).body.already_member).toBe(true);
  expect(await add(signer.wallet)).toMatchObject({ status: 400, body: { error: { code: "ownership_signature_required" } } });
  const message = "kallido-fleet-member:" + slug + ":" + signer.wallet;
  const sign = async (message: string) => add(signer.wallet, { signature: signer.signer.sign(message) });
  expect(await sign(message + "!")).toMatchObject({ status: 403, body: { error: { code: "signature_invalid" } } });
  expect(await sign(message)).toMatchObject({ status: 201, body: { member: { record_method: "signature" } } });
  for (const api_key of [signer.key, "unknown"])
    expect(await add(api.wallet, { api_key })).toMatchObject({ status: 403, body: { error: { code: "key_invalid_record" } } });
  expect(await add(api.wallet, { api_key: api.key })).toMatchObject({ status: 201, body: { member: { record_method: "api_key" } } });
  expect((await call(root, { cookie })).body.fleets[0].members).toHaveLength(3);
  expect((await remove()).status).toBe(200);
  expect(await remove()).toMatchObject({ status: 404, body: { error: { code: "member_not_found" } } });
  const drop = () => call(url, { method: "DELETE", cookie });
  expect((await drop()).status).toBe(200);
  expect((await pool.query("SELECT 1 FROM fleet_members WHERE fleet_id=$1", [fleet.id])).rowCount).toBe(0);
  expect(await drop()).toMatchObject({ status: 404, body: { error: { code: "fleet_not_found" } } });
});

it("permits ten fleets and one hundred distinct members with retries at capacity", async () => {
  const owner = await session();
  await pool.query(`INSERT INTO fleets(owner_user_id,name,slug) SELECT $1,'Group',$2 || n::text FROM generate_series(1,9) n`,
    [owner.id, tag()]);
  const slug = tag();
  const last = await create(owner.cookie, slug);
  expect(last.status).toBe(201);
  expect(await create(owner.cookie, tag())).toMatchObject({ status: 409, body: { error: { code: "fleet_limit_reached" } } });
  await pool.query(`INSERT INTO fleet_members(fleet_id,wallet_address,record_method)
    SELECT $1,'Member' || lpad(n::text,38,'A'),'signature' FROM generate_series(1,99) n`, [last.body.fleet.id]);
  const peer = await person();
  const signature = peer.signer.sign("kallido-fleet-member:" + slug + ":" + peer.wallet);
  const add = (wallet_address: string) => call(root + "/" + slug + "/members",
    { cookie: owner.cookie, body: { wallet_address, signature } });
  expect((await add(peer.wallet)).status).toBe(201);
  expect(await add(owner.wallet)).toMatchObject({ status: 409, body: { error: { code: "member_limit_reached" } } });
  expect(await add(peer.wallet)).toMatchObject({ status: 200, body: { already_member: true } });
});

it("allows indexed lookups in both directions of the membership relation", async () => {
  await db.transaction(async tx => {
    await tx.execute(sql`SET LOCAL enable_seqscan = off`);
    for (const column of ["wallet_address", "fleet_id"]) {
      const plan = await tx.execute(sql`EXPLAIN (FORMAT JSON) SELECT * FROM fleet_members WHERE ${sql.identifier(column)}=${tag()}`);
      expect(JSON.stringify(plan.rows)).toMatch(/Index (Only )?Scan/);
    }
  });
});

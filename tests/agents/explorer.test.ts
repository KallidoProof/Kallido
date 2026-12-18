import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import * as query from "../../server/explorer-query";
import { call, digest, txHash, walletAddress } from "../support";
import { person, prepare, record } from "./fixtures";

prepare();
const list = (params: Record<string, string>) => call("/v1/explorer/records?" + new URLSearchParams(params));

it("normalizes exact identifiers and rejects partial, malformed and free text searches", () => {
  const hex = digest();
  const values = { hash: hex, wallet: walletAddress(), tx_hash: txHash(), record_id: randomUUID() };
  for (const [kind, value] of Object.entries(values)) {
    // Digests and record ids are case-insensitive; base58 addresses and signatures are not.
    const raw = kind === "hash" || kind === "record_id" ? value.toUpperCase() : value;
    expect(query.classifyExplorerQuery(" " + raw + " ")).toEqual({ kind, value });
  }
  for (const term of ["", "invoice", "0x1", hex + "0", "z" + hex.slice(1), values.wallet.slice(0, 20), values.tx_hash + "0"])
    expect(query.classifyExplorerQuery(term)).toBeNull();
  expect([undefined, "?", "-3", "10000"].map(query.parseExplorerLimit))
    .toEqual([query.EXPLORER_DEFAULT_LIMIT, query.EXPLORER_DEFAULT_LIMIT, 1, query.EXPLORER_MAX_LIMIT]);
  expect(["all", "final", "lost"].map(query.isExplorerStatus)).toEqual([true, true, false]);
  expect([null, "commerce", "x402", "api_key"].map(query.explorerChannel)).toEqual(["web", "acp", "x402", "api"]);
});

it("preserves microseconds and rejects malformed cursor contents at both layers", async () => {
  const point = { id: randomUUID(), t: "2026-03-19 14:01:12.000037" };
  expect(query.decodeExplorerCursor(query.encodeExplorerCursor(point))).toEqual(point);
  for (const bad of [false, "x".repeat(501), "?", query.encodeExplorerCursor({ ...point, t: "now" }),
    query.encodeExplorerCursor({ ...point, id: "" })]) expect(query.decodeExplorerCursor(bad)).toBeNull();
  const invalid: Record<string, string>[] = [{ q: "free text" }, { cursor: "broken" }, { status: "lost" }];
  for (const params of invalid) expect((await list(params)).status).toBe(400);
});

it("paginates equal timestamps without exposing hidden, trial or setup entries", async () => {
  for (const options of [{ publicProfile: false }, { publicProfile: false, trial: { quota: 10 } }]) {
    const hidden = await person(options);
    expect(await list({ q: (await record(hidden)).hash })).toMatchObject({ status: 200, body: { items: [] } });
  }
  const owner = await person();
  const q = owner.wallet;
  const at = new Date();
  const final = await record(owner, { at });
  const waiting = await record(owner, { at, status: "pending" });
  await record(owner, { visible: false });
  await record(owner, { method: "onboarding" });
  const first = await list({ q, limit: "1" });
  expect(first.body.items).toHaveLength(1);
  expect(query.decodeExplorerCursor(first.body.next_cursor)?.id).toBe(first.body.items[0].record_id);
  const last = await list({ q, cursor: first.body.next_cursor });
  expect(last.body.items).toHaveLength(1);
  expect([first, last].map(r => r.body.items[0].hash).sort()).toEqual([final.hash, waiting.hash].sort());
  expect((await list({ q, status: "pending" })).body.items).toMatchObject([{ hash: waiting.hash }]);
  const result = await list({ q, status: "final" });
  expect(result.body.items).toMatchObject([{ record_id: final.id, name: "estimate.csv", status: "final",
    chain: { tx: final.tx, explorer_url: expect.stringContaining("/tx/" + final.tx) } }]);
  expect(result.body.summaries[final.id]).toMatchObject({ channel: "api", slot: 720042 });
  expect(JSON.stringify(result.body)).not.toMatch(/webhook|signing_secret/i);
});

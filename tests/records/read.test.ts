import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { call } from "../support";
import { account, digest, seed, source } from "./fixtures";

function privateResponse(headers: Headers) {
  expect(headers.get("cache-control")).toBe("private, no-store");
}

it.each([
  { kind: "trial", visible: true }, { kind: "listed", visible: true }, { kind: "hidden owner", visible: false },
  { kind: "hidden record", visible: false }, { kind: "unknown", visible: false },
])("applies $kind visibility to the API, landing page, badge and PDF", async ({ kind, visible }) => {
  const owner = await account({ publicProfile: kind.startsWith("listed") || kind === "hidden record",
    trial: kind === "trial" ? { quota: 10 } : undefined });
  const row = kind === "unknown" ? { id: randomUUID(), hash: digest(), name: "absent.txt" }
    : await seed(owner.id, { visible: kind !== "hidden record", name: "tour-" + digest().slice(0, 7) + ".txt" });
  const expected = visible ? 200 : 404;
  for (const path of [row.id, "by-hash/" + row.hash]) {
    const { body, status, headers } = await call("/v1/records/" + path);
    expect(status, path).toBe(expected);
    if (visible) {
      privateResponse(headers);
      expect(body).toMatchObject({ record_id: row.id, hash: row.hash, name: row.name });
      expect(body).not.toHaveProperty("isPublic");
    }
  }
  const html = await call("/record/" + row.id + "?utm_source=" + source, { headers: { Accept: "text/html", "User-Agent": "records-test/1.0" } });
  expect(html.status).toBe(expected);
  expect(html.headers.get("content-type")).toContain("text/html");
  expect(html.body).toContain(visible ? row.name : "Record unavailable");
  const badge = await call("/badge/record/" + row.id + ".svg");
  expect(badge.status).toBe(200);
  privateResponse(badge.headers);
  expect(badge.headers.get("content-type")).toContain("image/svg+xml");
  expect(badge.body).toContain(kind === "listed" ? "anchored" : "Not Found");
  const sheet = await call("/v1/records/" + row.id + "/sheet.pdf");
  expect(sheet.status).toBe(expected);
  if (visible) {
    privateResponse(sheet.headers);
    expect(sheet.headers.get("content-type")).toContain("application/pdf");
    expect(sheet.body.startsWith("%PDF")).toBe(true);
  }
});

it("prevents shared caches from storing profile-dependent API results", async () => {
  const { wallet } = await account({ publicProfile: true });
  const agent = "/agents/" + wallet;
  const score = "/track-record/" + wallet;
  const id = randomUUID();
  for (const route of [
    "/records/by-hash/" + digest(), "/decisions/" + id + "/trail", "/decisions/" + id + "/drift",
    "/records/status?ids=" + id, "/records/policy-check?decision_id=" + id,
    "/rankings", "/agents/compare", "/agents/search?q=dispatch", agent, agent + "/timeline", agent + "/incidents",
    score, score + "/history", agent + "/endorsements", "/endorsements/" + id, "/endorsers/" + wallet,
  ]) {
    const reply = await call("/v1" + route);
    expect([200, 400, 404], route).toContain(reply.status);
    privateResponse(reply.headers);
  }
});

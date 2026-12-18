import { createHmac } from "node:crypto";
import { afterAll, expect, it, vi } from "vitest";
import { pool } from "../../server/db";
import { safeConversionSource } from "../../server/conversion-source";
import { call, digest } from "../support";
import { prepare, tag } from "./fixtures";

prepare("register:");
const source = tag();
const tracked = (path: string) => path + "?utm_source=" + source;
const browser = { "Sec-Fetch-Site": "same-origin", "User-Agent": "Mozilla/5.0" };
const bootstrap = async (cookie?: string) => {
  const reply = await call("/api/conversion-visitor", { headers: browser, cookie });
  expect(reply.status).toBe(204);
  const set = reply.headers.get("set-cookie")!;
  for (const token of ["HttpOnly", "SameSite=Lax", "Max-Age=2592000"]) expect(set).toContain(token);
  return set.split(";")[0];
};
afterAll(async () => {
  await pool.query("DELETE FROM conversion_events WHERE utm_source=$1", [source]);
});

it("accepts only defined CTA dimensions and counts separate browsers on the same connection", async () => {
  const a = await bootstrap();
  const b = await bootstrap();
  expect(a).not.toBe(b);
  const base = { event: "cta_seen", page: "landing", cta: "scenario_legal" };
  const emit = (cookie: string, patch: object) => call(tracked("/api/conversion-events"),
    { headers: browser, cookie, body: { ...base, ...patch } });
  for (const patch of [{ page: "custom" }, { cta: "other" }, { event: "hover" }, { extra: false }])
    expect(await emit(a, patch)).toMatchObject({ status: 400, body: { error: { code: "event_invalid" } } });
  for (const cookie of [a, b, b]) {
    expect((await emit(cookie, {})).status).toBe(202);
    const clicked = await emit(cookie, { event: "cta_clicked" });
    expect(clicked.status).toBe(202);
    expect(clicked.headers.get("set-cookie")).toBeNull();
  }
  await vi.waitFor(async () => {
    const rows = await pool.query(`SELECT outcome, count(*)::int AS events, count(DISTINCT visitor_key)::int AS people
      FROM conversion_events WHERE stage='cta' AND event_type='landing:scenario_legal' AND utm_source=$1
      GROUP BY outcome ORDER BY outcome`, [source]);
    expect(rows.rows).toEqual(["clicked", "seen"].map(outcome => ({ outcome, events: 3, people: 2 })));
  });
  const replay = await emit(a, { event: "cta_clicked" });
  expect(replay.status).toBe(202);
  await vi.waitFor(async () => {
    const grouped = await pool.query(`SELECT count(*)::int AS events FROM conversion_events
      WHERE utm_source=$1 AND stage='cta' GROUP BY visitor_key ORDER BY 1`, [source]);
    expect(grouped.rows).toEqual([{ events: 3 }, { events: 4 }]);
  });
});

it("issues a different visitor ID after the signed cookie expires", async () => {
  const id = digest().slice(0,32);
  const payload = "v2." + (Date.now() - 31 * 86400000).toString(36) + "." + id;
  const mac = createHmac("sha256", process.env.SESSION_SECRET!).update("kallido-conversion-cookie\0" + payload).digest("hex");
  expect(await bootstrap("kallido_visitor=" + payload + "." + mac)).not.toContain(id);
});

it("stores only request stages and HTTP results for unlinked failures", async () => {
  const marker = tag();
  for (const [url, stage] of [["/v1/agents", "registration"], ["/v1/records", "record"]]) {
    const reply = await call(tracked(url), { headers: { "User-Agent": "curl/8" }, body: { agent_name: "", note: marker } });
    expect(stage === "record" ? [401,402] : [400]).toContain(reply.status);
    await vi.waitFor(async () => {
      const { rows } = await pool.query("SELECT * FROM conversion_events WHERE utm_source=$1 AND stage=$2 ORDER BY outcome", [source, stage]);
      expect(rows).toMatchObject([
        { outcome: "failure", http_class: "4xx", http_status: reply.status, visitor_key: null, ip_hash: null },
        { outcome: "started", http_class: "0xx", visitor_key: null, traffic_segment: "api_client" },
      ]);
      expect(JSON.stringify(rows)).not.toContain(marker);
    });
  }
});

it("retains bounded campaign names and rejects sensitive identifiers", () => {
  expect(safeConversionSource("  Spring-Offer_4 ")).toBe("Spring-Offer_4");
  expect(safeConversionSource("r".repeat(64))).toHaveLength(64);
  for (const raw of ["r".repeat(65), "hello@example.org", "newsletter-secret", "client123456789012", "token-id", digest()])
    expect(safeConversionSource(raw)).toBeNull();
});

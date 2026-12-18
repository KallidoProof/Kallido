import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import https from "node:https";
import { setTimeout as pause } from "node:timers/promises";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { signIn } from "../support";
import { api } from "./app";
import { account, pool, seed } from "./fixtures";
import { MAX_WEBHOOK_ATTEMPTS, WEBHOOK_DELIVERY_LEASE_MS } from "../../server/limits";
import { recoverPendingWebhookDeliveries, schedulePersistedWebhookDelivery } from "../../server/webhook";
import { recoverPendingRecordCallbackAlerts } from "../../server/recordCallbackAlerts";
import { createWebhookSecret, recordWebhookHeaders, verifyWebhookSignature } from "../../server/webhookHeaders";

const origin = "https://192.0.2.61";
const destination = origin + "/restricted?ticket=hidden";
const alertUrl = "https://ops.example.test/receive";
const admin = "/api/admin/record-callbacks/";
const ids: string[] = [];
type Delivery = { headers: Record<string, string>; body: string; at: number; reply: (status: number) => void };
const deliveries: Delivery[] = [];
let responseCode: number | null;
let session: string | undefined;

beforeEach(() => {
  responseCode = 204;
  vi.stubEnv("TX_ALERT_WEBHOOK_URL", undefined);
  vi.stubEnv("WEBHOOK_SIGNING_SECRET", createWebhookSecret());
  const receive = (options: https.RequestOptions) => {
    const request = new EventEmitter();
    let body = "";
    function reply(statusCode: number) {
      const response = new EventEmitter();
      request.emit("response", Object.assign(response, { statusCode, resume: () => response.emit("end") }));
    }
    return Object.assign(request, {
      write: (raw: string) => { body += raw; },
      end: () => {
        deliveries.push({ headers: options.headers as Record<string, string>, body, at: Date.now(), reply });
        if (responseCode !== null) reply(responseCode);
      },
    });
  };
  vi.spyOn(https, "request").mockImplementation(receive as unknown as typeof https.request);
});

afterEach(async () => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  if (session) await api.post("/api/auth/logout").set("Cookie", session);
  session = undefined;
  await pool.query("DELETE FROM record_callback_outbox WHERE anchor_id=ANY($1)", [ids]);
  await pool.query("UPDATE anchors SET webhook_status=NULL WHERE id=ANY($1)", [ids]);
  ids.length = deliveries.length = 0;
});

async function job(state = "confirmed", status = "pending", attempts = 0) {
  const owner = await account();
  const row = await seed(owner.id, { state });
  ids.push(row.id);
  const secret = createWebhookSecret();
  await pool.query(`UPDATE anchors SET webhook_status=$2,webhook_url=$3,webhook_signing_secret=$4,
    webhook_attempts=$5,webhook_last_attempt=now()-interval '30 minutes' WHERE id=$1`,
    [row.id, status, destination, secret, attempts]);
  return { ...row, secret };
}

async function current(id: string) {
  const { rows } = await pool.query<{ status: string; attempts: number; token: string | null; expires: Date | null }>(
    `SELECT webhook_status status,webhook_attempts attempts,webhook_lease_token token,
     webhook_lease_expires_at expires FROM anchors WHERE id=$1`, [id]);
  return rows[0];
}

// Keep PostgreSQL I/O moving while the retry clock is paused.
async function until(check: () => Promise<boolean> | boolean) {
  for (let n = 0; n < 300; n++) {
    if (await check()) return;
    await pause(10);
  }
  throw new Error("Callback state did not converge");
}
async function released(id: string, status: string, attempts: number) {
  await until(async () => {
    const row = await current(id);
    return row.status === status && row.token === null;
  });
  expect(await current(id)).toEqual({ status, attempts, token: null, expires: null });
}

it("signs both headers and the unmodified body within five minutes either way", () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const bytes = randomBytes(32);
  const secret = "whsec_" + bytes.toString("base64");
  const body = '{"name": "route"}\n';
  const id = randomUUID();
  for (const skew of [-301, -300, 0, 300, 301]) {
    const time = String(Math.floor(Date.now() / 1000) + skew);
    const signature = "v1," + createHmac("sha256", bytes).update([id, time, body].join(".")).digest("base64");
    expect(recordWebhookHeaders(id, body, secret, time)).toEqual({
      "webhook-id": id, "webhook-timestamp": time, "webhook-signature": signature,
    });
    const check = (text: string, stamp: string, identity: string) => verifyWebhookSignature(text, signature, stamp, secret, identity).valid;
    expect(check(body, time, id)).toBe(Math.abs(skew) <= 300);
    expect(check(body.trim(), time, id)).toBe(false);
    expect(check(body, time, randomUUID())).toBe(false);
    expect(check(body, String(Number(time) + 1), id)).toBe(false);
  }
});

it("resumes a pending callback after restart only when finality is persisted", async () => {
  const waiting = await job("pending");
  const failed = await job("failed");
  await recoverPendingWebhookDeliveries();
  await released(failed.id, "failed", 0);
  await released(waiting.id, "pending", 0);
  expect(deliveries).toHaveLength(0);
  await pool.query("UPDATE anchors SET chain_status='confirmed', finalized_at=now() WHERE id=$1", [waiting.id]);
  vi.resetModules();
  const restarted = await import("../../server/webhook");
  const worker = await import("../../server/db");
  try {
    await restarted.recoverPendingWebhookDeliveries();
    await released(waiting.id, "delivered", 1);
    expect(deliveries).toHaveLength(1);
    const { headers, body } = deliveries[0];
    expect(headers["webhook-id"]).toBe(waiting.id);
    expect(verifyWebhookSignature(body, headers["webhook-signature"], headers["webhook-timestamp"], waiting.secret, waiting.id).valid).toBe(true);
    expect(JSON.parse(body)).toMatchObject({ type: "record.final", data: {
      record_id: waiting.id, hash: waiting.hash, name: waiting.name, status: "final", chain: { tx: waiting.tx },
    } });
  } finally { await worker.pool.end(); }
});

it.each([false, true])("grants one worker the callback lease with a stale token=%s", async expired => {
  const { id } = await job();
  if (expired) await pool.query(`UPDATE anchors SET webhook_lease_token='abandoned',
    webhook_lease_expires_at=now()-interval '1 second' WHERE id=$1`, [id]);
  responseCode = null;
  vi.resetModules();
  const other = await import("../../server/webhook");
  const worker = await import("../../server/db");
  try {
    await Promise.all([recoverPendingWebhookDeliveries(), other.recoverPendingWebhookDeliveries()]);
    await until(() => deliveries.length > 0);
    const row = await current(id);
    expect(row.token).toBeTruthy();
    expect(row.token).not.toBe("abandoned");
    expect(row.expires!.getTime()).toBeGreaterThan(Date.now());
    deliveries[0].reply(204);
    await released(id, "delivered", 1);
    expect(deliveries.map(item => item.headers["webhook-id"])).toEqual([id]);
  } finally { await worker.pool.end(); }
});

async function exhaust(id: string, start: () => Promise<unknown>) {
  responseCode = 503;
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  const clock = vi.spyOn(globalThis, "setTimeout");
  try {
    await start();
    for (const seconds of [10, 40, 160, 640]) {
      const delay = seconds * 1000;
      await until(async () => clock.mock.calls.some(([, ms]) => ms === delay)
        && Number((await current(id)).expires) >= Date.now() + delay + WEBHOOK_DELIVERY_LEASE_MS);
      const lease = await current(id);
      expect(lease.expires!.getTime()).toBeGreaterThanOrEqual(Date.now() + delay + WEBHOOK_DELIVERY_LEASE_MS);
      const count = deliveries.length;
      await vi.advanceTimersByTimeAsync(delay - 1);
      expect(deliveries).toHaveLength(count);
      await vi.advanceTimersByTimeAsync(1);
      await until(() => deliveries.length === count + 1);
    }
    await released(id, "failed", MAX_WEBHOOK_ATTEMPTS);
    expect(deliveries.map(item => item.at - deliveries[0].at)).toEqual([0, 10000, 50000, 210000, 850000]);
    expect(deliveries.map(item => item.headers["webhook-id"])).toEqual(Array(5).fill(id));
  } finally {
    clock.mockRestore();
    vi.useRealTimers();
  }
}

it("renews the lease for each backoff and stops after five attempts with a stable delivery ID", async () => {
  const { id, secret } = await job();
  const errors = vi.spyOn(process.stderr, "write");
  await exhaust(id, () => schedulePersistedWebhookDelivery(id));
  const logs = errors.mock.calls.map(([line]) => String(line)).filter(line => line.includes(id));
  expect(logs.filter(line => line.includes("record_webhook_delivery_exhausted"))).toHaveLength(1);
  expect(logs.join("")).not.toContain(secret);
  expect(logs.join("")).not.toMatch(/restricted|ticket=hidden/);
}, 30000);

async function authorize() {
  const user = await account();
  session = await signIn(user);
  vi.stubEnv("ADMIN_WALLETS", user.wallet);
  return { cookie: session, wallet: user.wallet };
}

it("retains each exhausted round and retries leased operator alerts separately from callbacks", async () => {
  const { cookie } = await authorize();
  const { id, secret } = await job("confirmed", "pending", MAX_WEBHOOK_ATTEMPTS);
  const alerts = vi.fn(async (_url: string, _init: RequestInit) => new Response(null, { status: 204 }));
  vi.stubGlobal("fetch", alerts);
  const outbox = async () => (await pool.query(
    "SELECT id,status,delivery_attempts,destination FROM record_callback_outbox WHERE anchor_id=$1 ORDER BY created_at", [id])).rows;
  await schedulePersistedWebhookDelivery(id);
  await released(id, "failed", 5);
  expect(await outbox()).toMatchObject([{ status: "pending", delivery_attempts: 0, destination: origin + "/[redacted]" }]);
  vi.stubEnv("TX_ALERT_WEBHOOK_URL", alertUrl);
  alerts.mockResolvedValueOnce(new Response(null, { status: 503 }));
  await recoverPendingRecordCallbackAlerts();
  await recoverPendingRecordCallbackAlerts();
  expect(alerts).toHaveBeenCalledTimes(1);
  expect(await outbox()).toMatchObject([{ status: "pending", delivery_attempts: 1 }]);
  await pool.query(`UPDATE record_callback_outbox SET lease_token='interrupted',
    lease_expires_at=now()-interval '1 second',next_attempt_at=now() WHERE anchor_id=$1`, [id]);
  await Promise.all([recoverPendingRecordCallbackAlerts(), recoverPendingRecordCallbackAlerts()]);
  await recoverPendingRecordCallbackAlerts();
  expect(alerts).toHaveBeenCalledTimes(2);
  expect(deliveries).toHaveLength(0);
  const [first] = await outbox();
  expect(first).toMatchObject({ status: "delivered", delivery_attempts: 2 });
  for (const [url, init] of alerts.mock.calls) {
    expect(url).toBe(alertUrl);
    const body = String(init.body);
    expect(JSON.parse(body)).toMatchObject({ type: "account.alert", data: { delivery_id: first.id,
      record_id: id, severity: "critical", attempts: 5, alert: "record_webhook_delivery_exhausted",
      destination: origin + "/[redacted]" } });
    const headers = new Headers(init.headers);
    expect(headers.get("webhook-id")).toBe(first.id);
    expect(verifyWebhookSignature(body, headers.get("webhook-signature")!, headers.get("webhook-timestamp")!,
      process.env.WEBHOOK_SIGNING_SECRET!, String(first.id)).valid).toBe(true);
    expect(body).not.toContain(secret);
    expect(body).not.toMatch(/restricted|ticket=hidden/);
  }
  await exhaust(id, async () => await api.post(admin + id + "/retry").set("Cookie", cookie).expect(202));
  const both = await outbox();
  expect(both).toMatchObject([{ id: first.id, status: "delivered" }, { status: "delivered", delivery_attempts: 1 }]);
  expect(both[1].id).not.toBe(first.id);
  expect(alerts).toHaveBeenCalledTimes(3);
}, 30000);

it("requires admin rights, redacts destinations and restarts a failed callback at attempt one", async () => {
  const { id, secret } = await job("confirmed", "failed", MAX_WEBHOOK_ATTEMPTS);
  const { wallet, cookie } = await authorize();
  const retry = () => api.post(admin + id + "/retry");
  const list = (name: string) => api.get(admin + name);
  vi.stubEnv("ADMIN_WALLETS", "");
  for (const request of [() => list("failed"), () => list("exhausted"), retry]) {
    await request().expect(401);
    await request().set("Cookie", cookie).expect(403);
  }
  vi.stubEnv("ADMIN_WALLETS", wallet);
  const audit = vi.spyOn(process.stdout, "write");
  for (const kind of ["failed", "exhausted"]) {
    const { body } = await list(kind).set("Cookie", cookie).expect(200);
    expect(body.callbacks).toContainEqual(expect.objectContaining({ recordId: id, attempts: 5, destination: origin }));
    expect(JSON.stringify(body)).not.toContain(secret);
    expect(JSON.stringify(body)).not.toContain("restricted");
    if (kind === "exhausted") expect(body.limit).toBe(25);
    else expect(body.total).toBe(body.callbacks.length);
  }
  const reply = await retry().set("Cookie", cookie).expect(202);
  expect(reply.body).toEqual({ success: true, record_id: id, status: "pending" });
  await released(id, "delivered", 1);
  expect(deliveries.map(d => d.headers["webhook-id"])).toEqual([id]);
  const entry = audit.mock.calls.map(([line]) => String(line)).find(line => line.includes("record_webhook_retry"));
  expect(JSON.parse(entry!).metadata).toMatchObject({ operator_wallet: wallet, record_id: id, previous_attempts: 5 });
  expect(entry).not.toContain(secret);
  expect(entry).not.toContain("restricted");
});

it("lists unrepeatable failures in the exhausted history without queuing unsafe retries", async () => {
  const { cookie } = await authorize();
  const { id } = await job("confirmed", "failed", 5);
  const retry = (target: string) => api.post(admin + target + "/retry").set("Cookie", cookie).expect(409);
  await retry(randomUUID());
  for (const [state, status, secret, url] of [
    ["pending", "failed", createWebhookSecret(), destination], ["confirmed", "pending", createWebhookSecret(), destination],
    ["confirmed", "failed", createWebhookSecret(), "http://localhost"], ["confirmed", "failed", null, destination],
  ]) {
    await pool.query(`UPDATE anchors SET chain_status=$2,webhook_status=$3,webhook_signing_secret=$4,
      webhook_url=$5,webhook_last_attempt=now() WHERE id=$1`, [id, state, status, secret, url]);
    const denied = await retry(id);
    expect(denied.body.error.code).toBe("callback_not_retryable");
  }
  for (const kind of ["failed", "exhausted"]) {
    const { body } = await api.get(admin + kind).set("Cookie", cookie).expect(200);
    expect(body.callbacks.some((row: { recordId: string }) => row.recordId === id)).toBe(kind === "exhausted");
  }
  expect(deliveries).toHaveLength(0);
});

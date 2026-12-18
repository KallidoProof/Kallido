import { unavailable } from "./isolated";
import { afterEach, expect, it, vi } from "vitest";
import { receiver } from "./receiver";

const { events } = receiver("RL_FAIL_OPEN_ALERT_WEBHOOK_URL");
afterEach(() => vi.useRealTimers());

it("counts concurrent charges, refunds to zero and resets only one key across windows", async () => {
  const { PgRateLimitStore, consumeRateLimitUnits, pgCheckRateLimit } = await import("../../server/pgRateLimit");
  const { resetRateLimits } = await import("../support");
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-03-01T10:00:15Z"));
  for (const namespace of ["pub_csv", "eligible_records_ip"]) {
    await resetRateLimits(namespace);
    const store = new PgRateLimitStore(namespace);
    const hits = await Promise.all(Array.from({ length: 5 }, () => store.increment("alpha")));
    expect(hits.map(item => item.totalHits).sort()).toEqual([1,2,3,4,5]);
    expect(new Set(hits.map(item => item.resetTime.getTime())).size).toBe(1);
    await store.decrement("alpha");
    expect((await store.increment("alpha")).totalHits).toBe(5);
    for (let i = 0; i < 7; i++) await store.decrement("alpha");
    expect((await store.increment("alpha")).totalHits).toBe(1);
    expect(await consumeRateLimitUnits("alpha", 3, namespace, 4, 60000)).toMatchObject({ allowed: true, remaining: 0 });
    expect((await pgCheckRateLimit(namespace, "alpha", 4, 60000)).allowed).toBe(false);
    await store.increment("beta");
    for (let i = 0; i < 2; i++) await store.resetKey("alpha");
    expect((await store.increment("beta")).totalHits).toBe(2);
    expect((await store.increment("alpha")).totalHits).toBe(1);
    vi.setSystemTime(hits[0].resetTime);
    expect((await store.increment("beta")).totalHits).toBe(1);
    await resetRateLimits(namespace);
  }
});

it("fails open during an outage, reports the affected operations and retains unrefunded units", async () => {
  vi.stubEnv("RL_FAIL_OPEN_ALERT_THRESHOLD", "4");
  vi.stubEnv("RL_FAIL_OPEN_ALERT_COOLDOWN_MINUTES", "1");
  vi.stubEnv("RL_FAIL_OPEN_ALERT_WINDOW_MINUTES", "5");
  vi.resetModules();
  const { PgRateLimitStore, pgCheckRateLimit } = await import("../../server/pgRateLimit");
  const { getRateLimitFailOpenStats } = await import("../../server/metrics");
  const { getRateLimitAlertConfig, checkAndAlert } = await import("../../server/rateLimitAlerts");
  vi.useFakeTimers({ toFake: ["Date"] });
  const start = Date.now();
  const store = new PgRateLimitStore("pub_csv");
  await store.increment("held");
  await store.increment("held");
  const output = vi.spyOn(process.stdout, "write");
  await unavailable("rate_limit_counters", async () => {
    await store.decrement("held");
    await store.resetKey("held");
    expect((await store.increment("new")).totalHits).toBe(0);
    expect(events).toHaveLength(0);
    const check = () => pgCheckRateLimit("orders", "guest", 1, 60000);
    expect(await check()).toMatchObject({ allowed: true, remaining: 1 });
    await expect.poll(() => getRateLimitAlertConfig().lastAlertAt).not.toBeNull();
    expect(events).toMatchObject([{ severity: "warning", total_fail_opens: 4, threshold: 4,
      by_op: { increment: 1, decrement: 1, resetKey: 1, check: 1 } }]);
    for (let i = 0; i < 4; i++) {
      expect((await store.increment("new")).totalHits).toBe(0);
      const result = await check();
      expect(result.allowed).toBe(true);
      expect(result.remaining).toBe(1);
      expect(result.resetAt).toBeGreaterThan(start);
    }
    expect(events).toHaveLength(1);
    expect(getRateLimitFailOpenStats().total).toBe(12);
    const warnings = output.mock.calls.map(([line]) => String(line)).filter(line => line.includes('"component":"pgRateLimit"'));
    expect(warnings).toHaveLength(12);
    for (const warning of warnings) expect(warning).toContain('"error":');
  }).finally(() => output.mockRestore());
  await store.decrement("held");
  expect((await store.increment("held")).totalHits).toBe(2);
  expect((await store.increment("new")).totalHits).toBe(1);
  vi.setSystemTime(start + 61000);
  await checkAndAlert();
  expect(events[1]).toMatchObject({ severity: "critical", total_fail_opens: 12 });
  expect(getRateLimitAlertConfig()).toMatchObject({ configured: true, threshold: 4, cooldownMinutes: 1, windowMinutes: 5 });
  expect(JSON.stringify(getRateLimitAlertConfig())).not.toContain("private-hook");
  vi.stubEnv("RL_FAIL_OPEN_ALERT_WEBHOOK_URL", "");
  vi.stubEnv("TX_ALERT_WEBHOOK_URL", "");
  vi.resetModules();
  const disabled = await import("../../server/rateLimitAlerts");
  expect(disabled.getRateLimitAlertConfig().configured).toBe(false);
  const metrics = await import("../../server/metrics");
  for (let i = 0; i < 6; i++) metrics.recordRateLimitFailOpen("increment");
  await disabled.checkAndAlert();
  expect(events).toHaveLength(2);
});

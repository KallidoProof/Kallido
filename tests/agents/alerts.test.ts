import { unavailable } from "./isolated";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { receiver } from "./receiver";

const { events, statuses } = receiver("TRUST_SNAPSHOT_ALERT_WEBHOOK_URL", "LEADERBOARD_ALERT_WEBHOOK_URL",
  "CONVERSION_TELEMETRY_ALERT_WEBHOOK_URL");
beforeEach(async () => {
  events.length = statuses.length = 0;
  vi.stubEnv("CONVERSION_TELEMETRY_ALERT_THRESHOLD", "3");
  vi.stubEnv("CONVERSION_TELEMETRY_PURGE_ALERT_THRESHOLD", "2");
  vi.stubEnv("CONVERSION_TELEMETRY_ALERT_COOLDOWN_MINUTES", "8");
  vi.resetModules();
  const { pool } = await import("../../server/db");
  await pool.query("DELETE FROM conversion_telemetry_alert_state");
  await pool.query("DELETE FROM conversion_failure_marks");
  await pool.query("DELETE FROM conversion_telemetry_write_failures");
});
afterEach(() => vi.useRealTimers());

it("returns a bounded profile during failed writes and suppresses repeated alerts even after rejection", async () => {
  const { pool } = await import("../../server/db");
  const { person, record } = await import("./fixtures");
  const { computeTrackRecordByWallet } = await import("../../server/trackRecord");
  const alerts = await import("../../server/alerts");
  const { ALERT_COOLDOWN_MS } = await import("../../server/limits");
  const account = await person();
  await record(account);
  statuses.push(503);
  await pool.query("ALTER TABLE track_record_snapshots ADD CONSTRAINT refuse_snapshot CHECK (false) NOT VALID");
  try {
    for (let count = 1; count <= 4; count++) {
      const result = await computeTrackRecordByWallet(account.wallet);
      expect(result).toMatchObject({ score: 7, anchors_total: 1 });
      expect(alerts.getTrackRecordSnapshotWriteHealth()).toMatchObject({
        recent_failures: count, status: count < 3 ? "ok" : "degraded",
      });
      if (count < 3) expect(events).toHaveLength(0);
    }
    await expect.poll(() => events.length).toBe(1);
    expect(events[0]).toMatchObject({ recent_failures: 3, severity: "warning" });
    expect(JSON.stringify(events)).not.toContain(account.wallet);
    expect(JSON.stringify(events)).not.toContain("refuse_snapshot");
  } finally {
    await pool.query("ALTER TABLE track_record_snapshots DROP CONSTRAINT refuse_snapshot");
  }
  await computeTrackRecordByWallet(account.wallet);
  expect(alerts.getTrackRecordSnapshotWriteHealth().last_success_at).not.toBeNull();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.now() + ALERT_COOLDOWN_MS + 100);
  expect(alerts.getTrackRecordSnapshotWriteHealth()).toMatchObject({ status: "ok", recent_failures: 0 });
  for (let i = 0; i < 3; i++) alerts.recordTrackRecordReadThroughSnapshotFailure({ cause: { code: "08006", message: "private details" } });
  await expect.poll(() => events.length).toBe(2);
  expect(JSON.stringify(events[1])).toContain("08006");
  expect(JSON.stringify(events[1])).not.toContain("private details");
});

it("retries rejected ranking alerts and clears the streak after publishing a snapshot", async () => {
  const { pool } = await import("../../server/db");
  const { runLeaderboardRefreshCycle } = await import("../../server/trackRecord");
  const { getLeaderboardRefreshHealth, recordRankingsSnapshot } = await import("../../server/alerts");
  statuses.push(502);
  await pool.query("ALTER TABLE rankings_snapshot ADD CONSTRAINT reject_board CHECK (false) NOT VALID");
  try {
    for (let n = 1; n <= 5; n++) {
      await runLeaderboardRefreshCycle();
      expect(events.length).toBe(n < 3 ? 0 : n === 3 ? 1 : 2);
      expect(getLeaderboardRefreshHealth().consecutive_failures).toBe(n);
      if (n === 3) recordRankingsSnapshot(Date.now() - 150000);
    }
    expect(events[0]).toMatchObject({ snapshot_at: null, snapshot_age_seconds: null, status: "degraded" });
    expect(Number(events[1].snapshot_age_seconds)).toBeGreaterThanOrEqual(150);
    expect(JSON.stringify(events)).not.toContain("reject_board");
  } finally {
    await pool.query("ALTER TABLE rankings_snapshot DROP CONSTRAINT reject_board");
  }
  await runLeaderboardRefreshCycle();
  expect(getLeaderboardRefreshHealth()).toMatchObject({ consecutive_failures: 0, status: "ok", last_database_error: null });
});

it("retains timestamp-only failures across readers, warns on failed inserts and expires the warning", async () => {
  const { pool } = await import("../../server/db");
  const { saveConversionFailureTimestamp, readConversionFailureTimestamps } = await import("../../server/conversion-health-store");
  const { activationReport } = await import("../../server/activation-report");
  const { registerRoutes } = await import("../../server/routes");
  const { default: express } = await import("express");
  const { default: supertest } = await import("supertest");
  const app = express();
  app.use(express.json());
  await registerRoutes(app);
  const { ago } = await import("./fixtures");
  await saveConversionFailureTimestamp(ago(65));
  await saveConversionFailureTimestamp(ago(25));
  expect((await readConversionFailureTimestamps(60000)).recentFailures).toBe(0);
  expect((await pool.query("SELECT * FROM conversion_failure_marks")).rowCount).toBe(1);
  await unavailable("conversion_events", async () => {
    await supertest(app).post("/api/conversion-events?utm_source=private-content")
      .send({ event: "cta_seen", page: "landing", cta: "hero_free_trial" }).expect(202);
    await expect.poll(async () => (await readConversionFailureTimestamps(60000)).recentFailures).toBe(1);
  });
  const result = await activationReport();
  expect(result.collection.telemetry_write_health).toMatchObject({ status: "warning", recent_failures: 1 });
  expect(result.alerts.map(item => item.condition)).toContain("conversion_telemetry_write_failures");
  expect(JSON.stringify(result)).not.toContain("private-content");
  await pool.query("UPDATE conversion_failure_marks SET occurred_at=now()-interval '16 minutes'");
  expect((await activationReport()).collection.telemetry_write_health.status).toBe("healthy");
  await unavailable("conversion_failure_marks", async () => {
    const { persistConversionTelemetryWriteFailure } = await import("../../server/metrics");
    await persistConversionTelemetryWriteFailure(new Date());
    const report = await activationReport();
    expect(report.collection.telemetry_write_health).toMatchObject({ status: "unknown", recent_failures: 1 });
    expect(report.alerts.map(item => item.condition)).toContain("conversion_telemetry_health_unavailable");
  });
  vi.resetModules();
  const metrics = await import("../../server/metrics");
  await metrics.persistConversionTelemetryWriteFailure(new Date());
  expect(await metrics.getSharedConversionTelemetryWriteFailureStats()).toMatchObject({ recent_failures: 2, storage_unavailable: false });
  await unavailable("conversion_telemetry_write_failures", async () => {
    expect(await metrics.getSharedConversionTelemetryWriteFailureStats()).toMatchObject({ recent_failures: 1, storage_unavailable: true });
  });
  metrics.recordConversionTelemetryWriteFailure();
  expect(await metrics.getSharedConversionTelemetryWriteFailureStats()).toMatchObject({ recent_failures: 3, storage_unavailable: true });
});

it("recovers an abandoned claim, backs off after failure and honors shared cooldown after restart", async () => {
  const { pool } = await import("../../server/db");
  const metrics = await import("../../server/metrics");
  const first = await import("../../server/conversionTelemetryAlerts");
  for (let i = 0; i < 2; i++) await metrics.persistConversionTelemetryWriteFailure(new Date());
  await first.checkAndAlertConversionTelemetry();
  expect(events).toHaveLength(0);
  await metrics.persistConversionTelemetryWriteFailure(new Date());
  const abandoned = await metrics.claimConversionTelemetryFailureAlert();
  expect(abandoned).toBeTruthy();
  await first.checkAndAlertConversionTelemetry();
  expect(events).toHaveLength(0);
  await pool.query("UPDATE conversion_telemetry_alert_state SET lease_until=now()-interval '1 second'");
  statuses.push(503);
  vi.resetModules();
  const second = await import("../../server/conversionTelemetryAlerts");
  await Promise.all([first.checkAndAlertConversionTelemetry(), second.checkAndAlertConversionTelemetry()]);
  expect(events).toMatchObject([{ failed_writes: 3, severity: "warning" }]);
  await expect(metrics.settleConversionTelemetryFailureAlert(abandoned!, true, 0)).rejects.toThrow();
  expect(await metrics.claimConversionTelemetryFailureAlert()).toBeNull();
  const delay = async () => (await pool.query<{ seconds: number }>(
    "SELECT extract(epoch from (next_attempt_at-now()))::int AS seconds FROM conversion_telemetry_alert_state")).rows[0].seconds;
  expect(await delay()).toBeGreaterThan(45);
  expect(await delay()).toBeLessThanOrEqual(60);
  await pool.query("UPDATE conversion_telemetry_alert_state SET next_attempt_at=now()-interval '1 second'");
  vi.resetModules();
  const retry = await import("../../server/conversionTelemetryAlerts");
  await retry.checkAndAlertConversionTelemetry();
  expect(await delay()).toBeGreaterThan(450);
  vi.resetModules();
  const restart = await import("../../server/conversionTelemetryAlerts");
  await restart.checkAndAlertConversionTelemetry();
  expect(events).toHaveLength(2);
  await unavailable("conversion_telemetry_alert_state", async () => {
    await restart.checkAndAlertConversionTelemetry();
    await restart.checkAndAlertConversionTelemetry();
    expect(events).toHaveLength(3);
  });
});

it("retries failed retention notices and resolves once after a successful purge", async () => {
  const metrics = await import("../../server/metrics");
  const { checkAndAlertConversionTelemetryPurge: check, getConversionTelemetryAlertConfig: config } =
    await import("../../server/conversionTelemetryAlerts");
  statuses.push(500,204,503,204);
  metrics.recordConversionTelemetryPurgeFailure();
  await check();
  expect(events).toHaveLength(0);
  metrics.recordConversionTelemetryPurgeFailure();
  for (const active of [false,true,true]) {
    await check();
    expect(config().purgeAlertActive).toBe(active);
  }
  metrics.recordConversionTelemetryPurgeSuccess();
  for (const active of [true,false,false]) {
    await check();
    expect(config().purgeAlertActive).toBe(active);
  }
  expect(events.map(item => item.status)).toEqual(["firing","firing","resolved","resolved"]);
});

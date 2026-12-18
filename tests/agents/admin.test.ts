import express from "express";
import supertest from "supertest";
import { expect, it, vi } from "vitest";
import { pool } from "../../server/db";
import { registerRoutes } from "../../server/routes";
import { trialPeriods } from "../../server/platform-stats";
import { call, digest } from "../support";
import { ago, person, prepare, record, session } from "./fixtures";

prepare();

it("rejects both visitors and signed-in non-admins and admits a listed operator", async () => {
  const agent = await session();
  const endpoints = ["stats", "conversion-funnel", "traffic-sources", "utm-stats"].map(name => "/api/admin/" + name);
  for (const url of endpoints) {
    expect((await call(url)).status).toBe(401);
    expect((await call(url, { cookie: agent.cookie })).status).toBe(403);
  }
  // The running server cannot add a test wallet to its operator list.
  vi.stubEnv("ADMIN_WALLETS", agent.wallet);
  try {
    const app = express();
    await registerRoutes(app);
    for (const url of endpoints) {
      const result = await supertest(app).get(url).set("Cookie", agent.cookie).expect(200);
      expect(result.body).toBeTypeOf("object");
    }
  } finally {
    vi.unstubAllEnvs();
  }
});

it("attributes each registration once to its own window regardless of subsequent record dates", async () => {
  const ids = [];
  const now = new Date();
  const source = digest();
  for (const [days, used] of [[2,2], [4,0], [9,1], [35,1], [40,0]]) {
    const agent = await person({ trial: { quota: 10, used } });
    ids.push(agent.id);
    await pool.query("UPDATE users SET created_at=$1,registration_ip_hash=$2 WHERE id=$3",
      [ago(1440 * days), source, agent.id]);
    await record(agent, { method: "onboarding" });
    for (let i = 0; i < used; i++) await record(agent);
  }
  const periods = await trialPeriods(now, ids);
  expect(periods).toMatchObject([
    { key: "all", funnel: { registrations: 5, converted: 3, conversion_rate: 60 } },
    { key: "7d", funnel: { registrations: 2, converted: 1, conversion_rate: 50 }, previous: { registrations: 1, converted: 1 } },
    { key: "30d", funnel: { registrations: 3, converted: 2, conversion_rate: 66.7 }, previous: { registrations: 2, converted: 1 } },
  ]);
  for (const period of await trialPeriods(now, [])) {
    expect(period.funnel).toEqual({ registrations: 0, converted: 0, conversion_rate: null });
  }
});

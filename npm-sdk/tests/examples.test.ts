import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { KallidoClient } from "../src/index.js";
import { expect, it, vi } from "vitest";
import { review } from "../examples/observability.js";
import { inspect } from "../examples/vercel-ai-nextjs/main.js";
import { api, origin, key, record } from "./api.js";

it.each([0, 200, 503])("summarizes incident delivery for status %i", async status => {
  const calls = api([status, {}]);
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    expect(await review(status ? origin : undefined)).toEqual({
      decision_id: "dispatch", incidents: 1, delivered: Number(status === 200), stages: 2,
    });
    expect(warn).toHaveBeenCalledTimes(Number(status === 503));
    expect(calls).toHaveLength(Number(status !== 0));
  } finally {
    vi.restoreAllMocks();
  }
});

it("acknowledges a verified retry and stores only one delivery", () => {
  const path = fileURLToPath(new URL("../examples/webhook-receiver.mjs", import.meta.url));
  const output = execFileSync(process.execPath, [path], { encoding: "utf8" });
  expect(JSON.parse(output)).toEqual({ accepted: true, retry: true, stored: 1 });
});

it("reads the SDK trail without notifying a receiver for a compliant decision", async () => {
  const calls = api([200, { policy_incidents: [] }], [200, { stages: [] }]);
  vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    const client = new KallidoClient({ baseUrl: origin });
    expect(await review(origin, client, "route")).toEqual({
      decision_id: "route", stages: 0, delivered: 0, incidents: 0,
    });
    expect(calls.map(call => call.method)).toEqual(["GET", "GET"]);
  } finally {
    vi.restoreAllMocks();
  }
});

it("checks each Vercel receipt against the public record", async () => {
  const other = { ...record, record_id: "translation", hash: "f".repeat(64) };
  api([201, record], [200, record], [201, other], [200, other]);
  expect(await inspect(new KallidoClient({ apiKey: key }))).toEqual([record, other]);
});

it("stops the Vercel example on a mismatched digest", async () => {
  const calls = api([201, record], [200, { ...record, hash: "e".repeat(64) }]);
  await expect(inspect(new KallidoClient({ apiKey: key }))).rejects.toThrow("Receipt mismatch");
  expect(calls).toHaveLength(2);
});

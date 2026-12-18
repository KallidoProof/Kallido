import { expect, it } from "vitest";
import { KallidoClient } from "../src/client.js";
import { NotFoundError, ValidationError } from "../src/errors.js";
import { hashString } from "../src/hash.js";
import { api, key, origin, record } from "./api.js";

const special = "dispatch/a b&c=d";
const encoded = "dispatch%2Fa%20b%26c%3Dd";
const client = new KallidoClient({ apiKey: key, baseUrl: origin });
const wallet = "0x" + "0".repeat(39) + "1";
const score = { wallet, rank: null, grade: "New", score: 7 };

it.each([
  ["getRecord", record.record_id, "records/dispatch", record],
  ["getRecord", special, "records/" + encoded, record],
  ["check", record.hash, "records/by-hash/" + record.hash, record],
  ["check", special, "records/by-hash/" + encoded, record],
  ["getTrackRecord", wallet, "track-record/" + wallet, score],
] as const)("%s reads %s without sending credentials", async (method, input, path, reply) => {
  const calls = api([200, reply]);
  expect(await client[method](input)).toEqual(reply);
  expect(calls).toEqual([{ url: origin + "/v1/" + path, method: "GET", token: null }]);
});

it("getPricing reads the USD price and the open-ended tier", async () => {
  const calls = api([200, { protocol: "kallido", price_usd: 0.01, tiers: [{ min: 0, max: null, price: 0.01 }] }]);
  expect(await client.getPricing()).toMatchObject({ protocol: "kallido", priceUsd: 0.01,
    tiers: [{ minRecords: 0, maxRecords: null, priceUsd: 0.01 }] });
  expect(calls[0]).toMatchObject({ url: origin + "/v1/pricing", token: null });
});

const incident = { rule: "confidence_below_threshold", threshold: .95, threshold_stage: "final",
  reversibility_class: "irreversible", confidence_level: .72, record_id: "dispatch" };
it.each([true, false])("getPolicyCheck maps compliance %s and every incident", async compliant => {
  const calls = api([200, { decision_id: "route", checked_at: record.anchored_at, total_anchors: 3,
    policy_compliant: compliant, policy_incidents: compliant ? [] : [incident] }]);
  expect(await client.getPolicyCheck("route")).toMatchObject({
    decisionId: "route", checkedAt: record.anchored_at, totalAnchors: 3, policyCompliant: compliant,
    policyIncidents: compliant ? [] : [{ rule: incident.rule, threshold: .95, thresholdStage: "final",
      reversibilityClass: "irreversible", confidenceLevel: .72, recordId: "dispatch" }],
  });
  expect(calls[0].url).toBe(origin + "/v1/records/policy-check?decision_id=route");
});

for (const [method, path] of [
  ["getPolicyCheck", "records/policy-check?decision_id=" + encoded],
  ["getConfidenceTrail", "decisions/" + encoded + "/trail"],
  ["getContextDrift", "decisions/" + encoded + "/drift"],
] as const) {
  it(method + " encodes delimiters and maps the decision", async () => {
    const calls = api([200, { decision_id: special, stages: [record] }]);
    const result = await client[method](special);
    expect(result.decisionId).toBe(special);
    expect(calls[0]).toMatchObject({ url: origin + "/v1/" + path, token: null });
    if (method === "getConfidenceTrail") {
      const { explorer_url, ...chain } = record.chain;
      expect(result).toMatchObject({ stages: [{ chain: { ...chain, explorerUrl: explorer_url } }] });
    }
  });
  it.each(["", "   "])(method + " rejects %j locally", async input => {
    const calls = api();
    await expect(client[method](input)).rejects.toThrow(ValidationError);
    expect(calls).toEqual([]);
  });
  it(method + " reports a missing decision", async () => {
    api([404, { error: { code: "not_found" } }]);
    await expect(client[method]("missing")).rejects.toThrow(NotFoundError);
  });
}

const live = it.skipIf(process.env.KALLIDO_INTEGRATION !== "1");
live("public pricing is nonnegative", async () => {
  expect((await new KallidoClient().getPricing()).priceUsd).toBeGreaterThanOrEqual(0);
}, 10_000);

live("a new agent can read its write by ID and by hash", async () => {
  const agent = "dispatch-" + Date.now();
  const account = await KallidoClient.register(agent);
  expect(account.registration?.apiKey).toMatch(/^kd_/);
  expect(account.registration!.trial.left).toBeGreaterThan(0);
  const digest = hashString(agent);
  const created = await account.anchor(digest, record.name, agent);
  expect(created.record_id).toBeTruthy();
  expect(created.hash).toEqual(digest);
  expect(created.status).toMatch(/^(pending|final|failed)$/);
  const [detail, lookup] = await Promise.all([account.getRecord(created.record_id), account.check(digest)]);
  expect(detail.hash).toEqual(digest);
  expect(lookup.record_id).toEqual(created.record_id);
}, 30_000);

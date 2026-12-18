import { batch, key, record } from "./api.js";
import { describe, it, expect } from "vitest";
import {
  parseRecord,
  parseBatchResult,
  parsePricingInfo,
  parseRegistrationResult,
} from "../src/parse.js";

describe("record responses", () => {
  const pending = {
    record_id: "example-row", name: "sample.txt", hash: "a".repeat(64),
    record_url: "https://example.invalid/record/example-row", status: "pending",
    chain: { id: "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1", name: "Solana Devnet", cluster: "devnet", status: "pending", tx: null, explorer_url: null },
  };

  it("preserves a pending receipt without a transaction reference", () => {
    expect(parseRecord(pending)).toEqual(pending);
  });

  it("retains the one-time callback secret and trial balance", () => {
    const receipt = { ...pending, existing: false, trial: { limit: 10, used: 1, left: 9 },
      webhook: { url: "https://example.invalid/events", secret: "example-secret" } };
    expect(parseRecord(receipt)).toEqual(receipt);
  });

  it("preserves the final reference and public decision fields", () => {
    const tx = "4TwbQsGBB6SLcJrWC9t6tQM1PpvuE75X1PWr3stFaSkaHe9vJHVvos6EQpiFXzgHhHeYts8R3iUZaUPCyGSajtry";
    const detail = { ...pending, status: "final", record_ref: "kdr1:devnet:" + tx,
      chain: { ...pending.chain, status: "final", tx, explorer_url: "https://example.invalid/tx/" + tx },
      author: "example-agent", anchored_at: "2026-12-04T10:00:00Z", metadata: { actor: "example-agent" } };
    expect(parseRecord(detail)).toEqual(detail);
  });

  it("preserves the reason a batch item failed", () => {
    const failure = { name: "skipped.txt", hash: "b".repeat(64), status: "failed", reason: "Hash unavailable." };
    expect(parseBatchResult({ results: [failure] }).results).toEqual([failure]);
  });
});

it("reads batch totals and receipts together", () => {
  const reply = batch();
  expect(parseBatchResult(reply)).toMatchObject({ batchId: reply.batch_id, results: reply.results,
    summary: { total: 2, anchored: 2, created: 2, failed: 0 } });
});

it("maps open pricing tiers and both payment methods", () => {
  const methods = [{ name: "$KALLIDO" }, { name: "USDC" }];
  const info = parsePricingInfo({ protocol: "kallido", payment_methods: methods,
    tiers: [{ price_usd: 0.01, min: 0, max: null }], price_usd: 0.01 });
  expect(info).toMatchObject({ protocol: "kallido", priceUsd: 0.01, paymentMethods: methods,
    tiers: [{ minRecords: 0, maxRecords: null, priceUsd: 0.01 }] });
});

it("retains registration endpoints and the exact quota", () => {
  const trial = { used: 2, left: 8, limit: 10 };
  const endpoints = { record: "/v1/records" };
  expect(parseRegistrationResult({ agent_name: "dispatch", api_key: key, endpoints, trial }))
    .toMatchObject({ apiKey: key, agentName: "dispatch", endpoints, trial });
});

it.each([
  ["pricing", parsePricingInfo, { protocol: "", priceUsd: 0, tiers: [] }],
  ["batch", parseBatchResult, { batchId: "", results: [], summary: { total: 0 } }],
  ["registration", parseRegistrationResult, { apiKey: "", agentName: "", trial: { left: 0 } }],
] as const)("supplies missing %s fields", (_, parse, defaults) => expect(parse({})).toMatchObject(defaults));

const received = "2026-10-11T12:23:30Z";
const started = "2026-10-11T12:23:31Z";
const full = { instruction_received_at: received, reasoning_started_at: started, action_taken_at: record.anchored_at,
  reasoning_duration_ms: 3000, total_duration_ms: 4000, jurisdiction_type: "autonomous_inference" };
const decoded = { instructionReceivedAt: received, reasoningStartedAt: started, actionTakenAt: record.anchored_at,
  reasoningDurationMs: 3000, totalDurationMs: 4000, jurisdictionType: "autonomous_inference" };
const partial = { instruction_received_at: started, jurisdiction_type: "instruction_following" };
const priority = { instruction_received_at: received, jurisdiction_type: "human_approved" };
const preferred = { instructionReceivedAt: received, jurisdictionType: "human_approved" };

it.each([
  ["top level", { timing_breakdown: full }, decoded],
  ["flat fields", { metadata: { ...full, confidence_level: .8 } }, decoded],
  ["nested fields", { metadata: { timing_breakdown: partial } }, { instructionReceivedAt: started, jurisdictionType: "instruction_following" }],
  ["nested conflict", { timing_breakdown: priority, metadata: { timing_breakdown: partial } }, preferred],
  ["flat conflict", { timing_breakdown: priority, metadata: partial }, preferred],
  ["one field", { timing_breakdown: { action_taken_at: started } }, { actionTakenAt: started }],
  ["no metadata", {}, undefined],
  ["empty timing", { timing_breakdown: {} }, undefined],
  ["unrelated metadata", { metadata: { threshold_stage: "final" } }, undefined],
] as const)("decodes timing with %s", (_, input, expected) => {
  expect(parseRecord({ ...record, ...input }).timingBreakdown).toStrictEqual(expected);
});

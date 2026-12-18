import { randomBytes, randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import * as schema from "../../server/recordSchema";

const a = "2026-09-10T09:00:00Z";
const b = "2026-09-10T10:00:03.250+01:00";
const c = "2026-09-10T04:00:10-05:00";
const fields = { instruction_received_at: a, reasoning_started_at: b, action_taken_at: c };
function parse(extra: object) {
  return schema.auditLogSchema.safeParse({ action_type: "data_access", agent_id: "clerk", session_id: randomUUID(),
    inputs_hash: randomBytes(32).toString("hex"), decision: "approved", risk_level: "low",
    action_description: "Read a timetable", timestamp: a, ...extra });
}

it("allows optional timing and each accountability class alongside reversibility", () => {
  const values = ["autonomous_inference", "human_approved", "instruction_following"];
  expect([...schema.JURISDICTION_TYPES].sort()).toEqual(values);
  expect(Object.isFrozen(schema.JURISDICTION_TYPES)).toBe(true);
  for (const extra of [{}, fields, { instruction_received_at: a }, ...values.map(jurisdiction_type =>
    ({ ...fields, jurisdiction_type, reversibility_class: "reversible" }))]) {
    expect(parse(extra).success).toBe(true);
  }
  for (const key of [...Object.keys(fields), "jurisdiction_type"]) {
    const result = parse({ [key]: "unsupported" });
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error.issues[0].message).toContain(key);
  }
});

it("requires a timezone and checks chronological order across missing steps", () => {
  for (const value of [a, b, c, "2026-09-10T09:00:01.100Z"]) expect(schema.isStrictDatetime(value)).toBe(true);
  for (const value of ["2026-09-10", a.slice(0, -1), "today", "20260910"]) expect(schema.isStrictDatetime(value)).toBe(false);
  for (const [start, middle, end] of [[a, b, c], [c, c, c], [a, null, null], [null, null, c], [null, b, c]]) {
    expect(schema.validateTimestampOrdering(start, middle, end)).toEqual({ valid: true, message: null });
  }
  for (const [start, middle, end, field] of [[b, a, c, "reasoning_started_at"], [a, c, b, "action_taken_at"],
    [b, null, a, "action_taken_at"], [null, b, a, "action_taken_at"]] as const) {
    expect(schema.validateTimestampOrdering(start, middle, end)).toEqual({ valid: false, message: expect.stringContaining(field) });
  }
});

it("calculates elapsed milliseconds only when both endpoints exist", () => {
  const responsibility = { jurisdiction_type: "human_approved" };
  for (const meta of [{}, { confidence_level: 0.3 }]) expect(schema.buildTimingBreakdown(meta)).toBeNull();
  expect(schema.buildTimingBreakdown(responsibility)).toMatchObject(responsibility);
  expect(schema.buildTimingBreakdown({ instruction_received_at: a })).toMatchObject({
    instruction_received_at: a, reasoning_duration_ms: null, total_duration_ms: null,
  });
  expect(schema.buildTimingBreakdown({ ...fields, ...responsibility })).toEqual({
    ...fields, ...responsibility, reasoning_duration_ms: 6750, total_duration_ms: 10000,
  });
});

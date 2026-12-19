import { describe, expect, it } from "vitest";
import { planFile, planMatches, statedPlan } from "../../client/src/lib/stated-plan";
import { digest } from "../support";
import { createHash } from "node:crypto";

const sha = (text: string) => createHash("sha256").update(text).digest("hex");
const plan = { actor: "desk", action: "send notice", rationale: "Review complete: “ok” — 100%" };

describe("stated plan", () => {
  it("matches the compact JSON file regardless of stored key order", async () => {
    const hash = sha(`{"actor":"desk","action":"send notice","rationale":"Review complete: “ok” — 100%"}`);
    const stored = statedPlan({ rationale: plan.rationale, type: "alignment_check", action: plan.action, actor: plan.actor })!;
    expect(await planMatches(stored, hash)).toBe(true);
  });

  it("rejects an edited reason and an unrelated hash", async () => {
    const hash = sha(planFile(plan));
    expect(await planMatches({ ...plan, rationale: plan.rationale + "." }, hash)).toBe(false);
    expect(await planMatches(plan, digest())).toBe(false);
  });

  it("omits absent fields and needs a written reason", () => {
    expect(planFile(statedPlan({ rationale: "r" })!)).toBe(`{"rationale":"r"}`);
    for (const value of [null, undefined, "x", {}, { rationale: "  " }, { rationale: 7 }]) expect(statedPlan(value)).toBeNull();
  });
});

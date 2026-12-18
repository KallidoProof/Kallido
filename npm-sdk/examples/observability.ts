import type { PolicyIncident, ConfidenceTrail, PolicyCheckResult } from "../src/index.js";

const issue: PolicyIncident = {
  recordId: "release", rule: "confidence_below_threshold", threshold: .95,
  confidenceLevel: .72, reversibilityClass: "irreversible", thresholdStage: "final",
};

interface Reader {
  getPolicyCheck(id: string): Promise<Pick<PolicyCheckResult, "policyIncidents">>;
  getConfidenceTrail(id: string): Promise<Pick<ConfidenceTrail, "currentConfidence" | "totalAnchors" | "isFinalized">
    & { stages: readonly unknown[] }>;
}

const sample: Reader = {
  async getPolicyCheck() { return { policyIncidents: [issue] }; },
  async getConfidenceTrail() {
    return { currentConfidence: .72, totalAnchors: 2, isFinalized: false, stages: ["plan", "release"] };
  },
};

export async function review(url?: string, client: Reader = sample, decision_id = "dispatch") {
  const { policyIncidents: incidents } = await client.getPolicyCheck(decision_id);
  let delivered = 0;
  for (const row of incidents) {
    const body = JSON.stringify({ event: "policy_incident", decision_id, rule: row.rule,
      record_id: row.recordId, confidence_level: row.confidenceLevel, threshold: row.threshold,
      threshold_stage: row.thresholdStage, reversibility_class: row.reversibilityClass });
    console.error(body);
    if (!url) continue;
    try {
      const response = await fetch(url, { method: "POST", body, signal: AbortSignal.timeout(5000),
        headers: { "Content-Type": "application/json" } });
      if (!response.ok) throw new Error("HTTP " + response.status);
      delivered++;
    } catch (error) {
      console.warn(JSON.stringify({ event: "webhook_error", detail: String(error) }));
    }
  }
  const { stages, currentConfidence, isFinalized, totalAnchors } = await client.getConfidenceTrail(decision_id);
  console.error(JSON.stringify({ event: "audit_trail", decision_id, current_confidence: currentConfidence,
    stages: stages.length, is_finalized: isFinalized, total_anchors: totalAnchors }));
  return { decision_id, incidents: incidents.length, delivered, stages: stages.length };
}

if (process.argv[1]?.endsWith("observability.ts")) {
  review(process.env.INCIDENT_WEBHOOK_URL).then(result => console.log(JSON.stringify(result)));
}

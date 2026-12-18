import type {
  Record as AnchorRecord, BatchFailure, BatchResult, BatchResultSummary, PricingInfo,
  RegistrationResult, TimingBreakdown, TrialInfo,
} from "./types.js";

function parseTimingBreakdown(
  raw: Record<string, unknown>
): TimingBreakdown | undefined {
  const mapping = {
    instruction_received_at: "instructionReceivedAt", reasoning_started_at: "reasoningStartedAt",
    action_taken_at: "actionTakenAt", jurisdiction_type: "jurisdictionType",
    reasoning_duration_ms: "reasoningDurationMs", total_duration_ms: "totalDurationMs",
  } as const;
  const entries = Object.entries(mapping).filter(([field]) => raw[field] != null);
  if (!entries.length) return undefined;
  return Object.fromEntries(entries.map(([field, name]) => [name, raw[field]])) as TimingBreakdown;
}

export function parseRecord(data: Record<string, unknown>): AnchorRecord {
  const metadata = data.metadata as Record<string, unknown> | null;
  const timing = data.timing_breakdown ?? metadata?.timing_breakdown ?? metadata;
  const record = data as unknown as AnchorRecord;
  if (!timing) return record;
  const timingBreakdown = parseTimingBreakdown(timing as Record<string, unknown>);
  return timingBreakdown ? { ...record, timingBreakdown } : record;
}

export function parseBatchResult(data: Record<string, unknown>): BatchResult {
  const rawResults = (data.results as Array<Record<string, unknown>>) || [];
  const results = rawResults.map(row => "reason" in row ? row as unknown as BatchFailure : parseRecord(row));
  const total = (data.total as number) ?? rawResults.length;
  const created = (data.created as number) ?? 0;
  const existing = (data.existing as number) ?? 0;

  const summary: BatchResultSummary = {
    total,
    created,
    existing,
    get anchored() { return created; },
    get failed() { return total - created - existing; },
  };

  return {
    batchId: (data.batch_id as string) || "",
    trial: data.trial as TrialInfo | undefined,
    credits: data.credits as Record<string, unknown> | undefined,
    results,
    summary,
  };
}

export function parsePricingInfo(data: Record<string, unknown>): PricingInfo {
  const tiers = Array.isArray(data.tiers) ? data.tiers : [];
  return {
    raw: data, protocol: String(data.protocol ?? ""), version: String(data.version ?? ""),
    paymentMethods: (data.payment_methods ?? []) as PricingInfo["paymentMethods"],
    priceUsd: Number(data.price_usd ?? data.current_price ?? 0),
    tiers: tiers.map(row => ({
      minRecords: row.min_records ?? row.min ?? 0, maxRecords: row.max_records ?? row.max ?? null,
      priceUsd: row.price_usd ?? row.price ?? 0,
    })),
  };
}

export function parseRegistrationResult(
  data: Record<string, unknown>
): RegistrationResult {
  const trialData = (data.trial as Record<string, unknown>) || {};
  const trial: TrialInfo = {
    limit: (trialData.limit as number) ?? 0,
    used: (trialData.used as number) ?? 0,
    left: (trialData.left as number) ?? 0,
  };
  return {
    agentId: data.agent_id as string,
    apiKey: (data.api_key as string) || "",
    agentName: (data.agent_name as string) || "",
    trial,
    endpoints: (data.endpoints as Record<string, string>) || {},
    raw: data,
  };
}

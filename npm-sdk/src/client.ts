import { basename } from "path";
import { ValidationError } from "./errors.js";
import { requestJson } from "./transport.js";
import { hashFile } from "./hash.js";
import {
  parseRecord,
  parseBatchResult,
  parsePricingInfo,
  parseRegistrationResult,
} from "./parse.js";
import type {
  Record as AnchorRecord,
  BatchResult,
  PricingInfo,
  RegistrationResult,
  DecisionOptions,
  BatchFileEntry,
  KallidoClientOptions,
  ConfidenceOptions,
  TrackRecord,
  ConfidenceTrail,
  ConfidenceTrailStage,
  ConfidenceTrailDrift,
  ContextDrift,
  ContextDriftStage,
  PolicyIncident,
  PolicyCheckResult,
  ReversibilityClass,
  AlignmentLinkResult,
} from "./types.js";
import { JURISDICTION_TYPES } from "./types.js";

const DEFAULT_BASE_URL = "https://kallido.xyz";
const DEFAULT_TIMEOUT = 30_000;

function readSdkEnvironment(): { apiKey: string; baseUrl?: string } {
  // Keep this SDK browser-safe while allowing zero-config server-side use.
  const env = typeof process === "undefined" ? undefined : process.env;
  return {
    apiKey: env?.KALLIDO_API_KEY ?? "",
    baseUrl: env?.KALLIDO_BASE_URL,
  };
}

function encodeTiming(timing: ConfidenceOptions["timing"]) {
  if (!timing) return {};
  const { jurisdictionType, instructionReceivedAt, reasoningStartedAt, actionTakenAt } = timing;
  if (jurisdictionType !== undefined && !JURISDICTION_TYPES.includes(jurisdictionType)) {
    throw new ValidationError("timing.jurisdictionType must be one of: " + JURISDICTION_TYPES.join(", "));
  }
  return Object.fromEntries(Object.entries({
    instruction_received_at: instructionReceivedAt, reasoning_started_at: reasoningStartedAt,
    action_taken_at: actionTakenAt, jurisdiction_type: jurisdictionType,
  }).filter(([, value]) => value !== undefined));
}

function driftFields(row: Record<string, unknown>): ConfidenceTrailDrift {
  const list = (key: string) => Array.isArray(row[key]) ? row[key] as string[] : [];
  return {
    contextCoherent: row.context_coherent !== false, driftScore: Number(row.drift_score ?? 0),
    fieldsMonitored: list("fields_monitored"), fieldsDrifted: list("fields_drifted"),
    fieldsStable: list("fields_stable"), fieldsAbsent: list("fields_absent"),
  };
}

function incidents(data: Record<string, unknown>, fallback: number): PolicyIncident[] {
  if (!Array.isArray(data.policy_incidents)) return [];
  return data.policy_incidents.map(item => ({
    rule: item.rule ?? "", threshold: item.threshold ?? fallback,
    recordId: item.record_id ?? "", confidenceLevel: item.confidence_level ?? null,
    reversibilityClass: item.reversibility_class ?? "reversible", thresholdStage: item.threshold_stage ?? null,
  }));
}

export class KallidoClient {
  private readonly connection: Required<KallidoClientOptions>;
  registration: RegistrationResult | null = null;

  constructor({ apiKey, baseUrl, timeout = DEFAULT_TIMEOUT }: KallidoClientOptions = {}) {
    const defaults = readSdkEnvironment();
    this.connection = {
      timeout, apiKey: apiKey ?? defaults.apiKey,
      baseUrl: (baseUrl ?? defaults.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, ""),
    };
  }

  static async register(
    agentName: string,
    options: Omit<KallidoClientOptions, "apiKey"> & { webhookUrl?: string } = {}
  ): Promise<KallidoClient> {
    const temp = new KallidoClient(options);
    const data = await temp.request("POST", "/v1/agents", {
      body: { agent_name: agentName, webhook_url: options.webhookUrl },
      authRequired: false,
    });
    const result = parseRegistrationResult(data);
    const client = new KallidoClient({
      ...options,
      apiKey: result.apiKey,
    });
    client.registration = result;
    return client;
  }

  async anchorFile(
    path: string,
    author: string,
    name?: string,
    decision?: DecisionOptions
  ): Promise<AnchorRecord> {
    this.requireAuth();
    const hash = await hashFile(path);
    const resolvedName = name ?? basename(path);
    return this.anchor(hash, resolvedName, author, decision);
  }

  async anchor(
    hash: string,
    name: string,
    author: string,
    decision?: DecisionOptions
  ): Promise<AnchorRecord> {
    this.requireAuth();

    const metadata = { ...decision?.metadata };
    for (const field of ["actor", "action", "rationale", "action_taken_at"] as const) {
      if (decision?.[field] !== undefined) metadata[field] = decision[field];
    }
    if (decision?.reversibilityClass !== undefined) metadata.reversibility_class = decision.reversibilityClass;
    const body = { hash, name, author, webhook_url: decision?.webhookUrl,
      ...(Object.keys(metadata).length ? { metadata } : {}) };
    return parseRecord(await this.request("POST", "/v1/records", { body }));
  }

  async anchorIntent(hash: string, name: string, author: string, options: DecisionOptions = {}): Promise<AnchorRecord> {
    return this.anchor(hash, name, author, {
      ...options,
      metadata: { ...options.metadata, type: "alignment_check" },
    });
  }

  async anchorBatch(files: BatchFileEntry[], webhookUrl?: string): Promise<BatchResult> {
    this.requireAuth();

    if (files.length === 0 || files.length > 40) {
      throw new Error("Batch record supports a maximum of 40 files and requires at least one");
    }

    const entries = files.map(({ name = "unknown", hash, metadata, timing }) => {
      const fields = { ...metadata, ...encodeTiming(timing) };
      return Object.keys(fields).length ? { name, hash, metadata: fields } : { name, hash };
    });

    const payload: Record<string, unknown> = { files: entries };
    if (webhookUrl) payload.webhook_url = webhookUrl;
    const author = files.find((f) => f.author)?.author;
    if (author) payload.author = author;

    const data = await this.request("POST", "/v1/records/batch", { body: payload });
    return parseBatchResult(data);
  }

  async getRecord(recordId: string): Promise<AnchorRecord> {
    const data = await this.request("GET", `/v1/records/${encodeURIComponent(recordId)}`, {
      authRequired: false,
    });
    return parseRecord(data);
  }

  async check(hash: string): Promise<AnchorRecord> {
    const data = await this.request("GET", `/v1/records/by-hash/${encodeURIComponent(hash)}`, {
      authRequired: false,
    });
    return parseRecord(data);
  }

  async anchorForecast(
    hash: string,
    name: string,
    author: string,
    confidence: ConfidenceOptions,
    decision?: DecisionOptions
  ): Promise<AnchorRecord> {
    this.requireAuth();

    if (!Number.isFinite(confidence.confidenceLevel) || confidence.confidenceLevel < 0 || confidence.confidenceLevel > 1) {
      throw new ValidationError(
        "confidenceLevel must be between 0.0 and 1.0",
        {}
      );
    }
    if (!confidence.decisionId || confidence.decisionId.trim().length === 0) {
      throw new ValidationError("decisionId is required", {});
    }

    const metadata: Record<string, unknown> = {
      ...decision?.metadata, confidence_level: confidence.confidenceLevel,
      threshold_stage: confidence.thresholdStage, decision_id: confidence.decisionId,
    };
    const timing = confidence.timing;
    Object.assign(metadata, encodeTiming(timing));
    return this.anchor(hash, name, author, { ...decision, metadata,
      action_taken_at: timing?.actionTakenAt ?? decision?.action_taken_at,
      reversibilityClass: confidence.reversibilityClass ?? decision?.reversibilityClass });
  }

  async getConfidenceTrail(decisionId: string): Promise<ConfidenceTrail> {
    if (!decisionId || !decisionId.trim()) {
      throw new ValidationError("decisionId is required", {});
    }
    const data = await this.request(
      "GET",
      `/v1/decisions/${encodeURIComponent(decisionId)}/trail`,
      { authRequired: false }
    );

    const rawStages = (data.stages as any[]) || [];
    const stages: ConfidenceTrailStage[] = rawStages.map((s: any) => ({
      recordId: s.record_id || "",
      name: s.name || "",
      hash: s.hash || "",
      confidenceLevel: s.confidence_level ?? null,
      thresholdStage: s.threshold_stage ?? null,
      reversibilityClass: (s.metadata?.reversibility_class ?? null) as ReversibilityClass | null,
      author: s.author || "",
      chain: {
        id: s.chain?.id,
        name: s.chain?.name,
        cluster: s.chain?.cluster,
        tx: s.chain?.tx ?? null,
        explorerUrl: s.chain?.explorer_url ?? null,
        status: s.chain?.status || "",
      },
      anchoredAt: s.anchored_at || "",
      metadata: s.metadata || {},
    }));

    const contextDrift = data.context_drift ? driftFields(data.context_drift as Record<string, unknown>) : null;
    const policyIncidents = incidents(data, .95);

    return {
      decisionId: String(data.decision_id || decisionId),
      totalAnchors: Number(data.total_anchors ?? stages.length),
      currentConfidence: (data.current_confidence as number) ?? null,
      currentStage: (data.current_stage as string) ?? null,
      isFinalized: (data.is_finalized as boolean) || false,
      policyCompliant: (data.policy_compliant as boolean) ?? true,
      policyIncidents,
      contextDrift,
      stages,
    };
  }

  async getContextDrift(decisionId: string): Promise<ContextDrift> {
    if (!decisionId || !decisionId.trim()) {
      throw new ValidationError("decisionId is required", {});
    }
    const data = await this.request(
      "GET",
      `/v1/decisions/${encodeURIComponent(decisionId)}/drift`,
      { authRequired: false }
    );

    const rows = Array.isArray(data.stages) ? data.stages : [];
    const stages: ContextDriftStage[] = rows.map(row => ({
      recordId: row.record_id ?? "", stageIndex: row.stage_index ?? 0, anchoredAt: row.anchored_at ?? "",
      executionContext: row.execution_context ?? {}, contextBreak: Boolean(row.context_break),
      driftedFields: row.drifted_fields ?? [],
    }));
    return { ...driftFields(data), stages, totalAnchors: Number(data.total_anchors ?? stages.length),
      decisionId: String(data.decision_id || decisionId) };
  }

  async linkAlignment(
    intentRecordId: string,
    outcomeRecordId: string
  ): Promise<AlignmentLinkResult> {
    this.requireAuth();
    if (!intentRecordId || !intentRecordId.trim())
      throw new ValidationError("intentRecordId is required", {});
    if (!outcomeRecordId || !outcomeRecordId.trim())
      throw new ValidationError("outcomeRecordId is required", {});

    const data = await this.request("POST", "/v1/alignment/link", {
      body: { intent_record_id: intentRecordId, outcome_record_id: outcomeRecordId },
    });

    const cc = (data.alignment_check as Record<string, unknown>) || {};
    const sb = data.score_breakdown as Record<string, unknown> | undefined;
    return {
      alignmentScore: data.alignment_score as number,
      alignmentScorePercent: data.alignment_score_percent as number,
      linked: data.linked as boolean,
      success: (data.success as boolean) ?? false,
      alreadyLinked: (data.already_linked as boolean) ?? false,
      alignmentCheck: {
        id: (cc.id as string) ?? "",
        intentRecordId: (cc.intent_record_id as string) ?? intentRecordId,
        linkedRecordId: (cc.linked_record_id as string) ?? null,
        intentHash: (cc.intent_hash as string) ?? "",
        alignmentScore:
          cc.alignment_score != null ? (cc.alignment_score as number) : null,
        createdAt: (cc.created_at as string) ?? null,
      },
      scoreBreakdown: sb
        ? {
            linked: (sb.linked as boolean) ?? false,
            actionWithin1h: (sb.action_within_1h as boolean) ?? false,
            actionReferencesIntent: (sb.action_references_intent as boolean) ?? false,
            actionConfirmedOnChain:
              (sb.action_confirmed_on_chain as boolean) ?? false,
            executionPrecededIntent:
              (sb.execution_preceded_intent as boolean) ?? false,
          }
        : null,
      message: (data.message as string) ?? "",
      raw: data,
    };
  }

  async getTrackRecord(wallet: string): Promise<TrackRecord> {
    const data = await this.request("GET", `/v1/track-record/${encodeURIComponent(wallet)}`, { authRequired: false });
    return data as unknown as TrackRecord;
  }

  async getPricing(): Promise<PricingInfo> {
    const data = await this.request("GET", "/v1/pricing", {
      authRequired: false,
    });
    return parsePricingInfo(data);
  }

  private requireAuth(): void {
    if (!this.connection.apiKey) {
      throw new Error(
        "apiKey is required — call KallidoClient.register() or pass an apiKey"
      );
    }
  }

  async getPolicyCheck(decisionId: string): Promise<PolicyCheckResult> {
    if (!decisionId || !decisionId.trim()) {
      throw new ValidationError("decisionId is required", {});
    }
    const data = await this.request(
      "GET",
      `/v1/records/policy-check?decision_id=${encodeURIComponent(decisionId)}`,
      { authRequired: false }
    );
    return {
      decisionId: (data.decision_id as string) ?? decisionId,
      totalAnchors: (data.total_anchors as number) ?? 0,
      policyCompliant: (data.policy_compliant as boolean) ?? true,
      policyIncidents: incidents(data, 0),
      checkedAt: (data.checked_at as string) ?? "",
      raw: data,
    };
  }

  private request(method: string, path: string, options: { body?: Record<string, unknown>; authRequired?: boolean } = {}) {
    const { apiKey, baseUrl, timeout } = this.connection;
    return requestJson(method, baseUrl + path, timeout, options.body, options.authRequired === false ? "" : apiKey);
  }
}

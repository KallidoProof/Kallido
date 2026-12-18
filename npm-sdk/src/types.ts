type Dictionary<T> = { [key: string]: T };

export type JurisdictionType =
  | "instruction_following"
  | "autonomous_inference"
  | "human_approved";

export const JURISDICTION_TYPES: readonly JurisdictionType[] = [
  "instruction_following",
  "autonomous_inference",
  "human_approved",
] as const;

export interface TimingBreakdown {
  instructionReceivedAt?: string;
  reasoningStartedAt?: string;
  actionTakenAt?: string;
  jurisdictionType?: JurisdictionType;
  reasoningDurationMs?: number;
  totalDurationMs?: number;
}

export type RecordStatus = "pending" | "final" | "failed";

export interface Chain {
  /** CAIP-2 identifier of the Solana cluster, e.g. "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp". */
  id: string;
  name: string;
  /** "mainnet", "devnet" or "localnet". */
  cluster?: string;
  /** Solana transaction signature (base58) once the memo is sent. */
  tx: string | null;
  explorer_url: string | null;
  status: RecordStatus;
}

export interface Record {
  record_id: string;
  record_ref?: string;
  hash: string;
  name: string;
  record_url: string;
  status: RecordStatus;
  chain: Chain;
  existing?: boolean;
  anchored_at?: string;
  author?: string | null;
  metadata?: Dictionary<unknown> | null;
  trial?: TrialInfo;
  webhook?: { url: string; secret: string };
  timingBreakdown?: TimingBreakdown;
}

export interface BatchFailure {
  hash: string;
  name: string;
  reason: string;
  status: "failed";
}

export interface BatchResultSummary {
  total: number;
  created: number;
  existing: number;
  anchored: number;
  failed: number;
}

export interface BatchResult {
  batchId: string;
  trial?: TrialInfo;
  credits?: Dictionary<unknown>;
  results: (Record | BatchFailure)[];
  summary: BatchResultSummary;
}

export interface PricingTier {
  minRecords: number;
  maxRecords: number | null;
  priceUsd: number;
}

export interface PricingInfo {
  protocol: string;
  version: string;
  priceUsd: number;
  tiers: PricingTier[];
  paymentMethods: Array<Dictionary<string>>;
  raw: Dictionary<unknown>;
}

export interface TrialInfo {
  limit: number;
  used: number;
  left: number;
}

export interface RegistrationResult {
  agentId: string;
  apiKey: string;
  agentName: string;
  trial: TrialInfo;
  endpoints: Dictionary<string>;
  raw: Dictionary<unknown>;
}

export interface DecisionOptions {
  webhookUrl?: string;
  actor?: string;
  action?: string;
  action_taken_at?: string;
  rationale?: string;
  reversibilityClass?: ReversibilityClass;
  metadata?: Dictionary<unknown>;
}

interface Artifact { hash: string; name: string; author: string }
export interface AnchorHashOptions extends DecisionOptions, Artifact {}

export type ThresholdStage = "initial" | "partial" | "pre-commitment" | "final";

export type ReversibilityClass = "reversible" | "costly" | "irreversible";

interface DecisionRef { decisionId: string }
export interface ConfidenceOptions extends DecisionRef {
  confidenceLevel: number;
  thresholdStage: ThresholdStage;
  reversibilityClass?: ReversibilityClass;
  timing?: TimingBreakdown;
}

interface ConfidencePoint {
  recordId: string;
  confidenceLevel: number | null;
  thresholdStage: string | null;
}

export interface ConfidenceTrailStage extends Artifact, ConfidencePoint {
  reversibilityClass: ReversibilityClass | null;
  chain: {
    id: string;
    name: string;
    cluster?: string;
    tx: string | null;
    explorerUrl: string | null;
    status: string;
  };
  anchoredAt: string;
  metadata: Dictionary<unknown>;
}

export interface ConfidenceTrailDrift {
  contextCoherent: boolean;
  driftScore: number;
  fieldsMonitored: string[];
  fieldsDrifted: string[];
  fieldsStable: string[];
  fieldsAbsent: string[];
}

export interface PolicyIncident extends ConfidencePoint {
  reversibilityClass: ReversibilityClass;
  threshold: number;
  rule: string;
}

interface DecisionSummary extends DecisionRef { totalAnchors: number }
export interface ConfidenceTrail extends DecisionSummary {
  currentConfidence: number | null;
  currentStage: string | null;
  isFinalized: boolean;
  policyCompliant: boolean;
  policyIncidents: PolicyIncident[];
  contextDrift: ConfidenceTrailDrift | null;
  stages: ConfidenceTrailStage[];
}

export interface PolicyCheckResult {
  decisionId: string;
  totalAnchors: number;
  policyCompliant: boolean;
  policyIncidents: PolicyIncident[];
  checkedAt: string;
  raw: Dictionary<unknown>;
}

export interface AlignmentScoreBreakdown {
  linked: boolean;
  actionWithin1h: boolean;
  actionReferencesIntent: boolean;
  actionConfirmedOnChain: boolean;
  executionPrecededIntent: boolean;
}

export interface AlignmentCheckRecord {
  id: string;
  intentRecordId: string;
  linkedRecordId: string | null;
  intentHash: string;
  alignmentScore: number | null;
  createdAt: string | null;
}

export interface AlignmentLinkResult {
  alignmentScore: number;
  alignmentScorePercent: number;
  linked: boolean;
  success: boolean;
  alreadyLinked: boolean;
  alignmentCheck: AlignmentCheckRecord;
  scoreBreakdown: AlignmentScoreBreakdown | null;
  message: string;
  raw: Dictionary<unknown>;
}

export interface BatchFileEntry extends Pick<Artifact, "hash">, Partial<Pick<Artifact, "name" | "author">> {
  metadata?: Dictionary<unknown>;
  timing?: TimingBreakdown;
}

export interface KallidoClientOptions { apiKey?: string; baseUrl?: string; timeout?: number }

type ContextField = "model_hash" | "tools_version" | "strategy_snapshot" | "operator_scope";
export interface ExecutionContext extends globalThis.Record<ContextField, string | null> {
  [key: string]: string | null;
}

export interface ContextDriftStage extends Pick<ConfidenceTrailStage, "recordId" | "anchoredAt"> {
  stageIndex: number;
  executionContext: ExecutionContext;
  contextBreak: boolean;
  driftedFields: string[];
}

export interface ContextDrift extends DecisionSummary, ConfidenceTrailDrift {
  stages: ContextDriftStage[];
}

export interface TrackRecord {
  wallet: string;
  score: number;
  grade: "New" | "Established" | "Proven" | "Exemplary";
  rank: number | null;
  components: Dictionary<number>;
  penalties: Dictionary<number>;
  anchors_total: number;
  anchors_30d: number;
  active_weeks_12: number;
  first_anchor_at: string | null;
  last_anchor_at: string | null;
  updated_at: string;
}

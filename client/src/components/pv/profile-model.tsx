import { type PublicTrackRecord } from "@shared/track-record";

interface EndorsementRecord {
  id: string;
  endorser_wallet: string;
  endorser_name: string;
  domain: string;
  framework: string;
  title: string;
  description: string | null;
  expires_at: string | null;
  created_at: string;
  endorser_confirmed_records?: number;
  endorser_grade?: "New" | "Established" | "Proven" | "Exemplary";
  endorsement_value?: number;
}

export interface TimelineEvent {
  id: string;
  name: string;
  hash: string;
  chain_status: string;
  tx_hash: string | null;
  metadata: any;
  created_at: string;
  event_type: "record" | "metadata_record" | "audit";
  action_description: string | null;
  model_hash: string | null;
  strategy_hash: string | null;
  version_number: string | null;
}

export interface AgentProfile extends PublicTrackRecord {
  walletAddress: string;
  agentName: string | null;
  agentCategory: string | null;
  agentDescription: string | null;
  agentWebsite: string | null;
  activeEndorsements: number;
  recentRecords: {
    record_id: string;
    name: string;
    status: string | null;
    anchored_at: string | null;
  }[];
  endorsements: EndorsementRecord[];
  execution_context_summary?: {
    decision_chains_30d: number;
    chains_with_drift: number;
    has_recent_drift: boolean;
    last_drift_detected_at: string | null;
  };
}

export interface IncidentRecord {
  id: string;
  wallet_address: string;
  anchor_id: string | null;
  type: "minor" | "major";
  status: "proposed" | "confirmed" | "rejected";
  reason: string | null;
  auto_confirmed: boolean;
  detected_at: string;
  confirmed_at: string | null;
}

export interface AlignmentCheckEntry {
  id: string;
  intent_record_id: string;
  linked_anchor_id: string | null;
  intent_hash: string;
  alignment_score: number | null;
  created_at: string;
  intent_name: string | null;
  intent_status: string | null;
  intent_tx: string | null;
  intent_statement: string | null;
  intent_decision: string | null;
  outcome_name: string | null;
  outcome_status: string | null;
  outcome_tx: string | null;
  outcome_created_at: string | null;
  status: "linked" | "pending" | "mismatch";
  linked_within_1h: boolean | null;
}

export interface AlignmentData {
  wallet_address: string;
  aggregate: {
    total_anchors: number;
    linked_count: number;
    linked_within_1h: number;
    pending_count: number;
    mismatch_count: number;
    alignment_rate: number | null;
    avg_alignment_score: number | null;
  };
  checks: AlignmentCheckEntry[];
  total: number;
}

export interface TrackRecordSnapshot {
  score: number;
  grade: string;
  rank: number | null;
  date: string;
}

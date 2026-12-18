export const trialWindows = { all: 0, "7d": 7, "30d": 30 } as const;
export type FunnelWindow = keyof typeof trialWindows;
type Counts<K extends string> = Record<K, number>;
type Dates<K extends string> = Record<K, string | null>;
type Visits = Counts<"visits" | "unique_ips"> & Dates<"first_seen" | "last_seen">;
type Direct = Counts<"direct_visits" | "direct_unique_ips">;
type Visitors = Counts<"human_visitors" | "agent_visitors">;
type Report<Row, Summary> = { rows: Row[]; summary: Summary; generated_at: string };
export type FunnelCounts = Counts<"registrations" | "converted"> & { conversion_rate: number | null };
type TrialPeriod = {
  key: FunnelWindow;
  from: string | null;
  to: string;
  funnel: FunnelCounts;
  previous: FunnelCounts | null;
};

export interface PublicStats {
  records: Counts<"total" | "last_24h" | "last_5m" | "week" | "month" | "previous_week"> & {
    by_source: Counts<"api" | "trial" | "user">;
    by_status: Counts<string>;
    daily: Array<{ date: string; count: number }>;
  };
  webhooks: Counts<"total" | "delivered" | "failed" | "pending"> & { success_rate: number | null };
  blockchain: Counts<"total_success" | "total_failed"> & Dates<"last_known_latency_at" | "last_success_at"> & {
    avg_latency_ms: number | null;
    last_known_latency_ms: number | null;
  };
  traffic?: Visitors & Counts<"total_visits" | "unique_ips"> & {
    sources?: Omit<TrafficSourceRow, "first_seen" | "last_seen">[];
    sources_summary?: Referrals;
  };
  agents?: Counts<"unique_active" | "total_api_keys" | "trial_agents" | "trial_records_used">;
  periods?: TrialPeriod[];
  generated_at: string;
}

export interface HealthData {
  status: string;
  components: Record<string, { status: string; latency_ms?: number }>;
  uptime_seconds: number;
}


type Referrals = Direct & Counts<"referred_visits" | "referred_unique_ips" | "unique_referrers">;
export type TrafficSourceRow = Visits & Counts<"human_visits" | "agent_visits"> & {
  referrer_host: string;
  source_label: string;
};
export type TrafficSources = Report<TrafficSourceRow, Referrals & Counts<"total_visits" | "total_unique_ips">> & {
  window_days: number;
};
export type UtmSourceRow = Visits & { utm_source: string | null; conversions: number };
export type UtmStats = Report<UtmSourceRow, Direct & Counts<
  "total_utm_visits" | "total_utm_unique_ips" | "total_sources" | "total_conversions" | "total_all_visits" | "total_all_unique_ips"
>>;

export interface RateLimitStatRow {
  namespace: string;
  key_hash: string;
  count: number;
  reset_at: string;
}

export interface RateLimitStats {
  generated_at: string;
  top_n_per_namespace: number;
  namespaces: Record<string, RateLimitStatRow[]>;
}

export type AdminStats = Pick<PublicStats, "records" | "periods">;

export interface ExhaustedRecordCallback {
  recordId: string;
  attempts: number;
  lastAttempt: string | null;
  destination: string;
}

export interface ExhaustedRecordCallbacksData {
  callbacks: ExhaustedRecordCallback[];
  limit: number;
}

type Activity = Counts<"events" | "visitors" | "unlinked_events">;
type Outcomes = Counts<"registrations" | "successful_records">;
type ActivationStage = "scenario_selected" | "primary_cta_clicked" | "registered" | "first_record" | "second_record";
export interface ConversionFunnelData {
  timezone: string;
  window_days: number;
  rows: Array<Activity & {
    date: string;
    stage: "cta" | "registration" | "record" | "purchase";
    outcome: "seen" | "clicked" | "started" | "success" | "failure";
    http_class: "0xx" | "2xx" | "3xx" | "4xx" | "5xx";
    traffic_segment: "human_browser" | "declared_agent" | "crawler_scanner" | "api_client";
  }>;
  totals: Activity & Outcomes & Counts<
    "unlinked_api_events" | "cta_views" | "cta_clicks" | "primary_cta_clicks" | "scenario_engagements" |
    "first_record_visitors" | "repeat_record_visitors"
  >;
  last_7_complete_days: Outcomes;
  collection: Dates<"first_event_at" | "last_event_at"> & Counts<"events_in_window" | "events_last_24h"> & {
    confirmed: boolean;
  };
  activation_review: {
    window_days: number;
    minimum_transition_visitors: number;
    counting_model: {
      stage_totals: "directional_distinct_identified_browsers";
      conversions: "same_browser_cookie_adjacent_stages_in_order";
      sequence_window_days: number;
      transition_attribution: "upstream_traffic_segment";
      unlinked_activity: "events_only_excluded_from_visitors_and_transitions";
    };
    stage_order: ActivationStage[];
    overall: ActivationReviewSegment;
    by_traffic_segment: ActivationReviewSegment[];
    largest_segment_drop_off: ActivationReviewSegment | null;
    campaign_attribution: {
      model: "first_touch_30d";
      missing_source_label: string;
      minimum_entry_visitors: number;
    };
    by_utm_source: CampaignActivationReview[];
    largest_campaign_drop_off: CampaignActivationReview | null;
    recommendation: Recommendation;
  };
  alerts: Array<{ severity: "warning"; condition: string; message: string }>;
  generated_at: string;
}

type Recommendation = Counts<"minimum_sample_size" | "sample_size"> & {
  status: "ready" | "low_confidence" | "awaiting_traffic";
  message: string;
  hypothesis: string | null;
};
export type ActivationReviewDrop = Counts<"from_visitors" | "to_visitors" | "converted_visitors" | "lost_visitors"> & {
  from_stage: string;
  to_stage: string;
  conversion_rate: number | null;
  drop_off_rate: number | null;
};

export interface ActivationReviewSegment {
  traffic_segment: string;
  stages: Array<{
    stage: ActivationStage;
    visitors: number;
    from_previous: number | null;
  }>;
  cohort_transitions: ActivationReviewDrop[];
  largest_drop_off: ActivationReviewDrop | null;
  low_confidence_drop_off: ActivationReviewDrop | null;
  recommendation_sample_size: number;
}

export type CampaignActivationReview = Omit<ActivationReviewSegment, "traffic_segment"> & {
  campaign_source: string;
  original_sources: string[];
  entry_visitors: number;
  recommendation_eligible: boolean;
};

export interface ProposedIncident {
  id: string;
  wallet_address: string;
  anchor_id: string | null;
  type: string;
  reason: string | null;
  detected_at: string;
  auto_confirmed: boolean;
  notes: string | null;
}

export interface ProposedIncidentsData {
  incidents: ProposedIncident[];
  total: number;
}

const order = ["scenario_selected", "primary_cta_clicked", "registered", "first_record", "second_record"];
const generated_at = "2026-10-11T12:23:34Z";
const minimum = 10;
const direct = "direct / unknown";

function campaign(campaign_source: string, counts: number[], index: number, original?: string) {
  const stages = order.map((stage, i) => ({ stage, visitors: counts[i] }));
  const from = stages[index], to = stages[index + 1];
  const eligible = counts[0] >= minimum;
  const rate = Math.round(100 * to.visitors / from.visitors);
  return {
    campaign_source, original_sources: original ? [original] : [], stages,
    entry_visitors: counts[0], recommendation_eligible: eligible,
    recommendation_sample_size: eligible ? from.visitors : counts[0], low_confidence_drop_off: null,
    largest_drop_off: eligible ? {
      from_stage: from.stage, to_stage: to.stage, conversion_rate: rate, drop_off_rate: 100 - rate,
      from_visitors: from.visitors, to_visitors: to.visitors, converted_visitors: to.visitors,
      lost_visitors: from.visitors - to.visitors,
    } : null,
  };
}

const newsletter = campaign("newsletter", [10, 8, 4, 3, 2], 1, "Newsletter");
const activation_review = {
  stage_order: order, window_days: 30, minimum_transition_visitors: minimum,
  largest_campaign_drop_off: newsletter, largest_segment_drop_off: null, by_traffic_segment: [],
  by_utm_source: [newsletter, campaign(direct, [12, 10, 9, 8, 7], 0), campaign("pilot", [9, 8, 1, 0, 0], 1, "pilot")],
  campaign_attribution: { minimum_entry_visitors: minimum, model: "first_touch_30d", missing_source_label: direct },
  counting_model: {
    sequence_window_days: 30, stage_totals: "directional_distinct_identified_browsers",
    transition_attribution: "upstream_traffic_segment", conversions: "same_browser_cookie_adjacent_stages_in_order",
    unlinked_activity: "events_only_excluded_from_visitors_and_transitions",
  },
  overall: { stages: [], largest_drop_off: null, traffic_segment: "all" },
  recommendation: { hypothesis: null, message: "Check campaign results.", status: "ready" },
};

export const funnel = {
  generated_at, activation_review, rows: [], alerts: [], timezone: "UTC", window_days: 30,
  last_7_complete_days: { successful_records: 2, registrations: 4 },
  collection: { confirmed: true, events_last_24h: 2, events_in_window: 30, last_event_at: null, first_event_at: null },
  totals: { visitors: 22, events: 30, scenario_engagements: 22, cta_views: 22, cta_clicks: 18,
    primary_cta_clicks: 16, registrations: 8, repeat_record_visitors: 2, successful_records: 4, first_record_visitors: 4 },
};

export const stats = {
  generated_at,
  records: { by_source: { trial: 0, user: 0, api: 0 }, daily: [], by_status: {},
    month: 0, week: 0, previous_week: 0, total: 0, last_24h: 0, last_5m: 0 },
  blockchain: { total_failed: 0, total_success: 0, last_success_at: null, avg_latency_ms: null,
    last_known_latency_at: null, last_known_latency_ms: null },
  webhooks: { success_rate: null, pending: 0, delivered: 0, failed: 0, total: 0 },
};

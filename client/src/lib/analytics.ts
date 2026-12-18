type AnalyticsData = Record<string, string | number | boolean>;

export const FLEET_RECORD_SUMMARY_ATTEMPT_VALUES = ["initial", "retry"] as const;
export type FleetRecordSummaryAttempt = (typeof FLEET_RECORD_SUMMARY_ATTEMPT_VALUES)[number];

export function getFleetRecordSummaryAttempt(fetchFailureCount: number): FleetRecordSummaryAttempt {
  return fetchFailureCount > 0 ? "retry" : "initial";
}

type AnalyticsWindow = Window & { umami?: { track: (event: string, fields?: AnalyticsData) => void } };

export function trackEvent(name: string, data?: AnalyticsData): void {
  if (typeof window === "undefined") return;

  try {
    (window as AnalyticsWindow).umami?.track(name, data);
  } catch {
  }
}
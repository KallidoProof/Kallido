import type { TrackRecord } from "../../server/trackRecord";
import { getGrade } from "../../shared/track-record";

export function snapshot(wallet: string, score: number): TrackRecord {
  const components = { volume: 0, consistency: 0, recency: 0, tenure: 0, alignment: 0, endorsements: 0 };
  const penalties = { incidents_minor: 0, incidents_major: 0, mismatch: 0 };
  return {
    wallet, grade: getGrade(score), score, components, penalties, rank: null,
    updated_at: "2026-12-01T00:00:00.000Z", first_anchor_at: null, last_anchor_at: null,
    anchors_total: 0, active_weeks_12: 0, anchors_30d: 0, activeEndorsements: 0,
    incidents: { proposed: 0, minor: 0, major: 0 },
  };
}

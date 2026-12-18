import type { TrackRecord } from "../../server/trackRecord";
import { computeRecordScore, getGrade } from "../../shared/track-record";

export function snapshot(wallet: string, score = 0): TrackRecord {
  const empty = computeRecordScore({
    recent: 0, total: 0, weeks: 0, daysFirst: 0, daysLast: 0,
    pairs: 0, mismatch: 0, aligned: 0, endorsements: [], minor: 0, major: 0,
  });
  return {
    ...empty, score, wallet, rank: null, grade: getGrade(score), updated_at: new Date(0).toISOString(),
    activeEndorsements: 0, incidents: { proposed: 0, minor: 0, major: 0 },
    first_anchor_at: null, last_anchor_at: null, active_weeks_12: 0, anchors_total: 0, anchors_30d: 0,
  };
}

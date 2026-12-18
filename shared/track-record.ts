export const MAX_RECORD_SCORE = 100;

export const GRADES = [
  { name: "New", from: 0, to: 25, color: "var(--pv-ink-mid)" },
  { name: "Established", from: 25, to: 50, color: "var(--pv-accent-text)" },
  { name: "Proven", from: 50, to: 75, color: "var(--pv-ok)" },
  { name: "Exemplary", from: 75, to: MAX_RECORD_SCORE, color: "var(--pv-ok)" },
] as const;
export type Grade = typeof GRADES[number]["name"];
export function getGrade(score: number): Grade {
  return GRADES[score >= 75 ? 3 : score >= 50 ? 2 : score >= 25 ? 1 : 0].name;
}

export interface EndorsementSignal { score: number; circular: boolean }
export interface RecordSignals {
  total: number; recent: number; weeks: number;
  daysFirst: number; daysLast: number;
  pairs: number; aligned: number; mismatch: number;
  endorsements: EndorsementSignal[]; minor: number; major: number;
}

export function endorsementPoints({ score, circular }: EndorsementSignal): number {
  return 5 * Math.min(1, Math.max(0.2, score / MAX_RECORD_SCORE)) * (circular ? 0.5 : 1);
}

export function computeRecordScore(s: RecordSignals) {
  const strongest = [...s.endorsements].sort((a, b) => b.score - a.score).slice(0, 3);
  const freshness = Math.max(0, 1 - Math.max(0, s.daysLast - 30) / 90);
  const components = {
    volume: 35 * Math.min(1, Math.log1p(s.total) / Math.log(251)),
    consistency: 20 * s.weeks / 12,
    recency: 10 * Math.min(1, s.recent / 15),
    tenure: 10 * Math.min(1, s.daysFirst / 180) * freshness,
    alignment: s.pairs >= 5 ? 10 * s.aligned : 0,
    endorsements: strongest.reduce((sum, item) => sum + endorsementPoints(item), 0),
  };
  const penalties = {
    incidents_minor: -6 * s.minor || 0,
    incidents_major: -20 * s.major || 0,
    mismatch: s.pairs >= 5 ? -8 * s.mismatch || 0 : 0,
  };
  const total = [...Object.values(components), ...Object.values(penalties)].reduce((a, b) => a + b, 0);
  const score = Math.round(Math.max(0, Math.min(MAX_RECORD_SCORE, total)));
  for (const key of Object.keys(components) as (keyof typeof components)[])
    components[key] = Math.round(components[key] * 10) / 10;
  penalties.mismatch = Math.round(penalties.mismatch * 10) / 10 || 0;
  return { score, grade: getGrade(score), components, penalties };
}
export interface PublicTrackRecord extends ReturnType<typeof computeRecordScore> {
  wallet: string;
  anchors_total: number; anchors_30d: number; active_weeks_12: number;
  first_anchor_at: string | null; last_anchor_at: string | null;
  rank: number | null; updated_at: string;
}

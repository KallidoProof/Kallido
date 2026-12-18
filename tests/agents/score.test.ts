import { expect, it } from "vitest";
import { computeRecordScore, getGrade, type RecordSignals } from "@shared/track-record";
import { computeCalibrationTrend } from "../../server/routes/calibration";
import { computeAlignmentScore } from "../../server/routes/alignment";

const score = (signals: Partial<RecordSignals>) => computeRecordScore({
  weeks: 0, recent: 0, total: 0, daysFirst: 0, daysLast: 0, mismatch: 0, aligned: 0, pairs: 0,
  minor: 0, major: 0, endorsements: [], ...signals,
});

it("adds activity, experience and accuracy before rounding once", () => {
  // 35 ln(2)/ln(251) + 20/12 + 10/15 = 6.72
  expect(score({ total: 1, weeks: 1, recent: 1 })).toMatchObject({
    score: 7, grade: "New", components: { volume: 4.4, consistency: 1.7, recency: 0.7 },
  });
  // 35 + 20 + 10 + 10 + 8 - 1.6 - 6 - 20 = 55.4
  const active = { total: 250, weeks: 12, recent: 15, daysFirst: 180, pairs: 5 };
  expect(score({ ...active, aligned: 0.8, mismatch: 0.2, minor: 1, major: 1 })).toEqual({
    score: 55, grade: "Proven",
    components: { volume: 35, consistency: 20, recency: 10, tenure: 10, alignment: 8, endorsements: 0 },
    penalties: { incidents_minor: -6, incidents_major: -20, mismatch: -1.6 },
  });
  // 35 + 5 (half tenure) + 2.5 + 4 + 3 = 49.5, four pairs contribute zero.
  const endorsements = [50, 80, 100, 60].map(value => ({ score: value, circular: value === 100 }));
  expect(score({ total: 410, daysFirst: 190, daysLast: 75, pairs: 4, aligned: 1, mismatch: 1, endorsements }))
    .toMatchObject({ score: 50, components: { endorsements: 9.5, alignment: 0, tenure: 5 }, penalties: { mismatch: 0 } });
  // 75 + 10 + 3 × 5 = 100
  expect(score({ ...active, aligned: 1, endorsements: Array(4).fill({ score: 100, circular: false }) }))
    .toMatchObject({ score: 100, grade: "Exemplary" });
  // 35 + 0 + 1 - 40 = -4
  expect(score({ total: 250, daysFirst: 180, daysLast: 120, endorsements: [{ score: 0, circular: false }], major: 2 }))
    .toMatchObject({ score: 0, grade: "New", components: { endorsements: 1, tenure: 0 } });
});

it("changes grade at each inclusive quarter of the scale", () => {
  expect(score({}).score).toBe(0);
  for (const [index, grade] of ["New", "Established", "Proven", "Exemplary"].entries()) {
    expect(getGrade(index * 25)).toBe(grade);
    expect(getGrade(index * 25 + 24)).toBe(grade);
  }
});

it.each([[-1, 25], [0, 65], [3600000, 65], [3600001, 50]])(
  "adds separate confirmation and reference bonuses at %i ms", (deltaMs, base) => {
    for (const actionConfirmed of [false, true]) for (const actionReferencesIntent of [false, true]) {
      expect(computeAlignmentScore({ deltaMs, actionConfirmed, actionReferencesIntent }))
        .toBe(base + Number(actionConfirmed) * 15 + Number(actionReferencesIntent) * 20);
    }
  },
);

it("needs 31 finite observations even with invalid samples interspersed", () => {
  for (let size = 0; size <= 30; size++) {
    expect(computeCalibrationTrend([...Array(size).fill(-1), NaN, Infinity, -Infinity, ...Array(31).fill(NaN)])).toBeNull();
  }
});

it.each([
  [0, [0.01], 0.01, "stable"], [0, [0.006], 0.006, "stable"], [1, [1], 1, "stable"],
  [-1, [-1], -1, "stable"], [0.25, [-1], -1, "improving"], [-0.25, [-1], -1, "improving"],
  [0.25, [1], 1, "improving"], [-1, [-0.5], -0.5, "worsening"], [1, [0.5], 0.5, "worsening"],
  [0, [1, -0.5], 0.25, "improving"], [0.25, [...Array(29).fill(0.5), 0.8], 0.51, "improving"],
] as const)("compares the latest 30 gaps averaging %s against %j", (recent, older, previous, direction) => {
  const gaps = [...Array(15).fill(recent), Infinity, NaN, ...Array(15).fill(recent), -Infinity, ...older];
  expect(computeCalibrationTrend(gaps)).toEqual({
    recent_mean_gap: recent, previous_mean_gap: previous, delta: recent - previous, direction,
  });
});

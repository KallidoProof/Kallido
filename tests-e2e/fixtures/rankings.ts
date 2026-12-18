import type { Page } from "@playwright/test";
import { snapshot } from "../support/score";

const updatedAt = "2026-12-01T00:00:00.000Z";
const entries = ["North", "East", "West"].map((direction, index) => {
  const wallet = "0x" + String(810 + index).padStart(40, "0");
  const data = snapshot(wallet, [88, 60, 34][index]);
  return {
    ...data, walletAddress: wallet, agentName: "Dispatch " + direction, rank: index + 1,
    last_anchor_at: updatedAt, first_anchor_at: "2026-11-01T00:00:00.000Z",
    active_weeks_12: 2, anchors_30d: 3, anchors_total: 12 - 4 * index,
    agentCategory: "trading", agentWebsite: null, agentDescription: null,
    previousGrade: null, calibrationLabel: null, scoreDelta7d: 0,
  };
});

export async function mockLeaderboard(page: Page) {
  const json = { entries, updatedAt, page: 1, totalPages: 1, total: entries.length, limit: 25 };
  await page.route("**/v1/rankings?*", route => route.fulfill({ json }));
}

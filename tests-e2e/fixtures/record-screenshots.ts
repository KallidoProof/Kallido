import type { Page } from "@playwright/test";
import { mkdir } from "node:fs/promises";
import path from "node:path";

export async function captureRecordScreens(page: Page, name: "profile" | "rankings") {
  const dir = process.env.TRACK_RECORD_SCREENSHOTS;
  if (!dir) return;
  await mkdir(dir, { recursive: true });
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await page.screenshot({ path: path.join(dir, `${name}-${width}.png`), fullPage: true, animations: "disabled" });
  }
}

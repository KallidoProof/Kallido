import { expect, it } from "vitest";
import * as list from "@/lib/compare-shortlist";
import { buildRecordOptionLabel } from "@/lib/record-label";

it("restores selection order and button states after each change in the tab", () => {
  const values = new Map([["theme", "light"]]);
  const tab = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
  };
  expect(list.SHORTLIST_KEY).toMatch(/\S/);
  expect([list.SHORTLIST_BAR_MIN, list.SHORTLIST_COMPARE_MIN, list.SHORTLIST_MAX]).toEqual([1, 2, 6]);
  const picked: string[] = [];
  function reload() {
    const current = list.readShortlist(tab);
    expect([...current]).toEqual(picked);
    expect(list.shouldShowCompareBar(current)).toBe(picked.length > 0);
    expect(list.isCompareEnabled(current)).toBe(picked.length > 1);
    return current;
  }
  for (const raw of ["[]", "{", "{}", "null"]) {
    tab.setItem(list.SHORTLIST_KEY, raw);
    reload();
  }
  list.clearShortlist(tab);
  for (const id of "abbaaabcdefghijkcfk") {
    const current = reload();
    const next = list.toggleWallet(current, id);
    expect(next).not.toBe(current);
    expect([...current]).toEqual(picked);
    if (picked.includes(id)) picked.splice(picked.indexOf(id), 1);
    else if (picked.length < 6) picked.push(id);
    list.writeShortlist(next, tab);
    expect(JSON.parse(tab.getItem(list.SHORTLIST_KEY)!)).toEqual(picked);
  }
  reload();
  picked.length = 0;
  for (let n = 0; n < 2; n++) {
    list.clearShortlist(tab);
    reload();
    expect([...values]).toEqual([["theme", "light"]]);
  }
});

it("distinguishes forecasts with the same title by UTC day and preserves confidence precision", () => {
  const item = { id: "forecast-run-28", name: "yield", confidence_level: "0.70", created_at: null };
  const labels = [null, "2026-09-11T00:01:00+02:00", "2026-09-11T20:00:00Z"].map(created_at =>
    buildRecordOptionLabel({ ...item, created_at }));
  expect(labels).toEqual(["yield — confidence: 0.70", "yield — confidence: 0.70 · 2026-09-10", "yield — confidence: 0.70 · 2026-09-11"]);
  expect(buildRecordOptionLabel({ ...item, name: null })).toBe("forecast-run… — confidence: 0.70");
});

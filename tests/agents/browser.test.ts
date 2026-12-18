import { afterEach, expect, it, vi } from "vitest";
import { getFleetRecordSummaryAttempt, trackEvent } from "@/lib/analytics";

afterEach(() => {
  vi.unstubAllGlobals();
});

it("queues exposures once per tab, flushes on navigation and retries rejected beacons using keepalive", async () => {
  const tab = Object.assign(new EventTarget(), { location: { search: "?utm_source=radio&utm_medium=email&note=private" } });
  const session = new Map<string,string>();
  const beacons: Blob[] = [];
  const posts: RequestInit[] = [];
  let resolve!: (response: Response) => void;
  const started = new Promise<Response>(ready => { resolve = ready; });
  const target = "/api/conversion-events?utm_source=radio";
  const urls: string[] = [];
  vi.stubGlobal("window", tab);
  vi.stubGlobal("sessionStorage", { getItem: session.get.bind(session), setItem: session.set.bind(session) });
  vi.stubGlobal("navigator", { sendBeacon(url: string, body: Blob) {
    urls.push(url);
    if (beacons.length === 2) return false;
    beacons.push(body);
    return true;
  } });
  vi.stubGlobal("fetch", (url: string, options: RequestInit) => {
    urls.push(url);
    if (url === "/api/conversion-visitor") return started;
    posts.push(options);
    return Promise.resolve(new Response());
  });
  const { trackAgentCta, ensureConversionVisitor } = await import("@/lib/conversionTracking");
  const click = () => trackAgentCta("cta_clicked", "landing", "trial_register");
  for (let i = 0; i < 2; i++) trackAgentCta("cta_seen", "landing", "trial_register");
  expect(urls).toEqual(["/api/conversion-visitor"]);
  tab.dispatchEvent(new Event("pagehide"));
  expect(beacons).toHaveLength(1);
  resolve(new Response());
  await ensureConversionVisitor();
  expect(beacons).toHaveLength(1);
  click();
  click();
  await ensureConversionVisitor();
  vi.stubGlobal("navigator", {});
  click();
  await ensureConversionVisitor();
  expect(urls.slice(1)).toEqual(Array(5).fill(target));
  const events = await Promise.all(beacons.map(async blob => JSON.parse(await blob.text())));
  const expected = { event: "cta_clicked", page: "landing", cta: "trial_register" };
  expect(events).toEqual([{ ...expected, event: "cta_seen" }, expected]);
  expect(posts).toHaveLength(2);
  for (const request of posts) {
    expect(request).toMatchObject({ keepalive: true, method: "POST" });
    expect(JSON.parse(String(request.body))).toEqual(expected);
  }
});

it("limits summary attempts to initial and retry and tolerates unavailable analytics", () => {
  expect([0,1,7,Number.MAX_SAFE_INTEGER].map(getFleetRecordSummaryAttempt)).toEqual(["initial","retry","retry","retry"]);
  const track = vi.fn(() => { throw new Error("offline"); });
  vi.stubGlobal("window", { umami: { track } });
  const data = { location: "fleet_overview", attempt: "retry", outcome: "failure" };
  expect(() => trackEvent("fleet.summary.loaded", data)).not.toThrow();
  expect(track).toHaveBeenCalledWith("fleet.summary.loaded", data);
});

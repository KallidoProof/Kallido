import { useEffect, useRef } from "react";

type CtaPage = "landing" | "leaderboard";
type CtaName =
  | "hero_free_trial"
  | "hero_scenarios"
  | "scenario_payment"
  | "scenario_devops"
  | "scenario_legal"
  | "scenario_multi_agent"
  | "why_now_first_record"
  | "trial_register"
  | "leaderboard_register";
type CtaEvent = "cta_seen" | "cta_clicked";
let visitorReady: Promise<void> | undefined;
const queued = new Set<() => void>();
let listening = false;

export function ensureConversionVisitor(): Promise<void> {
  return visitorReady ??= fetch("/api/conversion-visitor", {
    credentials: "same-origin", cache: "no-store", keepalive: true, signal: AbortSignal.timeout(1500),
  }).then(response => {
    if (!response.ok) throw new Error("Visitor setup failed");
  }).catch(() => { visitorReady = undefined; });
}

function seen(page: CtaPage, cta: CtaName) {
  const key = ["pv", "seen", page, cta].join(":");
  try {
    if (sessionStorage.getItem(key)) return true;
    sessionStorage.setItem(key, "1");
  } catch { /* Storage is optional. */ }
  return false;
}

export function trackAgentCta(event: CtaEvent, page: CtaPage, cta: CtaName) {
  if (event === "cta_seen" && seen(page, cta)) return;
  const search = typeof window === "undefined" ? "" : window.location.search;
  const source = new URLSearchParams(search).get("utm_source")?.slice(0, 128);
  const target = "/api/conversion-events" + (source ? "?" + new URLSearchParams({ utm_source: source }) : "");
  const body = JSON.stringify({ event, page, cta });
  function deliver() {
    if (!queued.delete(deliver)) return;
    try {
      if (navigator.sendBeacon?.(target, new Blob([body], { type: "application/json" }))) return;
    } catch { /* Fall back to an HTTP request. */ }
    void fetch(target, { method: "POST", headers: { "Content-Type": "application/json" }, body, keepalive: true }).catch(() => {});
  }
  queued.add(deliver);
  if (!listening && typeof window !== "undefined") {
    window.addEventListener("pagehide", () => queued.forEach(send => send()));
    listening = true;
  }
  void ensureConversionVisitor().then(deliver, deliver);
}

export function useAgentCtaExposure<T extends HTMLElement>(page: CtaPage, cta: CtaName) {
  const ref = useRef<T | null>(null);

  useEffect(() => {
    try {
      void ensureConversionVisitor();
    } catch {
    }
    const element = ref.current;
    if (!element || typeof IntersectionObserver === "undefined") return;

    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) {
        trackAgentCta("cta_seen", page, cta);
        observer.disconnect();
      }
    }, { threshold: 0.5 });
    observer.observe(element);
    return () => observer.disconnect();
  }, [page, cta]);

  return ref;
}
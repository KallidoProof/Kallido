import { useEffect, useRef } from "react";

type Poll = (signal: AbortSignal) => Promise<boolean | void>;

// Returning false ends the subscription. Hidden tabs resume on the next visibility change.
export function usePolling(enabled: boolean, interval: number, refresh: Poll, immediate = false, identity = "") {
  const latest = useRef(refresh);
  useEffect(() => { latest.current = refresh; }, [refresh]);
  useEffect(() => {
    if (!enabled) return;
    const lifetime = new AbortController();
    let timeout: number;
    let busy = false;
    let done = false;
    function schedule(delay: number) {
      window.clearTimeout(timeout);
      if (!busy && !done && !lifetime.signal.aborted && document.visibilityState === "visible")
        timeout = window.setTimeout(tick, delay);
    }
    async function tick() {
      busy = true;
      try {
        done = await latest.current(lifetime.signal) === false;
      } catch {
        // A temporary failure is retried at the normal interval.
      } finally {
        busy = false;
        schedule(interval);
      }
    }
    document.addEventListener("visibilitychange", () => schedule(0), { signal: lifetime.signal });
    schedule(immediate ? 0 : interval);
    return () => { lifetime.abort(); window.clearTimeout(timeout); };
  }, [enabled, interval, immediate, identity]);
}

import { flushSync } from "react-dom";
import type { AroundNavHandler } from "wouter";

/**
 * In-app navigation as one calm crossfade. The next page's code is fetched
 * while the current page stays on screen; then both are swapped in a single
 * step, already scrolled to the right place. The header keeps its position.
 */

type Preload = (path: string) => Promise<unknown>;

const PRELOAD_LIMIT_MS = 4000;
const ANCHOR_LIMIT_MS = 2000;

let preload: Preload = async () => undefined;
let latest = 0;
let swapping = false;

export function registerPreload(fn: Preload) {
  preload = fn;
}

export function prefetch(path: string) {
  preload(path).catch(() => undefined);
}

const pause = (ms: number) => new Promise<void>((resolve) => window.setTimeout(resolve, ms));
const limit = (work: Promise<unknown>, ms: number) => Promise.race([work.catch(() => undefined), pause(ms)]);

function anchorFor(hash: string) {
  if (hash.length < 2) return null;
  try {
    return document.getElementById(decodeURIComponent(hash.slice(1)));
  } catch {
    return null;
  }
}

/** Places the new page without animating through it. Returns false while a linked section is not rendered yet. */
function land(hash: string) {
  const target = anchorFor(hash);
  if (target) target.scrollIntoView({ behavior: "instant", block: "start" });
  else window.scrollTo({ top: 0, left: 0, behavior: "instant" });
  return Boolean(target) || hash.length < 2;
}

async function travel(commit: () => void, url: URL) {
  const id = ++latest;
  const root = document.documentElement;
  root.classList.add("pv-going");
  await limit(preload(url.pathname), PRELOAD_LIMIT_MS);
  if (id !== latest) return;

  let placed = false;
  const swap = async () => {
    swapping = true;
    try { flushSync(commit); } finally { swapping = false; }
    placed = land(url.hash);
    // One turn of the event loop: effects (theme, page title, first data) settle before the new page is captured.
    await pause(0);
  };

  const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (still || document.hidden || typeof document.startViewTransition !== "function") {
    await swap();
  } else {
    const transition = document.startViewTransition(swap);
    transition.ready.catch(() => undefined);
    await transition.updateCallbackDone;
    await transition.finished.catch(() => undefined);
  }

  const start = performance.now();
  while (!placed && id === latest && performance.now() - start < ANCHOR_LIMIT_MS) {
    await pause(60);
    if (anchorFor(url.hash)) placed = land(url.hash);
  }
  if (id === latest) root.classList.remove("pv-going");
}

/** Wraps every router navigation: links, buttons and redirects alike. */
export const aroundNav: AroundNavHandler = (navigate, to, options) => {
  const url = new URL(to, window.location.href);
  const samePage = url.pathname === window.location.pathname;
  // A redirect rendered by the page being opened belongs to the same step.
  if (samePage || swapping || options?.replace) {
    navigate(to, options);
    return;
  }
  void travel(() => navigate(to, options), url);
};

/** Back and forward restore the old position at once instead of scrolling through the page. */
export function keepHistoryScrollInstant() {
  let timer = 0;
  const onPop = () => {
    latest++;
    const root = document.documentElement;
    root.classList.add("pv-going");
    window.clearTimeout(timer);
    timer = window.setTimeout(() => root.classList.remove("pv-going"), 400);
  };
  window.addEventListener("popstate", onPop, { capture: true });
  return () => {
    window.clearTimeout(timer);
    window.removeEventListener("popstate", onPop, { capture: true });
  };
}

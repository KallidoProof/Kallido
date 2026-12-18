/**
 * Softens the steps of a mouse wheel: the page glides to the same place the
 * wheel asked for, about a third of a second later at most. Trackpads, touch,
 * keyboard, the scrollbar and inner scroll areas keep the browser's own motion.
 */

/** Time constant of the glide in ms. Larger feels heavier. */
const EASE_MS = 75;
const LINE_PX = 100 / 3;

/** Wheel notches report multiples of 120; trackpads report three times their pixel delta. */
function isWheelNotch(event: WheelEvent) {
  const notch = (event as WheelEvent & { wheelDeltaY?: number }).wheelDeltaY ?? 0;
  return notch !== 0 && notch % 120 === 0 && notch !== -3 * event.deltaY;
}

function insideScrollArea(target: EventTarget | null) {
  for (let el = target instanceof Element ? target : null; el && el !== document.body && el !== document.documentElement; el = el.parentElement) {
    if (el.scrollHeight <= el.clientHeight + 1) continue;
    const { overflowY } = getComputedStyle(el);
    if (overflowY === "auto" || overflowY === "scroll" || el instanceof HTMLTextAreaElement) return true;
  }
  return false;
}

export function softenWheel() {
  const reduce = window.matchMedia("(prefers-reduced-motion: reduce)");
  let frame = 0, last = 0, position = 0, applied = 0, target = 0;

  const limit = () => document.documentElement.scrollHeight - window.innerHeight;
  const stop = () => { cancelAnimationFrame(frame); frame = 0; };
  const step = (now: number) => {
    // Something else moved the page (keyboard, scrollbar, a link, a new page): let it.
    if (Math.abs(window.scrollY - applied) > 2) { stop(); return; }
    const dt = Math.min(50, now - last);
    last = now;
    target = Math.min(target, limit());
    position += (target - position) * (1 - Math.exp(-dt / EASE_MS));
    const arrived = Math.abs(target - position) < 0.5;
    if (arrived) position = target;
    window.scrollTo({ top: position, behavior: "instant" });
    applied = window.scrollY;
    frame = arrived ? 0 : requestAnimationFrame(step);
  };

  const onWheel = (event: WheelEvent) => {
    if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    if (reduce.matches || !isWheelNotch(event) || Math.abs(event.deltaX) > Math.abs(event.deltaY)) { stop(); return; }
    if (insideScrollArea(event.target) || getComputedStyle(document.body).overflowY === "hidden") { stop(); return; }
    event.preventDefault();
    const unit = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? LINE_PX : event.deltaMode === WheelEvent.DOM_DELTA_PAGE ? window.innerHeight * 0.9 : 1;
    if (!frame) {
      position = applied = target = window.scrollY;
      last = performance.now();
      frame = requestAnimationFrame(step);
    }
    const delta = event.deltaY * unit;
    // Turning the wheel back answers at once instead of finishing the old glide.
    if (delta * (target - position) < 0) target = position;
    target = Math.max(0, Math.min(limit(), target + delta));
  };

  // Keys, clicks and touches start their own scrolling; the glide must not fight it.
  const others = ["keydown", "pointerdown", "touchstart"] as const;
  window.addEventListener("wheel", onWheel, { passive: false });
  for (const type of others) window.addEventListener(type, stop, { capture: true, passive: true });
  return () => {
    stop();
    window.removeEventListener("wheel", onWheel);
    for (const type of others) window.removeEventListener(type, stop, { capture: true });
  };
}

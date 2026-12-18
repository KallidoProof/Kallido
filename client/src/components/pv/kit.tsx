import { useEffect, useRef, useState, type ReactNode } from "react";

const reducedMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/**
 * Plays a story as numbered phases while the element is on screen: phase `i`
 * lasts `steps[i]` ms, then the story starts over. Off screen or in a hidden tab
 * it waits. With reduced motion it stays on the last, complete phase.
 * `from`: the phase shown first. Stories that begin empty start on their complete phase,
 * so nothing is missing when the visitor scrolls to them.
 */
export function useStory<T extends Element = HTMLDivElement>(steps: readonly number[], { paused = false, from = 0 } = {}) {
  const ref = useRef<T>(null);
  const [reduce] = useState(reducedMotion);
  const [visible, setVisible] = useState(false);
  const [phase, setPhase] = useState(reduce ? steps.length - 1 : from);

  useEffect(() => {
    const el = ref.current;
    if (!el || reduce) return;
    let onScreen = false;
    const sync = () => setVisible(onScreen && !document.hidden);
    const io = new IntersectionObserver(([entry]) => { onScreen = entry.isIntersecting; sync(); }, { threshold: 0.35 });
    io.observe(el);
    document.addEventListener("visibilitychange", sync);
    return () => { io.disconnect(); document.removeEventListener("visibilitychange", sync); };
  }, [reduce]);

  useEffect(() => {
    if (!visible || paused || reduce) return;
    const id = window.setTimeout(() => setPhase((p) => (p + 1) % steps.length), steps[phase]);
    return () => window.clearTimeout(id);
  }, [visible, paused, reduce, phase, steps]);

  return { ref, phase, setPhase, reduce, visible };
}

export function SectionHead({ num, title, status, className }: { num?: string; title: ReactNode; status?: ReactNode; className?: string }) {
  return (
    <div className={className}>
      <div className="pv-sec-head">
        {num ? <span className="pv-sec-num" aria-hidden="true">§{num}</span> : null}
        <h2 className="pv-sec-title">{title}</h2>
      </div>
      {status ? <div className="pv-sec-status">{status}</div> : null}
    </div>
  );
}

export function T({ children }: { children: ReactNode }) {
  return <span className="zo-t">{children}</span>;
}

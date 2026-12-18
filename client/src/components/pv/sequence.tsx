import { useEffect, useRef, useState } from "react";

/**
 * Animated sequence diagram. The whole exchange is visible in pale ink; each
 * message is then inked in turn while a packet travels along its arrow. The cycle repeats while
 * the diagram is on screen; with reduced motion every message is shown at once.
 */
export type SeqActor = { id: string; label: string; sub?: string };
export type SeqMessage = {
  from: string;
  to: string;
  label: string;
  note?: string;
  tone?: "ink" | "accent" | "warn" | "ok";
};

const W = 480;
const TOP = 64;
const ROW = 40;
const STEP_MS = 1150;
const HOLD_MS = 2600;

export function SequenceDiagram({ actors, messages, label, className }: { actors: SeqActor[]; messages: SeqMessage[]; label: string; className?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  // Starts complete, then replays message by message.
  const [step, setStep] = useState(messages.length - 1);
  const [visible, setVisible] = useState(false);
  const reduce = typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  useEffect(() => {
    const el = ref.current;
    if (!el || reduce) return;
    const io = new IntersectionObserver(([e]) => setVisible(e.isIntersecting), { threshold: 0.35 });
    io.observe(el);
    return () => io.disconnect();
  }, [reduce]);

  useEffect(() => {
    if (reduce || !visible) return;
    let t: number;
    const tick = (n: number) => {
      setStep(n);
      const next = n + 1;
      if (next > messages.length) t = window.setTimeout(() => tick(-1), 500);
      else t = window.setTimeout(() => tick(next), n === messages.length - 1 ? HOLD_MS : n < 0 ? 350 : STEP_MS);
    };
    tick(step >= 0 && step < messages.length ? step : -1);
    return () => window.clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, reduce, messages.length]);

  const shown = reduce ? messages.length : step + 1;
  const gap = W / actors.length;
  const x = (id: string) => gap / 2 + actors.findIndex((a) => a.id === id) * gap;
  const H = TOP + messages.length * ROW + 18;

  return (
    <div ref={ref} className={`pv-seq${className ? ` ${className}` : ""}`}>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={label}>
        {actors.map((a) => (
          <g key={a.id} className="pv-seq__actor">
            <rect x={x(a.id) - 54} y={8} width={108} height={34} className="pv-seq__box" />
            <text x={x(a.id)} y={a.sub ? 23 : 29} textAnchor="middle" className="pv-seq__name">{a.label}</text>
            {a.sub ? <text x={x(a.id)} y={35} textAnchor="middle" className="pv-seq__sub">{a.sub}</text> : null}
            <line x1={x(a.id)} x2={x(a.id)} y1={42} y2={H - 6} className="pv-seq__life" />
          </g>
        ))}
        {messages.map((m, i) => {
          const y = TOP + i * ROW + 14;
          const self = m.from === m.to;
          const x1 = x(m.from), x2 = x(m.to);
          const dir = x2 >= x1 ? 1 : -1;
          const end = self ? x1 : x2 - dir * 6;
          const len = self ? 0 : Math.abs(end - x1);
          const state = i < shown - 1 ? "done" : i === shown - 1 ? "active" : "idle";
          const tone = m.tone ?? "ink";
          const mid = self ? x1 + 12 : (x1 + x2) / 2;
          return (
            <g key={i} className={`pv-seq__msg is-${state} tone-${tone}`} style={{ ["--len" as string]: len }}>
              <text x={self ? x1 + 56 : mid} y={self ? y + 4 : y - 8} textAnchor={self ? "start" : "middle"} className="pv-seq__lbl">
                <tspan className="pv-seq__num">{i + 1}</tspan>{"  "}{m.label}
              </text>
              {self ? (
                <g className="pv-seq__self">
                  <rect x={x1 - 6} y={y - 4} width={12} height={20} className="pv-seq__act" />
                  <path d={`M${x1 + 6} ${y} h40 v12 h-40`} className="pv-seq__ghost" />
                  <path d={`M${x1 + 6} ${y} h40 v12 h-40`} className="pv-seq__line" pathLength={1} />
                </g>
              ) : (
                <>
                  <line x1={x1} x2={end} y1={y} y2={y} className="pv-seq__ghost" />
                  <line x1={x1} x2={end} y1={y} y2={y} className="pv-seq__line" pathLength={1} />
                  <path d={dir > 0 ? `M${end} ${y - 4.5}l8 4.5-8 4.5z` : `M${end} ${y - 4.5}l-8 4.5 8 4.5z`} className="pv-seq__head" />
                  <rect x={x1 - 4} y={y - 4} width={8} height={8} className="pv-seq__pkt" style={{ ["--dx" as string]: `${end - x1}px` }} />
                </>
              )}
              {m.note ? <text x={self ? x1 + 56 : mid} y={y + 16} textAnchor={self ? "start" : "middle"} className="pv-seq__note">{m.note}</text> : null}
            </g>
          );
        })}
      </svg>
      <ol className="pv-seq__steps" aria-hidden="true">
        {messages.map((_, i) => <li key={i} className={i < shown ? "is-on" : ""} />)}
      </ol>
    </div>
  );
}

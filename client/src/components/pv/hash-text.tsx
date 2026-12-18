import { useEffect, useRef } from "react";

const HEX = "0123456789abcdef";

/**
 * A SHA-256 digest in four rows. While `running`, the characters churn and lock
 * in from left to right; before that only a blank form is visible.
 */
export function HashText({ value, state, ms = 1200, className }: { value: string; state: "blank" | "running" | "done"; ms?: number; className?: string }) {
  const rows = value.match(/.{1,16}/g) ?? [];
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const cells = Array.from(ref.current?.children ?? []);
    const write = (locked: number, rest: (i: number) => string) => {
      cells.forEach((cell, r) => {
        const row = rows[r];
        let text = "";
        for (let c = 0; c < row.length; c++) text += r * 16 + c < locked ? row[c] : rest(r * 16 + c);
        if (cell.firstChild) cell.firstChild.nodeValue = text;
      });
    };
    if (state === "done") { write(value.length, () => ""); return; }
    if (state === "blank") { write(0, () => "·"); return; }
    let frame = 0, last = 0;
    const t0 = performance.now();
    const step = (now: number) => {
      const k = Math.min(1, (now - t0) / ms);
      if (now - last > 42 || k === 1) {
        last = now;
        const locked = Math.floor(value.length * Math.max(0, (k - 0.25) / 0.75));
        write(locked, () => HEX[Math.floor(Math.random() * 16)]);
      }
      if (k < 1) frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state, value, ms]);

  return (
    <div ref={ref} className={`pv-hash is-${state}${className ? ` ${className}` : ""}`}>
      {rows.map((row) => <span key={row}>{row}</span>)}
    </div>
  );
}

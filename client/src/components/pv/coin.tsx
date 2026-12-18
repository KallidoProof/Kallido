import { useEffect, useRef } from "react";

const PAW = "M16.5 10h4v2h-4zM22.5 10h4v2h-4zM14.5 12h6v2h-6zM22.5 12h6v2h-6zM10.5 14h2v2h-2zM14.5 14h6v2h-6zM22.5 14h6v2h-6zM30.5 14h2v2h-2zM8.5 16h6v2h-6zM16.5 16h4v2h-4zM22.5 16h4v2h-4zM28.5 16h6v2h-6zM8.5 18h6v2h-6zM28.5 18h6v2h-6zM10.5 20h4v2h-4zM18.5 20h6v2h-6zM28.5 20h4v2h-4zM16.5 22h10v2h-10zM14.5 24h14v2h-14zM12.5 26h18v2h-18zM12.5 28h18v2h-18zM14.5 30h14v2h-14zM16.5 32h4v2h-4zM22.5 32h4v2h-4z";
const RING = "$KALLIDO · SOLANA · PROOF BEFORE ACTION · CALLED IT · ";
const THICKNESS = 22;
const EDGE = Array.from({ length: 12 }, (_, i) => -THICKNESS / 2 + (i * THICKNESS) / 11);

function Face({ id, back = false }: { id: string; back?: boolean }) {
  return (
    <svg viewBox="0 0 300 300" className={`tk-coin__face${back ? " is-back" : ""}`}>
      <defs><path id={id} d="M150 150 m-123 0 a123 123 0 1 1 246 0 a123 123 0 1 1 -246 0" /></defs>
      <circle cx="150" cy="150" r="149.5" className="tk-coin__body" />
      <circle cx="150" cy="150" r="142" className="tk-coin__rim" />
      <circle cx="150" cy="150" r="104" className="tk-coin__dots" />
      <text className="tk-coin__ring"><textPath href={`#${id}`} textLength={766} lengthAdjust="spacing">{RING}</textPath></text>
      {back
        ? <text x="150" y="165" textAnchor="middle" className="tk-coin__name">$KALLIDO</text>
        : <path transform="translate(86 84) scale(3.1)" d={PAW} className="tk-coin__tick" />}
    </svg>
  );
}

/**
 * The $KALLIDO coin as a solid object. It sways at rest, leans toward the pointer
 * and turns over when pressed. All motion is one spring written to a transform.
 */
export function Coin() {
  const box = useRef<HTMLDivElement>(null);
  const coin = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = box.current, body = coin.current;
    if (!el || !body) return;
    const pose = (x: number, y: number) => {
      body.style.transform = `rotateX(${x.toFixed(2)}deg) rotateY(${y.toFixed(2)}deg)`;
      el.style.setProperty("--turn", Math.abs(Math.cos((y * Math.PI) / 180)).toFixed(3));
    };
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) { pose(10, -24); return; }

    let x = 10, y = -24, vx = 0, vy = 0, turns = 0, last = 0, frame = 0, visible = false;
    let aim: { x: number; y: number } | null = null;
    const step = (now: number) => {
      const dt = Math.min(0.032, (now - last) / 1000 || 0.016);
      last = now;
      const tx = aim ? aim.x : 9 + 4 * Math.sin(now / 1900);
      const ty = turns * 180 + (aim ? aim.y : -8 + 24 * Math.sin(now / 2600));
      vx += ((tx - x) * 46 - vx * 11) * dt;
      vy += ((ty - y) * 46 - vy * 11) * dt;
      x += vx * dt; y += vy * dt;
      pose(x, y);
      frame = requestAnimationFrame(step);
    };
    const sync = () => {
      cancelAnimationFrame(frame);
      if (!visible || document.hidden) return;
      last = performance.now();
      frame = requestAnimationFrame(step);
    };
    const io = new IntersectionObserver(([entry]) => { visible = entry.isIntersecting; sync(); });
    const onMove = (event: PointerEvent) => {
      if (event.pointerType !== "mouse") return;
      const r = el.getBoundingClientRect();
      aim = { x: -((event.clientY - r.top) / r.height - 0.5) * 44, y: ((event.clientX - r.left) / r.width - 0.5) * 56 };
    };
    const onLeave = () => { aim = null; };
    const onClick = () => { turns += 1; };
    io.observe(el);
    el.addEventListener("pointermove", onMove);
    el.addEventListener("pointerleave", onLeave);
    el.addEventListener("click", onClick);
    document.addEventListener("visibilitychange", sync);
    return () => {
      cancelAnimationFrame(frame);
      io.disconnect();
      el.removeEventListener("pointermove", onMove);
      el.removeEventListener("pointerleave", onLeave);
      el.removeEventListener("click", onClick);
      document.removeEventListener("visibilitychange", sync);
    };
  }, []);

  return (
    <div ref={box} className="tk-coin" aria-hidden="true">
      <span className="tk-coin__shadow" />
      <div ref={coin} className="tk-coin__solid">
        {EDGE.map((z) => <i key={z} className="tk-coin__edge" style={{ transform: `translateZ(${z}px)` }} />)}
        <Face id="tk-ring-front" />
        <Face id="tk-ring-back" back />
      </div>
    </div>
  );
}

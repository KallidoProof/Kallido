import { useEffect, useRef } from "react";

type TapeFn = (type: string, detail: string) => void;
type Ev = { type: string; t: number; g?: SVGGElement; seq?: number; bad?: boolean; drop?: SVGPathElement | null; pkt?: SVGRectElement; landed?: boolean; a?: Ev; b?: Ev; p?: SVGPathElement; l?: SVGPathElement; tx?: SVGTextElement };

const NS = "http://www.w3.org/2000/svg";

function mount(svg: SVGSVGElement, onTape?: TapeFn) {
  const el = <K extends keyof SVGElementTagNameMap>(name: K, attrs: Record<string, string | number> = {}, parent?: Element) => {
    const e = document.createElementNS(NS, name);
    for (const k in attrs) e.setAttribute(k, String(attrs[k]));
    if (parent) parent.appendChild(e);
    return e;
  };
  const b58 = (n: number) => Array.from(crypto.getRandomValues(new Uint8Array(n)), (b) => "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz"[b % 58]).join("");
  const hexs = (n: number) => Array.from(crypto.getRandomValues(new Uint8Array(n)), (b) => (b % 16).toString(16)).join("");
  const timers = new Set<number>();
  const later = (fn: () => void, ms: number) => { const id = window.setTimeout(() => { timers.delete(id); fn(); }, Math.max(0, ms)); timers.add(id); };

  const X0 = 96, NOW = 560, X1 = 620, V = 32, PT = 40, PB = 262;
  const LANES: Record<string, number> = { obs: 80, dec: 128, prf: 172, act: 216 };
  const SPAN_Y = 238;
  const g = (attrs: Record<string, string | number> = {}, parent: Element = svg) => el("g", attrs, parent);

  el("rect", { x: 10, y: 10, width: 620, height: 400, class: "rec-frame" }, svg);
  ([[10, 10, 1, 1], [630, 10, -1, 1], [10, 410, 1, -1], [630, 410, -1, -1]] as const).forEach(([x, y, sx, sy]) =>
    el("path", { d: `M${x - 4 * sx} ${y}h${-8 * sx}M${x} ${y - 4 * sy}v${-8 * sy}`, class: "rec-crop" }, svg));
  el("text", { x: 24, y: 29, class: "rec-hdr" }, svg).textContent = "Kallido · ledger recorder";
  const hdrR = el("text", { x: 616, y: 29, "text-anchor": "end", class: "rec-sub" }, svg);
  el("line", { x1: 10, y1: PT, x2: 630, y2: PT, class: "rec-line" }, svg);
  const paper = g();
  const laneName: Record<string, string> = { obs: "OBSERVE", dec: "INTEND", prf: "ANCHOR", act: "ACT" };
  Object.entries(LANES).forEach(([k, y]) => {
    el("line", { x1: X0, x2: X1, y1: y, y2: y, class: "rec-lanel" }, paper);
    el("text", { x: 24, y: y + 3, class: "rec-lane" }, svg).textContent = laneName[k];
  });
  el("line", { x1: X0 - 6, x2: X0 - 6, y1: PT, y2: PB, class: "rec-margin" }, svg);
  el("line", { x1: 10, y1: PB, x2: 630, y2: PB, class: "rec-line" }, svg);
  const sprk = g();
  const holes: SVGRectElement[] = [];
  for (let i = 0; i < 23; i++) {
    holes.push(el("rect", { y: PT + 4, width: 6, height: 4, class: "rec-sprk" }, sprk));
    holes.push(el("rect", { y: PB - 8, width: 6, height: 4, class: "rec-sprk" }, sprk));
  }
  for (let s = 0; s <= 14; s += 2) {
    const x = NOW - s * V;
    if (x < X0) break;
    el("text", { x, y: PB + 13, "text-anchor": "middle", class: "rec-axis" }, svg).textContent = s ? `−${s}s` : "now";
  }
  el("line", { x1: NOW, x2: NOW, y1: PT, y2: PB, class: "rec-now" }, svg);
  const clipId = `rec-clip-${Math.random().toString(36).slice(2, 8)}`;
  const clip = el("clipPath", { id: clipId }, el("defs", {}, svg));
  el("rect", { x: X0 - 5, y: PT + 1, width: X1 + 10 - X0, height: PB - PT - 2 }, clip);
  const gPlot = g({ "clip-path": `url(#${clipId})` });
  const gSpan = g({}, gPlot), gLink = g({}, gPlot), gTrace = g({}, gPlot), gEv = g({}, gPlot), gDrop = g(), gPen = g();
  const trace = el("path", { class: "rec-trace" }, gTrace);
  const pen = el("path", { class: "rec-pen", d: "M0 0l9 -5v10z" }, gPen);
  el("text", { x: 24, y: 296, class: "rec-lane" }, svg).textContent = "APPEND-ONLY LEDGER";
  el("text", { x: 576, y: 296, "text-anchor": "end", class: "rec-sub" }, svg).textContent = "Solana · SPL Memo · no edit · no delete";
  const gChain = g();
  el("line", { x1: 24, x2: 616, y1: 364, y2: 364, class: "rec-line rec-line--faint" }, svg);
  el("text", { x: 24, y: 388, class: "rec-axis" }, svg).textContent = "Solana stores the SHA-256 hash. File contents stay local.";
  const seqFoot = el("text", { x: 616, y: 388, "text-anchor": "end", class: "rec-hdr" }, svg);

  const SLOT = 62, SLOTS = 9, BS = 40, CX0 = 616 - 40, CY = 308;
  const blocks: { g: SVGGElement; slot: number }[] = [];
  const place = (b: { g: SVGGElement; slot: number }) => {
    b.g.style.transform = `translate(${CX0 - b.slot * SLOT}px, ${CY}px)`;
    b.g.style.opacity = b.slot >= SLOTS ? "0" : "1";
  };
  function addBlock(slot: number, landing = false) {
    blocks.forEach((b) => { b.slot++; place(b); b.g.classList.remove("is-new", "is-landing"); });
    const outer = el("g", { class: `rec-blk is-new${landing ? " is-landing" : ""}` }, gChain);
    el("line", { x1: BS, x2: SLOT, y1: BS / 2, y2: BS / 2 }, outer);
    const gb = el("g", { class: "in" }, outer);
    el("rect", { class: "b", width: BS, height: BS }, gb);
    el("text", { class: "s", x: 5, y: 14 }, gb).textContent = `…${String(slot).slice(-4)}`;
    el("text", { class: "h", x: 5, y: 33 }, gb).textContent = `${b58(4)}…`;
    const b = { g: outer, slot: 0 };
    blocks.unshift(b);
    outer.style.transition = "none";
    place(b);
    outer.getBoundingClientRect();
    requestAnimationFrame(() => { outer.style.transition = ""; });
    while (blocks.length > SLOTS + 1) blocks.pop()!.g.remove();
  }

  // Sample slot numbers: Solana opens a new slot roughly every 0.4 s.
  const TRAVEL = 780;
  let slot = 418_206_100, cycleN = 0, walk = 0, spikeAt = 0;
  const evs: Ev[] = [];
  const trS: { t: number; y: number }[] = [];
  const xOf = (t: number, now: number) => NOW - ((now - t) / 1000) * V;

  const mkDec = (t: number) => {
    const e: Ev = { type: "dec", t, g: g({ class: "ev-dec" }, gEv) };
    el("circle", { class: "o", r: 6 }, e.g!); el("circle", { class: "i", r: 2 }, e.g!);
    el("text", { class: "ev-lbl", x: 9, y: -9 }, e.g!).textContent = `d-${100 + cycleN}`;
    evs.push(e); return e;
  };
  const mkPrf = (t: number, anim: boolean) => {
    slot += 8 + Math.floor(Math.random() * 4);
    const e: Ev = { type: "prf", t, seq: slot, g: g({ class: "ev-prf" }, gEv) };
    el("rect", { x: -7, y: -7, width: 14, height: 14 }, e.g!);
    if (anim) {
      const p = el("rect", { class: "ping", x: -7, y: -7, width: 14, height: 14 }, e.g!);
      later(() => p.remove(), 1300);
      e.drop = el("path", { class: "ev-drop" }, gDrop);
      e.pkt = el("rect", { class: "ev-pkt", x: -4, y: -4, width: 8, height: 8 }, gDrop);
    } else addBlock(slot);
    el("text", { class: "ev-lbl acc", x: 11, y: -9 }, e.g!).textContent = `slot …${String(slot).slice(-4)}`;
    evs.push(e); return e;
  };
  const mkAct = (t: number, bad = false) => {
    const e: Ev = { type: "act", t, bad, g: g({ class: `ev-act${bad ? " bad" : ""}` }, gEv) };
    el("path", { d: "M-6 -7L7 0L-6 7z" }, e.g!);
    el("text", { class: `ev-lbl${bad ? " bad" : ""}`, x: 10, y: 15 }, e.g!).textContent = bad ? "acted · no anchor" : "acted";
    evs.push(e); return e;
  };
  const link = (a: Ev, b: Ev, bad = false) => evs.push({ type: "link", t: 0, a, b, p: el("path", { class: `ev-link${bad ? " bad" : ""}` }, gLink) });
  const span = (a: Ev, b: Ev, bad = false) => {
    const gg = g({}, gSpan);
    evs.push({ type: "span", t: 0, a, b, bad, g: gg, l: el("path", { class: `ev-span${bad ? " bad" : ""}` }, gg), tx: el("text", { class: `ev-lbl ${bad ? "bad" : "ok"}`, "text-anchor": "middle" }, gg) });
  };

  function cycle(t0: number, anim: boolean) {
    cycleN++;
    const n = cycleN, bad = cycleN % 6 === 0, d = mkDec(t0);
    spikeAt = t0;
    const at = (fn: () => void, when: number) => (anim ? later(fn, when - performance.now()) : fn());
    if (bad) {
      at(() => {
        const a = mkAct(t0 + 1300, true); link(d, a, true); span(d, a, true);
        if (anim) onTape?.("Flagged", `Decision d-${100 + n} acted with no plan on record`);
      }, t0 + 1300);
      return;
    }
    const pT = t0 + 900, aT = pT + 1100 + Math.random() * 500;
    at(() => {
      const p = mkPrf(pT, anim); link(d, p);
      if (anim) onTape?.("Recorded", `Plan d-${100 + n} written to Solana in slot ${p.seq!.toLocaleString("en-US")}`);
      at(() => {
        const a = mkAct(aT); link(p, a); span(p, a);
        if (anim) onTape?.("Checked", `Plan d-${100 + n} was on record ${((aT - pT) / 1000).toFixed(1)} s before the action`);
      }, aT);
    }, pT);
  }

  function render(now: number) {
    const shift = ((now / 1000) * V) % 24;
    holes.forEach((h, i) => {
      const x = X0 + 4 + Math.floor(i / 2) * 24 - shift;
      h.setAttribute("x", x.toFixed(1));
      h.style.display = x < X0 || x > X1 - 6 ? "none" : "";
    });
    let last = trS.length ? trS[trS.length - 1].t : now - 16000;
    if (now - last > 16000) last = now - 16000;
    while (now - last > 90) {
      last += 90;
      const near = last > spikeAt - 200 && last < spikeAt + 500;
      walk = walk * 0.8 + (Math.random() - 0.5) * (near ? 30 : 9);
      walk = Math.max(-19, Math.min(19, walk));
      trS.push({ t: last, y: LANES.obs + walk });
    }
    while (trS.length && xOf(trS[0].t, now) < X0) trS.shift();
    trace.setAttribute("d", trS.map((s, i) => `${i ? "L" : "M"}${xOf(s.t, now).toFixed(1)} ${s.y.toFixed(1)}`).join(""));
    pen.setAttribute("transform", `translate(${NOW} ${(trS.length ? trS[trS.length - 1].y : LANES.obs).toFixed(1)})`);
    for (let i = evs.length - 1; i >= 0; i--) {
      const e = evs[i];
      if (e.type === "link" || e.type === "span") {
        if (!e.a!.g!.isConnected || !e.b!.g!.isConnected) { (e.p ?? e.g)!.remove(); evs.splice(i, 1); continue; }
        const ax = xOf(e.a!.t, now), bx = xOf(e.b!.t, now);
        if (e.type === "link") {
          const ay = LANES[e.a!.type] + 7, by = LANES[e.b!.type] - 7, my = (ay + by) / 2;
          e.p!.setAttribute("d", `M${ax.toFixed(1)} ${ay}C${ax.toFixed(1)} ${my} ${bx.toFixed(1)} ${my} ${bx.toFixed(1)} ${by}`);
        } else {
          e.l!.setAttribute("d", `M${ax.toFixed(1)} ${SPAN_Y - 4}V${SPAN_Y + 4}M${ax.toFixed(1)} ${SPAN_Y}H${bx.toFixed(1)}M${bx.toFixed(1)} ${SPAN_Y - 4}V${SPAN_Y + 4}`);
          e.tx!.setAttribute("x", ((ax + bx) / 2).toFixed(1));
          e.tx!.setAttribute("y", String(SPAN_Y + 13));
          e.tx!.textContent = e.bad ? "✕ no anchor" : `Δ ${((e.b!.t - e.a!.t) / 1000).toFixed(1)}s · intent first`;
        }
        continue;
      }
      const x = xOf(e.t, now);
      if (x < X0 - 24) { e.g!.remove(); e.drop?.remove(); e.pkt?.remove(); evs.splice(i, 1); continue; }
      const y = LANES[e.type];
      e.g!.setAttribute("transform", `translate(${x.toFixed(1)} ${y})`);
      if (e.drop && e.pkt) {
        // Down from the ANCHOR lane, along the gap, down into the newest slot of the ledger.
        const tx = CX0 + BS / 2, turn = PB + 20, y0 = y + 8;
        const k = Math.min(1, Math.max(0, (now - e.t) / TRAVEL));
        const eased = k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2;
        const a = turn - y0, b = Math.abs(tx - x);
        const d = eased * (a + b + 14);
        const px = d < a ? x : d < a + b ? x + Math.sign(tx - x) * (d - a) : tx;
        const py = d < a ? y0 + d : d < a + b ? turn : turn + (d - a - b);
        e.drop.setAttribute("d", `M${x.toFixed(1)} ${y0}V${turn}H${tx}V${CY}`);
        e.pkt.setAttribute("transform", `translate(${px.toFixed(1)} ${py.toFixed(1)})`);
        if (k === 1 && !e.landed) { e.landed = true; addBlock(e.seq!, true); }
        if (now - e.t > TRAVEL + 60) { e.drop.remove(); e.pkt.remove(); e.drop = null; }
      }
    }
    hdrR.textContent = `SOLANA · ${new Date().toISOString().slice(11, 19)}Z`;
    seqFoot.textContent = `slot ${slot.toLocaleString("en-US")}`;
  }

  const t0 = performance.now();
  for (let k = 0; k < 6; k++) { slot += 9 + (k % 3); addBlock(slot); }
  for (let t = t0 - 15500; t < t0; t += 90) { walk = walk * 0.8 + (Math.random() - 0.5) * 9; trS.push({ t, y: LANES.obs + walk }); }
  [13400, 9600, 5800].forEach((ago) => cycle(t0 - ago, false));
  render(t0);

  let raf = 0, nextCycle = t0 + 1200, running = false;
  const frame = (now: number) => {
    if (now >= nextCycle) { cycle(now, true); nextCycle = now + 3300 + Math.random() * 1100; }
    render(now);
    raf = requestAnimationFrame(frame);
  };
  return {
    start() { if (running) return; running = true; nextCycle = Math.max(nextCycle, performance.now() + 500); raf = requestAnimationFrame(frame); },
    stop() { running = false; cancelAnimationFrame(raf); },
    destroy() { running = false; cancelAnimationFrame(raf); timers.forEach((id) => clearTimeout(id)); timers.clear(); while (svg.firstChild) svg.removeChild(svg.firstChild); },
  };
}

export function LedgerRecorder({ onTape, className }: { onTape?: TapeFn; className?: string }) {
  const ref = useRef<SVGSVGElement>(null);
  const tapeRef = useRef(onTape);
  tapeRef.current = onTape;

  useEffect(() => {
    const svg = ref.current;
    if (!svg) return;
    const rec = mount(svg, (type, detail) => tapeRef.current?.(type, detail));
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)");
    let visible = true;
    const sync = () => (visible && !document.hidden && !reduce.matches ? rec.start() : rec.stop());
    const io = new IntersectionObserver(([entry]) => { visible = entry.isIntersecting; sync(); }, { threshold: 0.05 });
    io.observe(svg);
    document.addEventListener("visibilitychange", sync);
    reduce.addEventListener("change", sync);
    sync();
    return () => {
      io.disconnect();
      document.removeEventListener("visibilitychange", sync);
      reduce.removeEventListener("change", sync);
      rec.destroy();
    };
  }, []);

  return (
    <svg
      ref={ref}
      viewBox="0 0 640 420"
      className={className}
      role="img"
      aria-label="Simulated decisions on a timeline. Actions without an earlier anchor are flagged."
    />
  );
}

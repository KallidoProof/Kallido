import { setArticleMeta } from "@/lib/article-meta";
import { useEffect, useRef, useState, type RefObject } from "react";
import { PublicSiteFooter, PublicSiteHeader } from "@/components/public-site-chrome";
import { PvIcon } from "@/components/pv/icons";
import { useStory } from "@/components/pv/kit";
import { HashText } from "@/components/pv/hash-text";
import { DecideProveActSteps } from "@/components/pv/dpa-steps";
import { SAMPLE_EDITED_HASH, SAMPLE_HASH, SAMPLE_OUTCOME_HASH, shortHash } from "@/lib/sample-plan";
import "@/styles/how.css";
import "@/styles/story.css";

const FLOW = [
  { k: "OBSERVE", lbl: "input", lead: "Check the inputs.", desc: "Read the balance, permissions and limits.", icon: "observe" },
  { k: "INTEND", lbl: "intent", lead: "Describe the plan.", desc: "State the action and the rule behind it.", icon: "decision" },
  { k: "ANCHOR", lbl: "anchored", lead: "Submit the local hash.", desc: "Wait for the intent record to become final.", icon: "anchor", record: true },
  { k: "ACT", lbl: "execute", lead: "Act within the limits.", desc: "Keep the intent ID with the result.", icon: "act" },
  { k: "LINK", lbl: "outcome", lead: "Anchor the result.", desc: "Link the outcome record to that ID.", icon: "outcome", record: true },
] as const;

/** What the example record holds after each step. */
const TICKET = [
  ["balance", "8,400 USDC"],
  ["plan", "pay invoice #118"],
  ["intent", `${shortHash(SAMPLE_HASH)} · final`],
  ["action", "sent 1,200 USDC"],
  ["outcome", `${shortHash(SAMPLE_OUTCOME_HASH)} → ${shortHash(SAMPLE_HASH)}`],
] as const;

function useReducedMotion() {
  const [reduce, setReduce] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const on = () => setReduce(mq.matches);
    on();
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);
  return reduce;
}

function useInView(ref: RefObject<Element>) {
  const [inView, setInView] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const io = new IntersectionObserver(([e]) => setInView(e.isIntersecting), { threshold: 0.2 });
    io.observe(el);
    return () => io.disconnect();
  }, [ref]);
  return inView;
}

const RECORD_AT = 38;
const AX0 = 36;

function useNarrow() {
  const [narrow, setNarrow] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia("(max-width: 760px)");
    const on = () => setNarrow(mq.matches);
    on();
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);
  return narrow;
}

function InvariantLab() {
  const reduce = useReducedMotion();
  const boxRef = useRef<HTMLDivElement>(null);
  const inView = useInView(boxRef);
  const [action, setAction] = useState(74);
  const [touched, setTouched] = useState(false);
  const narrow = useNarrow();
  const VW = narrow ? 400 : 600;
  const AX1 = VW - 36;
  const X = (v: number) => AX0 + (v / 100) * (AX1 - AX0);
  const clampX = (x: number, pad: number) => Math.min(AX1 - pad + 20, Math.max(AX0 + pad - 20, x));

  useEffect(() => {
    if (touched || !inView || reduce) return;
    let raf = 0;
    let last = -1;
    const t0 = performance.now() - 1200;
    const step = (now: number) => {
      const v = Math.round((57 + 35 * Math.cos(((now - t0) / 9000) * Math.PI * 2)) * 2) / 2;
      if (v !== last) { last = v; setAction(v); }
      raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [touched, inView, reduce]);

  const evidence = RECORD_AT < action;
  const delta = (action - RECORD_AT) / 10;
  const deltaTxt = `${delta > 0 ? "+" : delta < 0 ? "−" : ""}${Math.abs(delta).toFixed(1)} s`;
  const px = X(RECORD_AT), ax = X(action);
  const lo = Math.min(px, ax), hi = Math.max(px, ax);

  return (
    <div ref={boxRef} className={`hw-lab ${evidence ? "is-ok" : "is-bad"}`} data-testid="panel-invariant-lab">
      <div className="hw-lab__head">
        <span className="zo-t">§ Timing rule</span>
        <span className={`pv-tag ${evidence ? "pv-tag--ok" : "pv-tag--bad"}`} data-testid="text-invariant-verdict">
          <span className="zo-t">{evidence ? "✓ Intent first" : "✕ No earlier intent"}</span>
        </span>
      </div>

      <svg viewBox={`0 0 ${VW} 200`} className="hw-lab__svg" role="img"
        aria-label={`Intent anchored at ${(RECORD_AT / 10).toFixed(1)} s, action at ${(action / 10).toFixed(1)} s: ${evidence ? "the intent was anchored earlier" : "the timing rule was missed"}`}>
        <rect x={AX0} y="106" width={px - AX0} height="28" className="hw-lab__zone" />
        <text x={AX0 + 4} y="98" className="hw-lab__t hw-lab__t--bad">{narrow ? "no earlier intent" : "too early to act"}</text>
        <path d={`M${AX0} 120H${AX1}`} className="hw-lab__axis" />
        {Array.from({ length: 11 }, (_, i) => (
          <path key={i} d={`M${X(i * 10)} ${i % 5 === 0 ? 113 : 116}V${i % 5 === 0 ? 127 : 124}`} className="hw-lab__tick" />
        ))}
        {[0, 5, 10].map((s) => <text key={s} x={X(s * 10)} y="150" textAnchor="middle" className="hw-lab__t">{s === 0 ? "t₀" : `${s} s`}</text>)}
        <path d={`M${lo} 160V166H${hi}V160`} className={`hw-lab__gap ${evidence ? "is-ok" : "is-bad"}`} />
        <text x={(lo + hi) / 2} y="184" textAnchor="middle" className={`hw-lab__t hw-lab__t--k ${evidence ? "hw-lab__t--ok" : "hw-lab__t--bad"}`}>
          {hi - lo > 70 ? `Δ ${deltaTxt}` : ""}
        </text>
        <path d={`M${px} 112V40`} className="hw-lab__stem hw-lab__stem--acc" />
        <rect x={clampX(px, 60) - 60} y="16" width="120" height="26" className="hw-lab__lbl hw-lab__lbl--acc" />
        <text x={clampX(px, 60)} y="33" textAnchor="middle" className="hw-lab__t hw-lab__t--on">INTENT RECORD</text>
        <path d={`M${px} 111l9 9-9 9-9-9z`} className="hw-lab__dia" />
        <path d={`M${ax} 112V74`} className={`hw-lab__stem ${evidence ? "" : "hw-lab__stem--bad"}`} />
        <rect x={clampX(ax, 44) - 44} y="50" width="88" height="24" className={`hw-lab__lbl ${evidence ? "" : "hw-lab__lbl--bad"}`} />
        <text x={clampX(ax, 44)} y="66" textAnchor="middle" className="hw-lab__t hw-lab__t--k">ACTION</text>
        <rect x={ax - 8} y="112" width="16" height="16" className={`hw-lab__act ${evidence ? "" : "is-bad"}`} />
      </svg>

      <label className="hw-lab__ctl">
        <span className="hw-lab__ctl-l"><span className="zo-t">Move the action</span></span>
        <input
          type="range" min={0} max={100} step={0.5} value={action}
          onChange={(e) => { setTouched(true); setAction(Number(e.target.value)); }}
          aria-label="When the action happens"
          aria-valuetext={`${(action / 10).toFixed(1)} seconds, ${evidence ? "after the anchor" : "at or before the anchor"}`}
          className="hw-range"
          data-testid="input-invariant-action"
        />
        <button type="button" className="pv-sq" onClick={() => setTouched(false)} aria-label="Replay the animation" title="Replay" disabled={!touched || reduce}>
          <PvIcon name="refresh" />
        </button>
      </label>

      <pre className="hw-inv" data-testid="text-invariant">
        <span className={evidence ? "is-on" : ""}>T(intent) &lt; T(action)</span>{"\n"}
        <span className={`dim${evidence ? "" : " is-on is-bad"}`}>At equal or later times, prior intent is unproven.</span>
      </pre>
    </div>
  );
}

function FlowStepper() {
  const reduce = useReducedMotion();
  const ref = useRef<HTMLDivElement>(null);
  const inView = useInView(ref);
  const [i, setI] = useState(0);
  const [pinned, setPinned] = useState(false);

  useEffect(() => {
    if (pinned || !inView || reduce) return;
    const id = window.setInterval(() => setI((v) => (v + 1) % FLOW.length), 2600);
    return () => window.clearInterval(id);
  }, [pinned, inView, reduce]);

  const s = FLOW[i];
  return (
    <div ref={ref} className="hw-flow" aria-label="Observe, intend, anchor, act, record">
      <div className="hw-flow__track" role="tablist" aria-label="Explore the sequence" style={{ ["--hw-i" as string]: i }}>
        <span className="hw-flow__rail" aria-hidden="true"><span className="hw-flow__fill" /></span>
        {FLOW.map((st, k) => (
          <button
            key={k}
            type="button"
            role="tab"
            id={`hw-step-${k}`}
            aria-selected={k === i}
            aria-controls="hw-step-panel"
            className={`hw-st${"record" in st ? " is-record" : ""}${k === i ? " is-on" : ""}${k < i ? " is-past" : ""}`}
            onClick={() => { setI(k); setPinned(true); }}
            data-testid={`button-flow-step-${k + 1}`}
          >
            <span className="hw-st__box"><span className="zo-t">{st.k}</span></span>
            <span className="hw-st__lbl"><span className="zo-t">{st.lbl}</span></span>
          </button>
        ))}
      </div>
      <svg className="hw-flow__back" viewBox="0 0 1000 34" preserveAspectRatio="none" aria-hidden="true">
        <path className="pv-flow pv-flow--ink" d="M900 2V26H500V2" vectorEffect="non-scaling-stroke" />
      </svg>
      <div className="hw-flow__backlbl">↺ Trace the result back to the plan</div>

      <div id="hw-step-panel" role="tabpanel" aria-labelledby={`hw-step-${i}`} className={`hw-flow__panel${"record" in s ? " is-record" : ""}`}>
        <div className="hw-flow__main">
          <span className="hw-flow__ib"><PvIcon name={s.icon} /></span>
          <div key={i} className="hw-flow__txt">
            <div className="hw-flow__n"><span className="zo-t">0{i + 1} / 05 · {s.k}</span></div>
            <h3 className="hw-flow__lead">{s.lead}</h3>
            <p className="hw-flow__desc">{s.desc}</p>
          </div>
          <div className="hw-flow__nav">
            <button type="button" className="pv-sq" aria-label="Previous step" onClick={() => { setPinned(true); setI((v) => (v + FLOW.length - 1) % FLOW.length); }}>
              <PvIcon name="arrow" className="hw-flip" />
            </button>
            <button type="button" className="pv-sq" aria-label="Next step" onClick={() => { setPinned(true); setI((v) => (v + 1) % FLOW.length); }}>
              <PvIcon name="arrow" />
            </button>
          </div>
        </div>
        <dl className="hw-tkt" aria-hidden="true">
          {TICKET.map(([key, value], k) => (
            <div key={key} className={`hw-tkt__r${k <= i ? " is-in" : ""}${k === i ? " is-now" : ""}${"record" in FLOW[k] ? " is-record" : ""}`}>
              <dt className="zo-t">{key}</dt>
              <dd><span className="zo-t">{value}</span></dd>
            </div>
          ))}
        </dl>
      </div>
    </div>
  );
}

function Limit({ edited }: { edited: boolean }) {
  return <span className={`ed__v ed__limit${edited ? " is-edited" : ""}`}><span className="zo-t">limit {edited ? "20,000" : "2,000"} USDC</span></span>;
}

/** The same edit made in two places: a local log keeps it, the anchored hash exposes it. */
const EDIT_TIMES = [2200, 1500, 3600] as const;

function LogVsRecord() {
  const { ref, phase } = useStory(EDIT_TIMES);
  const edited = phase >= 1;
  return (
    <div ref={ref} className="hw-vs" data-phase={phase}>
      <article className="hw-vs__card">
        <div className="hw-vs__head"><span className="zo-t">agent.log</span><span className="pv-tag"><span className="zo-t">After</span></span></div>
        <div className="ed" aria-hidden="true">
          <div className="ed__sheet">
            <div className="ed__r"><i className="zo-t">09:00</i><span className="zo-t">pay invoice #118</span></div>
            <div className="ed__r ed__r--hot"><i className="zo-t">09:00</i><Limit edited={edited} /></div>
            <div className="ed__r"><i className="zo-t">09:05</i><span className="zo-t">sent 1,200 USDC</span></div>
          </div>
          <div className="ed__out"><span key={phase} className={`ed__res${phase === 2 ? " is-bad" : ""}`}><span className="zo-t">{phase === 2 ? "saved · no trace of the edit" : edited ? "editing the limit" : "agent.log · example"}</span></span></div>
        </div>
        <h3 className="hw-vs__t1">Execution history</h3>
        <ul className="hw-vs__list">
          <li><span className="hw-vs__x" aria-hidden="true">✕</span>Stored by the operator</li>
          <li><span className="hw-vs__x" aria-hidden="true">✕</span>Updated as work proceeds</li>
          <li><span className="hw-vs__x" aria-hidden="true">✕</span>May be revised locally</li>
        </ul>
      </article>
      <div className="hw-vs__mid" aria-hidden="true"><span className="zo-t">vs</span></div>
      <article className="hw-vs__card hw-vs__card--record">
        <div className="hw-vs__head"><span className="zo-t">intent record</span><span className="pv-tag pv-tag--ok"><span className="zo-t">Before</span></span></div>
        <div className="ed" aria-hidden="true">
          <div className="ed__cmp">
            <div className="ed__side"><span className="ed__k zo-t">your file</span><Limit edited={edited} /><HashText value={edited ? SAMPLE_EDITED_HASH : SAMPLE_HASH} state={phase === 1 ? "running" : "done"} ms={1100} /></div>
            <span className={`ed__eq${phase === 2 ? " is-bad" : phase === 0 ? " is-ok" : ""}`}><span className="zo-t">{phase === 2 ? "≠" : phase === 0 ? "=" : "?"}</span></span>
            <div className="ed__side ed__side--chain"><span className="ed__k zo-t">on solana</span><span className="ed__v"><span className="zo-t">slot 418,206,511</span></span><HashText value={SAMPLE_HASH} state="done" /></div>
          </div>
          <div className="ed__out"><span key={phase} className={`ed__res${phase === 2 ? " is-bad" : phase === 0 ? " is-ok" : ""}`}><span className="zo-t">{phase === 2 ? "✕ the edit no longer matches" : edited ? "comparing with a local hash" : "✓ matches the local hash"}</span></span></div>
        </div>
        <h3 className="hw-vs__t1">An independently dated plan</h3>
        <ul className="hw-vs__list">
          <li><span className="hw-vs__v" aria-hidden="true">✓</span>Local SHA-256 fingerprint</li>
          <li><span className="hw-vs__v" aria-hidden="true">✓</span>Final before execution</li>
          <li><span className="hw-vs__v" aria-hidden="true">✓</span>Public entry on Solana</li>
        </ul>
      </article>
    </div>
  );
}

export default function LearnPage() {

  useEffect(() => {
    setArticleMeta("How it works · Kallido",
      "Move the action along a timeline to see when a Solana record establishes prior intent.", "/how-it-works", "How it works · Kallido");
  }, []);

  return (
    <div className="hw pv-sheet">
      <PublicSiteHeader paper />

      <main id="main-content" className="hw-main">
        <section className="hw-hero">
          <div className="hw-wrap hw-hero__grid">
            <div className="hw-hero__copy">
              <h1 className="pv-display hw-hero__t">Was the plan on record<br /><em>before the action?</em></h1>
              <p className="hw-hero__tag">Move the action to test the timing rule</p>
              <p className="pv-lede hw-hero__p">
                Suppose an agent releases a payment. A receipt tells you when money moved. What terms had the agent already agreed to?{" "}
                <strong>Anchor the plan’s hash first. A reviewer with the plan can compare the fingerprint and check the order.</strong>
              </p>
              <div className="hw-ctas">
                <a href="/standard" className="pv-btn pv-btn--accent"><span className="zo-t">Read the Kallido Specification →</span></a>
                <a href="/" className="pv-btn pv-btn--line"><span className="zo-t">Try the service →</span></a>
              </div>
            </div>
            <InvariantLab />
          </div>
        </section>

        <section className="hw-sec">
          <div className="hw-wrap">
            <div className="hw-head">
              <div>
                <div className="pv-eyebrow">01 / The flow</div>
                <h2 className="pv-sec-title hw-mt">Observe. Intend. <em>Anchor.</em> Act. <em>Link.</em></h2>
              </div>
              <p className="pv-lede hw-head__p">Record only the rationale you choose to share. The original file and private reasoning stay with you.</p>
            </div>
            <FlowStepper />
          </div>
        </section>

        <section className="hw-sec hw-sec--deep">
          <div className="hw-wrap">
            <div className="hw-head">
              <div>
                <div className="pv-eyebrow">02 / In practice</div>
                <h2 className="pv-sec-title hw-mt">Intend → Anchor → <em>Act</em></h2>
              </div>
              <p className="pv-lede hw-head__p">The intent ID connects the result to the earlier plan. Wait until the intent is final before acting.</p>
            </div>
            <DecideProveActSteps />
          </div>
        </section>

        <section className="hw-sec">
          <div className="hw-wrap">
            <div className="hw-head">
              <div>
                <div className="pv-eyebrow">03 / Comparing sources</div>
                <h2 className="pv-sec-title hw-mt">A local log describes execution. <em>The ledger dates the plan.</em></h2>
              </div>
            </div>
            <LogVsRecord />
          </div>
        </section>

        <section className="hw-next">
          <div className="hw-wrap hw-next__grid">
            <a href="/demo" className="hw-next__card" data-testid="link-learn-demo">
              <PvIcon name="play" className="hw-next__ic" />
              <span className="hw-next__k">Want to try the sequence?</span>
              <span className="hw-next__t">Open the demo</span>
              <span className="hw-next__go" aria-hidden="true">→</span>
            </a>
            <a href="/explorer" className="hw-next__card" data-testid="link-learn-explorer">
              <PvIcon name="explorer" className="hw-next__ic" />
              <span className="hw-next__k">See real records</span>
              <span className="hw-next__t">Open the Explorer</span>
              <span className="hw-next__go" aria-hidden="true">→</span>
            </a>
            <a href="/#free-trial" className="hw-next__card hw-next__card--acc" data-testid="link-learn-start">
              <PvIcon name="key" className="hw-next__ic" />
              <span className="hw-next__k">Try it with your agent</span>
              <span className="hw-next__t">Start free</span>
              <span className="hw-next__go" aria-hidden="true">→</span>
            </a>
          </div>
        </section>
      </main>

      <PublicSiteFooter paper />
    </div>
  );
}

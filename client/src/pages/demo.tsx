import { useEffect, useReducer, useState } from "react";
import { PublicSiteFooter, PublicSiteHeader } from "@/components/public-site-chrome";
import { PvIcon } from "@/components/pv/icons";
import { trackEvent } from "@/lib/analytics";
import "@/styles/public-pages.css";

type DemoStage = 0 | 1 | 2 | 3;

const SCENARIOS = [
  {
    id: "payment", icon: "wallet",
    label: "Supplier payment",
    description: "Check a purchase order before releasing funds.",
    action: "Release 240 USDC for demo order A",
    basis: "The supplier, amount and delivery receipt match order A.",
  },
  {
    id: "deploy", icon: "terminal",
    label: "Release rollout",
    description: "Check the release criteria before deploying.",
    action: "Roll out the sample build",
    basis: "The canary passed its checks and the previous build is ready for rollback.",
  },
  {
    id: "delegation", icon: "agent",
    label: "Task handoff",
    description: "Limit another agent’s access to an invoice.",
    action: "Send the sample invoice to review-agent-demo",
    basis: "The reviewer has read-only access. Payment approval stays with the operator.",
  },
] as const;

const STAGES = [
  { label: "Pick a task", shortLabel: "SCENARIO" },
  { label: "State the rationale", shortLabel: "INTENT" },
  { label: "Anchor the intent", shortLabel: "ANCHOR" },
  { label: "Check the outcome", shortLabel: "OUTCOME" },
] as const;

type Scenario = typeof SCENARIOS[number];
type DemoState = { scenario: Scenario; basis: string; stage: DemoStage; phase: "ready" | "anchoring" | "executing" | "verified" };
type Action = { type: "choose"; scenario: Scenario } | { type: "edit"; basis: string }
  | { type: "next" | "anchor" | "execute" | "finish" | "restart" };

function begin(scenario: Scenario): DemoState {
  return { scenario, basis: scenario.basis, stage: 0, phase: "ready" };
}

function advance(state: DemoState, action: Action): DemoState {
  switch (action.type) {
    case "restart": return begin(SCENARIOS[0]);
    case "choose": return begin(action.scenario);
    case "edit": return { ...state, basis: action.basis };
    case "next":
      if (state.stage === 0) return { ...state, stage: 1 };
      return state.stage === 1 && state.basis.trim().length >= 20 ? { ...state, stage: 2 } : state;
    case "anchor": return { ...state, phase: "anchoring" };
    case "execute": return { ...state, phase: "executing" };
    case "finish":
      if (state.phase === "anchoring") return { ...state, stage: 3, phase: "ready" };
      return state.phase === "executing" ? { ...state, phase: "verified" } : state;
  }
}

function useSha256(text: string): string {
  const [hex, setHex] = useState("");
  useEffect(() => {
    let live = true;
    const subtle = typeof window !== "undefined" ? window.crypto?.subtle : undefined;
    if (!subtle) {
      setHex("");
      return;
    }
    subtle
      .digest("SHA-256", new TextEncoder().encode(text))
      .then((buf) => {
        if (live) setHex(Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, "0")).join(""));
      })
      .catch(() => {
        if (live) setHex("");
      });
    return () => {
      live = false;
    };
  }, [text]);
  return hex;
}

export default function DemoPage() {
  const [{ scenario, stage, basis, phase }, dispatch] = useReducer(advance, SCENARIOS[0], begin);
  const scenarioId = scenario.id;
  const basisHash = useSha256(basis);
  const isAnchoring = phase === "anchoring";
  const isExecuting = phase === "executing";
  const outcomeVerified = phase === "verified";
  const commitmentId = stage === 3 ? `demo-record-${scenarioId}` : null;
  const canContinue = basis.trim().length >= 20;

  useEffect(() => {
    if (phase !== "anchoring" && phase !== "executing") return;
    const timer = window.setTimeout(() => {
      dispatch({ type: "finish" });
      trackEvent(phase === "anchoring" ? "demo.anchored" : "demo.verified", { scenario: scenarioId });
    }, phase === "anchoring" ? 900 : 700);
    return () => window.clearTimeout(timer);
  }, [phase, scenarioId]);

  function selectScenario(choice: Scenario) {
    dispatch({ type: "choose", scenario: choice });
    trackEvent("demo.scenario", { scenario: choice.id });
  }
  function next() {
    dispatch({ type: "next" });
    trackEvent("demo.step", { step: stage });
  }
  function run(action: "restart" | "anchor" | "execute") {
    dispatch({ type: action });
    trackEvent(`demo.${action}`, { scenario: scenarioId });
  }

  return (
    <div className="pp-page pp-demo">
      <PublicSiteHeader paper />

      <main id="main-content" tabIndex={-1}>
        <section className="pp-demo__hero">
          <div className="pp-wrap pp-demo__hero-in">
            <div>
              <div className="pv-eyebrow">
                <span className="zo-t">Interactive demo</span>
              </div>
              <h1 className="pv-display pp-demo__t">
                Put a sample plan
                <br />
                <em>on record.</em>
              </h1>
              <p className="pv-lede pp-demo__lede">
                Pick a task and edit the reason for approving it. Watch how the intent ID connects the action to its result.
              </p>
            </div>
            <div className="pp-demo__promise">
              <span className="pp-demo__promise-ic" aria-hidden="true"><PvIcon name="lock" /></span>
              <p className="pp-demo__promise-t">No sign-in required.</p>
              <p className="pp-demo__promise-p">Everything runs in this tab. The hash is real. The ledger entry and the action are simulated.</p>
            </div>
          </div>
        </section>

        <section className="pp-demo__rail" aria-label="Decision demo">
          <div className="pp-wrap">
            <div className="pp-demo__rail-head">
              <p className="pp-k"><span className="zo-t">Decision demo</span></p>
              <button type="button" onClick={() => run("restart")} className="pv-btn pv-btn--ghost pv-btn--sm">
                <PvIcon name="refresh" />
                <span className="zo-t">Start over</span>
              </button>
            </div>

            <ol className="pp-steps" style={{ ["--pp-progress" as string]: String(stage / (STAGES.length - 1)) }}>
              {STAGES.map((item, index) => {
                const isComplete = stage > index;
                const isCurrent = stage === index;
                return (
                  <li
                    key={item.shortLabel}
                    className={`pp-step${isComplete ? " is-done" : ""}${isCurrent ? " is-on" : ""}`}
                    aria-current={isCurrent ? "step" : undefined}
                  >
                    <span className="pp-step__n" aria-hidden="true">
                      {isComplete ? <PvIcon name="check" /> : <span className="zo-t">{`0${index + 1}`}</span>}
                    </span>
                    <span className="pp-step__b">
                      <span className="pp-step__k">{item.shortLabel}</span>
                      <span className="pp-step__l">{item.label}</span>
                    </span>
                  </li>
                );
              })}
            </ol>
          </div>
        </section>

        <section className="pp-demo__stage">
          <div className="pp-wrap pp-demo__grid">
            <div className="pp-demo__main">
              {stage === 0 && (
                <div className="pp-pane">
                  <p className="pp-k pp-k--accent"><span className="zo-t">01 / Pick a task</span></p>
                  <h2 className="pp-h2">Which action needs approval?</h2>
                  <p className="pp-sub">Each task comes with a sample rationale you can edit.</p>
                  <div className="pp-scen">
                    {SCENARIOS.map((item) => {
                      const selected = scenarioId === item.id;
                      return (
                        <button
                          key={item.id}
                          type="button"
                          onClick={() => selectScenario(item)}
                          className={`pp-scen__card${selected ? " is-on" : ""}`}
                          aria-pressed={selected}
                        >
                          <span className="pp-scen__ic" aria-hidden="true"><PvIcon name={item.icon} /></span>
                          <span className="pp-scen__t">{item.label}</span>
                          <span className="pp-scen__p">{item.description}</span>
                          <span className="pp-scen__a">{item.action}</span>
                        </button>
                      );
                    })}
                  </div>
                  <button type="button" onClick={next} className="pv-btn pv-btn--accent pp-go">
                    <span className="zo-t">State the rationale</span>
                    <span className="pv-arr" aria-hidden="true">→</span>
                  </button>
                </div>
              )}

              {stage === 1 && (
                <div className="pp-pane">
                  <p className="pp-k pp-k--accent"><span className="zo-t">02 / State the rationale</span></p>
                  <h2 className="pp-h2">Which rule allows this action?</h2>
                  <p className="pp-sub">
                    Include only details you would share with a reviewer. Leave private reasoning out.
                  </p>
                  <div className="pp-sheet">
                    <div className="pp-sheet__head">
                      <span className="pp-k pp-k--accent"><span className="zo-t">Stated rationale</span></span>
                      <span className="pp-sheet__count">{basis.length} characters</span>
                    </div>
                    <textarea
                      value={basis}
                      onChange={(event) => dispatch({ type: "edit", basis: event.target.value })}
                      className="pp-textarea"
                      aria-label="Stated rationale"
                    />
                    <div className="pp-sheet__hash">
                      <span className="pp-k"><span className="zo-t">SHA-256</span></span>
                      <code>{basisHash ? `${basisHash.slice(0, 24)}…${basisHash.slice(-8)}` : "computed locally"}</code>
                    </div>
                    <div className="pp-sheet__foot">
                      <p className="pp-sheet__note">
                        <PvIcon name="lock" /> Keep private reasoning local.
                      </p>
                      <button type="button" onClick={next} disabled={!canContinue} className="pv-btn pv-btn--accent">
                        <span className="zo-t">Review intent</span>
                        <span className="pv-arr" aria-hidden="true">→</span>
                      </button>
                    </div>
                  </div>
                </div>
              )}

              {stage === 2 && (
                <div className="pp-pane">
                  <p className="pp-k pp-k--accent"><span className="zo-t">03 / Anchor the intent</span></p>
                  <h2 className="pp-h2">Give the plan a timestamp.</h2>
                  <p className="pp-sub">A real agent waits for a final entry before acting. This demo assigns a sample record ID.</p>
                  <div className={`pp-commit${isAnchoring ? " is-busy" : ""}`}>
                    <BoundaryDiagram anchoring={isAnchoring} />
                    <div className="pp-commit__b">
                      <p className="pp-k pp-k--accent"><span className="zo-t">Intent ready</span></p>
                      <h3 className="pp-commit__t">{scenario.action}</h3>
                      <p className="pp-commit__p">{basis}</p>
                    </div>
                    <dl className="pp-commit__w">
                      <div><dt>Actor</dt><dd>operator-demo</dd></div>
                      <div><dt>Task</dt><dd>{scenario.id} action</dd></div>
                      <div><dt>Timing</dt><dd>before action</dd></div>
                    </dl>
                    <div className="pp-commit__foot">
                      <button type="button" onClick={() => run("anchor")} disabled={isAnchoring} className="pv-btn pv-btn--accent pv-btn--lg">
                        <PvIcon name={isAnchoring ? "block" : "anchor"} />
                        <span className="zo-t">{isAnchoring ? "Simulating anchor…" : "Anchor the intent"}</span>
                      </button>
                      <p className="pp-commit__demo">Simulation only. This step sends nothing to Solana.</p>
                    </div>
                  </div>
                </div>
              )}

              {stage === 3 && (
                <div className="pp-pane">
                  <p className="pp-k pp-k--accent"><span className="zo-t">04 / Check the outcome</span></p>
                  <h2 className="pp-h2">{outcomeVerified ? "Outcome linked." : "Intent recorded."}</h2>
                  <p className="pp-sub">
                    {outcomeVerified ? "Compare the result with the approval rule you wrote." : "Run the sample action to add an outcome."}
                  </p>
                  <ol className={`pp-loop${outcomeVerified ? " is-closed" : ""}`}>
                    <li className="pp-loop__row is-why">
                      <span className="pp-loop__dot" aria-hidden="true"><PvIcon name="check" /></span>
                      <div className="pp-loop__b">
                        <p className="pp-k pp-k--accent"><span className="zo-t">Intent record</span></p>
                        <p className="pp-loop__id">{commitmentId}</p>
                      </div>
                    </li>
                    <li
                      className={`pp-loop__row is-what${outcomeVerified ? " is-ok" : ""}`}
                      style={outcomeVerified ? { borderColor: "hsl(var(--status-verified) / .4)", background: "hsl(var(--status-verified) / .06)" } : undefined}
                    >
                      <span
                        className="pp-loop__dot"
                        aria-hidden="true"
                        style={outcomeVerified ? { background: "hsl(var(--status-verified))" } : undefined}
                      >
                        {outcomeVerified ? <PvIcon name="check" /> : null}
                      </span>
                      <div className="pp-loop__b">
                        <p className="pp-k" style={outcomeVerified ? { color: "hsl(var(--status-verified))" } : undefined}>
                          <span className="zo-t">Outcome record</span>
                        </p>
                        <p className="pp-loop__p">{outcomeVerified ? "Sample action completed within the stated limits." : "Awaiting the sample action."}</p>
                      </div>
                    </li>
                  </ol>
                  {!outcomeVerified ? (
                    <button type="button" onClick={() => run("execute")} disabled={isExecuting} className="pv-btn pv-btn--accent pv-btn--lg pp-go">
                      <PvIcon name={isExecuting ? "block" : "play"} />
                      <span className="zo-t">{isExecuting ? "Running sample task…" : "Run the action"}</span>
                    </button>
                  ) : (
                    <button type="button" onClick={() => run("restart")} className="pv-btn pv-btn--line pp-go">
                      <PvIcon name="refresh" />
                      <span className="zo-t">Try another task</span>
                    </button>
                  )}
                </div>
              )}
            </div>

            <aside className="pp-receipt" aria-label="Simulation status">
              <div className="pp-receipt__head">
                <span className="zo-t">Sample record</span>
                <span className="pp-receipt__demo"><span className="pv-led" aria-hidden="true" /><span className="zo-t">Demo</span></span>
              </div>
              <dl className="pp-receipt__kv">
                <div>
                  <dt>Scenario</dt>
                  <dd className="pp-receipt__v">{scenario.label}</dd>
                </div>
                <div>
                  <dt>Rationale</dt>
                  <dd className="pp-receipt__basis">{basis || "Awaiting input"}</dd>
                </div>
                <div className="pp-receipt__row">
                  <dt><PvIcon name="clock" /> Timing</dt>
                  <dd className={stage >= 2 ? "is-set" : undefined}>{stage >= 2 ? "BEFORE ACT" : "NOT SET"}</dd>
                </div>
                <div className="pp-receipt__row">
                  <dt><PvIcon name="lock" /> Shared data</dt>
                  <dd>SAMPLE HASH</dd>
                </div>
              </dl>
              <p className="pp-receipt__note">
                <PvIcon name="agent" />
                <span>In a live workflow, share the plan only with people who need to compare its hash.</span>
              </p>
              {stage === 3 ? <span className="pp-receipt__stamp" aria-hidden="true">Anchored</span> : null}
            </aside>
          </div>
        </section>

        <section className="pp-demo__why">
          <div className="pp-wrap">
            <div className="pp-why">
              {[
                { icon: "lock" as const, label: "Before the action", body: "The ledger dates the fingerprint of the terms you approved." },
                { icon: "observe" as const, label: "Independent check", body: "A reviewer can hash a copy and compare it with the public entry." },
                { icon: "verify" as const, label: "Linked outcome", body: "The intent ID lets reviewers trace a result to its earlier plan." },
              ].map(({ icon, label, body }) => (
                <div key={label} className="pp-why__i">
                  <span className="pp-why__ic" aria-hidden="true"><PvIcon name={icon} /></span>
                  <h3 className="pp-why__t">{label}</h3>
                  <p className="pp-why__p">{body}</p>
                </div>
              ))}
            </div>
            <div className="pp-cta">
              <div>
                <p className="pp-k pp-k--accent"><span className="zo-t">Try a live record</span></p>
                <p className="pp-cta__t">Register a name and submit a local hash with your trial key.</p>
              </div>
              <a href="/#free-trial" className="pv-btn pv-btn--accent pv-btn--lg">
                <span className="zo-t">Try 10 free records</span>
                <span className="pv-arr" aria-hidden="true">→</span>
              </a>
            </div>
          </div>
        </section>
      </main>

      <PublicSiteFooter />
    </div>
  );
}

function BoundaryDiagram({ anchoring }: { anchoring: boolean }) {
  return (
    <svg className="pp-bound" viewBox="0 0 560 120" role="img" aria-label="The sample intent is anchored first. The action follows.">
      <line x1="0" y1="60" x2="560" y2="60" className="pp-bound__axis" />
      <g className={`pp-bound__hash${anchoring ? " is-moving" : ""}`}>
        <rect x="40" y="38" width="120" height="44" />
        <text x="100" y="64">INTENT</text>
      </g>
      <path d="M170 60 H262" className="pv-flow" />
      <g className="pp-bound__line">
        <line x1="280" y1="22" x2="280" y2="108" />
        <text x="280" y="12">ANCHOR</text>
      </g>
      <path d="M298 60 H390" className="pv-flow pv-flow--ink" />
      <g className="pp-bound__act">
        <rect x="400" y="38" width="120" height="44" />
        <text x="460" y="64">ACTION</text>
      </g>
    </svg>
  );
}

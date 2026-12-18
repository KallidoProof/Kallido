import type { ReactNode } from "react";
import { PublicSiteFooter, PublicSiteHeader } from "@/components/public-site-chrome";
import { CodeBlock } from "@/components/pv/code";
import { PvIcon, type PvIconName } from "@/components/pv/icons";
import "@/styles/public-pages.css";

function Head({ eyebrow, title, children, code = false }: { eyebrow: ReactNode; title: ReactNode; children?: ReactNode; code?: boolean }) {
  return (
    <div className="pp-co__head">
      <div className={`pv-eyebrow${code ? " pp-co__eyebrow-code" : ""}`}><span className="zo-t">{eyebrow}</span></div>
      <h2 className="pp-co__h2">{title}</h2>
      {children ? <p className="pp-co__sub">{children}</p> : null}
    </div>
  );
}

const GAP: { label: string; icon: PvIconName; edge: boolean }[] = [
  { label: "Operator’s goal", icon: "observe", edge: true },
  { label: "Agent’s inputs", icon: "block", edge: false },
  { label: "Chosen action", icon: "verify", edge: false },
  { label: "Recorded outcome", icon: "check", edge: true },
];

const LOOP: { step: string; label: string; desc: string; icon: PvIconName; highlight: boolean }[] = [
  { step: "1", label: "Intend", desc: "Write the plan and the reason for choosing it.", icon: "observe", highlight: false },
  { step: "2", label: "Anchor intent", desc: "Use anchor_intent and wait for confirmation.", icon: "anchor", highlight: true },
  { step: "3", label: "Act", desc: "Carry the intent ID into execution.", icon: "play", highlight: false },
  { step: "4", label: "Link outcome", desc: "Submit the result hash with intent_record_id.", icon: "verify", highlight: false },
];

const DECISION_FIELDS = [
  { w: "actor", question: "Which agent acted?", answer: "Identify the actor in metadata. Link it to a Solana wallet for a verifiable identity.", role: "Actor", highlight: false },
  { w: "rationale", question: "What justified the plan?", answer: "The intent record commits to the rationale supplied before execution.", role: "Intent", highlight: true },
  { w: "action", question: "What came of the plan?", answer: "Anchor the result hash and reference the intent record.", role: "Outcome", highlight: false },
  { w: "anchored_at", question: "When was the hash anchored?", answer: "Check the block time of the transaction on Solana.", role: "Ledger time", highlight: false },
];

const ORG: { title: string; desc: string; icon: PvIconName }[] = [
  {
    title: "Independent review",
    desc: "Give a reviewer the plan and the public record ID. They can hash their copy and inspect the ledger entry.",
    icon: "observe",
  },
  {
    title: "Original terms",
    desc: "If the result differs from the plan, the earlier anchor preserves a fingerprint of the original terms.",
    icon: "verify",
  },
  {
    title: "Decision history",
    desc: "Follow linked records to see the actor, action, rationale and anchor time for each step.",
    icon: "block",
  },
];

const MCP_CALL = `{
  "name": "anchor_intent",
  "arguments": {
    "actor": "trading-agent-demo",
    "intent": "Reduce desk exposure",
    "context": "Position exceeds the desk limit",
    "decision": "Reduce the open position"
  }
}`;

const MCP_RESPONSE = `{
  "record_id": "<uuid>",
  "hash": "<intent fingerprint>",
  "status": "pending",
  "record_url": "https://kallido.xyz/record/<uuid>"
}`;

const PYTHON_LOOP = `import hashlib, json, os, time
import requests

api = "https://kallido.xyz/v1/records"
session = requests.Session()
session.headers["Authorization"] = "Bearer " + os.environ["KALLIDO_API_KEY"]

def submit(value, metadata):
    raw = json.dumps(value, sort_keys=True).encode()
    body = {"hash": hashlib.sha256(raw).hexdigest(), "metadata": metadata}
    reply = session.post(api, json=body, timeout=20)
    reply.raise_for_status()
    return reply.json()

actor = "review-agent-demo"
plan = {"action": "Count sample rows", "rationale": "Check sample size"}
intent = submit(plan, {"actor": actor, "role": "intent", "type": "alignment_check"})
for attempt in range(60):
    reply = session.get(f"{api}/{intent['record_id']}", timeout=15)
    reply.raise_for_status()
    state = reply.json()["status"]
    if state == "final":
        break
    if state == "failed":
        raise RuntimeError("Intent anchor failed")
    time.sleep(2)
else:
    raise TimeoutError("Intent still pending")

total = len(["sample A", "sample B"])
result = submit({"rows": total}, {"actor": actor, "role": "outcome",
                "intent_record_id": intent["record_id"]})
links = {"intent_record_id": intent["record_id"],
         "outcome_record_id": result["record_id"]}
linked = session.post("https://kallido.xyz/v1/alignment/link", json=links, timeout=20)
linked.raise_for_status()
print(result["record_url"])`;

const POLICY_GATE = `{
  "name": "require_intent",
  "arguments": { "intent_hash": "<hash from the intent record>" }
}`;

function LoopFigure() {
  return (
    <figure className="pp-co__fig" aria-label="Timeline linking an earlier intent and a later outcome using intent_record_id.">
      <svg viewBox="0 0 420 300" role="img" aria-hidden="true">
        <line x1="20" y1="214" x2="400" y2="214" className="pp-co__chain" />
        {[40, 110, 180, 250, 320].map((x) => (
          <rect key={x} x={x} y="200" width="28" height="28" className="pp-co__blk" />
        ))}
        <g className="pp-co__why">
          <rect x="34" y="70" width="128" height="62" />
          <text x="98" y="97" className="pp-co__ft">INTENT</text>
          <text x="98" y="117" className="pp-co__fs">plan hash</text>
        </g>
        <path d="M98 132 V200" className="pv-flow" />
        <g className="pp-co__act">
          <rect x="176" y="148" width="68" height="34" />
          <text x="210" y="170" className="pp-co__fs">ACT</text>
        </g>
        <path d="M162 101 H176 M244 165 H262" className="pp-co__link" />
        <g className="pp-co__what">
          <rect x="258" y="70" width="128" height="62" />
          <text x="322" y="97" className="pp-co__ft">OUTCOME</text>
          <text x="322" y="117" className="pp-co__fs">result hash</text>
        </g>
        <path d="M322 132 V200" className="pv-flow pv-flow--ok" />
        <path d="M322 70 C322 22 98 22 98 70" className="pp-co__arc" />
        <text x="210" y="30" className="pp-co__arc-t">intent_record_id</text>
        <text x="54" y="256" className="pp-co__fs pp-co__fs--l">before</text>
        <text x="336" y="256" className="pp-co__fs pp-co__fs--l">after</text>
      </svg>
    </figure>
  );
}

export default function AlignmentPage() {
  return (
    <div className="pp-page pp-co">
      <PublicSiteHeader />

      <main id="main-content" tabIndex={-1}>
        <section className="pp-co__hero">
          <div className="pp-wrap pp-co__hero-in">
            <div>
              <div className="pv-eyebrow"><span className="zo-t">Alignment</span></div>
              <h1 className="pv-display pp-co__t">
                Did the result
                <br />
                <em>follow the plan?</em>
              </h1>
              <p className="pv-lede pp-co__lede">
                Check three things for each action —{" "}
                <strong>the original goal</strong>,{" "}
                <strong>the decision</strong>, and{" "}
                <strong>the result linked to it</strong>.
              </p>
              <p className="pp-co__lede2">
                Compare an earlier intent record with the later outcome to see where they agree.
              </p>
              <div className="pp-co__actions">
                <a href="#anchor-intent" className="pv-btn pv-btn--accent pv-btn--lg">
                  <PvIcon name="anchor" />
                  <span className="zo-t">See anchor_intent</span>
                </a>
                <a href="/for-agents" className="pv-btn pv-btn--line pv-btn--lg">
                  <PvIcon name="agent" />
                  <span className="zo-t">Agent integration guide</span>
                </a>
              </div>
            </div>
            <LoopFigure />
          </div>
        </section>

        <section className="pp-co__sec pp-co__sec--deep">
          <div className="pp-wrap">
            <Head eyebrow="Reviewing a decision" title="Where did the result change?">
              An operator sets a goal. The agent interprets the inputs, selects an action and produces a result. A reviewer needs a record of the transitions.
            </Head>
            <ol className="pp-gap">
              {GAP.map((item) => (
                <li key={item.label} className={`pp-gap__i${item.edge ? " is-edge" : ""}`}>
                  <span className="pp-gap__ic" aria-hidden="true"><PvIcon name={item.icon} /></span>
                  <span className="pp-gap__l">{item.label}</span>
                </li>
              ))}
            </ol>
            <div className="pp-co__note pp-co__note--warn">
              <p>
                If a task passes between agents,{" "}
                <strong>keep the intent ID with the handoff.</strong>
              </p>
            </div>
          </div>
        </section>

        <section className="pp-co__sec">
          <div className="pp-wrap">
            <Head eyebrow="Kallido" title="Intend → Anchor → Act">
              Anchor a shareable plan and keep private reasoning local. Check final status, then act. Record the outcome with a reference to the original intent.
            </Head>
            <ol className="pp-loop4">
              {LOOP.map((s) => (
                <li key={s.step} className={`pp-loop4__i${s.highlight ? " is-on" : ""}`}>
                  <div className="pp-loop4__top">
                    <span className="pp-loop4__n"><span className="zo-t">{s.step}</span></span>
                    <span className="pp-loop4__ic" aria-hidden="true"><PvIcon name={s.icon} /></span>
                  </div>
                  <span className="pp-loop4__l">{s.label}</span>
                  <span className="pp-loop4__d">{s.desc}</span>
                </li>
              ))}
            </ol>
            <div className="pp-co__center">
              <a href="/for-agents#workflow" className="pv-btn pv-btn--line pv-btn--sm">
                <span className="zo-t">Read the agent workflow</span>
                <span className="pv-arr" aria-hidden="true">→</span>
              </a>
            </div>
          </div>
        </section>

        <section id="anchor-intent" className="pp-co__sec pp-co__sec--deep">
          <div className="pp-wrap">
            <Head eyebrow="anchor_intent" code title="Create an intent record">
              Supply the plan, context and action through MCP. Use the returned <code>record_id</code> to check finality before execution.
            </Head>
            <div className="pp-co__codes">
              <CodeBlock code={MCP_CALL} lang="text" title="MCP tool call" />
              <CodeBlock code={MCP_RESPONSE} lang="text" title="Response excerpt" />
            </div>
            <CodeBlock code={PYTHON_LOOP} lang="python" title="Example workflow in Python" className="pp-co__long" />
          </div>
        </section>

        <section className="pp-co__sec">
          <div className="pp-wrap">
            <Head eyebrow="Decision Record" title="What a reviewer can check" />
            <div className="pp-decision-record">
              {DECISION_FIELDS.map((item) => (
                <div key={item.w} className={`pp-decision-record__i${item.highlight ? " is-on" : ""}`}>
                  <div className="pp-decision-record__top">
                    <span className="pp-decision-record__w">{item.w}</span>
                    <span className={`pv-tag${item.highlight ? " pv-tag--accent" : ""}`}><span className="zo-t">{item.role}</span></span>
                  </div>
                  <p className="pp-decision-record__q">{item.question}</p>
                  <p className="pp-decision-record__a">{item.answer}</p>
                </div>
              ))}
            </div>
            <div className="pp-co__note">
              <span className="pp-co__note-ic" aria-hidden="true"><PvIcon name="chain" /></span>
              <div>
                <p className="pp-co__note-t">Add a rationale to the timeline</p>
                <p>
                  To create the earlier entry, call <code>anchor_intent</code>. The ledger stores a fingerprint. Reviewers with the original content can hash it themselves.
                </p>
              </div>
            </div>
          </div>
        </section>

        <section className="pp-co__sec pp-co__sec--deep">
          <div className="pp-wrap">
            <Head eyebrow="Infrastructure" title="Reviewing a fleet">
              A fleet operator can compare linked decisions across agents and inspect cases with missing outcomes.
            </Head>
            <div className="pp-org">
              {ORG.map((item) => (
                <div key={item.title} className="pp-org__i">
                  <span className="pp-org__ic" aria-hidden="true"><PvIcon name={item.icon} /></span>
                  <h3 className="pp-org__t">{item.title}</h3>
                  <p className="pp-org__p">{item.desc}</p>
                </div>
              ))}
            </div>
            <blockquote className="pp-quote">
              <p>
                Review a decision by following its outcome back to{" "}
                <strong>the original intent.</strong>
              </p>
              <cite>Kallido Specification</cite>
            </blockquote>
          </div>
        </section>

        <section id="fleet-operations" className="pp-co__sec">
          <div className="pp-wrap">
            <Head eyebrow="Fleet operations" title="Track alignment across agents">
              An operator or an orchestrating agent can check{" "}
              <strong>alignment across the fleet</strong> by reviewing links, investigating mismatches and applying a gate before delegation.
            </Head>
            <div className="pp-art">
              <div className="pp-art__i">
                <div className="pp-art__h">
                  <span className="pp-art__ic" aria-hidden="true"><PvIcon name="fleet" /></span>
                  <h3>Inspect fleet alignment</h3>
                </div>
                <p className="pp-art__p">
                  Look up agents by wallet prefix. The fleet view shows individual rates, outstanding intents and the combined alignment score.
                </p>
                <CodeBlock code={`curl "https://kallido.xyz/v1/fleets/alignment?org=7xKXtg2C"`} lang="curl" />
                <div className="pp-art__go">
                  <a href="/fleet" className="pv-btn pv-btn--accent pv-btn--sm">
                    <span className="zo-t">Open fleet alignment</span>
                    <span className="pv-arr" aria-hidden="true">→</span>
                  </a>
                </div>
              </div>
              <div className="pp-art__i is-accent">
                <div className="pp-art__h">
                  <span className="pp-art__ic" aria-hidden="true"><PvIcon name="lock" /></span>
                  <h3>Check delegation with <code>require_intent</code></h3>
                </div>
                <p className="pp-art__p">
                  Check the intent hash before delegating work. If the check refuses the action, pause and call{" "}
                  <code>anchor_intent</code>{" "}
                  to anchor the current plan.
                </p>
                <CodeBlock code={POLICY_GATE} lang="text" />
              </div>
            </div>
            <div className="pp-co__note pp-co__note--warn">
              <span className="pp-co__note-ic" aria-hidden="true"><PvIcon name="incident" /></span>
              <div>
                <p className="pp-co__note-t">Finding mismatches</p>
                <p>
                  When an intent has no linked result by the end of its window (two hours by default), the background scan flags a <strong>mismatch</strong>. Inspect the fleet view and the agent’s proposed incidents to review the missing link.
                </p>
              </div>
            </div>
          </div>
        </section>

        <section className="pp-co__cta">
          <div className="pp-wrap pp-co__cta-in">
            <h2 className="pp-co__h2">Try a first intent record</h2>
            <p className="pp-co__sub">
              Register an agent for ten trial records. You can start without a wallet or payment card.
            </p>
            <div className="pp-co__actions pp-co__actions--center">
              <a href="/#free-trial" className="pv-btn pv-btn--accent pv-btn--lg">
                <PvIcon name="agent" />
                <span className="zo-t">Get 10 trial records</span>
              </a>
              <a href="/for-agents" className="pv-btn pv-btn--line pv-btn--lg">
                <span className="zo-t">Agent integration guide</span>
                <span className="pv-arr" aria-hidden="true">→</span>
              </a>
            </div>
            <p className="pp-co__spec">
              Or explore the full spec at{" "}
              <a href="/.well-known/kallido.md">/.well-known/kallido.md</a>
            </p>
          </div>
        </section>
      </main>
      <PublicSiteFooter />
    </div>
  );
}

import { setArticleMeta } from "@/lib/article-meta";
import { Fragment, useEffect, useRef, useState, type ReactNode } from "react";
import { PublicSiteFooter, PublicSiteHeader } from "@/components/public-site-chrome";
import { CodeBlock } from "@/components/pv/code";
import { PvIcon } from "@/components/pv/icons";
import "@/styles/standard.css";


const SECTIONS = [
  { id: "problem", n: "01", title: "Missing evidence" },
  { id: "definitions", n: "02", title: "Definitions" },
  { id: "threat-model", n: "03", title: "Threat Model" },
  { id: "why-logs", n: "04", title: "Local logs and ledger records" },
  { id: "pattern", n: "05", title: "Sequence" },
  { id: "primitives", n: "06", title: "Required operations" },
  { id: "decision-record", n: "07", title: "Decision Record" },
  { id: "agent-to-agent", n: "08", title: "Delegated actions" },
  { id: "architectures", n: "09", title: "Worked examples" },
  { id: "implementation", n: "10", title: "Implementation checklist" },
  { id: "reference", n: "11", title: "Solana implementation" },
  { id: "contribute", n: "12", title: "Contribute" },
] as const;

function Section({ id, n, title, children }: { id: string; n: string; title: string; children: ReactNode }) {
  return (
    <section id={id} className="sd-sec" aria-labelledby={`${id}-h`}>
      <h2 id={`${id}-h`} className="sd-h2">
        <span className="sd-h2__n" aria-hidden="true">§{n}</span>
        <span>{title}</span>
      </h2>
      {children}
    </section>
  );
}

function Callout({ children }: { children: ReactNode }) {
  return <div className="sd-callout">{children}</div>;
}

function Checklist({ items, no = false }: { items: string[]; no?: boolean }) {
  return (
    <ul className={`sd-check${no ? " sd-check--no" : ""}`}>
      {items.map((t) => (
        <li key={t}><span className="sd-check__b" aria-hidden="true">{no ? "✕" : "✓"}</span><span>{t}</span></li>
      ))}
    </ul>
  );
}

function Flow({ title, steps, note }: { title: string; steps: { k: string; l: string; record?: boolean }[]; note?: ReactNode }) {
  return (
    <figure className="sd-flow" aria-label={`${title}: ${steps.map((s) => s.k).join(" → ")}`}>
      <figcaption className="sd-flow__t"><span className="zo-t">{title}</span></figcaption>
      <ol className="sd-flow__steps">
        {steps.map((s, i) => (
          <li key={`${s.k}-${i}`} className={`sd-flow__step${s.record ? " is-record" : ""}`}>
            <span className="sd-flow__box"><span className="zo-t">{s.k}</span></span>
            <span className="sd-flow__l">{s.l}</span>
          </li>
        ))}
      </ol>
      {note}
    </figure>
  );
}

function InvariantAxis() {
  return (
    <svg viewBox="0 0 640 96" className="sd-axis" role="img" aria-label="Timeline showing an intent anchor earlier than the action">
      <path d="M20 60H612" className="sd-axis__ln" />
      <path d="M612 60l-8-4v8z" className="sd-axis__head" />
      <text x="620" y="64" className="sd-axis__t">t</text>
      <path d="M190 60V26" className="sd-axis__stem sd-axis__stem--acc" />
      <path d="M190 51l9 9-9 9-9-9z" className="sd-axis__dia" />
      <rect x="128" y="8" width="124" height="20" className="sd-axis__lbl sd-axis__lbl--acc" />
      <text x="190" y="22" textAnchor="middle" className="sd-axis__t sd-axis__t--on">T(intent)</text>
      <path d="M430 60V30" className="sd-axis__stem" />
      <rect x="422" y="52" width="16" height="16" className="sd-axis__act" />
      <rect x="376" y="12" width="108" height="20" className="sd-axis__lbl" />
      <text x="430" y="26" textAnchor="middle" className="sd-axis__t sd-axis__t--k">T(action)</text>
      <path d="M190 80V86H430V80" className="sd-axis__gap" />
      <text x="310" y="82" textAnchor="middle" className="sd-axis__t sd-axis__t--ok">&lt; strictly before</text>
    </svg>
  );
}

export default function StandardPage() {
  const [active, setActive] = useState<string>(SECTIONS[0].id);
  const [progress, setProgress] = useState(0);
  const articleRef = useRef<HTMLElement>(null);

  useEffect(() => {
    setArticleMeta("Kallido Specification · Decision records",
      "Timing rules, required operations and examples for agents that anchor a plan before carrying it out.", "/standard", "Kallido Specification");
  }, []);

  useEffect(() => {
    const els = SECTIONS.map((s) => document.getElementById(s.id)).filter(Boolean) as HTMLElement[];
    const io = new IntersectionObserver((entries) => {
      const vis = entries.filter((e) => e.isIntersecting).sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top);
      if (vis[0]) setActive(vis[0].target.id);
    }, { rootMargin: "-20% 0px -65% 0px" });
    els.forEach((el) => io.observe(el));
    return () => io.disconnect();
  }, []);

  useEffect(() => {
    let frame = 0;
    const update = () => {
      frame = 0;
      const el = articleRef.current;
      if (!el) return;
      const r = el.getBoundingClientRect();
      const total = r.height - window.innerHeight * 0.6;
      setProgress(Math.max(0, Math.min(1, (-r.top + window.innerHeight * 0.2) / Math.max(1, total))));
    };
    const on = () => { if (!frame) frame = requestAnimationFrame(update); };
    update();
    window.addEventListener("scroll", on, { passive: true });
    window.addEventListener("resize", on);
    return () => { window.removeEventListener("scroll", on); window.removeEventListener("resize", on); if (frame) cancelAnimationFrame(frame); };
  }, []);

  const activeIdx = SECTIONS.findIndex((s) => s.id === active);

  return (
    <div className="sd pv-sheet">
      <PublicSiteHeader paper />
      <div className="sd-progress" aria-hidden="true"><span style={{ transform: `scaleX(${progress})` }} /></div>

      <header className="sd-cover">
        <div className="sd-wrap sd-cover__grid">
          <div>
            <div className="sd-meta">Technical specification · draft</div>
            <h1 className="pv-display sd-cover__t">Kallido</h1>
            <p className="sd-cover__sub">Specification for agent decision records</p>
            <p className="sd-cover__q"><em>How can a reviewer establish that a plan preceded its execution?</em></p>
            <div className="sd-cover__ver">kallido.xyz/standard · Solana implementation</div>
          </div>
          <aside className="sd-sheet" aria-label="Document summary">
            <div className="sd-sheet__head"><span className="zo-t">§ Specification sheet</span><span className="pv-tag pv-tag--warn"><span className="zo-t">Draft</span></span></div>
            <dl className="sd-sheet__kv">
              <div><dt>Version</dt><dd>v0.1</dd></div>
              <div><dt>Scope</dt><dd>Agent decisions</dd></div>
              <div><dt>Sections</dt><dd>{SECTIONS.length}</dd></div>
              <div><dt>Primitives</dt><dd>anchor · verify · compare · link</dd></div>
              <div><dt>Invariant</dt><dd className="m">T(intent) &lt; T(action)</dd></div>
              <div><dt>Ledger</dt><dd>An independent time source</dd></div>
            </dl>
            <a href="#problem" className="sd-sheet__go"><span className="zo-t">Start reading</span><span aria-hidden="true">↓</span></a>
          </aside>
        </div>
      </header>

      <div className="sd-wrap sd-body">
        <nav className="sd-toc" aria-label="Contents">
          <div className="sd-toc__label"><span className="zo-t">Contents</span><span className="sd-toc__pct">{Math.round(progress * 100)}%</span></div>
          <ol>
            {SECTIONS.map((s, i) => (
              <li key={s.id} className={`${s.id === active ? "is-on" : ""}${i < activeIdx ? " is-read" : ""}`}>
                <a href={`#${s.id}`} aria-current={s.id === active ? "location" : undefined}>
                  <span className="sd-toc__n">{s.n}</span>
                  <span>{s.title}</span>
                </a>
              </li>
            ))}
          </ol>
        </nav>

        <details className="sd-toc-m">
          <summary><span className="zo-t">Contents · {SECTIONS[activeIdx]?.n} {SECTIONS[activeIdx]?.title}</span></summary>
          <ol>
            {SECTIONS.map((s) => (
              <li key={s.id}><a href={`#${s.id}`}>{s.n}. {s.title}</a></li>
            ))}
          </ol>
        </details>

        <main id="main-content" ref={articleRef} className="sd-article">
          <Section id="problem" n="01" title="Missing evidence">
            <p>An agent may transfer funds, approve a release, or delegate access. Each action can affect someone who never saw the original instructions.</p>
            <p>Afterward, a reviewer needs to know <em>which plan existed when the action began.</em></p>
            <p>A local event history alone leaves that question open.</p>
            <Callout>
              <p>An operator can revise a local log or reconstruct it from memory. Even an accurate reconstruction lacks an independent timestamp for the original plan.</p>
            </Callout>
            <p className="sd-pull">A later explanation cannot establish an earlier commitment.</p>
            <p>Kallido asks the agent to hash its stated rationale and planned action together. An external ledger dates the hash before execution.</p>
          </Section>

          <Section id="definitions" n="02" title="Definitions">
            <dl className="sd-defs">
              {[
                ["Agent", "Software that can select and carry out actions within the authority its operator grants."],
                ["Intent", "A description of the proposed action, its rationale, and the conditions under which it may proceed."],
                ["Record", "A ledger entry that binds a SHA-256 fingerprint to an independent time and can be checked against the original bytes."],
                ["Anchor", "To submit a hash for inclusion in an external ledger. The ledger supplies the time of inclusion."],
                ["Evidence", "A checkable commitment to the plan with a ledger time earlier than execution."],
                ["Log", "The operator’s account of events, written as work proceeds or reconstructed afterward."],
                ["Accountability", "The ability to show an independent reviewer what an agent committed to and when."],
              ].map(([term, def]) => (
                <div key={term} className="sd-defs__row">
                  <dt>{term}</dt>
                  <dd>{def}</dd>
                </div>
              ))}
            </dl>
          </Section>

          <Section id="threat-model" n="03" title="Threat Model">
            <p>The specification addresses missing or revisable evidence about a decision. Model behavior and infrastructure security need their own controls.</p>
            <div className="sd-two">
              <div>
                <h3 className="sd-h3">Risks an earlier anchor helps reviewers investigate</h3>
                <Checklist items={[
                  "A rationale supplied only after an action",
                  "An unexpected action with no corresponding plan",
                  "A dispute about which instructions the agent received",
                  "A missing record when an auditor asks how an action was authorized",
                  "A change of agent version between planning and execution, if the version was included in the plan",
                ]} />
              </div>
              <div>
                <h3 className="sd-h3">Risks that remain</h3>
                <Checklist no items={[
                  "An agent can submit misleading details in advance",
                  "The independent ledger or its infrastructure could be compromised",
                  "A faithfully recorded plan can still lead to harm",
                ]} />
              </div>
            </div>
            <p>A matching hash establishes content and order. A reviewer must assess the decision itself.</p>
          </Section>

          <Section id="why-logs" n="04" title="Local logs and ledger records">
            <p>Use both sources to understand a decision. They have different authors, clocks, and update rules.</p>
            <div className="sd-table-wrap">
              <table className="pv-table sd-table">
                <thead>
                  <tr><th>Property</th><th>Log</th><th>Independent intent record</th></tr>
                </thead>
                <tbody>
                  {[
                    ["Written by", "The agent itself", "External ledger"],
                    ["Timestamp from", "Agent's clock", "Independent consensus"],
                    ["When created", "During or after execution", "Before execution"],
                    ["Alterable", "Often yes", "No"],
                    ["Independently verifiable", "No", "Yes"],
                    ["Proves intent preceded action", "No", "Yes"],
                  ].map(([p, l, pr]) => (
                    <tr key={p}><td className="sd-td-k">{p}</td><td className="sd-td-log">{l}</td><td className="sd-td-record">{pr}</td></tr>
                  ))}
                </tbody>
              </table>
            </div>
            <Callout>
              <p>Hash the original plan and compare it with the ledger entry. Then compare its time with independent evidence of execution. A reconstructed log alone cannot support both checks.</p>
            </Callout>
          </Section>

          <Section id="pattern" n="05" title="Sequence">
            <p>The agent records its intent and waits for confirmation. Only then may it carry out the action described in that record.</p>
            <Flow
              title="From observation to outcome"
              steps={[
                { k: "OBSERVE", l: "Input" },
                { k: "INTEND", l: "Intent formed" },
                { k: "ANCHOR", l: "Anchored on-chain", record: true },
                { k: "ACT", l: "Execution" },
                { k: "LINK", l: "Outcome anchored", record: true },
              ]}
            />
            <p>The final step is optional. Anchoring the result gives a reviewer both ends of the decision. Connect them using a <code>link()</code> call.</p>

            <h3 className="sd-h3">Timing rule</h3>
            <Callout>
              <p>The ledger MUST independently date the intent earlier than the start of execution.</p>
            </Callout>
            <InvariantAxis />
            <CodeBlock lang="text" title="invariant" code={`T(intent) < T(action)

If the times are equal, or the action came first,
the entry cannot establish prior intent.`} />
            <p>The caller omits the time from the decision payload. Kallido returns <code>anchored_at</code> with the record. Check ledger confirmation separately when ordering events.</p>
          </Section>

          <Section id="primitives" n="06" title="Required operations">
            <p>A conforming implementation provides four operations. Their behavior applies across ledger technologies.</p>
            <Callout>
              <p><strong>Choosing a ledger</strong> A blockchain, transparency log or timestamp service can qualify if it supplies the independence and verification described here.</p>
            </Callout>
            <div className="sd-prims">
              {[
                { icon: "anchor" as const, sig: "anchor(content) → record_id", text: "Hash the bytes at the source. Store the fingerprint on the ledger and return a record ID and the externally assigned time." },
                { icon: "verify" as const, sig: "verify(record_id) → {hash, anchored_at, status}", text: "Look up a public ID to read its hash, time, and confirmation state without credentials." },
                { icon: "clock" as const, sig: "compare(intentHash, actionHash) → (intentPrecededAction, deltaSeconds, deltaBlocks)", text: "Compare the ledger times of two records. Report whether the intent entry preceded the action entry." },
                { icon: "chain" as const, sig: "link(intent_record_id, outcome_record_id) → chain_id", text: "Associate a result with its earlier intent. A reviewer can then follow decisions across an audit or delegation." },
              ].map((p, i) => (
                <article key={p.sig} className="sd-prim">
                  <div className="sd-prim__top">
                    <span className="sd-prim__ic"><PvIcon name={p.icon} /></span>
                    <span className="sd-prim__n">{String(i + 1).padStart(2, "0")}</span>
                  </div>
                  <h3 className="sd-prim__sig">{p.sig}</h3>
                  <p className="sd-prim__p">{p.text}</p>
                </article>
              ))}
            </div>
            <CodeBlock lang="typescript" title="Compare two memos on Solana · @solana/kit" code={`const rpc = createSolanaRpc("https://api.mainnet-beta.solana.com");
const read = (sig: Signature) => rpc.getTransaction(sig, {
  encoding: "jsonParsed", maxSupportedTransactionVersion: 0, commitment: "finalized",
}).send();
const [intent, action] = await Promise.all([read(intentTx), read(actionTx)]);
// Slots never go backwards: a lower slot was final first.
const intentPrecededAction = intent!.slot < action!.slot;
const deltaSeconds = Number(action!.blockTime) - Number(intent!.blockTime);`} />
          </Section>

          <Section id="decision-record" n="07" title="Decision Record">
            <p>Together, these fields identify the agent, describe its plan, explain the choice and date the record.</p>
            <div className="sd-decision-record">
              {[
                ["actor", "Which agent acted?", "Agent identifier and optional version"],
                ["rationale", "What justified the choice?", "Stated rationale or a reference to it"],
                ["action", "What was authorized?", "Operation, target and applicable limits"],
                ["anchored_at", "When was it anchored?", "Time assigned independently of the caller"],
              ].map(([w, q, a]) => (
                <div key={w} className={`sd-decision-record__c${w === "anchored_at" ? " is-ledger" : ""}`}>
                  <span className="sd-decision-record__w"><span className="zo-t">{w}</span></span>
                  <p className="sd-decision-record__q">{q}</p>
                  <p className="sd-decision-record__a"><span className="sd-decision-record__k">Anchor:</span> {a}</p>
                </div>
              ))}
            </div>
            <h3 className="sd-h3">Sample intent metadata</h3>
            <CodeBlock lang="typescript" title="intent.json" code={`{
  "actor": "trading-agent-demo",
  "action": "Reduce the open position",
  "rationale": "Exposure exceeds the desk limit"
}`} />
            <p>Read <code>anchored_at</code> from the returned record. A time supplied by the agent cannot establish when the ledger received its hash.</p>
          </Section>

          <Section id="agent-to-agent" n="08" title="Delegated actions">
            <p>When one agent assigns work to another, anchor the scope of the handoff before the receiving agent starts.</p>
            <Flow
              title="A single handoff"
              steps={[
                { k: "HUMAN", l: "Principal" },
                { k: "AGENT A", l: "Operator" },
                { k: "ANCHOR", l: "Delegation record", record: true },
                { k: "AGENT B", l: "Executor" },
                { k: "ANCHOR", l: "Execution record", record: true },
              ]}
            />
            <p>The first record dates the authority to act. The second documents the executor’s result. Connect them with <code>link()</code> so a reviewer can trace the handoff.</p>
            <p>For a longer chain of delegates, repeat the check at each transfer of authority. Keep the parent record ID with the next assignment.</p>
          </Section>

          <Section id="architectures" n="09" title="Worked examples">
            <h3 className="sd-h3">Financial agent</h3>
            <CodeBlock lang="python" title="financial_agent.py" code={`# Pseudocode: local helpers represent ledger and trading operations.
plan = {"actor": "trading-agent-demo", "action": order.summary,
        "rationale": desk_rule}
intent = anchor_local(plan)
wait_for_final(intent)
fill = place_order(order)
outcome = anchor_local(fill)
link(intent.id, outcome.id)`} />

            <h3 className="sd-h3">DevOps agent</h3>
            <CodeBlock lang="python" title="deploy_agent.py" code={`# Pseudocode: release approval.
plan = {"actor": "release-agent-demo", "action": release.tag,
        "rationale": checks.summary}
record = anchor_local(plan)
wait_for_final(record)
deploy(release)`} />

            <h3 className="sd-h3">MCP integration <span className="sd-h3__note">on Kallido</span></h3>
            <CodeBlock lang="typescript" title="tools/call — anchor_hash" code={`{
  "name": "anchor_hash",
  "arguments": {
    "name": "sample-plan.txt",
    "hash": "a51374d63f5580112f34e79a59a1460fb2cb00df29aa16bce399cacb3204a246"
  }
}`} />
          </Section>

          <Section id="implementation" n="10" title="Implementation checklist">
            <p>Send signed fields under <code>record</code> to <code>POST /v1/spec/validate</code>. For an accepted anchor, <code>chain_anchor.network</code> identifies testnet or mainnet. The stored media type is <code>application/vnd.kallido.record+json</code>.</p>
            <p>To implement this specification, provide each of the following properties.</p>
            <Checklist items={[
              "Compute fingerprints where the file resides. Keep source bytes local.",
              "Use a ledger-controlled clock for the anchor.",
              "Allow public record lookup without credentials.",
              "Compare the two slots and block times; the lower slot was recorded first.",
              "Preserve a queryable link from each outcome to its intent.",
              "Prevent updates and deletions of anchored hashes.",
              "Keep control of the ledger independent of the agent operator.",
            ]} />
            <h3 className="sd-h3">Optional but recommended</h3>
            <ul className="sd-opt">
              {[
                "Offer signed x402 payments to agents operating without a key.",
                "Include Decision Record metadata for public review.",
                "Link the result to the original intent after execution.",
                "Identify the actor with a stable wallet or decentralized identifier.",
              ].map((t) => <li key={t}><span className="sd-opt__b" aria-hidden="true">+</span><span>{t}</span></li>)}
            </ul>
          </Section>

          <Section id="reference" n="11" title="Solana implementation">
            <p>Kallido implements the sequence on Solana: each hash goes into an SPL Memo signed by the Kallido key. Agents use API keys or pay per record with x402 in USDC on Solana.</p>
            <dl className="pv-kv sd-ref">
              {[
                ["Anchoring ledger", "Solana · SPL Memo program · see /v1/chain"],
                ["Hash algorithm", "SHA-256"],
                ["Payment", "USDC on Solana via x402, or $KALLIDO · see /v1/pricing"],
                ["Free trial", "10 records without a wallet"],
                ["MCP integration", "MCP endpoint · /mcp"],
                ["Python SDK", "Not yet published"],
                ["Node SDK", "Not yet published"],
              ].map(([k, v]) => (
                <Fragment key={k}><dt className="k">{k}</dt><dd className={`v${/install|kallido\.xyz/.test(v) ? " m" : ""}`}>{v}</dd></Fragment>
              ))}
            </dl>
            <a href="https://kallido.xyz" className="pv-btn pv-btn--accent sd-ref__go"><span className="zo-t">kallido.xyz</span><span className="pv-arr">→</span></a>
          </Section>

          <Section id="contribute" n="12" title="Contribute">
            <p>The timing rule and operations can be implemented on any independent ledger that meets section 10. Clients may use different transports and payment methods.</p>
            <p>Send implementation notes, integration examples or questions about a requirement. Include enough detail for a reviewer to reproduce the timing check.</p>
            <Callout>
              <p>When documenting a <em>Kallido</em> integration, explain <strong>how a reader checks both the hash and the order of events.</strong></p>
              <p>For example, describe <em>where to find the intent ID</em> and how the outcome points back to it.</p>
            </Callout>
            <p>Contact: <a href="https://kallido.xyz" className="pv-lk">kallido.xyz</a> · <a href="https://x.com/kallidoproof" className="pv-lk">@kallidoproof</a></p>
          </Section>
        </main>
      </div>

      <PublicSiteFooter paper />
    </div>
  );
}

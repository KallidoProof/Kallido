import { BATCH_RECORD_LIMIT } from "../../../server/limits";
import { useState, type ReactNode } from "react";
import { TRIAL_WALKTHROUGH } from "@/lib/quickstart-snippets";
import { CodeBlock } from "@/components/pv/code";
import { DocNote, DocSection, DocsLayout } from "@/components/pv/docs";
import { PvIcon, type PvIconName } from "@/components/pv/icons";
import "@/styles/for-agents.css";


const LANG_LABEL: Record<string, string> = { python: "Python", bash: "Shell", typescript: "TypeScript", json: "JSON" };
const LANG_HIGHLIGHT: Record<string, string> = { python: "python", bash: "curl", typescript: "typescript", json: "text" };

function Code({ code, lang = "bash" }: { code: string; lang?: string }) {
  return (
    <CodeBlock
      code={code}
      lang={LANG_HIGHLIGHT[lang] ?? "text"}
      title={LANG_LABEL[lang] ?? lang}
      copyTestId="button-copy-code"
      className="ac-code"
    />
  );
}

type Section = {
  id: string;
  icon: PvIconName;
  title: string;
  testId?: string;
  badge?: string;
  content: ReactNode;
};

function AnchorTimeline() {
  const x = (sec: number) => 96 + sec * 64;
  return (
    <figure className="ac-tl" aria-label="Illustrative request, block inclusion and status check on testnet">
      <svg viewBox="0 0 400 176" role="img" aria-hidden="true">
        {[0, 1, 2, 3, 4].map((sec) => (
          <g key={sec}>
            <line x1={x(sec)} y1="16" x2={x(sec)} y2="146" className="ac-tl__grid" />
            <text x={x(sec)} y="164" className="ac-tl__tick">{sec}s</text>
          </g>
        ))}
        <text x="8" y="40" className="ac-tl__lane">API</text>
        <rect x={x(0)} y="28" width={x(1.5) - x(0)} height="18" className="ac-tl__api" />
        <line x1={x(1)} y1="37" x2={x(2)} y2="37" className="ac-tl__range" />
        <line x1={x(1)} y1="31" x2={x(1)} y2="43" className="ac-tl__range" />
        <line x1={x(2)} y1="31" x2={x(2)} y2="43" className="ac-tl__range" />
        <text x={x(2) + 8} y="41" className="ac-tl__note">record_id, pending</text>

        <text x="8" y="84" className="ac-tl__lane">CHAIN</text>
        <rect x={x(1.5)} y="72" width={x(1.75) - x(1.5)} height="18" className="ac-tl__blk" />
        <text x={x(1.75) + 8} y="85" className="ac-tl__note">in a block, ~0.1–0.3 s</text>

        <text x="8" y="128" className="ac-tl__lane">SERVER</text>
        <line x1={x(0)} y1="122" x2={x(3)} y2="122" className="ac-tl__wait" />
        <rect x={x(3) - 5} y="115" width="10" height="14" className="ac-tl__check" />
        <text x={x(3) + 10} y="126" className="ac-tl__note ac-tl__note--ok">check</text>
      </svg>
      <figcaption>Illustrative timing. A check can leave the record pending.</figcaption>
    </figure>
  );
}

const scenarios: { id: string; icon: PvIconName; label: string; context: string; desc: string; action: string; rationale: string }[] = [
  { id: "trading", icon: "rank", label: "Trading desk", context: "Paper order",
    desc: "Commit the risk decision before releasing an order. Keep the fill for a second record.",
    action: "release paper order", rationale: "spread below desk limit" },
  { id: "research", icon: "explorer", label: "Research desk", context: "Briefing",
    desc: "Commit the editorial decision before publishing. Retain the source list alongside the briefing.",
    action: "publish briefing", rationale: "two independent sources agree" },
  { id: "support", icon: "agent", label: "Support desk", context: "Customer notice",
    desc: "Record the approval before sending a reply. Keep ticket text and customer identifiers local.",
    action: "send resolution", rationale: "operator approved the remedy" },
];

function scenarioExample(scenario: typeof scenarios[number], language: "python" | "typescript") {
  const local = { actor: scenario.id + "-agent-demo", action: scenario.action, rationale: scenario.rationale };
  const fields = JSON.stringify(local, null, 2);
  if (language === "python") return `import hashlib, json, os, uuid
from pathlib import Path
from urllib.request import Request, urlopen

plan = ${fields}
plan["run"] = uuid.uuid4().hex
payload = json.dumps(plan, sort_keys=True).encode()
Path(plan["run"] + ".json").write_bytes(payload)
body = {"hash": hashlib.sha256(payload).hexdigest(), "name": "intent.json",
        "metadata": {"actor": plan["actor"], "category": "${scenario.id}"}}
headers = {"Authorization": "Bearer " + os.environ["KALLIDO_API_KEY"],
           "Content-Type": "application/json"}
req = Request("https://kallido.xyz/v1/records", json.dumps(body).encode(), headers)
with urlopen(req) as reply:
    receipt = json.load(reply)
if receipt["existing"] or receipt["status"] not in ("pending", "final"):
    raise RuntimeError("Review this receipt")
print(receipt["record_id"])`;

  return `import { createHash, randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";

const plan = { ...${fields}, run: randomUUID() };
const bytes = JSON.stringify(plan);
await writeFile(plan.run + ".json", bytes, { flag: "wx" });
const key = process.env.KALLIDO_API_KEY;
if (!key) throw new Error("Set KALLIDO_API_KEY");
const reply = await fetch("https://kallido.xyz/v1/records", {
  method: "POST",
  headers: { "Content-Type": "application/json", Authorization: "Bearer " + key },
  body: JSON.stringify({ hash: createHash("sha256").update(bytes).digest("hex"),
    name: "intent.json", metadata: { actor: plan.actor, category: "${scenario.id}" } })
});
if (!reply.ok) throw new Error(await reply.text());
const receipt = await reply.json();
if (receipt.existing || !["pending", "final"].includes(receipt.status)) {
  throw new Error("Review this receipt");
}
console.log(receipt.record_id);`;
}

const sections: Section[] = [
  { id: "production", icon: "fleet", title: "How do I monitor a production agent?", content: <>
    <p>Track receipts, pending age and failed writes for each agent. Submit related digests in <code>files</code> to <code>POST /v1/records/batch</code>.
      Inspect each item in <code>results</code>. A successful HTTP response can include an item with a failure reason.</p>
    <p>Persist the returned IDs. Use <code>GET /v1/records/status?ids=…</code> to reconcile them in groups of 50.
      For asynchronous delivery, register an HTTPS callback and save its signing secret.</p></> },
  { id: "x402", icon: "coins", title: "How does an agent pay per request?", content: <>
    <p>Send the record request without credentials. A configured x402 endpoint returns HTTP 402 with payment requirements.
      Check the asset, network, recipient and amount. Authorize the requested USDC payment on Solana with your payment client.
      Repeat the same request with its encoded authorization in <code>X-PAYMENT</code>.</p>
    <p>Read the receipt and reconcile the digest before authorizing a second payment. The anchor lands on Solana.</p>
    <Code code={`# record.json contains the hash and name of the local file.
curl -sS -i https://kallido.xyz/v1/records --json @record.json

# Set X402_PAYMENT to the authorization from your x402 client.
curl -fsS https://kallido.xyz/v1/records --json @record.json \\
  -H "X-PAYMENT: $X402_PAYMENT"`} /></> },
  { id: "latency", icon: "clock", title: "When can I release the action?", content: <>
    <p>Your policy can accept a new pending receipt or wait for a final anchor. A Solana slot lasts about 0.4 s; a transaction is usually confirmed within a second and finalized after roughly 13 s.
      Kallido checks pending transactions at 3-second intervals by default. These timings carry no SLA.</p><AnchorTimeline /></> },
  { id: "retry", icon: "clock", title: "What if the connection drops?", content: <p>
    Keep the original bytes and digest. After a timeout, look up <code>/v1/records/by-hash/:hash</code> or repeat the write with identical input.
    HTTP 200 with <code>existing: true</code> identifies a previous record. Inspect its ID and metadata before resuming.
    Respect <code>Retry-After</code> on rate limits. Keep the action on hold if its receipt cannot be reconciled.</p> },
  { id: "cost", icon: "coins", title: "How do I budget for a run?", content: <p>
    A trial includes 10 records. Use the <a href="/v1/pricing" className="ac-link">current pricing response</a> when estimating a run.
    Count intent, outcome and session seal separately. A batch groups submissions for transport.</p> },
  { id: "comparison", icon: "standard", title: "How do Arweave, Ceramic and Sign Protocol fit?", content: <>
    <p>Use a Kallido record to commit to bytes before execution. A reviewer can compare the original document with its digest and inspect the Solana transaction.</p>
    <p>For file retention, evaluate storage such as Arweave. Ceramic addresses mutable data streams.
      Sign Protocol supports signed statements between parties. If you also use one of these systems, retain its document or statement ID alongside your record.</p></> },
  { id: "mcp", icon: "terminal", title: "Which MCP tools should I call?", content: <>
    <p>Connect an MCP client to <code>https://kallido.xyz/mcp</code>. Request <code>tools/list</code> for current schemas.
      Use <code>start_trial</code> to register, <code>anchor_hash</code> to write and <code>check_record</code> to look up a digest.
      Use <code>review_session</code> for an audit entry or <code>trace_record</code> to investigate a record.</p>
    <p>Forecasts use <code>anchor_forecast</code>, <code>record_outcome</code> and <code>read_calibration</code>.
      Read the specification at <code>kallido://spec/v1</code>.</p>
    <Code lang="json" code={JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call",
      params: { name: "start_trial", arguments: { agent_name: "briefing-agent-demo" } } }, null, 2)} /></> },
  { id: "decision-records", testId: "card-section-decision-records", icon: "decision", title: "How do I assemble a Decision Record?", content: <p>
    Identify the actor, action and stated rationale in the local document. Read <code>anchored_at</code> from the server.
    Create the intent record first. On completion, include its ID in the outcome record. At session close, anchor an index
    with <code>type: "session_seal"</code>. Follow the <a href="/docs/decision-records" className="ac-link">Decision Records walkthrough</a>.</p> },
  { id: "privacy", icon: "lock", title: "Which information leaves the device?", content: <p>
    The file stays local. The request sends its digest and name along with any author or metadata you choose.
    Keep the rationale document on your device. Treat every submitted label as public and leave customer details out of filenames.</p> },
  { id: "fleet", icon: "fleet", title: "Where can I review multiple agents?", content: <p>
    Open the <a href="/fleet" className="ac-link">fleet view</a> or use the signed-in owner’s <code>GET /v1/fleets/overview</code>.
    Select an agent for its record summary. Use <code>GET /v1/fleets/alignment</code> with a fleet selector to inspect public Alignment data.</p> },
  { id: "workflow", icon: "act", title: "What belongs in the execution loop?", content: <ol className="ac-list">
    <li>Write the intended action and shareable reason to a local file. Preserve those exact bytes.</li>
    <li>Hash it and submit the digest. Save the receipt and check it against the operator’s release policy.</li>
    <li>Run the action once. Save the actual output and anchor its digest with <code>metadata.intent_record_id</code>.</li>
    <li>Seal the run. Share the public record URL and provide original files to authorized reviewers.</li></ol> },
  { id: "alignment", icon: "chain", title: "How do I measure Alignment?", content: <>
    <p>Create an intent using <code>anchor_intent</code> with shareable inputs, or submit a local digest with
      <code> metadata.type = "alignment_check"</code>. An operator can call <code>require_intent</code> before dispatch.
      After observing the result, send both IDs to <code>POST /v1/alignment/link</code>.</p>
    <a href="/alignment" className="pv-btn pv-btn--line pv-btn--sm" data-testid="button-alignment-page"><span className="zo-t">Explore Alignment</span></a></> },
  { id: "keyfields", icon: "hash", title: "Which fields will I need later?", content: <p>
    Save <code>record_id</code>, <code>hash</code> and <code>record_url</code> with your job.
    Read <code>chain.tx</code> and <code>chain.explorer_url</code> once broadcast. For decisions you want to calibrate,
    send a top-level <code>confidence</code> from 0 to 1 and use <code>decision_id</code> to group revisions.</p> },
  { id: "integrations", icon: "standard", title: "Where should a framework call Kallido?", content: <p>
    In LangChain, CrewAI, AutoGen, LlamaIndex or the OpenAI Agents SDK, wrap the tool that performs the external action.
    In Vercel AI SDK or a Fetch.ai uAgents handler using <code>UAgentsRecorder</code>, put the same HTTP call inside the execution function, before it dispatches the work.
    Check the receipt there. The Python and TypeScript SDKs and the GitHub Action are not yet published.
    The examples on this page call HTTP directly.</p> },
  { id: "honest", icon: "verify", title: "What should I check before rollout?", content: <p>
    Confirm the cluster, chain ID and signer via <code>GET /v1/chain</code>. Mainnet reports <code>solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp</code>, devnet <code>solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1</code>.
    Exercise timeout recovery and a failed anchor with the action held. Test access to public records from a reviewer’s account.</p> },
];

export default function AgentContextPage() {
  const [expandedSections, setExpandedSections] = useState<Record<string, boolean>>({});
  const toggle = (id: string) => setExpandedSections(prev => ({ ...prev, [id]: !(prev[id] ?? true) }));
  const [exampleLang, setExampleLang] = useState<"python" | "typescript">("python");

  const navItems = [
    { id: "quickstart", label: "Quick start" },
    { id: "use-cases", label: "By use case" },
    ...sections.map((s) => ({ id: s.id, label: s.title })),
  ];

  return (
    <DocsLayout
      eyebrow="Integration guide"
      title="A recording guide for agents"
      titleTestId="text-agent-context-title"
      current="/for-agents"
      nav={navItems}
      lede={
        <p>
          Before an agent acts, save its plan and anchor a digest on Solana. After execution, link the result so a reviewer can check both records.
        </p>
      }
      heroAside={
        <dl className="ac-spec">
          <div><dt>Protocol</dt><dd>HTTP v1 and MCP</dd></div>
          <div><dt>Network</dt><dd>Solana</dd></div>
          <div><dt>Plain text</dt><dd><a href="/for-agents.md">Integration notes</a></dd></div>
          <div><dt>Discovery</dt><dd><a href="/llms.txt">Service index</a></dd></div>
        </dl>
      }
    >
      <div className="ac-top">
        <DocNote tone="bad" title="What to share" testId="banner-integrator-invariant">
          <p><strong>Anchor a digest of the stated rationale.</strong> Keep private chain-of-thought and raw prompts out of the request.
          Choose a public name and inspect any metadata before submitting it.</p>
        </DocNote>

        <div className="ac-x402">
          <span className="ac-x402__ic" aria-hidden="true"><PvIcon name="coins" /></span>
          <p>For a single paid write, follow the x402 challenge and authorize USDC on Solana.</p>
        </div>

        <p className="ac-std">
          <PvIcon name="standard" />
          <span>
            Read the <a href="/standard" className="ac-link">Kallido Specification</a> for the signed record format.
          </span>
        </p>
      </div>

      <DocSection
        id="quickstart"
        icon="terminal"
        title="Create and read a trial record"
        testId="section-quickstart"
        aside={
          <div className="ac-actions">
            <a href="/#free-trial" className="pv-btn pv-btn--accent pv-btn--sm">
              <span className="zo-t">Start a 10-record trial</span>
              <span className="pv-arr" aria-hidden="true">→</span>
            </a>
            <a href="#x402" className="pv-btn pv-btn--line pv-btn--sm">
              <span className="zo-t">x402 (no API key)</span>
            </a>
          </div>
        }
      >
        <ol className="ac-steps" aria-label="Quick start steps">
          <li><span className="ac-steps__n">1</span><span>Register a trial agent</span></li>
          <li><span className="ac-steps__n">2</span><span>Hash the plan on your device</span></li>
          <li><span className="ac-steps__n">3</span><span>Keep the receipt and read it by ID</span></li>
        </ol>
        <p>Run in Bash with curl, jq and sha256sum. Save the returned key before closing the shell.</p>
        <Code lang="bash" code={TRIAL_WALKTHROUGH} />
      </DocSection>

      <DocSection
        id="use-cases"
        icon="decision"
        title="Try a decision in your field"
        testId="section-usecases"
        aside={
          <div className="ac-seg" role="group" aria-label="Example language">
            <button
              type="button"
              onClick={() => setExampleLang("python")}
              aria-pressed={exampleLang === "python"}
              className={exampleLang === "python" ? "is-on" : undefined}
            ><span className="zo-t">Python</span></button>
            <button
              type="button"
              onClick={() => setExampleLang("typescript")}
              aria-pressed={exampleLang === "typescript"}
              className={exampleLang === "typescript" ? "is-on" : undefined}
            ><span className="zo-t">TypeScript</span></button>
          </div>
        }
      >
        <div className="ac-uc">
          {scenarios.map((uc) => (
            <a key={uc.id} href={`#example-${uc.id}`} className="ac-uc__card">
              <span className="ac-uc__ic" aria-hidden="true"><PvIcon name={uc.icon} /></span>
              <span className="ac-uc__t">{uc.label}</span>
              <span className="ac-uc__k">{uc.context}</span>
              <span className="ac-uc__p">{uc.desc}</span>
            </a>
          ))}
        </div>
        {scenarios.map((uc) => (
          <div key={uc.id} id={`example-${uc.id}`} className="ac-example-block">
            <div className="ac-example-block__head">
              <span className="pv-tag pv-tag--accent"><span className="zo-t">{uc.label}</span></span>
              <span className="ac-example-block__k">{uc.context}</span>
            </div>
            <p className="ac-small">{uc.desc}</p>
            <Code
              lang={exampleLang === "python" ? "python" : "typescript"}
              code={scenarioExample(uc, exampleLang)}
            />
          </div>
        ))}
      </DocSection>

      <DocNote tone="warn" title="Before rollout" testId="section-production-callout">
        <div className="ac-prod">
          <p>Choose a release policy and test it with a held action.</p>
          <a href="#production" className="pv-btn pv-btn--line pv-btn--sm">
            <span className="zo-t">Read operating notes</span>
            <span className="pv-arr" aria-hidden="true">→</span>
          </a>
        </div>
        <ul className="ac-prod__list">
          <li><PvIcon name="check" /><span><strong>Batch size</strong> · {BATCH_RECORD_LIMIT} digests at most</span></li>
          <li><PvIcon name="check" /><span><strong>Retry</strong> · reconcile by digest</span></li>
          <li><PvIcon name="check" /><span><strong>Monitor</strong> · review failed and aging records</span></li>
          <li><PvIcon name="check" /><span><strong>Hold or release</strong> · check the receipt before dispatch</span></li>
        </ul>
      </DocNote>

      <nav className="ac-index" aria-label="Topics">
        <p className="ac-index__t"><span className="zo-t">{sections.length} topics covered</span></p>
        <ol>
          {sections.map((s, i) => (
            <li key={s.id}>
              <a href={`#${s.id}`}>
                <span className="ac-index__n">{String(i + 1).padStart(2, "0")}</span>
                <span className="ac-index__l">{s.title}</span>
                {s.badge ? <span className="ac-index__b">{s.badge}</span> : null}
              </a>
            </li>
          ))}
        </ol>
      </nav>

      {sections.map((section, i) => {
        const isOpen = expandedSections[section.id] ?? true;
        return (
          <DocSection
            key={section.id}
            id={section.id}
            num={String(i + 1).padStart(2, "0")}
            icon={section.icon}
            title={section.title}
            testId={section.testId ?? `card-section-${section.id}`}
            aside={
              <>
                {section.badge ? <span className="pv-tag ac-badge"><span className="zo-t">{section.badge}</span></span> : null}
                <button
                  type="button"
                  className="ac-toggle"
                  onClick={() => toggle(section.id)}
                  aria-expanded={isOpen}
                  aria-controls={`${section.id}-body`}
                  aria-label={isOpen ? "Collapse section" : "Expand section"}
                >
                  <span aria-hidden="true">{isOpen ? "−" : "+"}</span>
                </button>
              </>
            }
          >
            <div id={`${section.id}-body`} className={`ac-body${isOpen ? "" : " is-closed"}`} hidden={!isOpen}>
              {isOpen ? section.content : null}
            </div>
          </DocSection>
        );
      })}

      <section className="ac-cta">
        <div>
          <p className="ac-cta__t">Run your first anchor</p>
          <p className="ac-cta__p">Create a trial and save the first record URL. Compare its digest with your local file.</p>
        </div>
        <div className="ac-actions">
          <a href="/#free-trial" className="pv-btn pv-btn--accent">
            <span className="zo-t">Register a trial agent</span>
            <span className="pv-arr" aria-hidden="true">→</span>
          </a>
          <a href="/rankings" className="pv-btn pv-btn--line">
            <span className="zo-t">Agent rankings</span>
          </a>
        </div>
        <div className="ac-cta__links">
          {[
            { label: "REST API docs", href: "/docs" },
            { label: "Kallido specification", href: "/standard" },
            { label: "llms.txt", href: "/llms.txt" },
            { label: "MCP endpoint", href: "https://kallido.xyz/mcp" },
          ].map((link) => (
            <a
              key={link.label}
              href={link.href}
              target={link.href.startsWith("http") ? "_blank" : undefined}
              rel="noopener noreferrer"
              className="ac-cta__link"
            >
              {link.label}
            </a>
          ))}
        </div>
      </section>
    </DocsLayout>
  );
}

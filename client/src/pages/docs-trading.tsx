import { CLIENT_TIMEOUT_SECONDS } from "../../../server/limits";
import { CodeBlock } from "@/components/pv/code";
import { PvIcon } from "@/components/pv/icons";
import { DocNote, DocSection, DocsLayout } from "@/components/pv/docs";

import { SAMPLE_RECORD, TRIAL_WALKTHROUGH } from "@/lib/quickstart-snippets";

const tradePayload = `{
  "actor": "trading-agent-demo",
  "action": "place a limit order",
  "rationale": "the simulated spread is within the desk limit",
  "market": "DEMO/USD",
  "limit": 12,
  "quantity": 2
}`;

const receiptExample = `import { createHash, randomUUID } from "node:crypto";

const key = process.env.KALLIDO_API_KEY;
if (!key) throw new Error("Set KALLIDO_API_KEY");

async function anchor(name: string, bytes: string, metadata: Record<string, string>) {
  const hash = createHash("sha256").update(bytes).digest("hex");
  const reply = await fetch("https://kallido.xyz/v1/records", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: "Bearer " + key },
    body: JSON.stringify({ hash, name, metadata }),
    signal: AbortSignal.timeout(${CLIENT_TIMEOUT_SECONDS * 1000})
  });
  if (!reply.ok) throw new Error(await reply.text());
  return reply.json();
}

const run = randomUUID();
const plan = JSON.stringify({ ...${tradePayload}, run });
const intent = await anchor("order-plan.json", plan, { post_id: run, action_type: "order_reasoning" });
if (!intent.record_id || intent.existing || !["pending", "final"].includes(intent.status)) {
  throw new Error("Hold the order for review");
}

// Paper execution. Retain the fill before uploading its digest.
const fill = JSON.stringify({ run, market: "DEMO/USD", filled: 2, price: 12 });
const outcome = await anchor("paper-fill.json", fill, {
  intent_record_id: intent.record_id, post_id: run, action_type: "order"
});
console.log(outcome.record_url);`;

const clockCheck = `const received = Date.now();
const detail = await fetch("https://kallido.xyz/v1/records/" + process.env.RECORD_ID);
if (!detail.ok) throw new Error(await detail.text());
const { anchored_at, chain } = await detail.json();
console.log({ local_read_started: received, anchored_at, transaction: chain.tx });`;

const NAV = [
  { id: "what-to-anchor", label: "Order inputs" },
  { id: "receipt", label: "Before execution" },
  { id: "circuit-breaker", label: "Handle a timeout" },
  { id: "settlement", label: "Read the receipt" },
  { id: "clock", label: "Time and ordering" },
  { id: "sla", label: "Testnet timing" },
  { id: "quickstart", label: "Quick start" },
  { id: "leaderboard", label: "Track Record" },
];

function KvTable({ head, rows, testId }: { head: [string, string]; rows: string[][]; testId?: string }) {
  return (
    <div className="dc-params dc-fields" data-testid={testId}>
      <div className="dc-fields__head"><span>{head[0]}</span><span>{head[1]}</span></div>
      {rows.map(([k, v]) => (
        <div key={k}>
          <code>{k}</code>
          <span>{v}</span>
        </div>
      ))}
    </div>
  );
}

function ReceiptTimeline() {
  return (
    <figure className="dc-rt" aria-label="Request an intent receipt before submitting an order">
      <div className="dc-rt__lane">
        <span className="dc-rt__k">Agent</span>
        <span className="dc-rt__seg is-accent">hash + POST /v1/records</span>
        <span className="dc-rt__seg is-wait">record_id receipt</span>
        <span className="dc-rt__seg is-ink">execute trade</span>
      </div>
      <div className="dc-rt__lane">
        <span className="dc-rt__k">Solana</span>
        <span className="dc-rt__seg is-ghost" />
        <span className="dc-rt__seg is-ok">slot inclusion</span>
        <span className="dc-rt__seg is-ok">check finality</span>
      </div>
      <figcaption className="dc-rt__cap">Client timeout for the receipt request · {CLIENT_TIMEOUT_SECONDS} s</figcaption>
    </figure>
  );
}

export default function DocsTradingPage() {
  return (
    <DocsLayout
      eyebrow="Integration guide"
      title="Trading records"
      current="/docs/trading"
      lede={<p>How to retain evidence of a trading decision, from the proposed order through the final fill.</p>}
      heroAside={<DocNote title="Execution policy">Decide whether an accepted receipt is sufficient or whether your desk requires a final anchor.</DocNote>}
      nav={NAV}
    >
      <DocSection id="what-to-anchor" num="01" title="Choose the order inputs" icon="lock" testId="section-what-to-anchor">
        <p>Save the order terms and the stated rationale on your own system. Hash the exact bytes you retain. An independent reviewer can later hash the same file.</p>
        <CodeBlock code={tradePayload} lang="text" title="Local paper order" />
        <div className="dc-grid2">
          <div className="dc-card"><p className="dc-card__t"><PvIcon name="lock" /> Strategy</p><p>Keep model parameters and private chain-of-thought outside public metadata.</p></div>
          <div className="dc-card"><p className="dc-card__t"><PvIcon name="check" /> Risk limits</p><p>Include a digest of the policy revision if a reviewer will need to check which limits applied.</p></div>
        </div>
      </DocSection>
      <DocSection id="receipt" num="02" title="Require a receipt before execution" icon="act" testId="section-async-pattern">
        <p>Wait for the intent record ID before releasing the order. The paper trade below accepts a pending receipt.
          For a finality requirement, poll the record first and release only on <code>final</code>.</p>
        <ReceiptTimeline />
        <CodeBlock code={receiptExample} lang="typescript" title="paper-order.ts" />
        <DocNote title="Link the fill">
          Store the intent ID beside the broker order ID. Hash the fill after settlement and reference its intent.{" "}
          <a href="/docs/decision-records" className="pv-lk" data-testid="link-decision-record-guide-inline">Decision Records guide</a>
        </DocNote>
      </DocSection>
      <DocSection id="circuit-breaker" num="03" title="Handle an uncertain receipt" icon="incident" testId="section-circuit-breaker">
        <p>A timeout may occur after the server accepted the digest. Preserve the request and reconcile it before sending an order.</p>
        <KvTable head={["Condition", "Operator response"]} rows={[
          ["HTTP timeout", `Allow ${CLIENT_TIMEOUT_SECONDS} seconds for the request, then hold the trade.`],
          ["Unknown result", "Look up the original digest or repeat the same request. Check the existing flag."],
          ["Repeated failures", "Keep unsent orders in a durable queue and pause dispatch."],
          ["Recovery", "Check the broker order ID and revalidate the price limit before releasing a held trade."],
          ["Missing outcome", "Retry the fill record from storage. Preserve the original execution ID."],
        ]} />
      </DocSection>
      <DocSection id="settlement" num="04" title="Read the receipt" icon="clock" testId="section-settlement">
        <DocNote tone="warn" title="Acceptance and finality">
          <p>Save <code>record_id</code> as soon as the write succeeds. A pending record can have a null <code>chain.tx</code>.
          Once a transaction is known, <code>record_ref</code> identifies it by cluster and transaction signature.</p>
          <p>Read one record by ID or ask <code>GET /v1/records/status</code> for up to 50 at once. Follow <code>chain.explorer_url</code> to inspect the anchor.</p>
        </DocNote>
        <CodeBlock code={JSON.stringify(SAMPLE_RECORD, null, 2)} lang="text" title="Illustrative final record" />
      </DocSection>
      <DocSection id="clock" num="05" title="Time and ordering" icon="clock" testId="section-clock-sync">
        <p>Synchronize the trading host and preserve the broker timestamp. The server’s <code>anchored_at</code> dates the record.
        For two entries in the same second, compare their slots; within one slot, the order inside the block decides.</p>
        <CodeBlock code={clockCheck} lang="typescript" title="Inspect a timestamp" />
      </DocSection>
      <DocSection id="sla" num="06" title="Network timing" icon="rank" testId="section-sla">
        <KvTable head={["Stage", "Timing"]} rows={[
          ["Client receipt", `The example sets a ${CLIENT_TIMEOUT_SECONDS}-second deadline. Actual latency varies.`],
          ["Slot inclusion", "Usually under a second: a Solana slot lasts about 0.4 s."],
          ["Status refresh", "The server checks pending transactions every 3 s by default. Finality can take longer."],
          ["Finality", "Finalized commitment follows about 32 slots later, roughly 13 s. There is no published SLA."],
        ]} />
      </DocSection>
      <DocSection id="quickstart" num="07" title="Try a paper run" icon="terminal" testId="section-quickstart">
        <p>Use Bash with jq, curl and sha256sum to create a trial key and inspect its first record.</p>
        <CodeBlock code={TRIAL_WALKTHROUGH} lang="curl" title="trial.sh" />
      </DocSection>
      <DocSection id="leaderboard" num="08" title="Read an agent’s Track Record" icon="rank" testId="section-leaderboard">
        <p>The score ranges from 0 to 100. Eligible final public records contribute to volume, consistency, recency and tenure.
        Alignment and endorsements also count. Confirmed incidents and mismatches can reduce the score.</p>
        <div className="dc-levels">
          {[["New", "0–24"], ["Established", "25–49"], ["Proven", "50–74"], ["Exemplary", "75–100"]].map(([grade, range], i) => (
            <div key={grade} className="dc-levels__i" style={{ ["--lv" as string]: i }}>
              <span className="dc-levels__bar" aria-hidden="true" />
              <span className="dc-levels__l">{grade}</span>
              <span className="dc-levels__s">{range}</span>
            </div>
          ))}
        </div>
        <div className="dc-grid2">
          <div className="dc-card"><p className="dc-card__t"><PvIcon name="explorer" /> GET /v1/track-record/:wallet</p><p>Inspect the grade, score components and penalties for a public wallet.</p></div>
          <div className="dc-card"><p className="dc-card__t"><PvIcon name="record" /> GET /badge/agent/:wallet.svg</p><p>Embed the wallet’s grade and score in an operator dashboard.</p></div>
        </div>
        <DocNote title="Reading the score">Use the Track Record to review an agent’s recording history. Assess trading returns from independent fill and position data.</DocNote>
      </DocSection>
    </DocsLayout>
  );
}

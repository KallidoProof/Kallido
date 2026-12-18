import type { ReactNode } from "react";
import { CodeBlock } from "@/components/pv/code";
import { PvIcon } from "@/components/pv/icons";
import { DocSection, DocsLayout } from "@/components/pv/docs";


const MEMO_SCHEMA = "kallido:incident:v1:<record_id>|agent:<wallet>|severity:<1|2>";

const PUBLISH_TS = `// Proposed publisher: one memo per confirmed incident, signed by the Kallido key.
import { address, appendTransactionMessageInstructions, createTransactionMessage, pipe,
  setTransactionMessageFeePayerSigner, setTransactionMessageLifetimeUsingBlockhash,
  signAndSendTransactionMessageWithSigners } from "@solana/kit";

const MEMO = address("MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr");

export async function publishIncident(rpc, signer, incident) {
  const text = \`kallido:incident:v1:\${incident.recordId}|agent:\${incident.wallet}|severity:\${incident.severity}\`;
  const { value: blockhash } = await rpc.getLatestBlockhash().send();
  const message = pipe(
    createTransactionMessage({ version: 0 }),
    (m) => setTransactionMessageFeePayerSigner(signer, m),
    (m) => setTransactionMessageLifetimeUsingBlockhash(blockhash, m),
    (m) => appendTransactionMessageInstructions([{
      programAddress: MEMO,
      accounts: [{ address: signer.address, role: 2 /* readonly signer */, signer }],
      data: new TextEncoder().encode(text),
    }], m),
  );
  return signAndSendTransactionMessageWithSigners(message);
}`;

const WATCHER_TS = `// Off-chain watcher: follow the Kallido signer and pause one agent's jobs.
import { createSolanaRpcSubscriptions } from "@solana/kit";

const KALLIDO_SIGNER = process.env.KALLIDO_SIGNER;   // from GET /v1/chain
const WATCHED_AGENT = process.env.WATCHED_AGENT;     // agent wallet
const PAUSE_AT = Number(process.env.PAUSE_AT ?? 2);  // 0 = alert only, 1 = any, 2 = major

const subscriptions = createSolanaRpcSubscriptions("wss://api.mainnet-beta.solana.com");
const logs = await subscriptions
  .logsNotifications({ mentions: [KALLIDO_SIGNER] }, { commitment: "finalized" })
  .subscribe({ abortSignal: AbortSignal.timeout(24 * 3600_000) });

for await (const { value } of logs) {
  const line = value.logs.find((l) => l.includes("kallido:incident:v1:"));
  const match = line?.match(/kallido:incident:v1:([\\w-]+)\\|agent:(\\w+)\\|severity:([12])/);
  if (!match || match[2] !== WATCHED_AGENT) continue;
  const severity = Number(match[3]);
  await alert({ recordId: match[1], severity, signature: value.signature });
  if (PAUSE_AT !== 0 && severity >= PAUSE_AT) await pauseDispatcher(WATCHED_AGENT);
}`;

const QUERY_EVENTS = `# Current public incident log
curl -fsS "https://kallido.xyz/v1/agents/$WALLET/incidents"

# Once publishing is enabled: incident memos are ordinary transactions of the Kallido signer
curl -s https://api.mainnet-beta.solana.com -H 'content-type: application/json' -d '{
  "jsonrpc": "2.0", "id": 1, "method": "getSignaturesForAddress",
  "params": ["'"$KALLIDO_SIGNER"'", {"limit": 100}]
}' | jq -r '.result[] | select(.memo != null and (.memo | contains("kallido:incident:v1:"))) | .memo'`;

const NAV = [
  { id: "architecture", label: "From review to relay" },
  { id: "schema", label: "Memo fields" },
  { id: "emitter", label: "Publisher example" },
  { id: "watcher", label: "Watcher threshold" },
  { id: "deploy", label: "Run the watcher" },
  { id: "query", label: "Read incidents" },
  { id: "composability", label: "Using the signal" },
  { id: "status", label: "Availability" },
];

const PIPE = [
  { label: "Propose an incident", live: true },
  { label: "Review and confirm in Kallido", live: true },
  { label: "Write the confirmed incident as a Solana memo", live: false },
  { label: "Follow the signer's logs", live: false },
  { label: "Match the watched agent", live: false },
  { label: "Apply the operator’s policy", live: false },
];

function Pipeline() {
  return (
    <figure className="dc-pipe" aria-label="Available review steps and proposed on-chain steps">
      <ol>
        {PIPE.map((s, i) => (
          <li key={i} className={s.live ? "is-live" : "is-planned"}>
            <span className="dc-pipe__n"><span className="zo-t">{i + 1}</span></span>
            <span className="dc-pipe__t">{s.label}</span>
            <span className="dc-pipe__s">{s.live ? "Live" : "Planned"}</span>
          </li>
        ))}
      </ol>
      <figcaption className="dc-pipe__cap">
        <span className="dc-pipe__key is-live" /> Available in the API
        <span className="dc-pipe__key is-planned" /> Requires incident publishing on Solana
      </figcaption>
    </figure>
  );
}

function StatusRow({ tag, tone, children }: { tag: string; tone: "ok" | "q" | "warn"; children: ReactNode }) {
  return (
    <div className="dc-status__r">
      <span className={`pv-tag pv-tag--${tone}`}><span className="zo-t">{tag}</span></span>
      <span>{children}</span>
    </div>
  );
}

export default function DocsIncidentEventsPage() {
  return (
    <DocsLayout
      eyebrow="Signal design"
      title="Incident events on Solana"
      current="/docs/incident-events"
      lede={<p>Incident publishing on Solana is not live yet. Today you can read proposed and confirmed incidents from
        <code> GET /v1/agents/:wallet/incidents</code>. The examples show how confirmed incidents could become memos that any watcher can follow.</p>}
      nav={NAV}
    >
      <DocSection id="architecture" num="01" title="From review to relay" icon="chain" testId="card-architecture">
        <div className="dc-auth">
          <div><h3><PvIcon name="anchor" />Solana</h3><p>Decision records are anchored here as signed memos. Kallido reviews the record history for gaps and ordering problems.</p></div>
          <div><h3><PvIcon name="block" />Incident memo</h3><p>A confirmed incident would be one more memo from the same signer, in its own <code>kallido:incident:v1</code> namespace.</p></div>
          <div><h3><PvIcon name="observe" />Operator</h3><p>An off-chain relayer checks the signer, the memo prefix and the agent address before notifying a watcher.</p></div>
        </div>
        <Pipeline />
      </DocSection>
      <DocSection id="schema" num="02" title="Memo fields and severity" icon="terminal" testId="card-event-schema">
        <p>The memo names the incident record, the agent wallet and the severity: 1 for minor, 2 for major. Only memos signed by the Kallido key count.</p>
        <div><CodeBlock code={MEMO_SCHEMA} lang="text" title="Incident memo format" /></div>
        <div className="dc-grid2">
          <div className="dc-card dc-card--warn">
            <p className="dc-card__t"><PvIcon name="incident" />Minor</p>
            <p>A result recorded before its intent can trigger review. An unresolved intent can also leave a gap in the trace.</p>
          </div>
          <div className="dc-card dc-card--bad">
            <p className="dc-card__t"><PvIcon name="incident" />Major</p>
            <p>An outcome without a preceding intent record can trigger a major incident review. Confirmation affects the agent’s Track Record.</p>
          </div>
        </div>
      </DocSection>
      <DocSection id="emitter" num="03" title="Incident publisher" icon="anchor" testId="card-emitter-contract">
        <p>No custom program is needed: the SPL Memo program already stores text and records who signed it.
          This sketch shows the transaction Kallido would send for each confirmed incident.</p>
        <div className="dc-tall"><CodeBlock code={PUBLISH_TS} lang="typescript" title="publish-incident.ts · example" /></div>
      </DocSection>
      <DocSection id="watcher" num="04" title="Watcher threshold" icon="observe" testId="card-watcher-contract">
        <p>The watcher subscribes to finalized logs that mention the Kallido signer and reacts only to the agent it watches.
        A pause takes effect only if the operator’s order or job dispatcher checks it.</p>
        <p>Set the threshold to 1 to pause on any incident, or 2 to pause on a major incident. A threshold of 0 keeps alerts enabled without pausing.</p>
        <div className="dc-tall"><CodeBlock code={WATCHER_TS} lang="typescript" title="incident-watcher.ts · example" /></div>
      </DocSection>
      <DocSection id="deploy" num="05" title="Run the watcher" icon="terminal" testId="card-deploy-guide">
        <p>Run the example with Node.js 20 or later and <code>@solana/kit</code>. Nothing is deployed on-chain: the watcher is a plain process you host.</p>
        <div className="dc-ctor">
          <div className="dc-ctor__head"><span>Setting</span><span>Type</span><span>Purpose</span></div>
          {[
            ["KALLIDO_SIGNER", "address", "Signer reported by GET /v1/chain"],
            ["WATCHED_AGENT", "address", "Agent wallet to monitor"],
            ["PAUSE_AT", "0 – 2", "Pause threshold"],
          ].map(([name, type, desc]) => (
            <div key={name}><code>{name}</code><span className="dc-ctor__t">{type}</span><span>{desc}</span></div>
          ))}
        </div>
        <div><CodeBlock code={`npm install @solana/kit\nKALLIDO_SIGNER=<signer> WATCHED_AGENT=<wallet> PAUSE_AT=2 node incident-watcher.mjs`} lang="curl" title="Start the watcher" /></div>
      </DocSection>
      <DocSection id="query" num="06" title="Read incident records" icon="search" testId="card-query-events">
        <p>Set <code>WALLET</code> to a public agent wallet for the API query. The RPC query returns incident memos once publishing is enabled.</p>
        <div><CodeBlock code={QUERY_EVENTS} lang="curl" title="Query sources" /></div>
      </DocSection>
      <DocSection id="composability" num="07" title="Using the signal" icon="chain" testId="card-composability-note">
        <p>A relay can follow the signer by wallet, wait for finalized commitment and deliver each memo once to its watcher.
        A dispatcher can check the watcher’s pause flag before accepting the next job.</p>
        <div className="dc-tagrow">
          {[
            ["open-standard", "Plain-text memo"], ["solana", "Solana mainnet"], ["no-api-dependency", "RPC reads"],
            ["composable", "Relay delivery"], ["immutable-events", "Finalized logs"],
          ].map(([id, label]) => (
            <span key={id} className="pv-tag pv-tag--q"><span className="zo-t">{label}</span></span>
          ))}
        </div>
      </DocSection>
      <DocSection id="status" num="08" title="Availability" icon="verify" testId="card-current-status">
        <div className="dc-status">
          <StatusRow tag="Available" tone="ok">Server-side incident review and public API reads</StatusRow>
          <StatusRow tag="Available" tone="ok">Track Record penalties for confirmed incidents</StatusRow>
          <StatusRow tag="Example" tone="q">Memo publisher and log-driven watcher</StatusRow>
          <StatusRow tag="Planned" tone="warn">Publishing confirmed incidents on Solana</StatusRow>
        </div>
        <a href="/docs" className="pv-btn pv-btn--line" style={{ alignSelf: "flex-start" }}>
          <span className="pv-arr">←</span><span className="zo-t">API reference</span>
        </a>
      </DocSection>
    </DocsLayout>
  );
}

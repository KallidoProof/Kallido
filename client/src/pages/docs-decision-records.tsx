import { CodeBlock } from "@/components/pv/code";
import { PvIcon } from "@/components/pv/icons";
import { DocNote, DocSection, DocsLayout } from "@/components/pv/docs";
import { TRIAL_WALKTHROUGH } from "@/lib/quickstart-snippets";

const pairCode = `set -euo pipefail
base=https://kallido.xyz
run="notice-$(date +%s)-$RANDOM"
actor=notice-agent-demo
mkdir -m 700 "$run"

anchor() {
  local digest body
  printf '%s' "$2" > "$run/$1"
  digest=$(sha256sum "$run/$1")
  body=$(jq -n --arg h "\${digest%% *}" --arg n "$1" --argjson m "$3" \\
    '{name:$n, hash:$h, metadata:$m}')
  curl -fsS "$base/v1/records" --json "$body" \\
    -H "Authorization: Bearer $KALLIDO_API_KEY"
}

plan=$(jq -cn --arg id "$run" --arg a "$actor" \\
  '{id:$id, actor:$a, action:"issue notice", rationale:"review complete"}')
tags=$(jq -cn --arg id "$run" --arg a "$actor" \\
  '{actor:$a, post_id:$id, action_type:"notice_reasoning", type:"alignment_check"}')
receipt=$(anchor plan.json "$plan" "$tags")
intent=$(jq -er 'select(.existing == false and
  (.status == "pending" or .status == "final")) | .record_id' <<< "$receipt")

# Simulate issuing a notice.
notice="Review complete for $run"
printf '%s' "$notice"
tags=$(jq -cn --arg id "$run" --arg a "$actor" --arg i "$intent" \\
  '{actor:$a, post_id:$id, action_type:"notice", intent_record_id:$i}')
outcome=$(anchor notice.txt "$notice" "$tags" | jq -er .record_id)`;

const sealCode = `index=$(jq -cn --arg i "$intent" --arg o "$outcome" --arg run "$run" \\
  '{type:"session_seal", session_id:$run, action_count:1,
    action_records:[{record_id:$i},{record_id:$o}]}')
seal=$(anchor session.json "$index" "$index" | jq -er .record_id)
echo "$seal"`;

const statusCode = `curl -fsS "$base/v1/records/status?ids=$intent,$outcome,$seal" \\
  | jq '.records[] | {record_id, status, hash, anchored_at, tx: .chain.tx}'`;

const traceCode = `curl -fsS "$base/v1/agents/$WALLET/trace?record_id=$seal" \\
  | jq '{verification, timeline, session}'`;

const NAV = [
  { id: "framework", label: "Record fields" },
  { id: "pattern", label: "Intent and outcome" },
  { id: "session_seal", label: "Session seal" },
  { id: "verification", label: "Check the anchors" },
  { id: "incident", label: "Decision trace" },
  { id: "example", label: "Sample session" },
  { id: "quickstart", label: "Quick start" },
];

function DualFlow() {
  return (
    <figure className="dc-dual" aria-label="Anchor intent, act, then anchor the outcome">
      <ol className="dc-dual__steps">
        <li>
          <span className="dc-dual__n"><span className="zo-t">1</span></span>
          <span className="dc-dual__t">Anchor intent</span>
          <span className="dc-dual__s">stated rationale</span>
        </li>
        <li className="is-act">
          <span className="dc-dual__n"><span className="zo-t">2</span></span>
          <span className="dc-dual__t">Act</span>
          <span className="dc-dual__s">save the result</span>
        </li>
        <li>
          <span className="dc-dual__n"><span className="zo-t">3</span></span>
          <span className="dc-dual__t">Anchor outcome</span>
          <span className="dc-dual__s">link the records</span>
        </li>
      </ol>
      <div className="dc-dual__chain" aria-hidden="true">
        <span className="dc-dual__blk is-why">Intent sequence</span>
        <span className="dc-dual__lt">&lt;</span>
        <span className="dc-dual__blk is-what">Outcome sequence</span>
      </div>
    </figure>
  );
}

export default function DocsDecisionRecordsPage() {
  return (
    <DocsLayout
      eyebrow="Integration guide"
      title="Decision Records"
      current="/docs/decision-records"
      lede={<p>Keep evidence of what an agent intended and what it produced. A reviewer can compare both documents with their anchors on Solana.</p>}
      heroAside={
        <DocNote title="Intend → Anchor → Act">
          Record the stated rationale before the action. Link the result afterward.
        </DocNote>
      }
      nav={NAV}
    >
      <DocSection id="framework" num="01" title="Record fields" icon="standard" testId="section-decision-record-framework">
        <p>
          Describe the decision in a local document. Send its SHA-256 digest and a name.
          You can publish selected fields in <code>metadata</code>. Kallido supplies the time.
        </p>
        <div className="dc-grid4">
          <div className="dc-w">
            <span className="dc-w__l" aria-hidden="true"><PvIcon name="agent" /></span>
            <h3>actor</h3>
            <p>Identify the agent. This label is self-reported. Check the account’s wallet separately.</p>
          </div>
          <div className="dc-w">
            <span className="dc-w__l" aria-hidden="true"><PvIcon name="hash" /></span>
            <h3>action</h3>
            <p>Name the operation precisely enough to compare it with the result, such as issuing a review notice.</p>
          </div>
          <div className="dc-w">
            <span className="dc-w__l" aria-hidden="true"><PvIcon name="decision" /></span>
            <h3 data-testid="docs-rationale-heading">rationale</h3>
            <p>State the reason you can share. Exclude private chain-of-thought and raw prompts.</p>
          </div>
          <div className="dc-w">
            <span className="dc-w__l" aria-hidden="true"><PvIcon name="clock" /></span>
            <h3>anchored_at</h3>
            <p>Read this server timestamp from the record detail. Omit it from requests. Use the transaction slot to order on-chain entries.</p>
          </div>
        </div>
      </DocSection>

      <DocSection id="pattern" num="02" title="Pair intent with outcome" icon="decision" testId="section-dual-anchor">
        <p>
          The example prints a notice after receiving a new intent record. It then hashes the notice and sets
          <code>metadata.intent_record_id</code> on the outcome. Both entries share a unique <code>post_id</code>.
          The trace uses the paired action types to recognize each role.
        </p>
        <DualFlow />
        <DocNote tone="warn" title="Choose when to proceed">
          A pending receipt shows acceptance. If your policy requires an on-chain anchor before execution,
          wait for <code>final</code>. Transaction slots establish the order of anchors.
          Keep independent evidence of the external action and its time.
        </DocNote>
        <p>Run the next four blocks in one Bash session with curl, jq and sha256sum. Set <code>KALLIDO_API_KEY</code> or start with the trial example below.</p>
        <CodeBlock code={pairCode} lang="curl" title="Create the pair" />
      </DocSection>

      <DocSection id="session_seal" num="03" title="Seal the session" icon="chain" testId="section-session-log">
        <p>
          A session seal anchors an index of record IDs. Here the index is also public metadata so the trace can find each entry.
          Save the exact bytes of the plan, notice and index for later comparison.
        </p>
        <CodeBlock code={sealCode} lang="curl" title="Index both records" />
        <div className="dc-grid2">
          <div className="dc-card">
            <p className="dc-card__t"><PvIcon name="fleet" /> action_count</p>
            <p>One notice counts as one action. Its intent and outcome occupy separate rows in the index.</p>
          </div>
          <div className="dc-card">
            <p className="dc-card__t"><PvIcon name="anchor" /> record_id</p>
            <p>The seal has its own ID and status. Check the entries it lists individually.</p>
          </div>
        </div>
      </DocSection>

      <DocSection id="verification" num="04" title="Check the anchors" icon="search" testId="section-verification">
        <p>
          Send up to 50 comma-separated IDs to <code>GET /v1/records/status</code>.
          Check each row in <code>records</code>. Repeat for pending rows and investigate failed ones.
        </p>
        <CodeBlock code={statusCode} lang="curl" title="Inspect the session" />
        <div className="dc-params dc-fields">
          <div className="dc-fields__head"><span>Field</span><span>How to read it</span></div>
          {[
            ["record_id", "UUID used for lookups and links."],
            ["hash", "Compare with SHA-256 of the original bytes."],
            ["name", "Label supplied with the digest."],
            ["status", "pending, final or failed. An unknown or hidden ID returns only record_id and not_found status."],
            ["chain.tx", "Transaction signature, or null before broadcast."],
            ["chain.explorer_url", "Open the transaction and check the Kallido memo and signer."],
            ["record_ref", "kdr1:<chainId>:<tx>, available once the transaction is known."],
            ["anchored_at", "Server time in ISO 8601 format."],
            ["record_url", "Shareable record page."],
          ].map(([field, meaning]) => (
            <div key={field}>
              <code>{field}</code>
              <span>{meaning}</span>
            </div>
          ))}
        </div>
      </DocSection>

      <DocSection id="incident" num="05" title="Read a decision trace" icon="incident" testId="section-incident-report">
        <p>
          Set <code>WALLET</code> to the public profile that owns the records. Look up the seal to inspect the whole index,
          or pass an individual record ID to investigate one action. A hidden profile or record returns 404.
        </p>
        <CodeBlock code={traceCode} lang="curl" title="Read the trace" />
        <div className="dc-grid2">
          <div className="dc-card">
            <p className="dc-card__t"><PvIcon name="check" /> intent_preceded_execution</p>
            <p>Reports the order inferred from record times. A null value means the trace could not establish the order.</p>
          </div>
          <div className="dc-card">
            <p className="dc-card__t"><PvIcon name="chain" /> session_anchored</p>
            <p>Shows whether the trace found a seal. Inspect the timeline and check finality separately.</p>
          </div>
        </div>
        <p>Share the browser view at <code>/trace/:wallet/:recordId</code>.</p>
      </DocSection>

      <DocSection id="example" num="06" title="Sample session" icon="verify" testId="section-live-example">
        <p>In the notice example, the three receipts refer to different bytes.</p>
        <div className="dc-ledger">
          <p><span>actor</span> notice-agent-demo</p>
          <p><span>action</span> issue notice</p>
          <p><span>rationale</span> review complete</p>
          <p><span>anchored_at</span> assigned to each entry</p>
          <hr />
          <p><span>Intent</span> plan.json</p>
          <p><span>Outcome</span> notice.txt</p>
          <p><span>Seal</span> session.json</p>
          <hr />
          <p><a href="/rankings">Public agent rankings</a></p>
        </div>
        <p>For an Alignment score, submit the pair to <code>POST /v1/alignment/link</code> after the outcome is final.</p>
      </DocSection>

      <DocSection id="quickstart" num="07" title="Quick start" icon="terminal" testId="section-quickstart">
        <p>Register a demo agent, use one of its 10 trial records and read it back. Save the key securely to reuse it.</p>
        <CodeBlock code={TRIAL_WALKTHROUGH} lang="curl" title="trial.sh" />
      </DocSection>
    </DocsLayout>
  );
}

import { BATCH_RECORD_LIMIT } from "../../../server/limits";
import { useState, useMemo } from "react";
import { PvIcon, type PvIconName } from "@/components/pv/icons";
import { CodeBlock } from "@/components/pv/code";
import { DocLinkCard, DocSection, DocsLayout } from "@/components/pv/docs";

import { SAMPLE_RECORD, TRIAL_WALKTHROUGH } from "@/lib/quickstart-snippets";

type Example = {
  curl: string;
  exampleLanguage?: string;
  response?: string;
  responseLabel?: string;
};

interface Endpoint extends Example {
  selectorPath?: string;
  method: "GET" | "POST" | "DELETE" | "PATCH";
  path: string;
  auth: string;
  description: string;
  body?: Record<string, string>;

}

interface EndpointGroup {
  id: string;
  title: string;
  icon: PvIconName;
  description: string;
  endpoints: Endpoint[];
}

const BASE = "https://kallido.xyz";

const bearer = "API key";
const paid = "API key or x402";
const session = "Wallet session";
const keyHeader = '-H "Authorization: Bearer $KALLIDO_API_KEY"';
const cookie = '--cookie "$COOKIE_JAR"';
const wallet = "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU";
const { hash, record_id, name, record_url } = SAMPLE_RECORD;
const pending = {
  record_id, hash, name, record_url, status: "pending",
  chain: { id: "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp", name: "Solana", cluster: "mainnet", tx: null, explorer_url: null, status: "pending" },
};
const trial = { limit: 10, used: 1, left: 9 };
const write = { ...pending, existing: false, trial };
const json = (value: unknown) => JSON.stringify(value, null, 2);

function read(path: string, description: string, examplePath = path, auth = "Public"): Endpoint {
  const credential = auth === bearer ? keyHeader : auth === session ? cookie : "";
  return { method: "GET", path, auth, description,
    curl: [`curl -fsS "${BASE}${examplePath}"`, credential].filter(Boolean).join(" ") };
}

function post(path: string, description: string, auth: string, data: object | string): Endpoint {
  const credential = auth === session ? cookie : auth === "Public" ? "" : keyHeader;
  const input = typeof data === "string" ? data : "'" + JSON.stringify(data) + "'";
  const options = [credential, "--json " + input].filter(Boolean);
  return { method: "POST", path, description, auth,
    curl: [`curl -fsS "${BASE}${path}"`, ...options].join(" \\\n  ") };
}

const sampleInput = { name, hash };
const signedEnvelope = {
  record: {
    version: "1.0", agent_id: "review-agent-demo", timestamp: SAMPLE_RECORD.anchored_at,
    instruction_hash: "sha256:655f45a94d8d3cc6c0895c5d37cf6969071c6cba27f32e4c7fcb73a11af14c83",
    action_hash: "sha256:" + hash,
    public_key: "ed25519:6831216ba2ae7ffa8b62643fdf74f36d9c6dfce9388bda50ce5506beed7f5666",
    signature: "hex:6cfeb9661c0df6584ac22b263d59f5a32e583cdb038b75b39a0316f57ab2a90d52b5667a93390cd2e1623c57ddb0de438ce3438cd787e8fa2a4f441a9e602609",
  },
};
const endorsement = { subjectWallet: wallet, endorser_name: "Demo reviewer", domain: "research", standard: "Sample review", title: "Dataset checked" };
const audit = {
  agent_id: "review-agent-demo", session_id: "sample-notice", action_type: "other",
  action_description: "Issue a review notice", inputs_hash: hash, risk_level: "low",
  decision: "approved", timestamp: SAMPLE_RECORD.anchored_at,
};

const webhookExample = `import base64, hashlib, hmac, time

def authentic(headers, body: bytes, secret: str) -> bool:
    stamp = headers.get("webhook-timestamp", "")
    delivery = headers.get("webhook-id", "")
    if not delivery or not secret.startswith("whsec_"):
        return False
    if not stamp.isascii() or not stamp.isdigit() or len(stamp) > 12:
        return False
    if abs(int(time.time()) - int(stamp)) > 300:
        return False
    signed = f"{delivery}.{stamp}.".encode() + body
    key = base64.b64decode(secret[6:], validate=True)
    mac = base64.b64encode(hmac.digest(key, signed, hashlib.sha256)).decode()
    expected = ("v1," + mac).encode()
    return any(hmac.compare_digest(expected, entry.encode())
               for entry in headers.get("webhook-signature", "").split())`;

export const ENDPOINT_GROUPS: EndpointGroup[] = [
  {
    id: "core", title: "Records", icon: "decision", description: "Write a digest, retrieve its receipt and check finality.",
    endpoints: [
      {
        ...post("/v1/records", "Send the digest of a local file. A new entry returns 201. Repeating an accessible digest returns 200 with existing set to true and preserves your trial balance.", paid, sampleInput),
        body: { hash: "SHA-256 in hexadecimal (64 digits).", name: "A public file label.",
          author: "Optional author label.", metadata: "Optional public fields such as actor and action.",
          confidence: "Optional forecast from 0 to 1.", decision_id: "Optional identifier for related forecasts.",
          webhook_url: "Optional public HTTPS receiver. For a new record, save webhook.url and the one-time webhook.secret." },
        responseLabel: "Example · new trial record before broadcast", response: json(write),
      },
      {
        ...post("/v1/records/batch", `Submit 1 to ${BATCH_RECORD_LIMIT} digests. Check results individually, including status and reason on unsuccessful items. A shared webhook_url generates a separate secret for each newly created entry.`, paid, { files: [sampleInput] }),
        body: { files: "Array of objects with hash, name and optional metadata.", author: "Optional label for the batch.", webhook_url: "Optional HTTPS destination." },
        response: json({ batch_id: "cd7fe379-2799-46d4-a7a5-5cd1e4c02fdf", total: 1, created: 1, existing: 0, results: [{ ...pending, existing: false }], trial }),
      },
      {
        ...read("/v1/records/:id", "Read a public record by UUID. After broadcast, record_ref identifies the chain and transaction. A final entry includes the explorer link.", "/v1/records/$RECORD_ID"),
        response: json(SAMPLE_RECORD),
      },
      {
        ...read("/v1/records/by-hash/:hash", "Compare a local digest with the public ledger. A successful lookup has the same detail fields as the ID lookup.", `/v1/records/by-hash/${hash}`),
        response: json(SAMPLE_RECORD),
      },
      {
        ...read("/v1/records/status", "Pass up to 50 comma-separated UUIDs in ids. Each visible record has its full detail. Unknown and hidden IDs receive not_found.", "/v1/records/status?ids=$RECORD_ID"),
        response: json({ records: [SAMPLE_RECORD] }),
      },
      {
        ...post("/v1/records/audit", "Submit a structured audit entry describing a decision, its risk and a digest of its inputs. Consult the record schema in Discovery for the allowed fields.", paid, audit),
        responseLabel: "Selected response fields", response: json({ record_id, action_type: audit.action_type, risk_level: audit.risk_level, decision: audit.decision }),
      },
      read("/v1/records/search", "Search public metadata by a supported key and value.", "/v1/records/search?key=decision_id&value=notice-demo"),
      read("/v1/records/policy-check", "Read the policy assessment for a decision ID.", "/v1/records/policy-check?decision_id=notice-demo"),
      read("/v1/explorer/records", "Browse public entries. Read items and their summaries, then follow next_cursor for another page.", `/v1/explorer/records?q=${hash}`),
      { ...read("/v1/records/:id/sheet.pdf", "Download the record sheet for a visible entry."),
        curl: `curl -fsS "${BASE}/v1/records/$RECORD_ID/sheet.pdf" -o "$RECORD_ID.pdf"` },
    ],
  },
  {
    id: "getting-started", title: "Agents", icon: "agent", description: "Create a trial identity, manage its balance and inspect public profiles.",
    endpoints: [
      {
        ...post("/v1/agents", "Pick an unused agent name. Save the returned key securely on registration. An optional webhook_url sets an account-wide callback.", "Public", { agent_name: "review-agent-demo" }),
        responseLabel: "Selected registration fields · illustrative key",
        response: json({ agent_name: "review-agent-demo", api_key: "kd_example_key", trial: { limit: 10, used: 0, left: 10 } }),
      },
      { ...read("/v1/agents/me", "Inspect the account attached to your key, its remaining credits and most recent record.", "/v1/agents/me", bearer),
        responseLabel: "Selected trial account fields", response: json({ credits: { trial, paid: 0, total_remaining: 9 } }) },
      read("/v1/trial", "Discover how to register and how to continue after the trial."),
      post("/v1/trial/claim", "Move a trial to your signed-in wallet. Supply the original trial key and the wallet session cookie.", session,
        `"$(jq -n --arg key "$KALLIDO_API_KEY" '{trial_api_key:$key}')"`),
      read("/v1/agents/:wallet", "Look up a public wallet profile and its Track Record.", "/v1/agents/$WALLET"),
      read("/v1/agents/compare", "Compare two to five public wallets in one request.", "/v1/agents/compare?wallets=$WALLET,$OTHER_WALLET"),
      read("/v1/agents/search", "Find public agents by endorsement domain or standard.", "/v1/agents/search?domain=research"),
      read("/v1/agents/:wallet/incidents", "Inspect the review status and severity of incidents for a public agent.", "/v1/agents/$WALLET/incidents"),
      read("/v1/agents/:wallet/trace", "Resolve the public timeline and verification checks for the selected record.", "/v1/agents/$WALLET/trace?record_id=$RECORD_ID"),
    ],
  },
  {
    id: "trust", title: "Track Record", icon: "rank", description: "Review a wallet’s public recording history and grade.",
    endpoints: [
      read("/v1/rankings", "List ranked public agents. Each row in entries includes wallet, rank, score and grade."),
      { ...read("/v1/track-record/:wallet", "Inspect six components and deductions for confirmed incidents and alignment mismatches. Grade boundaries are 0 (New), 25 (Established), 50 (Proven) and 75 (Exemplary). The maximum score is 100.", "/v1/track-record/$WALLET"),
        responseLabel: "Illustrative public profile with one eligible record", response: json({
          wallet, score: 7, grade: "New", components: { volume: 4.4, consistency: 1.7, recency: 0.7, tenure: 0, alignment: 0, endorsements: 0 },
          penalties: { incidents_minor: 0, incidents_major: 0, mismatch: 0 }, anchors_total: 1, anchors_30d: 1,
          active_weeks_12: 1, first_anchor_at: SAMPLE_RECORD.anchored_at, last_anchor_at: SAMPLE_RECORD.anchored_at,
          rank: null, updated_at: SAMPLE_RECORD.anchored_at }) },
      read("/v1/track-record/:wallet/history", "Read dated score, grade and rank snapshots in chronological order.", "/v1/track-record/$WALLET/history"),
    ],
  },
  {
    id: "endorsements", title: "Endorsements", icon: "record", description: "Manage statements about another wallet and review the public evidence.",
    endpoints: [
      post("/v1/endorsements", "Issue a statement from your signed-in wallet for a different subject. Supply the domain, standard and a short title.", session, endorsement),
      read("/v1/agents/:wallet/endorsements", "List visible endorsements for the subject wallet.", "/v1/agents/$WALLET/endorsements"),
      read("/v1/endorsements/:id", "Read one public statement and its current status.", "/v1/endorsements/$ENDORSEMENT_ID"),
      { method: "DELETE", path: "/v1/endorsements/:id", auth: session, description: "Revoke a statement you issued.",
        curl: `curl -fsS -X DELETE "${BASE}/v1/endorsements/$ENDORSEMENT_ID" ${cookie}` },
      post("/v1/endorsements/batch", "Issue up to 20 statements. Inspect created, error_count, results and errors.", session, { endorsements: [endorsement] }),
      read("/v1/endorsers/:wallet", "Inspect the public profile of a wallet issuing endorsements.", "/v1/endorsers/$WALLET"),
    ],
  },
  {
    id: "protocols", title: "Alignment", icon: "chain", description: "Compare intended actions with their reported outcomes.",
    endpoints: [
      post("/v1/alignment/link", "Link an intent created by anchor_intent (or with metadata.type set to alignment_check) to an outcome on the same account. Include metadata.intent_record_id when anchoring that outcome.", bearer,
        `"$(jq -n --arg i "$INTENT_ID" --arg o "$OUTCOME_ID" '{intent_record_id:$i,outcome_record_id:$o}')"`),
      read("/v1/agents/:wallet/alignment", "Read the wallet’s intent links, timing and mismatch data.", "/v1/agents/$WALLET/alignment"),
      read("/v1/fleets/alignment", "Select a public fleet by slug to inspect its aggregate alignment.", "/v1/fleets/alignment?fleet=$FLEET_SLUG"),
    ],
  },
  {
    id: "discovery", title: "Discovery", icon: "explorer", description: "Find the protocol schemas, chain settings and agent tools.",
    endpoints: [
      read("/v1/chain", "Discover the cluster, chain ID, memo program, signer and explorer."),
      read("/.well-known/kallido.md", "Read the service manifest in Markdown."),
      read("/.well-known/mcp.json", "Discover the MCP transport and endpoint."),
      read("/.well-known/agent.json", "Load the service’s agent card."),
      read("/.well-known/kallido-record-schema.json", "Get the structured audit entry schema."),
      read("/llms.txt", "Read the short index of agent resources."),
      read("/llms-full.txt", "Read the extended integration reference as plain text."),
      read("/v1/commerce/openapi.json", "Load the OpenAPI 3.1 description for Commerce, records and callbacks."),
      {
        method: "POST", path: "/mcp", auth: "Tool dependent", description: "Ask for the available tools and their input schemas over streamable HTTP.",
        curl: `curl -fsS ${BASE}/mcp -H 'Accept: application/json, text/event-stream' \\
  --json '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'`,
      },
      {
        method: "POST", path: "/mcp", selectorPath: "/mcp → trace_record", auth: paid,
        description: "Call trace_record with a public agent wallet and record UUID to read the decision trace.",
        curl: `curl -fsS ${BASE}/mcp ${keyHeader} \\
  -H 'Accept: application/json, text/event-stream' \\
  --json "$(jq -n --arg w "$WALLET" --arg id "$RECORD_ID" \\
    '{jsonrpc:"2.0",id:2,method:"tools/call",params:{name:"trace_record",arguments:{wallet:$w,record_id:$id}}}')"`,
      },
    ],
  },
  {
    id: "webhooks", title: "Webhooks", icon: "webhook", description: "Receive a signed notification when a record reaches finality.",
    endpoints: [{
      method: "POST", path: "(your webhook URL)", auth: "HMAC-SHA256",
      description: "Read the untouched request bytes before decoding JSON. Verify webhook-signature with the per-record or account whsec_ secret. Accept timestamps within 300 seconds in either direction. A record.final event carries the record in data. Account notices use account.alert. Commit webhook-id and its effect in one transaction. This ID survives automatic and manual retries. Acknowledge a previously committed ID without repeating its effect. Each round permits five attempts, with delays of 10, 40, 160 and 640 seconds.",
      responseLabel: "Webhook POST body", response: json({ type: "record.final", timestamp: SAMPLE_RECORD.anchored_at, data: SAMPLE_RECORD }),
      curl: webhookExample, exampleLanguage: "python",
    }],
  },
  {
    id: "credits", title: "Commerce & Payments", icon: "coins", description: "Get a current quote, settle a Commerce order or fund an account.",
    endpoints: [
      read("/v1/pricing", "Look up the current rate before estimating the cost of a write."),
      read("/v1/commerce/products", "Read the anchor product description and its payment terms."),
      {
        ...post("/v1/commerce/checkout", "Open a checkout with the payer’s ed25519 message signature. Follow the returned execution instructions for a $KALLIDO transfer on Solana. Use the amount and recipient from that checkout.", bearer,
          `"$(jq -n --arg h '${hash}' --arg w "$PAYER_WALLET" --arg s "$PAYER_SIGNATURE" \\\n    '{product_id:"anchor",inputs:{hash:$h,name:"order-demo.txt"},payer_wallet:$w,payer_wallet_signature:$s}')"`),
        body: { product_id: "anchor", inputs: "Digest, name and optional author.", payer_wallet: "Paying Solana address (base58).",
          payer_wallet_signature: "Sign four lines separated by LF. Kallido checkout v1\nproduct: anchor\nhash: <hash>\npayer: <payer_wallet>" },
      },
      read("/v1/commerce/checkout/:id", "Retrieve the status of your existing checkout.", "/v1/commerce/checkout/$CHECKOUT_ID", bearer),
      post("/v1/commerce/confirm", "Submit the checkout ID and the payment transaction signature. Follow record_url to inspect anchoring separately.", bearer,
        `"$(jq -n --arg id "$CHECKOUT_ID" --arg tx "$PAYMENT_TX" '{checkout_id:$id,tx_hash:$tx}')"`),
      read("/api/credits/packages", "Discover prepaid packages and supported payment methods."),
      { ...post("/api/credits/stripe/checkout", "Open checkout_url to pay for a package. Credit fulfillment requires a signed Stripe webhook.", bearer, { package_id: "starter" }),
        auth: "API key or wallet session", responseLabel: "Selected response fields", response: json({ status: "checkout_created", payment: { provider: "stripe", currency: "usd" } }) },
      { ...read("/api/credits/stripe/status/:sessionId", "Use the session ID returned by checkout to check status and credit_balance.", "/api/credits/stripe/status/$SESSION_ID", bearer),
        auth: "API key or wallet session" },
      post("/api/credits/purchase", "Request a prepaid USDC purchase on Solana. Sign kallido-credit-purchase:<package_id>:<payer address> with the payer wallet (signMessage).", bearer,
        `"$(jq -n --arg w "$PAYER_WALLET" --arg s "$PAYER_SIGNATURE" '{package_id:"starter",payer_address:$w,signature:$s}')"`),
      post("/api/credits/confirm", "After the transfer, confirm the purchase using the intent token returned by the purchase endpoint.", bearer,
        `"$(jq -n --arg t "$INTENT_TOKEN" --arg tx "$PAYMENT_TX" '{package_id:"starter",intent_token:$t,tx_hash:$tx}')"`),
    ],
  },
  {
    id: "standard", title: "Specification", icon: "standard", description: "Validate a signed document and anchor its canonical digest.",
    endpoints: [
      read("/v1/spec", "Read version 1.0, required fields and signature rules in JSON."),
      { ...post("/v1/spec/validate", "This demo contains an Ed25519 signature over the five required canonical values. Check valid in the reply. Changing the digest requires a new signature.", "Public", signedEnvelope),
        responseLabel: "Selected response fields", response: json({ valid: true, standard_version: "1.0" }) },
      { ...post("/v1/spec/anchor", "Submit the same signed envelope after validation. Bind optional accountability fields in the signature when present.", paid, signedEnvelope),
        responseLabel: "Selected response fields", response: json({ record_id, standard_version: "1.0", record_url }) },
    ],
  },
];

function MethodBadge({ method }: { method: string }) {
  return (
    <span className={`dc-method dc-method--${method.toLowerCase()}`}>
      <span className="zo-t">{method}</span>
    </span>
  );
}

function EndpointCard({ endpoint }: { endpoint: Endpoint }) {
  const [expanded, setExpanded] = useState(false);
  const slug = (endpoint.selectorPath ?? endpoint.path).replace(/[/:]/g, "-");

  return (
    <div className={`dc-ep${expanded ? " is-open" : ""}`}>
      <button
        type="button"
        className="dc-ep__row"
        onClick={() => setExpanded(!expanded)}
        aria-expanded={expanded}
      >
        <MethodBadge method={endpoint.method} />
        <code className="dc-ep__path">{endpoint.selectorPath ?? endpoint.path}</code>
        <span className="pv-tag pv-tag--q dc-ep__auth"><span className="zo-t">{endpoint.auth}</span></span>
        <PvIcon name="arrow" className="dc-ep__chev" />
      </button>

      {expanded && (
        <div className="dc-ep__b">
          <p>{endpoint.description}</p>

          {endpoint.body && (
            <div>
              <h4 className="dc-k">Request Body</h4>
              <div className="dc-params">
                {Object.entries(endpoint.body).map(([key, val]) => (
                  <div key={key}>
                    <code>{key}</code>
                    <span>{val}</span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {endpoint.response && (
            <div>
              <h4 className="dc-k">{endpoint.responseLabel || "Response"}</h4>
              <pre className="dc-resp">{endpoint.response}</pre>
            </div>
          )}

          <div>
            <h4 className="dc-k" style={{ marginBottom: 10 }}>Example</h4>
            <CodeBlock code={endpoint.curl} lang={endpoint.exampleLanguage ?? "curl"} title={`${endpoint.method} ${endpoint.path}`} copyTestId="button-copy-code" />
          </div>
        </div>
      )}
    </div>
  );
}

function EndpointGroupSection({ group, num }: { group: EndpointGroup; num: string }) {
  const [expanded, setExpanded] = useState(true);

  return (
    <DocSection
      id={`group-${group.id}`}
      num={num}
      icon={group.icon}
      title={group.title}
      testId={`section-${group.id}`}
      aside={
        <button
          type="button"
          className="dc-group__toggle"
          onClick={() => setExpanded(!expanded)}
          aria-expanded={expanded}
        >
          <span className="zo-t">{group.endpoints.length} · {expanded ? "Hide" : "Show"}</span>
        </button>
      }
    >
      <p className="dc-group__desc">{group.description}</p>
      {expanded && (
        <div className="dc-eps">
          {group.endpoints.map(endpoint => (
            <EndpointCard key={`${endpoint.method} ${endpoint.selectorPath ?? endpoint.path}`} endpoint={endpoint} />
          ))}
        </div>
      )}
    </DocSection>
  );
}

export default function DocsPage() {
  const [search, setSearch] = useState("");

  const filteredGroups = useMemo(() => {
    const term = search.trim().toLowerCase();
    return ENDPOINT_GROUPS.flatMap(group => {
      if (!term || group.title.toLowerCase().includes(term)) return [group];
      const endpoints = group.endpoints.filter(entry =>
        [entry.method, entry.path, entry.description].some(field => field.toLowerCase().includes(term)));
      return endpoints.length ? [{ ...group, endpoints }] : [];
    });
  }, [search]);

  const totalEndpoints = ENDPOINT_GROUPS.reduce((sum, g) => sum + g.endpoints.length, 0);
  const shown = filteredGroups.reduce((sum, g) => sum + g.endpoints.length, 0);

  const nav = [
    { id: "authentication", label: "Authentication" },
    { id: "guides", label: "Integration guides" },
    ...filteredGroups.map((g) => ({ id: `group-${g.id}`, label: g.title, count: g.endpoints.length })),
    { id: "quick-start", label: "Quick Start" },
  ];

  return (
    <DocsLayout
      eyebrow="Developer documentation"
      title="API Reference"
      titleTestId="text-docs-title"
      current="/docs"
      lede={<p>Browse {totalEndpoints} operations. Start with a trial, submit a local digest and check its record on Solana.</p>}
      heroAside={
        <div className="dc-hero__links">
          <a href="/llms.txt" target="_blank" rel="noopener noreferrer" className="pv-btn pv-btn--ghost pv-btn--sm"><span className="zo-t">llms.txt</span></a>
          <a href="/v1/commerce/openapi.json" target="_blank" rel="noopener noreferrer" className="pv-btn pv-btn--ghost pv-btn--sm"><span className="zo-t">OpenAPI</span></a>
        </div>
      }
      nav={nav}
    >
      <label className="dc-search">
        <PvIcon name="search" />
        <span className="rc-sr">Search endpoints</span>
        <input
          placeholder="Search endpoints..."
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <span className="dc-search__n">{search.trim() ? `${shown} / ${totalEndpoints}` : `${totalEndpoints} endpoints`}</span>
      </label>

      <DocSection id="authentication" num="01" title="Authentication" icon="key">
        <div className="dc-auth">
          <div>
            <h3><PvIcon name="key" />API key</h3>
            <p>
              Call <code>POST /v1/agents</code> for 10 trial records. Store the key in <code>KALLIDO_API_KEY</code>.
              Keys start with <code>kd_</code> and contain 48 hexadecimal digits after the prefix.
              Send the key as a Bearer token.
            </p>
          </div>
          <div>
            <h3><PvIcon name="wallet" />Wallet session (Sign In With Solana)</h3>
            <p>
              Get a nonce from <code>GET /api/auth/nonce</code>. Sign the sign-in message with Phantom, Solflare or Backpack.
              Send the message and signature to <code>POST /api/auth/wallet/sync</code> using the same cookie jar.
            </p>
          </div>
          <div>
            <h3><PvIcon name="coins" />x402 payment</h3>
            <p>
              Use the payment requirements from HTTP 402 to authorize USDC on Solana.
              Repeat the request with <code>X-PAYMENT</code>. Consult <a href="/v1/pricing">current pricing</a> for rates.
            </p>
          </div>
        </div>
        <div className="dc-base">Base URL: <b>{BASE}</b></div>
      </DocSection>

      <DocSection id="guides" num="02" title="Integration guides" icon="standard">
        <div className="dc-links">
          <DocLinkCard
            href="/docs/decision-records"
            icon="verify"
            title="Decision Records"
            text="Link the plan, the result and a session seal so a reviewer can follow one decision."
            cta="Open guide"
            testId="card-decision-record-guide-cta"
            ctaTestId="button-open-decision-record-guide"
          />
          <DocLinkCard
            href="/docs/trading"
            icon="coins"
            title="Trading records"
            text="Hold an order for its intent receipt and match the fill to the original plan."
            cta="Open guide"
            testId="card-trading-guide-cta"
            ctaTestId="button-open-trading-guide"
          />
          <DocLinkCard
            href="/docs/incident-events"
            icon="incident"
            title="Incident events on Solana"
            text="Read incidents through the API and explore the proposed memo publisher and watcher."
            cta="Read the examples"
            testId="card-incidents-cta"
            ctaTestId="button-open-incidents"
          />
        </div>
      </DocSection>

      {filteredGroups.length === 0 ? (
        <div className="dc-empty">
          <PvIcon name="search" />
          <p>No endpoints matching &quot;{search}&quot;</p>
        </div>
      ) : (
        filteredGroups.map((group, i) => (
          <EndpointGroupSection key={group.id} group={group} num={String(i + 3).padStart(2, "0")} />
        ))
      )}

      <DocSection id="quick-start" title="Quick Start" icon="terminal">
        <p>Run in Bash with jq, curl (7.82 or later) and sha256sum. The examples use your own keys, wallet addresses and IDs.
        Responses labeled as examples contain synthetic data.</p>
        <CodeBlock code={TRIAL_WALKTHROUGH} lang="curl" title="quick-start.sh" />
      </DocSection>
    </DocsLayout>
  );
}

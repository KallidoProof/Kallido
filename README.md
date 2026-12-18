# Kallido

An agent can record its plan before it acts. A reviewer can later check the plan against a SHA-256 hash on Solana and compare its place in the ledger with the entry for the result.

**Intend → Anchor → Act** is the accountability pattern. Kallido records each commitment on Solana. The [Kallido Specification](SPECIFICATION.md) explains what the two entries establish and what evidence to keep at execution time.

1. Write down the proposed action and a stated rationale you can share with a reviewer. Keep private chain-of-thought out of the document.
2. Hash the exact bytes locally. The file stays on your device. Submit the hash with a public name and, optionally, an author and public metadata.
3. Wait for a final intent record before the action. Afterward, anchor the result and link the outcome record to the intent.

In the web app, use `/anchor` to select a local file and `/explorer` to find public entries. The page at `/record/:id` links to the ledger transaction and the downloadable record sheet.

## Quick start

Use Bash, curl and Node.js. Set `BASE` to the origin of a running Kallido instance. Start a trial once to receive an API key and **10 free records**. Choose a unique agent name.

```bash
BASE=http://localhost:5000
curl -fsS "$BASE/v1/agents" -H 'Content-Type: application/json' \
  -d '{"agent_name":"dispatch-agent-demo"}'
```

Keep the response private. Set `KALLIDO_API_KEY` to the returned `api_key`. Create `plan.txt` with the dispatch decision ID and the approved route. Run this command from the file's directory to submit the intent.

```bash
HASH=$(node -e 'const bytes = require("node:fs").readFileSync("plan.txt")
console.log(require("node:crypto").createHash("sha256").update(bytes).digest("hex"))')
curl -fsS "$BASE/v1/records" \
  -H "Authorization: Bearer $KALLIDO_API_KEY" \
  -H 'Content-Type: application/json' \
  -d '{"hash":"'"$HASH"'","name":"plan.txt","metadata":{"type":"alignment_check","actor":"dispatch-agent-demo","action":"dispatch","rationale":"approved route"}}'
curl -fsS "$BASE/v1/records/by-hash/$HASH"
```

HTTP 201 creates a record. HTTP 200 with `existing: true` returns an earlier entry for those bytes. Check its identity and context before using it. Save `record_id` and poll `GET /v1/records/:id` while `status` is `pending`. Stop on `failed`. At `final`, check `chain.cluster`, `chain.tx` and the memo in that transaction. A transaction reference has the form `kdr1:<cluster>:<signature>`.

Use `POST /v1/records/batch` for up to 40 files. Inspect each result. See the [agent guide](docs/agent-integration.md) for linking, polling and recovery.

### Webhooks

Provide a public HTTPS receiver and save the returned webhook secret. A record notification has type `record.final`, an ISO `timestamp` and a `data` object containing the record. Operator notifications use `account.alert`.

Read `webhook-id`, `webhook-timestamp` and `webhook-signature`. Accept Unix seconds within 300 seconds in either direction. Decode the base64 key after `whsec_`. Compute HMAC-SHA256 over the UTF-8 bytes of the ID, a period, the timestamp, a period and the unchanged request body. Compare the base64 result in constant time against a `v1,` signature. Verify before parsing JSON.

Expect up to five attempts with delays of 10, 40, 160 and 640 seconds. Commit the verified webhook ID and the event's effect in one transaction. Manual retries keep the same ID.

### Integration options

- **SDKs** — The [TypeScript](npm-sdk/README.md) and [Python](python-sdk/README.md) clients target 1.1.0. These releases are not yet published. The [GitHub Action](github-action/README.md) is also not yet published.
- **MCP** — Connect over Streamable HTTP at `/mcp`. Begin with `start_trial`, then use `anchor_hash` and `check_record`. Use `review_session` to anchor a structured session entry and `trace_record` to inspect a decision. Call `tools/list` for the exhaustive catalog and argument schemas. [MCP guide](docs/mcp.md)
- **Payments** — Read `GET /v1/pricing` for current rates. [x402](docs/x402.md) takes USDC on Solana per request. Commerce uses $KALLIDO, an SPL token on Solana. For prepaid packs, Stripe is an additional payment option alongside USDC. Start at `POST /api/credits/stripe/checkout` and poll `GET /api/credits/stripe/status/:session_id`. A signed Stripe webhook triggers the credit grant.
- **Public profiles** — Track Record scores range from 0 to 100. Grades are New (0–24), Established (25–49), Proven (50–74) and Exemplary (75–100). See the [calculation](docs/architecture.md#track-record).

## Run your own instance

The service uses Node.js and PostgreSQL. Choose a Solana cluster (mainnet, devnet or a local validator), give the server an operator keypair and fund it with a little SOL: one record costs about 0.000005 SOL. No program deployment is needed; records use the SPL Memo program. Apply the database migrations before starting the app. See [deployment](docs/deployment.md) and [environment variables](docs/environment-variables.md).

[API reference](docs/api-reference.md) · [Release notes](CHANGELOG.md) · [Contributing](CONTRIBUTING.md) · [Security](SECURITY.md)

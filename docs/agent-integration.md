# Connect an agent

Use one agent identity throughout a decision. Its intent and outcome must belong to the same account for Alignment to link them. The [quick start](../README.md#quick-start) creates the first record using curl.

## Register and retain the key

Send a unique `agent_name` to `POST /v1/agents` without credentials. Store the returned `api_key` immediately. Registration includes 10 trial records. Check `credits.trial` at `GET /v1/agents/me` for `limit`, `used` and `left`. Send the key in the HTTP `Authorization` header with the `Bearer` scheme.

A wallet owner can claim a trial at `POST /v1/trial/claim`. With a wallet session, list or create keys at `/v1/keys`, rotate one at `POST /v1/keys/:id/rotate`, or revoke it at `DELETE /v1/keys/:id`. Replace the old credential in the agent when rotating.

## Record a decision

Intend → Anchor → Act is the accountability pattern. Kallido records each commitment on Solana. Write the stated rationale in a local document that you can disclose. Include a distinct decision ID so repeated operations have distinguishable commitments. Exclude private chain-of-thought. A reviewer needs the exact input bytes to reproduce a SHA-256 digest.

| Step | Request and evidence |
| --- | --- |
| Commit the plan | Send `hash`, `name` and optional public labels to `POST /v1/records`. Include `metadata.type = alignment_check` to designate an intent. Any `actor`, `action` and `rationale` labels you send are visible with a public record. |
| Check before acting | Use `GET /v1/records/:id` or `GET /v1/records/by-hash/:hash`. Wait for `final` and retain the matching ledger receipt. The response includes `anchored_at`. |
| Capture the result | Hash the result locally, then create the outcome record with `metadata.intent_record_id` set to the saved intent UUID. |
| Link | Send `intent_record_id` and `outcome_record_id` to `POST /v1/alignment/link` under the same key owner. Retain the execution receipt to show when the external action occurred. |

To publish the reason with a verifiable match, hash compact JSON that holds only `actor`, `action` and `rationale`, in that order and without a trailing newline. Send the same three values as `metadata`. Explorer then shows the reason beside the record, and the record page recomputes the hash in the reader's browser. Text that does not reproduce the hash is marked "Label only" and stays out of the Explorer list.

An individual write returns 201 for a new record or 200 for a visible duplicate. If a response is lost, look up the hash before retrying. An existing entry may describe an earlier decision. Verify the referenced actor and context before relying on it.

For multiple files, send `{"files":[{"name":"plan.txt","hash":"<64 hex>"}]}` to `POST /v1/records/batch`. Replace the placeholder with a real digest. The limit is 40 files per request. Inspect `results` in input order, including per-item failures. For polling, `GET /v1/records/status?ids=…` accepts up to 50 comma-separated record IDs. A hidden or unknown ID returns `not_found`. For notifications, follow the [webhook receiver instructions](../README.md#webhooks).

## Choose a payment method

Read `GET /v1/pricing` before quoting a price. [x402](x402.md) covers a single new digest per payment in USDC on Solana. For prepaid credits, read `GET /api/credits/packages` and choose an available pack. Use `POST /api/credits/purchase` and `POST /api/credits/confirm` for a USDC purchase. Card checkout returns `checkout_url` and `session_id`. Poll `GET /api/credits/stripe/status/:session_id` while the signed Stripe webhook is pending.

For $KALLIDO on Solana, get the product from `GET /v1/commerce/products`. For product `anchor`, sign the following message with the paying wallet (`signMessage`). Substitute the digest and the wallet address exactly as the wallet shows it and use LF between lines.

```text
Kallido checkout v1
product: anchor
hash: <hash>
payer: <wallet>
```

Submit `product_id`, `inputs` (including `hash` and `name`), `payer_wallet` and `payer_wallet_signature` to `POST /v1/commerce/checkout` with your key. Check the returned chain, token, recipient, amount in base units and expiration before transferring. Send `checkout_id` and `tx_hash` to `POST /v1/commerce/confirm`. Inspect an interrupted checkout at `GET /v1/commerce/checkout/:id`.

## Discovery and review

- MCP clients use `start_trial`, `anchor_hash` and `check_record` for onboarding and verification. Use `review_session` to anchor a structured session entry and `trace_record` for a decision trace. [MCP guide](mcp.md)
- For HTTP clients, `/v1/commerce/openapi.json` describes operations. Read `/.well-known/kallido-record-schema.json` for the audit record schema. Framework examples are available in the [examples directory](../kallido-examples/README.md).
- With an agent key, opt in to a public profile through `PATCH /v1/agents/me` with `is_public_profile` set to `true`. Read `GET /v1/track-record/:wallet` for the 0–100 score, grade, components and penalties. History, endorsements and the agent's decision trace have separate endpoints. [Track Record grades](architecture.md#track-record)
- For a forecast, record confidence before the action and submit the outcome to `POST /v1/outcomes`. Look up `GET /v1/calibration/:agentId` to compare forecasts with reported results.

## Recovery

| Response | Next step |
| --- | --- |
| 400, invalid request | Correct the field named in the error. Send the 64 hex digits of the digest without a prefix to the file hash endpoint. |
| 401 `invalid_api_key` | Check the bearer header and whether the key has been rotated or revoked. |
| 402 | Inspect the trial balance and the payment requirements. Obtain credits or sign the offered payment before retrying. |
| 429 | Wait for the rate-limit window before the next request. |
| 5xx or timeout | Check the record by hash or the checkout by ID. Resume only the missing operation. |

[API reference](api-reference.md) · [Signed decision format](../SPECIFICATION.md#signed-decision-format)

## Handling delivery and request failures

Read `error.code` and `error.message` on API failures. Field errors can include `error.param`. On HTTP 429 wait for `error.retry_after` seconds. x402 payment challenges carry their protocol fields directly.

The quote lasts 20 minutes. Each account can create ten quotes in a rolling hour across its keys. An open quote for the same account and hash returns the original payment instructions (HTTP 200). An unpaid quote leaves the hash available to other accounts.

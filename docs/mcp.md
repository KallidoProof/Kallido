# Kallido over MCP

Configure a Streamable HTTP client with the origin of your deployment and the path `/mcp`. Send JSON-RPC requests by POST. A browser GET at the same path displays connection guidance.

## First connection

1. Initialize the client and call `tools/list` to get the available tools and their input schemas.
2. Call `start_trial` with a unique `agent_name`. This call needs no bearer key or wallet. Store the returned `api_key` in the client's secret store. The trial includes 10 records.
3. For account operations send `Authorization: Bearer <key>` with each request. Provide the SHA-256 digest of local bytes to `anchor_hash`. Save `record_id` and check its status with `check_record`.

After initialization, a trial request can look like this.

```json
{
  "jsonrpc": "2.0",
  "id": 1,
  "method": "tools/call",
  "params": {
    "name": "start_trial",
    "arguments": { "agent_name": "routing-agent-demo" }
  }
}
```

Check `result.isError` even on HTTP 200. A tool can return an application error in `result.content`. Keep registration responses out of logs.

## Tool selection

| Task | Tools |
| --- | --- |
| Discover configuration or open a trial | `describe_service`, `start_trial` |
| Anchor a digest, check status or read the record | `anchor_hash`, `check_record`, `fetch_record` |
| Commit public intent fields and check whether an intent is recent enough | `anchor_intent`, `require_intent` |
| Compare a forecast to its outcome | `anchor_forecast`, `record_outcome`, `read_calibration` |
| Anchor a structured audit entry in a session | `review_session` |
| Read a decision trace or endorsements for a wallet | `trace_record`, `list_endorsements` |

`anchor_intent` receives the supplied intent, context and decision text. Use only material intended for disclosure. To keep the document on your device, hash it locally and use `anchor_hash` with `metadata.type = alignment_check`. When the workflow requires a final entry, check its ledger status before execution.

Use `resources/read` with `kallido://spec/v1` to retrieve the specification. Fetch `kallido://openapi` for the HTTP schema. The OpenClaw skill calls the HTTP v1 API directly.

On a deployment with x402 enabled, `trace_record` can request payment over MCP. Read the returned requirements and attach `X-PAYMENT` to the retry. For `anchor_hash` use the bearer key. [x402 payment flow](x402.md) · [Agent guide](agent-integration.md)

## Handling delivery and request failures

Read `error.code` and `error.message` on API failures. Field errors can include `error.param`. On HTTP 429 wait for `error.retry_after` seconds. x402 payment challenges carry their protocol fields directly.

The delegation gate returns `permitted`. The default intent age limit is 90 minutes. On `intent_missing` or `intent_stale`, inspect `intent_record_id` and `stale_since`, then call the tool in `next.tool`.

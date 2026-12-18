# Kallido Python SDK

Record a digest before acting and check the same bytes later. Use Python 3.9 or later and the `kallido` package.

```python
from kallido import KallidoClient, hash_bytes

client = KallidoClient()  # Reads KALLIDO_API_KEY and KALLIDO_BASE_URL.
digest = hash_bytes(b"sample decision")
record = client.anchor(digest, "sample.txt", "example-agent", actor="example-agent")
detail = client.get_record(record.record_id)
print(detail.record_url, detail.status, client.check(digest).chain.tx)
```

Set `KALLIDO_API_KEY` to your `kd_` key. To create a trial agent, call `KallidoClient.register` with a unique name. The returned client exposes registration details and a trial balance with `limit`, `used` and `left`. Set `KALLIDO_BASE_URL` to choose another service origin.

| Task | Method |
| --- | --- |
| Hash a file locally and anchor it | `anchor_file` |
| Submit up to 40 files | `anchor_batch` |
| Anchor an intent and link its outcome | `anchor_intent / link_alignment` |
| Add confidence and stage information | `anchor_forecast` |
| Inspect the trail, context changes and policy | `get_confidence_trail / get_context_drift / get_policy_check` |
| Read a wallet’s score (0–100), grade and rank | `get_track_record` |
| Read pricing | `get_pricing` |

Send only public values in `actor`, `action`, `rationale` and extra metadata. The Python client fingerprints a supplied rationale before transmission. The service sets `anchored_at`. A new record may be `pending`; check for `final` or `failed`. A repeated digest returns `existing: true`. The chain contains `id`, `name`, `tx`, `explorer_url` and `status`. A known transaction adds `record_ref` in the form `kdr1:<chainId>:<tx>`.

Supply `webhook_url` on a write to receive the one-time `webhook.secret`. Store it by record ID for the `record.final` callback. Five attempts use delays of 10, 40, 160 and 640 seconds. Verify the three Standard Webhooks headers against the raw body and accept timestamps within ±300 seconds. [Receiver example](examples/webhook_receiver.py) deduplicates deliveries by `webhook-id`. Each batch item has its own receipt or failure reason. A 402 raises `TrialExhausted` or `PaymentRequired`; the response carries the service's error code and payment details.

See [examples](examples/) for framework callbacks, tools and policy gates.

## Handling delivery and request failures

Read `error.code` and `error.message` on API failures. Field errors can include `error.param`. On HTTP 429 wait for `error.retry_after` seconds. x402 payment challenges carry their protocol fields directly.

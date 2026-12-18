# Kallido TypeScript SDK

Record a digest before acting and check the same bytes later. Use Node.js 20 or later and import from `kallido`.

```typescript
import { KallidoClient, hashString } from "kallido";

const client = new KallidoClient();
const hash = hashString("sample decision");
const row = await client.anchor(hash, "sample.txt", "example-agent", { actor: "example-agent" });
const detail = await client.getRecord(row.record_id);
console.log(detail.record_url, detail.status, (await client.check(hash)).chain.tx);
```

Set `KALLIDO_API_KEY` to your `kd_` key. To create a trial agent, call `KallidoClient.register` with a unique name and await the result. The returned client exposes registration details and a trial balance with `limit`, `used` and `left`. Set `KALLIDO_BASE_URL` to choose another service origin.

| Task | Method |
| --- | --- |
| Hash a file locally and anchor it | `anchorFile` |
| Submit up to 40 files | `anchorBatch` |
| Anchor an intent and link its outcome | `anchorIntent / linkAlignment` |
| Add confidence and stage information | `anchorForecast` |
| Inspect the trail, context changes and policy | `getConfidenceTrail / getContextDrift / getPolicyCheck` |
| Read a wallet’s score (0–100), grade and rank | `getTrackRecord` |
| Read pricing | `getPricing` |

Send only public values in `actor`, `action`, `rationale` and extra metadata. The JavaScript client sends the supplied metadata values. The service sets `anchored_at`. A new record may be `pending`; check for `final` or `failed`. A repeated digest returns `existing: true`. The chain contains `id`, `name`, `tx`, `explorer_url` and `status`. A known transaction adds `record_ref` in the form `kdr1:<chainId>:<tx>`.

Supply `webhookUrl` on a write to receive the one-time `webhook.secret`. Store it by record ID for the `record.final` callback. Five attempts use delays of 10, 40, 160 and 640 seconds. Verify the three Standard Webhooks headers against the raw body and accept timestamps within ±300 seconds. [Receiver example](examples/webhook-receiver.mjs) deduplicates deliveries by `webhook-id`. Each batch item has its own receipt or failure reason. A 402 raises `TrialExhausted` or `PaymentRequired`; the response carries the service's error code and payment details.

See [examples](examples/) for Vercel generation and streaming middleware.

## Handling delivery and request failures

Read `error.code` and `error.message` on API failures. Field errors can include `error.param`. On HTTP 429 wait for `error.retry_after` seconds. x402 payment challenges carry their protocol fields directly.

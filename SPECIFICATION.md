# Kallido Specification v1.0

A Decision Record lets a reviewer test a specific claim about an action. The claim is that the actor committed to a stated rationale and a proposed action while execution could still be stopped. The reviewer can compare those commitments with evidence of what happened.

## Ordering invariant

**Intend → Anchor → Act.** The intent must enter an independent ledger before the action begins. An outcome record, when used, follows execution.

```text
intent anchor < start of execution ≤ end of execution < outcome anchor
```

The ledger establishes the order of its entries. To establish when an external action took place, the executor must wait for the intent to reach the chosen finality threshold. Keep a receipt from the system that carried out the action, with a reference to that intent. Two ordered entries alone leave the execution time unverified.

## Decision Record

| Field | Meaning |
| --- | --- |
| `actor` | The identifier of the agent responsible for this decision |
| `action` | The proposed operation, or the result on the outcome side |
| `rationale` | A stated rationale suitable for disclosure |
| `anchored_at` | Time supplied by the service when reading a record |

Prepare the intent document locally. Include the target, the relevant constraint or authorization and an identifier for this particular decision. Keep secrets and private chain-of-thought out of it. Retain the exact bytes so a reviewer can reproduce the hash. Even a change in line endings changes the commitment.

In the hash API, the first three fields are optional public labels in `metadata`. Keep the full document local. Put any facts that must be bound to the digest inside the document before hashing it. The memo can also publish `name` and `author`. A self-selected label alone cannot establish identity.

## Requirements for an implementation

An implementation must support four operations. They describe capabilities and can have different names on different ledgers.

| Operation | Required behavior |
| --- | --- |
| Anchor | Hash the content locally with SHA-256. Commit the digest to a ledger outside the actor's control. Preserve the first entry, its ledger time and a stable identifier. |
| Verify | Allow anyone to resolve a public identifier, check finality and match the digest against the original bytes. |
| Compare | Use ledger evidence to decide which of two entries came first. Report an unknown order if the evidence cannot resolve a tie. |
| Link | Associate an outcome with its intent. Make the relationship queryable and immutable so a reviewer can follow the pair. |

An executor must stop if the required intent is missing, unresolved or inconsistent with the planned action. A reviewer must check the ledger, the digest and the identity evidence independently. A match says nothing about the accuracy of the rationale or whether the action was authorized.

## Solana implementation

Kallido uses a UUID as `record_id`. When the transaction is known, `record_ref` identifies it as `kdr1:<cluster>:<signature>`, where the cluster is `mainnet`, `devnet` or `localnet`. Open that transaction on the indicated cluster and find the SPL Memo `kallido:v1:<digest>`, optionally followed by `|name:…|author:…`. The memo must be signed by the Kallido operator key published at `GET /v1/chain`. The HTTP field `anchored_at` comes from the service's creation time. Use the transaction's slot and block time for ledger evidence.

Slots order entries: a lower slot was recorded first. Two entries in one slot are ordered by their position in the block. Solana keeps no index from digest to transaction, so the service stores the signature; anyone can still confirm the memo through any RPC node or explorer. The HTTP Alignment service associates an intent with its outcome by record ID.

For an HTTP intent, set `metadata.type` to `alignment_check`. Put `metadata.intent_record_id` on the outcome. Submit both IDs to `POST /v1/alignment/link`. To claim ledger order, compare the slots of the two transactions. A session seal (`metadata.type = session_seal`) marks a session and cannot substitute for an intent.

## Signed decision format

The signed format binds two content hashes and an agent identifier to a key. This is a separate operation from anchoring a file hash at `POST /v1/records`. The signature is required for this format.

| Required field | Encoding |
| --- | --- |
| `version` | The string `1.0` |
| `agent_id` | A nonempty, persistent identifier |
| `instruction_hash` | SHA-256 of the disclosable intent document, prefixed with `sha256:` |
| `action_hash` | SHA-256 of the action bytes, with the same prefix |
| `timestamp` | ISO 8601 UTC time supplied by the signer |
| `public_key` | `ed25519:` followed by 32 bytes in hex, or `ecdsa:` followed by a compressed or uncompressed secp256k1 key in hex |
| `signature` | `hex:` followed by the signature bytes in hex |

Use 64 lowercase hex digits for each digest. Exclude the pipe character and ASCII control characters from the identifier and optional strings. Preserve the exact timestamp spelling when verifying.

### Bytes to sign

Join these five values in order with a single pipe between adjacent values.

```text
version|agent_id|instruction_hash|action_hash|timestamp
```

If any of `action_type`, `post_id`, `target_author`, `session_id` or `metadata` is present, append all five slots in the order below. An absent field occupies an empty slot.

```text
|action_type|post_id|target_author|session_id|metadata_digest
```

For present metadata, sort object keys recursively, preserve array order and serialize as compact JSON using JavaScript string and number encoding. Hash the UTF-8 serialization with SHA-256 and put the bare lowercase hex digest in the final slot. Even `{}` triggers the extended form. An optional `chain_anchor` is outside the signed bytes.

Sign the UTF-8 message directly for Ed25519. For secp256k1, use ECDSA with SHA-256 and a DER-encoded signature. The SHA-256 digest of the complete message is `canonical_hash`. Keep the original signed envelope and check the public key against an independently known key for the actor.

### Local signing example

This Node.js example generates a temporary Ed25519 key and prints the signed fields. The sample decision and key are for demonstration.

```js
import { createHash, generateKeyPairSync, sign } from "node:crypto";

const digest = bytes => "sha256:" + createHash("sha256").update(bytes).digest("hex");
const { publicKey, privateKey } = generateKeyPairSync("ed25519");
const fields = {
  version: "1.0",
  agent_id: "dispatch-agent-demo",
  instruction_hash: digest("Route B is approved for this shipment."),
  action_hash: digest("Dispatch on route B."),
  timestamp: new Date().toISOString()
};
const message = Buffer.from(Object.values(fields).join("|"), "utf8");
const rawKey = Buffer.from(publicKey.export({ format: "jwk" }).x, "base64url");
console.log(JSON.stringify({
  ...fields,
  public_key: "ed25519:" + rawKey.toString("hex"),
  signature: "hex:" + sign(null, message, privateKey).toString("hex")
}));
```

### Validation and anchoring

`GET /v1/spec` describes the signed fields in JSON. `/standard` is the HTML overview. Send JSON with the signed fields nested under `record`, for example `{"record": {…}}`. The stored media type is `application/vnd.kallido.record+json`. The response identifies the configured Solana cluster (`mainnet`, `devnet` or `localnet`) in `chain_anchor.network`.

1. Send the signed fields in the request envelope to `POST /v1/spec/validate`. Inspect `valid` even on HTTP 200. Compare `canonical_hash` with your local digest.
2. Use `POST /v1/spec/anchor` to submit the same envelope with a bearer key or a supported x402 payment.
3. Retrieve the returned ID at `GET /v1/records/:id`. Independently verify that the final ledger entry contains the digest of the signed message.

Validation checks the signature under the supplied key. The signer's timestamp remains a claim. To check the ordering invariant, use the intent entry and the execution receipt.

[Agent integration](docs/agent-integration.md) · [Ledger and finality](docs/architecture.md)

## Handling delivery and request failures

Read `error.code` and `error.message` on API failures. Field errors can include `error.param`. On HTTP 429 wait for `error.retry_after` seconds. x402 payment challenges carry their protocol fields directly.

The quote lasts 20 minutes. Each account can create ten quotes in a rolling hour across its keys. An open quote for the same account and hash returns the original payment instructions (HTTP 200). An unpaid quote leaves the hash available to other accounts.

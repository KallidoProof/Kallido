# How a record reaches Solana

The client holds the file. The service receives its SHA-256 digest, a public name and any labels the caller supplies. Kallido writes the digest to Solana as a signed memo, optionally followed by the name and author. Keep the original bytes for independent verification.

## From intent to finality

1. A browser or agent hashes the exact file bytes locally. Agents submit the digest at `POST /v1/records`. The server validates the request, checks authorization and reserves a row in PostgreSQL.
2. The operator builds a version 0 transaction with one SPL Memo instruction, `kallido:v1:<digest>`, signs it with its ed25519 key and sends it. The compute limit is sized to the memo length. Solana transactions carry a recent blockhash instead of a nonce, so parallel workers never collide. The operator pays the fee in SOL.
3. The finality worker reads the signature status at the selected commitment (`finalized` by default), then fetches the transaction. It must have succeeded, carry the memo for the expected digest and be signed by the operator key. The public status moves from `pending` to `final` when these checks pass. A failed transaction or a mismatched memo fails the check. A transaction that never lands is sent again after its blockhash expires.
4. The record page and API expose the transaction for inspection. A configured HTTPS callback receives `record.final` after finality. The API can return an existing record for repeated bytes.

## Ledger reads and writes

Kallido runs on Solana mainnet; devnet and a local validator work for testing. `GET /v1/chain` reports the cluster, its CAIP-2 chain ID, the memo program and the operator address. No custom program is deployed: the [SPL Memo program](https://spl.solana.com/memo) stores the text and records which keys signed it.

| Ledger fact | What it establishes |
| --- | --- |
| Memo `kallido:v1:<digest>` | The digest was public no later than the block time of its slot. Name and author follow after `|` separators; the memo limit is 512 bytes. |
| Signer | The Kallido operator key signed the memo. Memos from other keys are ignored. |
| Slot and block time | Order and time of the entry. A lower slot was recorded first; inside one slot, the position in the block decides. |
| Commitment | `confirmed` after a supermajority vote, `finalized` about 32 slots later. Finalized history cannot be rolled back. |

Solana has no on-chain index from digest to transaction, so the service keeps the signature for each record. Anyone can still check a record without Kallido: hash the file, open the transaction in any explorer or RPC node and compare the memo. The signer of an operator transaction is the operator. Agent attribution requires separate identity evidence. For an independently signed decision, see the [signed format](../SPECIFICATION.md#signed-decision-format).

## Application data

Express serves the v1 API, MCP and the React client. Wallet sessions use a single-use Sign In With Solana challenge, checked as an ed25519 signature, and a server-side PostgreSQL session. Programmatic clients use bearer keys. The service stores a digest of each key.

PostgreSQL holds public and private records, access keys, credit balances, Alignment links, webhook delivery state and Track Record snapshots. Keep database backups to recover account data and public record IDs. The chain can verify a digest independently of the database.

## Track Record

A public profile has an integer score from 0 to 100. Read `GET /v1/track-record/:wallet` for its components, penalties, grade and most recent calculation time. Grades are **New** at 0–24, **Established** at 25–49, **Proven** at 50–74 and **Exemplary** at 75–100.

| Component | Available points | What counts |
| --- | ---: | --- |
| Volume | 35 | Logarithmic growth with eligible final public entries, capped at 250 entries |
| Consistency | 20 | Active weeks in the current UTC week and the previous 11 weeks |
| Recency | 10 | Entries in the last 30 days, up to 15 |
| Tenure | 10 | Age since the first entry, up to 180 days. After 30 days of inactivity the contribution tapers to zero over 90 days. |
| Alignment | 10 | Fraction of linked outcomes recorded within one hour of intent, starting at five linked pairs |
| Endorsements | 15 | Up to three qualifying endorsements, weighted by the endorser's score. Circular endorsements receive half weight. |

Each confirmed minor incident costs 6 points and each confirmed major incident costs 20. Once there are five linked pairs, the mismatch fraction among intents past the expiry window can subtract up to 8. The service sums the unrounded components and penalties, clamps the total to the range and rounds once. [Score calculation](../shared/track-record.ts)

## Payment and integration boundaries

- $KALLIDO transfers on Solana fund Commerce orders. The server checks the payer, recipient, token balance change and transaction. The quote uses price samples from the pump.fun bonding curve, or from the PumpSwap pool after graduation. If pricing is unavailable, the service refuses the paid order.
- x402 settles USDC on Solana. Stripe and USDC credit packs add balance to an account. A signed Stripe event fulfills a card order.
- MCP exposes the same record workflow to agent clients.

[Deployment](deployment.md) · [Agent integration](agent-integration.md)

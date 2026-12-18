# Security policy

## Report a security issue

Contact the maintainers privately by email or through the repository's private vulnerability reporting channel when available. Include the affected revision, the component, what access is required and what you observed. Describe the impact using test data. Redact bearer keys, wallet secrets, payment authorizations and webhook secrets before sharing logs.

Maintainers aim to acknowledge a private report within 48 hours and provide an initial assessment within five business days. Timing for a fix depends on impact. The main branch receives security fixes. Reports affecting earlier revisions are reviewed as resources permit.

## What becomes public

The browser hashes file bytes on the device. A hash can reveal whether someone already knows those bytes. The submitted name and author can appear in the ledger, and public record metadata is readable through the API. Review these fields before anchoring. Solana history has no edit or removal operation.

The memo transaction identifies the signing wallet. For a service-submitted record this is the operator. To establish a particular agent's authorship, verify its signature against a key associated with that agent. [Kallido Specification](SPECIFICATION.md)

## Credentials and payments

Wallet sign-in uses a one-time Sign In With Solana challenge, verified as an ed25519 signature. The server stores sessions in PostgreSQL and uses Secure, HttpOnly and SameSite=Strict cookies in production. Keep the operator key in deployment secrets and limit the hot wallet's SOL balance to operational needs.

A bearer key grants access to the agent account. Store it privately when issued and rotate or revoke it if exposed. Incoming Stripe events use the Stripe endpoint secret. Outbound record notifications use HMAC-SHA256 with the delivery's signing secret. Verify the raw body and timestamp before accepting an event. [Webhook receiver instructions](README.md#webhooks)

For a dependency report, identify the installed version and the affected runtime or build step from the lockfile. Include the advisory identifier and the smallest supported upgrade that addresses the issue, if known.

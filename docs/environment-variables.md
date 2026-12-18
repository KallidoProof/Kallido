# Runtime configuration

Load server settings from the process environment. The [example configuration](../.env.example) lists names for a test deployment. Values beginning with `VITE_` become public during the client build.

## Database, origin and access

| Setting | Use |
| --- | --- |
| `DATABASE_URL` | PostgreSQL connection string used by the app and migrations |
| `SESSION_SECRET` | Random signing secret for session cookies. Supply at least 32 characters. |
| `WEBHOOK_SIGNING_SECRET` | Signing key for operator `account.alert` messages. Use `whsec_` followed by 32 random bytes encoded in base64. Without it, alerts are sent unsigned |
| `PUBLIC_BASE_URL` | Public origin used in wallet sign-in. Production needs a configured origin. |
| `KALLIDO_ALLOWED_ORIGINS` | Additional wallet sign-in origins, separated by commas |
| `TRUST_PROXY_HOPS` | Count of reverse proxies in front of Express. Use 0 for direct traffic. The default is 1. |
| `PORT`, `NODE_ENV` | Listening port (default 5000) and runtime mode. Set `NODE_ENV=production` on the deployed service. |
| `ADMIN_WALLETS` | Comma-separated Solana addresses granted administrator access. Addresses are case-sensitive. |

## Network and finality

| Setting | Use |
| --- | --- |
| `SOLANA_CLUSTER` | `mainnet` (default), `devnet` or `localnet` |
| `SOLANA_RPC_URL` | Server RPC endpoint. Defaults to the public endpoint of the cluster, which is rate-limited; use a dedicated provider in production. |
| `SOLANA_PUBLIC_RPC_URL` | Credential-free RPC advertised to wallets by `GET /v1/chain` |
| `SOLANA_EXPLORER_URL` | Explorer origin. Default `https://explorer.solana.com`; transaction links add the cluster parameter. |
| `KALLIDO_OPERATOR_SECRET_KEY` | Server-only ed25519 keypair that signs record memos: base58, or the JSON byte array written by `solana-keygen`. Fund its address with SOL. |
| `SOLANA_COMMITMENT` | `finalized` (default) or `confirmed`: the commitment a record needs before it is reported final |
| `SOLANA_FINALITY_POLL_MS` | Time between finality checks in milliseconds. Default 3,000, minimum 1,000. |
| `SOLANA_REBROADCAST_AFTER_MS` | A record whose transaction is still unknown after this time is sent again with a fresh blockhash. Default 120,000. |
| `SOLANA_PRIORITY_MICROLAMPORTS` | Optional priority fee per compute unit. The compute limit is sized to the memo, so the extra cost stays small. |
| `KALLIDO_LOW_BALANCE_SOL` | Operator balance at which health starts reporting low funds. Default 0.05 SOL. |

## Payment settings

| Setting | Use |
| --- | --- |
| `KALLIDO_MINT`, `KALLIDO_TREASURY_ADDRESS` | $KALLIDO mint and the wallet that receives $KALLIDO payments. Use a treasury separate from the operator. Token-2022 and classic SPL mints both work. |
| `KALLIDO_PRICE_MODE`, `KALLIDO_FIXED_USD` | `pump` reads the pump.fun bonding curve (and the PumpSwap pool after graduation); `fixed` uses an explicit USD value per token for testing. |
| `KALLIDO_PUMPSWAP_POOL` | PumpSwap pool address, required once the token has left the bonding curve |
| `KALLIDO_TWAP_WINDOW_MS`, `KALLIDO_TWAP_SAMPLE_MS`, `KALLIDO_TWAP_MIN_SAMPLES` | Median price window, sampling interval and minimum count. Defaults are 30 minutes, 60 seconds and five samples. SOL/USD comes from CoinGecko. |
| `KALLIDO_PRICE_TOLERANCE` | Fraction of quote underpayment allowed. Default 0.1, maximum 0.5. |
| `X402_PAY_TO`, `X402_NETWORK`, `X402_FACILITATOR_URL` | Enable x402 with the USDC recipient, payment network and facilitator. Mainnet is `solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp`. Clients must inspect each challenge. |
| `X402_NETWORK_LABEL`, `X402_PRICE_USD` | Display values for payment hints, e.g. `Solana (solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp)`. Read `GET /v1/pricing` for the service rate. |
| `USDC_MINT` | Override of the USDC mint used for prepaid purchases. Defaults to Circle's USDC for the selected cluster. |
| `STRIPE_SECRET_KEY` | Server key for creating card checkout sessions. The Stripe option is disabled without it. |
| `STRIPE_WEBHOOK_SECRET` | Stripe endpoint secret for verifying signed requests to `/api/webhooks/stripe` |

## Monitoring and public content

Use `SENTRY_DSN` for server errors and `VITE_SENTRY_DSN` for browser errors. Separate optional alert destinations include `TX_ALERT_WEBHOOK_URL`, `RL_FAIL_OPEN_ALERT_WEBHOOK_URL` and `INCIDENT_QUEUE_ALERT_WEBHOOK_URL`. Treat those URLs as secrets.

`KALLIDO_REFERENCE_AGENT_WALLET` selects a public profile for reference metrics. Leave it unset when you have no public agent to feature.

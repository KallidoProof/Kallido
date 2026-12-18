# Deploy Kallido

Provision Node.js 22 LTS, npm and PostgreSQL. The application uses a TCP driver for loopback database hosts and the Neon WebSocket driver for remote hosts. Choose a database reachable by both the application and its PostgreSQL session store.

## Prepare the deployment

1. Create a database and give the migration role permission to create tables and indexes. Set its connection string in `DATABASE_URL`.
2. Generate separate random values for `SESSION_SECRET` and `WEBHOOK_SIGNING_SECRET`. Set `PUBLIC_BASE_URL` to the externally visible HTTPS origin. Set `TRUST_PROXY_HOPS` to the proxy count on the actual request path.
3. Select `SOLANA_CLUSTER`: `devnet` for testing, `mainnet` for production. Point `SOLANA_RPC_URL` at a dedicated RPC provider; the public endpoints are rate-limited. Nothing has to be deployed on-chain: records are memos of the SPL Memo program.
4. Store the operator keypair in `KALLIDO_OPERATOR_SECRET_KEY` (base58 or the JSON byte array that `solana-keygen` writes) in server secrets only. Check the operator address in `GET /v1/chain` and fund it with SOL: one record costs about 0.000005 SOL plus any priority fee.
5. Configure only the payment methods you intend to offer: `$KALLIDO` (`KALLIDO_MINT`, `KALLIDO_TREASURY_ADDRESS`), x402 USDC (`X402_PAY_TO`) and Stripe. [Environment variables](environment-variables.md)

## Install, migrate and start

Run the following from the repository root with the deployment environment already loaded. Install development dependencies in the build environment for Vite, TypeScript and Drizzle. Take a database backup before migrating an existing instance.

```sh
npm ci --include=dev
npx --no-install drizzle-kit migrate
npm run build
```

Run one migration job per deployment. Keep `dist` and the runtime dependencies together. Start the server with `NODE_ENV=production` and `node dist/index.js`. It serves the compiled client and API on `PORT` (5000 unless configured). Terminate HTTPS at the reverse proxy and forward the original scheme and client address through the proxy chain configured for Express.

## Check the running instance

- Request `GET /v1/health`. Inspect the database and operator status. Review application logs if health reports degradation.
- Read `GET /v1/chain` and compare its cluster, chain ID, public RPC and explorer with your intended network. Never publish a private provider credential in a wallet RPC URL.
- On devnet, run the [quick start](../README.md#quick-start) with fresh sample bytes. Keep the record ID, wait for `final`, then open the transaction in Solana Explorer and read the memo.
- For Stripe, register `/api/webhooks/stripe` for `checkout.session.completed` and load the endpoint's signing secret. Verify fulfillment with a test purchase before enabling card checkout.

For an upgrade, apply new migrations to a database copy first. Check an existing record, a new record and sign-in against that copy. Apply the same migrations to production, restart with the new build and recheck health.

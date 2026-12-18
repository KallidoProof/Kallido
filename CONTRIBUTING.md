# Contribute to Kallido

## Run the application locally

Use a feature branch and a separate PostgreSQL database for development. Load `DATABASE_URL`, `SESSION_SECRET` and your local origin into the environment before starting the server. Use the testnet configuration for work that needs real ledger entries. [Configuration reference](docs/environment-variables.md)

Run these commands from the repository root.

```sh
npm ci
npx --no-install drizzle-kit migrate
npm run dev
```

In PowerShell, set `$env:NODE_ENV = 'development'` and use `npx --no-install tsx server/index.ts` for the last step. Set `TZ=UTC` for time-sensitive tests and use a test database in UTC.

## Make a change

- Implement request handlers in `server/routes/`. Validate inputs with Zod, keep database access in Drizzle where applicable and include a migration for schema changes in `shared/schema.ts`.
- Place React pages in `client/src/pages/` and register routes in `client/src/App.tsx`. Use the existing UI primitives and keep selectors for interactive controls stable.
- Keep network selection, wallet signing and server-side anchoring in their respective modules. [Architecture](docs/architecture.md)
- For changes to an agent operation, update its HTTP or MCP schema, discovery text and examples alongside the implementation. Keep the documented input, status codes and retry behavior consistent.

## Submit for review

Use a descriptive branch name and focused English commits. Run `npm run check` and the tests covering the behavior you changed. Integration tests need a running app and test database. For a UI change, check the page on desktop and mobile.

In the pull request, explain the observable change, link the related issue and include the checks you ran. For a public bug report, include a minimal example and the version that showed the problem. Report sensitive issues privately. [Security policy](SECURITY.md) · [Code of conduct](CODE_OF_CONDUCT.md)

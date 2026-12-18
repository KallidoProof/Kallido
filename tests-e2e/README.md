# Browser checks

From the repository root, run `npx playwright test` with Chromium, Firefox and WebKit
available. The default configuration reuses port 5000 or starts the development server.
For a running server and installed Chrome, use `npx playwright test -c playwright.local.config.ts`.
Filter by file or add `--headed` or `--ui` for interactive review. For example,
`npx playwright test tests-e2e/example.spec.ts --headed` opens the rankings check.

## Data and environment

Use a disposable test database. Set `DATABASE_URL`, `SESSION_SECRET`, `ADMIN_WALLETS` and
`PLAYWRIGHT_BASE_URL` to match the server. Use UTC for Node and PostgreSQL. Run the
ranking refresh checks with one worker because the admin endpoint updates all public
accounts. Set `TRACK_RECORD_SCREENSHOTS` to capture profile and ranking views at two widths.

- `support/agent.ts` creates a public account and a signed browser session for each scenario.
  The fixture removes its outcomes, records, scores and session after use.
- `track-record.spec.ts` checks the profile cache, daily snapshots and ranking refresh.
  `calibration.spec.ts` checks confirmation, outcome reporting and a second tab receiving
  a visibility event after its cache expires.
- `cross-tab-compare.spec.ts` isolates browser storage in separate contexts.
  The trial, campaign and wallet flows use intercepted replies.
- `support/navigation.ts` holds keyboard and layout helpers. The public document checks
  use HTTP responses and compare published links with browser destinations.
- `status-colors.spec.ts` imports the development stylesheet to check the full palette.
  Use the Vite server for this suite.

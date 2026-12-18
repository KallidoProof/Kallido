import * as Sentry from "@sentry/react";
import { createRoot } from "react-dom/client";
import App from "./App";
import "./index.css";
import "./styles/kallido.css";
import { logger } from './lib/logger';

const sentryDsn = import.meta.env.VITE_SENTRY_DSN as string | undefined;
if (sentryDsn) {
  Sentry.init({
    dsn: sentryDsn,
    environment: import.meta.env.MODE,

    sampleRate: 1.0,

    tracesSampleRate: 0,

    integrations: [],

    initialScope: {
      tags: {
        service: "kallido-web",
        runtime: "browser",
      },
    },
  });
}

import { startWalletDiscovery } from './lib/solanaWallet';
startWalletDiscovery();

const root = document.getElementById("root")!;

createRoot(root).render(
  <Sentry.ErrorBoundary
    fallback={({ error, resetError }) => (
      <div style={{ padding: "2rem", fontFamily: "sans-serif" }}>
        <h2>Something went wrong</h2>
        <p style={{ color: "#666", marginBottom: "1rem" }}>
          {error instanceof Error ? error.message : "An unexpected error occurred."}
        </p>
        <button onClick={resetError} style={{ padding: "0.5rem 1rem", cursor: "pointer" }}>
          Try again
        </button>
      </div>
    )}
  >
    <App />
  </Sentry.ErrorBoundary>
);

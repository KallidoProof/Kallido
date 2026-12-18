import { sendError } from "./http-error";
import { FLAT_PRICE_USD } from "./pricing";
import { getAcceptedOrigins } from "./walletLogin";
import { trustedProxyHops } from "./proxy";
import { Sentry } from "./instrument";
import express, { type Request, Response, NextFunction } from "express";
import { registerRoutes } from "./routes";
import { setupVite, serveStatic, log } from "./vite";
import { prerenderMiddleware } from "./prerender";
import { 
  globalRateLimiter, 
  healthRateLimiter,
  healthCheck, 
  requestTimeout, 
  setupGracefulShutdown, 
  setupProcessErrorHandlers 
} from "./reliability";
import { startRecordFinalityPoller } from "./finality";
import { ensureRateLimitTable } from "./pgRateLimit";
import { warmCachesFromSnapshots, startTrackRecordRefreshScheduler } from "./trackRecord";
import { startAlignmentMismatchScheduler } from "./alignment-mismatch";
import { requestIdMiddleware, logger } from "./logger";
import { x402PriceConfigWarning, x402NetworkConfigWarning } from "./routes/helpers";
import { conversionOutcomeMiddleware, conversionVisitorMiddleware } from "./conversion-telemetry";
import { initializeStripe } from "./stripe";
import { browserRpcOrigins } from "./solana";
import { runDailyMaintenance, sweepExpiredAcpReservations } from "./maintenance";

setupProcessErrorHandlers();

const app = express();

getAcceptedOrigins();
app.set('trust proxy', trustedProxyHops());

const CSP_HEADER = 
  "default-src 'self'; " +
  "script-src 'self' 'unsafe-inline' 'unsafe-eval' https://cdn.jsdelivr.net https://fonts.googleapis.com; " +
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; " +
  "font-src 'self' https://fonts.gstatic.com; " +
  "img-src 'self' data: blob: https:; " +
  // Record pages re-check a memo against Solana straight from the browser.
  `connect-src 'self' https://*.sentry.io ${browserRpcOrigins().join(" ")}; ` +
  "frame-src 'self'; " +
  "worker-src 'self' blob:;";

app.use((req, res, next) => {
  const isProduction = process.env.NODE_ENV === "production";

  res.setHeader("Content-Security-Policy", CSP_HEADER);

  res.setHeader("X-Frame-Options", "SAMEORIGIN");

  res.setHeader("X-Content-Type-Options", "nosniff");

  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");

  res.setHeader("X-XSS-Protection", "0");

  res.setHeader("Cross-Origin-Opener-Policy", "same-origin-allow-popups");

  if (isProduction) {
    res.setHeader("Strict-Transport-Security", "max-age=63072000; includeSubDomains");
  }

  next();
});

const errorByStatus: Record<number, string> = {
  400: "invalid_request", 401: "authentication_required", 402: "payment_required",
  403: "access_denied", 404: "not_found", 409: "conflict", 413: "payload_too_large",
  429: "rate_limited", 502: "upstream_error", 503: "service_unavailable",
};
const passThroughFields = ["param", "retry_after", "record_id", "next_action", "message_to_sign", "decision_id"] as const;

// Every /v1 error leaves as {"error": {"code", "message", ...}}. Native x402 challenges keep the protocol shape.
app.use("/v1", (req, res, next) => {
  const send = res.json.bind(res);
  res.json = body => {
    if ((req.originalUrl.split("?")[0] === "/v1/health" && res.statusCode === 503) || res.statusCode < 400 || !body || typeof body !== "object") return send(body);
    if (res.statusCode === 402 && body.x402Version) return send(body);
    if (body.error && typeof body.error === "object" && typeof body.error.code === "string") return send(body);
    const supplied = typeof body.error === "string" && /^[a-z][a-z0-9_]*$/i.test(body.error) ? body.error.toLowerCase() : "";
    const code = supplied || errorByStatus[res.statusCode] || "internal_error";
    const error: Record<string, unknown> = { code, message: body.message || code.replace(/_/g, " ") };
    for (const field of passThroughFields) if (body[field] !== undefined) error[field] = body[field];
    return send({ error });
  };
  next();
});

app.use(["/api", "/v1"], (req: Request, res: Response, next: NextFunction) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Expose-Headers", "X-Trial-Remaining, X-Credits-Remaining");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization, X-Payment, X-Api-Key");
  if (req.method === "OPTIONS") {
    res.status(204).end();
    return;
  }
  next();
});

app.use("/mcp", (req: Request, res: Response, next: NextFunction) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization, X-Payment");
  if (req.method === "OPTIONS") {
    res.status(204).end();
    return;
  }
  next();
});

app.use(conversionVisitorMiddleware, conversionOutcomeMiddleware);

// Skip JSON parsing for webhooks to preserve raw body for signature verification
app.use((req, res, next) => {
  if (req.path.startsWith('/api/webhooks/')) {
    next();
  } else {
    express.json({ limit: '100kb' })(req, res, next);
  }
});

app.use(express.urlencoded({ extended: false }));

app.get("/health", healthRateLimiter, healthCheck);
app.get("/v1/health", healthRateLimiter, healthCheck);

app.use(["/api", "/v1"], globalRateLimiter);
app.use(["/api", "/v1"], requestTimeout(30000));

app.use(requestIdMiddleware);

app.use((req, res, next) => {
  const start = Date.now();
  const path = req.path;

  res.on("finish", () => {
    const duration = Date.now() - start;
    if ((path.startsWith("/api/") || path.startsWith("/v1/"))) {
      const logLine = `${req.method} ${path} ${res.statusCode} in ${duration}ms`;
      log(logLine);
    }
  });

  next();
});

(async () => {
  if (!process.env.X402_PAY_TO) {
    logger.warn(
      "X402_PAY_TO is not set — x402 pay-per-request mode is disabled. " +
      "Unauthenticated requests to POST /v1/records and POST /v1/records/batch will return 401 instead of 402. " +
      "Set X402_PAY_TO to the Solana wallet that receives USDC and restart (or update the env var; the server reads it at call time).",
      { config_key: "X402_PAY_TO" },
    );
  }
  if (x402PriceConfigWarning) {
    logger.warn(x402PriceConfigWarning, {
      config_key: "X402_PRICE_USD",
      fallback: `$${FLAT_PRICE_USD} USDC per record`,
    });
  }
  if (x402NetworkConfigWarning) {
    logger.warn(x402NetworkConfigWarning, {
      config_key: "X402_NETWORK_LABEL",
      fallback: "the configured Solana cluster",
    });
  }

  const server = await registerRoutes(app);

  Sentry.setupExpressErrorHandler(app);

  app.use((err: any, _req: Request, res: Response, _next: NextFunction) => {
    const status = err.status || err.statusCode || 500;
    const isProduction = process.env.NODE_ENV === "production";

    logger.error(`Error ${status}: ${err.message}`, { stack: err.stack });

    if (!res.headersSent) {
      const safeMessage =
        status < 500 || !isProduction
          ? err.message || "Internal Server Error"
          : "Internal Server Error";
      sendError(res, status, { message: safeMessage });
    }
  });

  app.use(["/api", "/v1"], (req: Request, res: Response) => {
    sendError(res, 404, { code: "not_found", message: `No API endpoint ${req.method} ${req.originalUrl.split("?")[0]}` });
  });

  app.use(prerenderMiddleware());

  if (app.get("env") === "development") {
    await setupVite(app, server);
  } else {
    serveStatic(app);
  }

  const port = parseInt(process.env.PORT || '5000', 10);

  await ensureRateLimitTable();
  try {
    await initializeStripe();
  } catch (error) {
    logger.error("Stripe initialization failed; non-Stripe payment rails remain available", {
      component: "stripe",
      error: error instanceof Error ? error.message : String(error),
    });
  }

  server.listen({
    port,
    host: "0.0.0.0",
    reusePort: process.platform !== "win32",
  }, () => {
    log(`serving on port ${port}`);
    startRecordFinalityPoller();
    void import("./kallidoPrice").then(({ startKallidoPriceSampler }) => startKallidoPriceSampler());
    void warmCachesFromSnapshots()
      .then(() => startTrackRecordRefreshScheduler())
      .catch((err) => {
        logger.error("Track Record scheduler did not start", { error: err instanceof Error ? err.message : String(err) });
        Sentry.captureException(err, { tags: { component: "track-record-scheduler-startup" } });
      });
    startAlignmentMismatchScheduler();
    runDailyMaintenance().catch((err) => Sentry.captureException(err, { tags: { component: "daily-maintenance" } }));
    setInterval(() => runDailyMaintenance().catch((err) => Sentry.captureException(err, { tags: { component: "daily-maintenance" } })), 24 * 60 * 60 * 1000);
    sweepExpiredAcpReservations().catch((err) => Sentry.captureException(err, { tags: { component: "acp-sweep" } }));
    setInterval(() => sweepExpiredAcpReservations().catch((err) => Sentry.captureException(err, { tags: { component: "acp-sweep" } })), 5 * 60 * 1000);
  });

  setupGracefulShutdown(server);
})();

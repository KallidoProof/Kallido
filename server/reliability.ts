import { sendError } from "./http-error";
import { type Request, type Response, type NextFunction } from "express";
import rateLimit from "express-rate-limit";
import { pool } from "./db";
import { PgRateLimitStore } from "./pgRateLimit";
import { getMetrics, getLatencyPercentiles } from "./metrics";
import { isChainConfigured } from "./blockchain";
import { execSync } from "child_process";
import { logger } from "./logger";
import { buildAgentTrialOnboarding, getClientIp } from "./routes/helpers";
import { Sentry } from "./instrument";
import { getLeaderboardRefreshHealth } from "./alerts";

const ipKeyGenerator = (req: Request) => getClientIp(req);

const LOOPBACK_IPS = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);

const FORCE_RATE_LIMIT_HEADER = "x-test-force-rate-limit";

export function isTestSuiteLoopbackTraffic(req: Request): boolean {
  if (req.headers[FORCE_RATE_LIMIT_HEADER]) return false;
  if (process.env.NODE_ENV === "production") return false;
  return LOOPBACK_IPS.has(getClientIp(req));
}

function isLoopbackRegardlessOfForceHeader(req: Request): boolean {
  if (process.env.NODE_ENV === "production") return false;
  return LOOPBACK_IPS.has(getClientIp(req));
}

const skipForTestSuite = (req: Request) => isTestSuiteLoopbackTraffic(req);

export const globalRateLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 100,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: ipKeyGenerator,
  store: new PgRateLimitStore("global"),
  handler: (_req, res) => sendError(res, 429, { code: "rate_limited", message: "Too many requests, please try again later" }),
  skip: (req) => {
    return req.originalUrl.split("?")[0] === "/v1/commerce/health" || isLoopbackRegardlessOfForceHeader(req);
  },
});

export const healthRateLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 15,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: ipKeyGenerator,
  store: new PgRateLimitStore("health"),
  handler: (_req, res) => sendError(res, 429, { code: "rate_limited", message: "Too many health check requests, please try again later" }),
  skip: skipForTestSuite,
});

export const authRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: ipKeyGenerator,
  store: new PgRateLimitStore("auth"),
  handler: (_req, res) => sendError(res, 429, { code: "rate_limited", message: "Too many authentication attempts, please try again later" }),
  skip: skipForTestSuite,
});

export const paymentRateLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: ipKeyGenerator,
  store: new PgRateLimitStore("payment"),
  handler: (_req, res) => sendError(res, 429, { code: "rate_limited", message: "Too many payment requests, please try again later" }),
  skip: skipForTestSuite,
});

export const apiKeyCreationRateLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: ipKeyGenerator,
  store: new PgRateLimitStore("apikey_create"),
  handler: (_req, res) => sendError(res, 429, { code: "rate_limited", message: "Too many API key operations, please try again later" }),
  skip: skipForTestSuite,
});

export const endorsementIssuanceRateLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 20,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req: any) => (req.walletAddress as string) ?? "unknown",
  skip: (req: any) => !req.walletAddress || isTestSuiteLoopbackTraffic(req),
  store: new PgRateLimitStore("endorse"),
  handler: (_req, res) => sendError(res, 429, { code: "rate_limited", message: "Endorsement rate limit exceeded: max 20 per hour per endorser" }),
});

export const publicReadRateLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 60,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: ipKeyGenerator,
  store: new PgRateLimitStore("pub_read"),
  handler: (_req, res) => sendError(res, 429, { code: "rate_limited", message: "Too many requests, please try again later" }),
  skip: skipForTestSuite,
});

export const incidentReevaluationRateLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 3,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req: any) => String(req.params?.wallet || "unknown").trim(),
  store: new PgRateLimitStore("incident_reevaluate"),
  handler: (_req, res) => sendError(res, 429, {
    code: "rate_limited",
    message: "Incident re-evaluation limit reached for this agent. Please try again later.",
  }),
  skip: skipForTestSuite,
});

export const publicSearchRateLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: ipKeyGenerator,
  store: new PgRateLimitStore("pub_search"),
  handler: (_req, res) => sendError(res, 429, { code: "rate_limited", message: "Too many search requests, please try again later" }),
  skip: skipForTestSuite,
});

export const publicCompareRateLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 20,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: ipKeyGenerator,
  store: new PgRateLimitStore("pub_compare"),
  handler: (_req, res) => sendError(res, 429, { code: "rate_limited", message: "Too many comparison requests, please try again later" }),
  skip: skipForTestSuite,
});

export const publicPdfRateLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 5,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: ipKeyGenerator,
  store: new PgRateLimitStore("pub_pdf"),
  handler: (_req, res) => sendError(res, 429, { code: "rate_limited", message: "Too many PDF requests, please try again later" }),
  skip: skipForTestSuite,
});

export const csvAnonStore = new PgRateLimitStore("pub_csv");

export const calibrationCsvExportRateLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 5,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: ipKeyGenerator,
  store: csvAnonStore,
  handler: (_req, res) => sendError(res, 429, { code: "rate_limited", message: "Too many CSV export requests, please try again later" }),
  skip: skipForTestSuite,
});

export const CSV_OWNER_RL_NAMESPACE = "pub_csv_owner";
export const CSV_OWNER_RL_MAX       = 30;
export const CSV_OWNER_RL_WINDOW_MS = 60_000;

export const publicCalibrationRateLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 20,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: ipKeyGenerator,
  handler: (_req, res) => sendError(res, 429, { code: "rate_limited", message: "Too many calibration requests, please try again later" }),
  skip: skipForTestSuite,
});

export const outcomeSubmitRateLimiter = rateLimit({
  windowMs: 5 * 60 * 1000,
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req: any) => (req.apiKey?.id as string) ?? getClientIp(req),
  handler: (_req, res) => sendError(res, 429, { code: "rate_limited", message: "Outcome submission rate limit exceeded: max 10 per 5 minutes per API key" }),
  store: new PgRateLimitStore("outcome_submit"),
  skip: skipForTestSuite,
});

export const eligibleRecordsIpAnonStore = new PgRateLimitStore("eligible_records_ip");

export const eligibleRecordsIpRateLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: ipKeyGenerator,
  store: eligibleRecordsIpAnonStore,
  handler: (_req, res) => sendError(res, 429, { code: "rate_limited", message: "Too many eligible-records requests, please try again later" }),
  skip: skipForTestSuite,
});

export const eligibleRecordsRateLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req: any) => (req.apiKey?.id as string) ?? getClientIp(req),
  store: new PgRateLimitStore("eligible_records"),
  handler: (_req, res) => sendError(res, 429, { code: "rate_limited", message: "Eligible-records rate limit exceeded: max 30 per minute per API key" }),
  skip: skipForTestSuite,
});

export const publicStatsRateLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: ipKeyGenerator,
  store: new PgRateLimitStore("pub_stats"),
  handler: (_req, res) => sendError(res, 429, { code: "rate_limited", message: "Too many stats requests, please try again later" }),
  skip: skipForTestSuite,
});

let commitSha = "unknown";
try {
  commitSha = execSync("git rev-parse --short HEAD 2>/dev/null").toString().trim() || "unknown";
} catch {}

const deployTimestamp = new Date().toISOString();

const HEALTH_CACHE_TTL_MS = 10_000;
let healthCache: { body: object; status: number; cachedAt: number } | null = null;

export async function healthCheck(_req: Request, res: Response) {
  if (healthCache && Date.now() - healthCache.cachedAt < HEALTH_CACHE_TTL_MS) {
    return res.status(healthCache.status).json(healthCache.body);
  }

  const checks: Record<string, { status: string; latency_ms?: number; error?: string; details?: any }> = {};

  const dbStart = Date.now();
  try {
    await pool.query("SELECT 1");
    checks.database = { status: "ok", latency_ms: Date.now() - dbStart };
  } catch (error) {
    checks.database = { 
      status: "down", 
      latency_ms: Date.now() - dbStart,
      error: error instanceof Error ? error.message : "Connection failed" 
    };
  }

  const { getRpc, getRpcUrl, getOperatorSigner } = await import("./solana");
  const gwStart = Date.now();
  let rpcHost = "unconfigured";
  try { rpcHost = new URL(getRpcUrl()).host; } catch {   }
  try {
    await Promise.race([
      getRpc().getSlot({ commitment: "confirmed" }).send(),
      new Promise((_, rej) => setTimeout(() => rej(new Error("timeout")), 5000)),
    ]);
    checks.blockchain_gateway = { status: "ok", latency_ms: Date.now() - gwStart, details: { url: rpcHost, configured: isChainConfigured() } };
  } catch (error) {
    checks.blockchain_gateway = {
      status: "down",
      latency_ms: Date.now() - gwStart,
      error: error instanceof Error ? error.message : "Unreachable",
      details: { url: rpcHost, configured: isChainConfigured() },
    };
  }

  checks.leaderboard_refresh = getLeaderboardRefreshHealth();

  const operatorSigner = getOperatorSigner();
  if (operatorSigner) {
    try {
      const operator = await operatorSigner;
      const { value: lamports } = await Promise.race([
        getRpc().getBalance(operator.address, { commitment: "confirmed" }).send(),
        new Promise<never>((_, rej) => setTimeout(() => rej(new Error("timeout")), 5000)),
      ]);
      const sol = Number(lamports) / 1e9;
      // One memo record costs 5,000 lamports plus any priority fee; 0.05 SOL covers about 10,000 records.
      const warn = Number(process.env.KALLIDO_LOW_BALANCE_SOL) > 0 ? Number(process.env.KALLIDO_LOW_BALANCE_SOL) : 0.05;
      const crit = warn / 5;
      checks.signer_balance = { status: sol < crit ? "critical_low_balance" : sol < warn ? "low_balance" : "ok" };
    } catch {
      checks.signer_balance = { status: "unknown" };
    }
  }

  const metrics = getMetrics();

  const statuses = Object.values(checks).map(c => c.status);
  const hasCritical = statuses.includes("down") || statuses.includes("critical_low_balance");
  const hasWarning = statuses.includes("low_balance") || statuses.includes("degraded") || statuses.includes("unknown");
  const overallStatus = hasCritical ? "degraded" : hasWarning ? "degraded" : statuses.every(s => s === "ok" || s === "not_configured") ? "healthy" : "degraded";

  const latencyPercentiles = getLatencyPercentiles();
  const failureRate = metrics.transactions.total_failed > 0 
    ? Math.round((metrics.transactions.total_failed / (metrics.transactions.total_success + metrics.transactions.total_failed)) * 10000) / 100
    : 0;

  const httpStatus = overallStatus === "healthy" ? 200 : 503;
  const body = {
    status: overallStatus,
    service: "kallido",
    version: "1.0.0",
    commit: commitSha,
    deployed_at: deployTimestamp,
    uptime_seconds: metrics.uptime_seconds,
    timestamp: new Date().toISOString(),
    checks,
    blockchain_latency: {
      avg_ms: metrics.transactions.avg_latency_ms,
      p95_ms: latencyPercentiles.p95_ms,
      failure_rate: failureRate,
    },
    transactions: metrics.transactions,
    agent_onboarding: buildAgentTrialOnboarding(),
  };

  healthCache = { body, status: httpStatus, cachedAt: Date.now() };

  res.status(httpStatus).json(body);
}

export function requestTimeout(timeoutMs: number = 30000) {
  return (req: Request, res: Response, next: NextFunction) => {
    const timer = setTimeout(() => {
      if (!res.headersSent) {
        sendError(res, 408, { code: "request_timeout", message: "Request timed out" });
      }
    }, timeoutMs);

    res.on("finish", () => clearTimeout(timer));
    res.on("close", () => clearTimeout(timer));

    next();
  };
}

export function setupGracefulShutdown(server: import("http").Server) {
  let isShuttingDown = false;

  const shutdown = (signal: string) => {
    if (isShuttingDown) return;
    isShuttingDown = true;
    logger.info("Graceful shutdown initiated", { component: "reliability", signal });

    server.close(() => {
      logger.info("HTTP server closed", { component: "reliability" });
      pool.end().then(() => {
        logger.info("Database pool closed", { component: "reliability" });
        process.exit(0);
      }).catch(() => {
        process.exit(1);
      });
    });

    setTimeout(() => {
      logger.error("Graceful shutdown timed out, forcing exit", { component: "reliability" });
      process.exit(1);
    }, 10000);
  };

  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));
}

export function setupProcessErrorHandlers() {
  process.on("uncaughtException", (error) => {
    logger.error("Uncaught exception", { component: "reliability", error: error instanceof Error ? error.message : String(error) });
    Sentry.captureException(error, { tags: { source: "uncaughtException" } });
  });

  process.on("unhandledRejection", (reason) => {
    logger.error("Unhandled rejection", { component: "reliability", reason: reason instanceof Error ? reason.message : String(reason) });
    const err = reason instanceof Error ? reason : new Error(String(reason));
    Sentry.captureException(err, { tags: { source: "unhandledRejection" } });
  });
}

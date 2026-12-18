import type { Express } from "express";
import { sendError } from "../http-error";
import { publicReadRateLimiter } from "../reliability";
import { acceptCta } from "../conversion-telemetry";

export function registerConversionRoutes(app: Express) {
  app.get("/api/conversion-visitor", publicReadRateLimiter, (_req, res) => {
    res.setHeader("Cache-Control", "no-store");
    return res.status(204).end();
  });

  app.post("/api/conversion-events", publicReadRateLimiter, (req, res) => {
    if (!acceptCta(req)) return sendError(res, 400, { code: "event_invalid" });
    return res.status(202).json({ ok: true });
  });
}

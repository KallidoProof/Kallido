import type { Response } from "express";

export interface ErrorDetails {
  code?: string;
  message?: string;
  param?: string;
  retry_after?: number;
  [field: string]: unknown;
}

const defaults: Record<number, string> = {
  400: "invalid_request", 401: "authentication_required", 402: "payment_required",
  403: "access_denied", 404: "not_found", 405: "method_not_allowed", 408: "request_timeout",
  409: "conflict", 410: "resource_expired", 413: "payload_too_large", 422: "invalid_request",
  429: "rate_limited", 502: "upstream_error", 503: "service_unavailable",
};

export function sendError(res: Response, status: number, details: ErrorDetails) {
  if (status === 402 && details.x402Version && Array.isArray(details.accepts)) {
    const { code, ...challenge } = details;
    return res.status(status).json({ ...challenge, error: code ?? "payment_required" });
  }
  const code = details.code ?? defaults[status] ?? "internal_error";
  const issueList = details.details ?? details.errors;
  const path = Array.isArray(issueList) && issueList[0]?.path;
  const error = {
    ...details, code, message: details.message || code.replaceAll("_", " "),
    ...(code === "invalid_request" && !details.param && Array.isArray(path) && path.length
      ? { param: path.join(".") } : {}),
  };
  if (code === "rate_limited") {
    const retry = error.retry_after ?? (Number(res.getHeader("Retry-After")) || 60);
    error.retry_after = Math.max(1, Math.ceil(retry));
    res.setHeader("Retry-After", error.retry_after);
  }
  return res.status(status).json({ error });
}

export class RequestFailure extends Error {
  constructor(readonly status: number, readonly details: ErrorDetails) {
    super(details.message ?? details.code);
  }
}

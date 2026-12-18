type Envelope = Record<string, unknown> | null;

export function problemFields(body: Envelope): Record<string, unknown> {
  const value = body?.error;
  return value && typeof value === "object" ? value as Record<string, unknown> : {};
}

export class KallidoError extends Error {
  readonly code?: string;
  readonly param?: string;
  readonly retry_after?: number;
  get retryAfter() { return this.retry_after; }
  constructor(message: string, public statusCode = 0, public response: Envelope = null) {
    super(message);
    this.name = new.target.name;
    const fields = problemFields(response);
    if (typeof fields.code === "string") this.code = fields.code;
    if (typeof fields.param === "string") this.param = fields.param;
    if (typeof fields.retry_after === "number") this.retry_after = fields.retry_after;
  }
}

export class ConflictError extends KallidoError {
  constructor(message = "File already anchored", public recordId = "", body: Envelope = null) {
    super(message, 409, body);
  }
}

export class AuthenticationError extends KallidoError {
  constructor(message = "Invalid or missing API key", body: Envelope = null, statusCode = 401) {
    super(message, statusCode, body);
  }
}

function statusError(status: number, fallback: string) {
  return class extends KallidoError {
    constructor(message = fallback, body: Envelope = null) { super(message, status, body); }
  };
}

export class ValidationError extends statusError(400, "Invalid request data") {}
export class NotFoundError extends statusError(404, "Resource not found") {}
export class RateLimitError extends statusError(429, "Rate limit exceeded") {}
export class ServerError extends KallidoError {
  constructor(message = "Internal server error", statusCode = 500, body: Envelope = null) {
    super(message, statusCode, body);
  }
}
export class PaymentRequired extends KallidoError {}
export class TrialExhausted extends PaymentRequired {}

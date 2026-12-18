import {
  AuthenticationError, ConflictError, NotFoundError, PaymentRequired, KallidoError,
  RateLimitError, ServerError, TrialExhausted, ValidationError, problemFields,
} from "./errors.js";

type Body = Record<string, unknown>;

function responseError(status: number, body: Body | null) {
  const fields = problemFields(body);
  const native = status === 402 && body?.x402Version && Array.isArray(body.accepts);
  const detail = fields.message ?? (native ? body?.message : undefined);
  const message = typeof detail === "string" ? detail : "HTTP " + status;
  switch (status) {
    case 400: return new ValidationError(message, body);
    case 401: case 403: return new AuthenticationError(message, body, status);
    case 402: return fields.code === "trial_exhausted" || (native && body?.error === "trial_exhausted") ? new TrialExhausted(message, status, body) : new PaymentRequired(message, status, body);
    case 404: return new NotFoundError(message, body);
    case 409: return new ConflictError(message, String(fields.record_id ?? ""), body);
    case 429: return new RateLimitError(message, body);
    default: return new (status >= 500 ? ServerError : KallidoError)(message, status, body);
  }
}

export async function requestJson(method: string, url: string, timeout: number, data: Body | undefined, apiKey: string): Promise<Body> {
  const headers: Record<string, string> = { "User-Agent": "kallido-js/1.1.0" };
  if (apiKey) headers.Authorization = "Bearer " + apiKey;
  if (data) headers["Content-Type"] = "application/json";
  for (let attempt = 0; ; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);
    try {
      const response = await fetch(url, { method, headers, body: JSON.stringify(data), signal: controller.signal });
      const body = await response.json().catch(() => null);
      if (response.status < 200 || response.status >= 300) throw responseError(response.status, body);
      if (!body || typeof body !== "object") throw new KallidoError("Unexpected non-JSON response from " + url);
      return body as Body;
    } catch (error) {
      if (error instanceof KallidoError) throw error;
      if (controller.signal.aborted) throw new KallidoError("Request timed out after " + timeout + "ms");
      if (method !== "GET" || attempt > 0) throw new KallidoError("Request failed: " + (error as Error).message);
    } finally {
      clearTimeout(timer);
    }
  }
}

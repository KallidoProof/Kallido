function errorDetails(body: unknown): Record<string, unknown> {
  if (!body || typeof body !== "object" || !("error" in body)) return {};
  const details = body.error;
  return details && typeof details === "object" ? details as Record<string, unknown> : {};
}

export function apiErrorCode(body: unknown): string | undefined {
  const { code } = errorDetails(body);
  return typeof code === "string" ? code : undefined;
}

export function apiErrorMessage(body: unknown): string | undefined {
  const { message } = errorDetails(body);
  return typeof message === "string" ? message : undefined;
}

export function requestErrorMessage(cause: unknown, fallback: string): string {
  if (!(cause instanceof Error)) return fallback;
  const raw = cause.message.replace(/^\d+:\s*/, "");
  try { return apiErrorMessage(JSON.parse(raw)) ?? fallback; }
  catch { return raw || fallback; }
}

import { z } from "zod";

export function isSafeHttpUrl(value: unknown): value is string {
  if (typeof value !== "string" || value.length === 0) return false;
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return false;
  }
  return parsed.protocol === "http:" || parsed.protocol === "https:";
}

export function safeHref(value: unknown): string | null {
  return isSafeHttpUrl(value) ? value : null;
}

export const safeHttpUrlSchema = z
  .string()
  .max(2048)
  .refine(isSafeHttpUrl, {
    message: "URL must use http or https scheme",
  });

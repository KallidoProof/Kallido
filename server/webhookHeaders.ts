import { createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";

export const WEBHOOK_HEADERS = {
  id: "webhook-id", timestamp: "webhook-timestamp", signature: "webhook-signature",
} as const;

export function createWebhookSecret(): string {
  return "whsec_" + randomBytes(32).toString("base64");
}

function signatureBytes(secret: string, id: string, timestamp: string, body: string): Buffer {
  if (!/^whsec_[A-Za-z0-9+/]{43}=$/.test(secret)) throw new Error("Invalid webhook signing secret");
  const key = Buffer.from(secret.slice(6), "base64");
  return createHmac("sha256", key).update(id + "." + timestamp + ".").update(body).digest();
}

export function recordWebhookHeaders(id: string, body: string, secret: string, timestamp = String(Math.floor(Date.now() / 1000))) {
  return {
    [WEBHOOK_HEADERS.id]: id, [WEBHOOK_HEADERS.timestamp]: timestamp,
    [WEBHOOK_HEADERS.signature]: "v1," + signatureBytes(secret, id, timestamp, body).toString("base64"),
  };
}

export function verifyWebhookSignature(body: string, signature: string, timestamp: string, secret: string, id: string) {
  if (!id || !/^\d+$/.test(timestamp) ||
      Math.abs(Math.floor(Date.now() / 1000) - Number(timestamp)) > 300) return { valid: false };
  try {
    const expected = signatureBytes(secret, id, timestamp, body);
    const valid = signature.split(" ").some(candidate => {
      if (!/^v1,[A-Za-z0-9+/]{43}=$/.test(candidate)) return false;
      return timingSafeEqual(expected, Buffer.from(candidate.slice(3), "base64"));
    });
    return { valid };
  } catch {
    return { valid: false };
  }
}

export function alertRequest(data: unknown, deliveryId: string = randomUUID()) {
  const body = JSON.stringify({ type: "account.alert", timestamp: new Date().toISOString(), data });
  const secret = process.env.WEBHOOK_SIGNING_SECRET ?? "";
  // Operator alerts are signed when a signing secret is configured; without one they still go out, unsigned.
  const headers = /^whsec_[A-Za-z0-9+/]{43}=$/.test(secret)
    ? recordWebhookHeaders(deliveryId, body, secret)
    : { [WEBHOOK_HEADERS.id]: deliveryId, [WEBHOOK_HEADERS.timestamp]: String(Math.floor(Date.now() / 1000)) };
  return { headers: { "Content-Type": "application/json", ...headers }, body };
}

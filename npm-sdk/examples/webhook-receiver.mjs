import { pathToFileURL } from "node:url";
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

// Pass request headers, raw bytes and the signing key saved with the record.
// The Map is for this example. In a service use a unique key in durable storage.
export function acceptFinalRecord(headers, bytes, secret, inbox, now = Date.now()) {
  const id = headers.get("webhook-id");
  const stamp = headers.get("webhook-timestamp");
  if (!id || !/^[0-9]{1,12}$/.test(stamp ?? "")) return false;
  if (Math.abs(Math.floor(now / 1000) - Number(stamp)) > 300) return false;
  if (!/^whsec_[A-Za-z0-9+/]{43}=$/.test(secret)) return false;
  const digest = createHmac("sha256", Buffer.from(secret.slice(6), "base64"))
    .update(id + "." + stamp + ".").update(bytes).digest("base64");
  const expected = Buffer.from("v1," + digest);
  const tokens = (headers.get("webhook-signature") ?? "").split(/\s+/);
  if (!tokens.some(token => {
    const candidate = Buffer.from(token);
    return candidate.length === expected.length && timingSafeEqual(candidate, expected);
  })) return false;

  const event = JSON.parse(Buffer.from(bytes).toString("utf8"));
  if (event?.type !== "record.final" || event.data?.record_id !== id || event.data.status !== "final") return false;
  if (!inbox.has(id)) inbox.set(id, event.data);
  return true;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const inbox = new Map();
  const key = randomBytes(32);
  const stamp = String(Math.floor(Date.now() / 1000));
  const body = Buffer.from(JSON.stringify({ type: "record.final", data: { record_id: "dispatch", status: "final" } }));
  const mac = createHmac("sha256", key).update("dispatch." + stamp + ".").update(body).digest("base64");
  const headers = new Headers({ "webhook-id": "dispatch", "webhook-timestamp": stamp, "webhook-signature": "v1," + mac });
  const deliver = () => acceptFinalRecord(headers, body, "whsec_" + key.toString("base64"), inbox);
  console.log(JSON.stringify({ accepted: deliver(), retry: deliver(), stored: inbox.size }));
}

import { afterEach, vi } from "vitest";
import { hashString } from "../src/hash.js";

export const origin = "https://service.invalid";
export const key = "kd_example_key";
export const record = {
  hash: hashString("dispatch"), record_id: "dispatch", name: "dispatch.txt",
  status: "final", anchored_at: "2026-10-11T12:23:34Z",
  chain: { id: "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1", cluster: "devnet",
    tx: "3".repeat(88), status: "final", name: "Solana Devnet", explorer_url: origin + "/tx/example" },
};
export function batch(size = 2) {
  const results = Array.from({ length: size }, (_, i) => ({ ...record, record_id: "row-" + i }));
  return { batch_id: "delivery", total: size, existing: 0, created: size, results };
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

type Reply = [number, unknown];
export function api(...responses: Reply[]) {
  vi.stubEnv("KALLIDO_BASE_URL", origin + "/");
  vi.stubEnv("KALLIDO_API_KEY", "");
  const calls: { url: string; method: string; token: string | null; body?: Record<string, unknown> }[] = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    calls.push({ url, method: init.method!, token: new Headers(init.headers).get("authorization"),
      body: typeof init.body === "string" ? JSON.parse(init.body) : undefined });
    const reply = responses.shift();
    if (!reply) throw new Error("Unplanned call to " + url);
    const [status, value] = reply;
    return typeof value === "string" ? new Response(value, { status }) : Response.json(value, { status });
  });
  return calls;
}

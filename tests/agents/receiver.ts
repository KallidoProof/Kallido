import { createServer } from "node:http";
import { once } from "node:events";
import { afterAll, beforeAll, vi } from "vitest";

export function receiver(...settings: string[]) {
  const events: Record<string, unknown>[] = [];
  const statuses: number[] = [];
  const endpoint = createServer(async (req, res) => {
    let json = "";
    req.setEncoding("utf8");
    for await (const chunk of req) json += chunk;
    const message = JSON.parse(json);
    if (message.type === "account.alert") events.push(message.data);
    res.writeHead(statuses.shift() ?? 204).end();
  });
  beforeAll(async () => {
    endpoint.listen(0, "127.0.0.1");
    await once(endpoint, "listening");
    const address = endpoint.address();
    if (!address || typeof address === "string") throw new Error("Missing test port");
    for (const key of settings) vi.stubEnv(key, "http://127.0.0.1:" + address.port + "/private-hook");
  });
  afterAll(async () => {
    if (endpoint.listening) await new Promise<void>(resolve => endpoint.close(() => resolve()));
  });
  return { events, statuses };
}

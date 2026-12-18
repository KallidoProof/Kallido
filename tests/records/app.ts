import express from "express";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, vi } from "vitest";
import { registerRoutes } from "../../server/routes";
import { healthCheck } from "../../server/reliability";
import { createDeterministicTestBlockchainAdapter, setTestBlockchainAdapter } from "../../server/blockchain";
import { accept, rpc, source, toolResult } from "./fixtures";

export const broadcast = vi.fn(createDeterministicTestBlockchainAdapter());
const app = express();
app.set("trust proxy", 1);
app.get("/v1/health", healthCheck);
app.use("/api/webhooks/stripe", express.raw({ type: "application/json" }));
app.use(express.json());
export const api = request(app);

beforeAll(async () => {
  setTestBlockchainAdapter(broadcast);
  await registerRoutes(app);
});
beforeEach(() => {
  broadcast.mockReset().mockImplementation(createDeterministicTestBlockchainAdapter());
});
afterAll(() => setTestBlockchainAdapter(null));

export function send(path: string, data: object, key?: string) {
  const req = api.post(path).query({ utm_source: source });
  if (key) req.auth(key, { type: "bearer" });
  return req.send(data);
}

export async function tool(name: string, args: object, key?: string, failed = false) {
  const reply = await send("/mcp", rpc(name, args), key).set("Accept", accept).expect(200);
  return toolResult(reply.body, failed);
}

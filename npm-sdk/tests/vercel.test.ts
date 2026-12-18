import { expect, it, vi } from "vitest";
import { hashString } from "../src/hash.js";
import { kallidoMiddleware, type KallidoMiddlewareOptions } from "../src/integrations/vercel.js";
import { api, batch, key, origin, record } from "./api.js";

const prompt = "Choose a route";
const model = "route-model";
const result = "North";
const setup = (options: KallidoMiddlewareOptions = {}) => kallidoMiddleware({ apiKey: key, ...options });
const generation = { prompt, model, result };
const metadata = { framework: "vercel-ai-sdk", model, prompt_hash: hashString(prompt), result_hash: hashString(result) };
const generate = (app: ReturnType<typeof setup>, question = prompt) =>
  app.middleware.wrapGenerate({ model, params: { prompt: question }, doGenerate: async () => ({ text: result }) });

it.each(["anchorGeneration", "anchorStream"] as const)("%s returns the receipt and records custom fields", async method => {
  const calls = api([201, record]);
  const app = setup({ agentName: "dispatch" });
  const reply = await app[method]({ ...generation, fullText: result, metadata: { lane: 3, priority: true }, functionId: "route" });
  expect(reply).toEqual(record);
  expect(calls[0].body).toMatchObject({ author: "dispatch",
    metadata: { ...metadata, actor: "dispatch", rationale: "route", lane: 3, priority: true } });
});

it("manual writes use the default author", async () => {
  const calls = api([201, record]);
  const app = setup();
  await app.anchorGeneration(generation);
  expect(app.agentName).toBe("vercel-ai-agent");
  expect(calls[0].body?.author).toBe(app.agentName);
});

it.each([prompt, "Find another route"])("compares fingerprints for %s", async question => {
  const calls = api([201, record], [201, record]);
  const app = setup();
  for (const text of [prompt, question]) await app.anchorGeneration({ ...generation, prompt: text });
  for (const [i, text] of [prompt, question].entries()) {
    expect(calls[i].body?.metadata).toMatchObject({ ...metadata, prompt_hash: hashString(text) });
  }
  expect(calls[0].body?.hash === calls[1].body?.hash).toBe(question === prompt);
});

const messages = [{ role: "user", content: prompt }, { role: "assistant", content: result }];
for (const [shape, value] of [["string", model], ["id", { id: model }], ["modelId", { modelId: model }]] as const) {
  it.each([true, false])("wrapGenerate resolves " + shape + " with messages=%s", async chat => {
    const calls = api([201, record]);
    const app = setup({ agentName: "dispatch", rationale: "route", metadata: { region: "east", env: "dev" } });
    const output = { text: result };
    const doGenerate = vi.fn(async () => {
      expect(calls).toHaveLength(0);
      return output;
    });
    expect(app.records).toEqual([]);
    expect(await app.middleware.wrapGenerate({ model: value, params: chat ? { messages } : { prompt }, doGenerate })).toBe(output);
    expect(doGenerate).toHaveBeenCalledOnce();
    expect(calls).toHaveLength(1);
    expect(calls[0].body).toMatchObject({ author: "dispatch", metadata: { ...metadata, actor: "dispatch",
      prompt_hash: hashString(chat ? JSON.stringify(messages) : prompt), region: "east", env: "dev", rationale: "route" } });
    expect(app.records).toEqual([record]);
  });
}

it.each([true, false])("shouldAnchor controls persistence when allowed=%s", async allowed => {
  const calls = api([201, record]);
  const app = setup({ shouldAnchor: event => event.model === model && allowed });
  await generate(app);
  expect(calls).toHaveLength(Number(allowed));
  expect(app.records).toHaveLength(Number(allowed));
});

it.each([40, 2])("flushes two items with a threshold of %i", async batchFlushSize => {
  const reply = batch();
  const calls = api([201, reply]);
  const app = setup({ batchMode: true, batchFlushSize });
  await generate(app);
  expect(calls).toEqual([]);
  await generate(app, "Next");
  if (batchFlushSize > 2) {
    expect(calls).toEqual([]);
    expect(app.pendingCount).toBe(2);
    expect(await app.flushBatch()).toEqual(reply.results);
  }
  expect(app.pendingCount).toBe(0);
  expect(app.records).toEqual(reply.results);
  expect(await app.flushBatch()).toEqual([]);
  expect(calls).toHaveLength(1);
  expect(calls[0].url).toBe(origin + "/v1/records/batch");
  expect(calls[0].body?.files).toHaveLength(2);
});

it("does not submit an empty queue", async () => {
  const calls = api();
  expect(await setup({ batchMode: true }).flushBatch()).toEqual([]);
  expect(calls).toEqual([]);
});

it.each([0, 41, 1.5])("rejects a batch threshold of %i", batchFlushSize => {
  expect(() => setup({ batchFlushSize })).toThrow(RangeError);
});

const delta = (textDelta: string) => ({ type: "text-delta", textDelta });
for (const [kind, chunks] of [
  ["delta", [delta("No"), delta("rth")]],
  ["finish", [delta("draft"), { type: "finish", text: result }]],
  ["content", [{ content: "N" }, { content: "orth" }]],
  ["text", ["No", "rth"]],
] as const) {
  it.each([false, true])("wrapStream forwards " + kind + " chunks and captures final text (batch=%s)", async batchMode => {
    const calls = api([201, batchMode ? batch(1) : record]);
    const app = setup({ batchMode, batchFlushSize: 1 });
    const stream = new ReadableStream({
      start(sink) {
        chunks.forEach(chunk => sink.enqueue(chunk));
        sink.close();
      },
    });
    const wrapped = await app.middleware.wrapStream({ model, params: { prompt }, doStream: async () => ({ stream }) });
    const reader = wrapped.stream.getReader();
    for (const chunk of chunks) expect(await reader.read()).toEqual({ value: chunk, done: false });
    expect((await reader.read()).done).toBe(true);
    expect(calls).toHaveLength(1);
    expect(calls[0].body).toMatchObject(batchMode ? { files: [{ metadata }] } : { metadata });
    expect(app.pendingCount).toBe(0);
  });
}

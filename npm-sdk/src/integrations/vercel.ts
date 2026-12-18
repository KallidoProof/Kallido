import { hashString } from "../hash.js";
import { KallidoClient } from "../client.js";
import type { DecisionOptions, Record as AnchorRecord } from "../types.js";

export interface KallidoMiddlewareOptions {
  apiKey?: string;
  client?: KallidoClient;
  agentName?: string;
  rationale?: string;
  metadata?: Record<string, unknown>;
  shouldAnchor?: (params: { type: string; model: string }) => boolean;
  batchMode?: boolean;
  batchFlushSize?: number;
}

function hashData(data: unknown): string {
  const serialized =
    typeof data === "string" ? data : JSON.stringify(data, null, 0);
  return hashString(serialized);
}

export type MiddlewareResult = AnchorRecord;

interface PendingRecord {
  interactionHash: string;
  name: string;
  model: string;
  promptHash: string;
  resultHash: string;
  timestamp: string;
  metadata?: Record<string, unknown>;
}

export function kallidoMiddleware(options: KallidoMiddlewareOptions = {}) {
  const client =
    options.client ?? new KallidoClient({ apiKey: options.apiKey });
  const agentName = options.agentName ?? "vercel-ai-agent";
  const defaultRationale = options.rationale ?? "ai-generation";
  const defaultMetadata = options.metadata ?? {};
  const shouldAnchor = options.shouldAnchor ?? (() => true);
  const batchMode = options.batchMode ?? false;
  const batchFlushSize = options.batchFlushSize ?? 10;
  if (!Number.isInteger(batchFlushSize) || batchFlushSize < 1 || batchFlushSize > 40) {
    throw new RangeError("batchFlushSize must be between 1 and 40");
  }

  const records: MiddlewareResult[] = [];
  const pendingBatch: PendingRecord[] = [];

  function prepareRecord(
    model: string,
    promptHash: string,
    resultHash: string,
    functionId?: string,
    extraMetadata?: Record<string, unknown>
  ): { interactionHash: string; name: string; decision: DecisionOptions } {
    const interactionHash = hashData({
      model,
      prompt: promptHash,
      result: resultHash,
    });
    const timestamp = new Date().toISOString();
    const name = `ai-${functionId ?? "generate"}-${Date.now()}.json`;

    return {
      interactionHash,
      name,
      decision: {
        actor: agentName,
        action: interactionHash,
        action_taken_at: timestamp,
        rationale: functionId ?? defaultRationale,
        metadata: {
          framework: "vercel-ai-sdk",
          model,
          prompt_hash: promptHash,
          result_hash: resultHash,
          ...defaultMetadata,
          ...(extraMetadata ?? {}),
        },
      },
    };
  }

  async function anchorOne(
    interactionHash: string,
    name: string,
    decision: DecisionOptions
  ): Promise<MiddlewareResult> {
    const cert = await client.anchor(
      interactionHash,
      name,
      agentName,
      decision
    );

    records.push(cert);
    return cert;
  }

  type Invocation = { model: unknown; params: Record<string, unknown> };
  function identify({ model, params }: Invocation, type: "stream" | "generate") {
    const data = model as { modelId?: unknown; id?: unknown } | null;
    const id = [model, data?.modelId, data?.id].find((item): item is string => typeof item === "string") ?? "unknown";
    if (!shouldAnchor({ type, model: id })) return;
    const prompt = typeof params.prompt === "string" || Array.isArray(params.prompt) ? params.prompt : params.messages ?? params;
    return { model: id, prompt: hashData(prompt) };
  }

  async function capture(model: string, promptHash: string, text: string, streaming = false) {
    const resultHash = hashData(text);
    const item = prepareRecord(model, promptHash, resultHash, streaming ? "stream" : undefined);
    if (!batchMode) {
      const write = anchorOne(item.interactionHash, item.name, item.decision);
      if (streaming) await write.catch(() => {});
      else await write;
      return;
    }
    pendingBatch.push({ model, promptHash, resultHash, interactionHash: item.interactionHash, name: item.name,
      timestamp: item.decision.action_taken_at!, metadata: item.decision.metadata });
    if (pendingBatch.length >= batchFlushSize) await flushBatch();
  }

  type StreamResult = { stream: ReadableStream; [field: string]: unknown };
  const middlewareObj = {
    async wrapGenerate(opts: Invocation & { doGenerate: () => Promise<Record<string, unknown>> }) {
      const result = await opts.doGenerate();
      const event = identify(opts, "generate");
      if (event) {
        const text = result.text ?? result;
        await capture(event.model, event.prompt, typeof text === "string" ? text : JSON.stringify(text));
      }
      return result;
    },

    async wrapStream(opts: Invocation & { doStream: () => Promise<StreamResult> }) {
      const result = await opts.doStream();
      const event = identify(opts, "stream");
      if (!event) return result;
      const chunks: string[] = [];
      let final: string | undefined;
      const observer = new TransformStream({
        transform(chunk, controller) {
          controller.enqueue(chunk);
          if (chunk?.type === "finish" && typeof chunk.text === "string") {
            final = chunk.text;
            return;
          }
          const value = typeof chunk === "string" ? chunk :
            chunk?.type === "text-delta" ? chunk.textDelta ?? chunk.text : chunk?.content;
          if (typeof value === "string") chunks.push(value);
        },
        flush: () => capture(event.model, event.prompt, final ?? chunks.join(""), true),
      });
      return { ...result, stream: result.stream.pipeThrough(observer) };
    },
  };

  async function flushBatch(): Promise<MiddlewareResult[]> {
    if (pendingBatch.length === 0) return [];

    const items = pendingBatch.splice(0, pendingBatch.length);
    const results: MiddlewareResult[] = [];

    const batchFiles = items.map(({ interactionHash: hash, name, timestamp, metadata }) => ({
      hash, name, author: agentName,
      metadata: { actor: agentName, action: hash, action_taken_at: timestamp, rationale: defaultRationale, ...metadata },
    }));

    for (let offset = 0; offset < items.length; offset += 40) {
      let batch;
      try {
        batch = await client.anchorBatch(batchFiles.slice(offset, offset + 40));
      } catch (error) {
        pendingBatch.unshift(...items.slice(offset));
        throw error;
      }
      const failures: PendingRecord[] = [];
      for (const [index, row] of batch.results.entries()) {
        if ("reason" in row) failures.push(items[offset + index]);
        else {
          results.push(row);
          records.push(row);
        }
      }
      if (failures.length) {
        pendingBatch.unshift(...failures, ...items.slice(offset + 40));
        throw new Error(String(failures.length) + " batch entries failed");
      }
    }

    return results;
  }

  type Generation = {
      model: string;
      prompt: string | Array<unknown>;
      result: string;
      functionId?: string;
      metadata?: Record<string, unknown>;
  };
  return {
    middleware: middlewareObj,
    async anchorGeneration(params: Generation): Promise<MiddlewareResult> {
      const promptHash = hashData(params.prompt);
      const resultHash = hashData(params.result);
      const { interactionHash, name, decision } = prepareRecord(
        params.model,
        promptHash,
        resultHash,
        params.functionId,
        params.metadata
      );
      return anchorOne(interactionHash, name, decision);
    },

    async anchorStream(params: {
      model: string;
      prompt: string | Array<unknown>;
      fullText: string;
      functionId?: string;
      metadata?: Record<string, unknown>;
    }): Promise<MiddlewareResult> {
      return this.anchorGeneration({
        ...params,
        result: params.fullText,
        functionId: params.functionId ?? "stream",
      });
    },

    flushBatch,

    get records(): MiddlewareResult[] {
      return records;
    },

    get pendingCount(): number {
      return pendingBatch.length;
    },

    client,
    agentName,
  };
}

export type KallidoVercelMiddleware = ReturnType<typeof kallidoMiddleware>;

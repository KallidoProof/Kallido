import { type Express, type Response } from "express";
import { z } from "zod";
import crypto from "node:crypto";
import { charge, type Draft } from "../records/charge";
import { registerSearch } from "../records/search";
import { sendError, RequestFailure } from "../http-error";
import { paymentRateLimiter } from "../reliability";
import { toWriteResult } from "./record-shape";
import { MAX_ONCHAIN_FILENAME_LEN, MAX_ONCHAIN_AUTHOR_LEN, sha256HexSchema } from "@shared/schema";
import { decisionMetadata } from "@shared/decision-metadata";
import { isValidWebhookUrl } from "../webhook";
import { BATCH_RECORD_LIMIT } from "../limits";
import { logger } from "../logger";
import { computeOnchainPayloadBytes, MAX_ONCHAIN_PAYLOAD_BYTES } from "../blockchain";
import { auditLogSchema, type AgentAuditLog, REVERSIBILITY_CLASSES, JURISDICTION_TYPES, validateTimestampOrdering, isStrictDatetime } from "../recordSchema";

function prepareFiles(files: Omit<Draft, "author">[], author?: string, webhook?: string, batch = false) {
  const drafts = files.map(file => ({ ...file, author: author || "AI Agent" }));
  const checked = new Set<string>();
  for (const file of drafts) {
    if (checked.has(file.hash)) continue;
    checked.add(file.hash);
    const bytes = computeOnchainPayloadBytes(file.hash, file.name, file.author);
    if (bytes > MAX_ONCHAIN_PAYLOAD_BYTES) throw new RequestFailure(400, {
      code: "payload_too_large",
      message: `On-chain data payload${batch ? " for file " + file.name : ""} exceeds ${MAX_ONCHAIN_PAYLOAD_BYTES} bytes (got ${bytes}). Shorten name or author.`,
      ...(batch ? { hash: file.hash } : {}),
    });
  }
  return { files: drafts, webhook };
}

function prepareAudit(data: AgentAuditLog) {
  const json = JSON.stringify(data, (_, value: unknown) => {
    if (!value || Array.isArray(value) || typeof value !== "object") return value;
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, (value as Record<string, unknown>)[key]]));
  });
  const hash = crypto.createHash("sha256").update(json).digest("hex");
  return { files: [{ hash, name: `audit-log-${data.session_id}.json`, author: data.agent_id, metadata: data }] };
}

function reject(res: Response, error: unknown, mode: "record" | "audit" | "batch") {
  if (error instanceof RequestFailure) return sendError(res, error.status, error.details);
  if (error instanceof z.ZodError) {
    if (mode === "audit") return sendError(res, 400, {
      code: "invalid_request", message: "Invalid session record", details: error.errors,
      schema: `https://${res.req.get("host")}/.well-known/kallido-record-schema.json`,
    });
    return sendError(res, 400, {
      code: "invalid_request",
      message: error.errors.map(issue => `${issue.path.join(".")}: ${issue.message}`).join(". ") + ". Expected hash, name and optional author.",
      details: error.errors,
      ...(mode === "record" ? {
        next_action: {
          instruction: "Hash the artifact locally with SHA-256 and submit hash as exactly 64 hexadecimal characters. Include a non-empty name.",
          example: {
            hash: "<64-character-sha256-hex>",
            name: "decision.json",
          },
        },
      } : {}),
    });
  }
  logger.error("Request failed", { mode, error: String(error) });
  const messages = {
    record: "Failed to create the record. Please try again.",
    audit: "Failed to anchor the session record.",
    batch: "Failed to process batch record. Please try again.",
  };
  return sendError(res, 500, { code: "internal_error", message: messages[mode] });
}

export function registerRecordWriteRoutes(app: Express) {
  registerSearch(app);
  const VALID_THRESHOLD_STAGES = ["initial", "partial", "pre-commitment", "final"] as const;

  const recordRequestSchema = z.object({
    hash: sha256HexSchema,
    name: z.string().min(1, "Filename is required").max(MAX_ONCHAIN_FILENAME_LEN, `Filename must be at most ${MAX_ONCHAIN_FILENAME_LEN} characters`),
    author: z.string().max(MAX_ONCHAIN_AUTHOR_LEN, `author must be at most ${MAX_ONCHAIN_AUTHOR_LEN} characters`).optional(),
    webhook_url: z.string().url("Must be a valid URL").refine(isValidWebhookUrl, { message: "A public HTTPS webhook URL is required." }).optional(),
    metadata: decisionMetadata.optional(),
    confidence: z.number().min(0).max(1).optional(),
    decision_id: z.string().trim().min(1).optional(),
  }).strict().transform(({ confidence, decision_id, ...input }) => ({
    ...input,
    metadata: confidence === undefined && decision_id === undefined ? input.metadata : {
      ...input.metadata,
      ...(confidence === undefined ? {} : { confidence_level: confidence }),
      ...(decision_id === undefined ? {} : { decision_id }),
    } as Record<string, unknown>,
  })).superRefine(({ metadata: m }, ctx) => {
    if (!m) return;
    function issue(message: string, field?: string) {
      ctx.addIssue({ code: "custom", message, path: field ? ["metadata", field] : ["metadata"] });
    }
    const confidence = m.confidence_level !== undefined;
    const allowed = (values: readonly string[], value: unknown) => typeof value === "string" && values.includes(value);
    if (confidence && !(Number(m.confidence_level) >= 0 && Number(m.confidence_level) <= 1))
      issue("metadata.confidence_level must be a number between 0.0 and 1.0", "confidence_level");
    if (m.threshold_stage !== undefined && !allowed(VALID_THRESHOLD_STAGES, m.threshold_stage))
      issue(`metadata.threshold_stage must be one of: ${VALID_THRESHOLD_STAGES.join(", ")}`, "threshold_stage");
    if (m.decision_id !== undefined && (typeof m.decision_id !== "string" || !m.decision_id.trim()))
      issue("metadata.decision_id must be a non-empty string", "decision_id");
    if (confidence && m.decision_id === undefined)
      issue("metadata.decision_id is required when using confidence_level anchoring", "decision_id");
    if (confidence && m.threshold_stage === undefined)
      issue("metadata.threshold_stage is required when using confidence_level anchoring", "threshold_stage");
    if (m.reversibility_class !== undefined && !allowed(REVERSIBILITY_CLASSES, m.reversibility_class))
      issue(`metadata.reversibility_class must be one of: ${REVERSIBILITY_CLASSES.join(", ")}`, "reversibility_class");
    if ([m.instruction_received_at, m.reasoning_started_at, m.action_taken_at].some(v => v !== undefined && (typeof v !== "string" || !isStrictDatetime(v))))
      issue("metadata timing fields (instruction_received_at, reasoning_started_at, action_taken_at) must be valid ISO8601 date-time strings with timezone offset (e.g. 2026-04-20T14:31:58Z)");
    if (m.jurisdiction_type !== undefined && !allowed(JURISDICTION_TYPES, m.jurisdiction_type))
      issue(`metadata.jurisdiction_type must be one of: ${JURISDICTION_TYPES.join(", ")}`, "jurisdiction_type");
    if (!validateTimestampOrdering(m.instruction_received_at, m.reasoning_started_at, m.action_taken_at).valid)
      issue("Timestamp ordering must satisfy: instruction_received_at <= reasoning_started_at <= action_taken_at");
  });

  const batchRequestSchema = z.object({
    files: z.array(z.object({
      hash: sha256HexSchema,
      name: z.string().min(1, "Filename is required").max(MAX_ONCHAIN_FILENAME_LEN, `Filename must be at most ${MAX_ONCHAIN_FILENAME_LEN} characters`),
      metadata: decisionMetadata.optional(),
    }).strict()).min(1, "At least one file is required").max(BATCH_RECORD_LIMIT, `Maximum ${BATCH_RECORD_LIMIT} files per batch`),
    author: z.string().max(MAX_ONCHAIN_AUTHOR_LEN, `author must be at most ${MAX_ONCHAIN_AUTHOR_LEN} characters`).optional(),
    webhook_url: z.string().url("Must be a valid URL").refine(isValidWebhookUrl, { message: "A public HTTPS webhook URL is required." }).optional(),
  }).strict();

  app.post("/v1/records", paymentRateLimiter, async (req, res) => {
    try {
      const result = await charge(req, res, "record", () => recordRequestSchema.parse(req.body),
        ({ hash, name, metadata, author, webhook_url }) => prepareFiles([{ hash, name, metadata }], author, webhook_url));
      if (!result) return;
      const [item] = result.results;
      if (!("row" in item)) throw new Error(item.reason);
      return res.status(item.existing ? 200 : 201).json(toWriteResult(item.row, item.existing, result.trial, item.webhook));
    } catch (error) { return reject(res, error, "record"); }
  });

  app.post("/v1/records/audit", paymentRateLimiter, async (req, res) => {
    try {
      const result = await charge(req, res, "audit", () => auditLogSchema.parse(req.body), prepareAudit);
      if (!result) return;
      const { data, trial, credits, results, baseUrl } = result;
      const [item] = results;
      if (!("row" in item)) throw new Error(item.reason);
      const record = toWriteResult(item.row, item.existing, trial);
      if (item.existing) return res.status(200).json(record);
      const { decision, risk_level, action_type, agent_id, session_id, inputs_hash, inputs_manifest, reversibility_class } = data;
      return res.status(201).json({
        ...record, decision, risk_level, action_type, agent_id, session_id, inputs_hash,
        ...(inputs_manifest ? { inputs_manifest } : {}),
        ...(reversibility_class ? { reversibility_class } : {}),
        ...(credits ? { credits } : {}),
        message: `Session record broadcast on Solana; record ${item.row.id} is pending finality verification.`,
        schema: `${baseUrl}/.well-known/kallido-record-schema.json`,
      });
    } catch (error) { return reject(res, error, "audit"); }
  });

  app.post("/v1/records/batch", paymentRateLimiter, async (req, res) => {
    try {
      const result = await charge(req, res, "batch", () => batchRequestSchema.parse(req.body),
        input => prepareFiles(input.files, input.author, input.webhook_url, true));
      if (!result) return;
      const { data, trial, credits, created } = result;
      const results = result.results.map(item => "row" in item
        ? toWriteResult(item.row, item.existing, undefined, item.webhook) : item);
      const byHash = new Map(results.map(item => [item.hash, item]));
      const ordered = data.files.map(file => {
        const item = byHash.get(file.hash)!;
        if ("existing" in item && !item.existing) {
          const { webhook, ...duplicate } = item;
          byHash.set(file.hash, { ...duplicate, existing: true });
        }
        return item;
      });
      return res.status(201).json({
        batch_id: crypto.randomUUID(), total: data.files.length, created,
        existing: ordered.filter(item => "existing" in item && item.existing).length,
        results: ordered,
        ...(trial ? { trial: { limit: trial.limit, used: trial.limit - trial.left, left: trial.left } } : {}),
        ...(credits ? { credits } : {}),
      });
    } catch (error) { return reject(res, error, "batch"); }
  });
}

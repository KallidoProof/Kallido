import { z } from "zod";

export const REVERSIBILITY_CLASSES = ["reversible", "costly", "irreversible"] as const;

export const IRREVERSIBLE_CONFIDENCE_THRESHOLD = 0.95;

export const ACTION_TYPES = [
  "trade_execution",
  "code_deploy",
  "data_access",
  "content_generation",
  "api_call",
  "other",
] as const;

export const RISK_LEVELS = ["low", "medium", "high", "critical"] as const;

export const DECISIONS = ["approved", "rejected", "deferred"] as const;

export const JURISDICTION_TYPES = Object.freeze([
  "instruction_following",
  "autonomous_inference",
  "human_approved",
] as const);

const _strictDatetimeSchema = z.string().datetime({ offset: true });

export function isStrictDatetime(v: string): boolean {
  return _strictDatetimeSchema.safeParse(v).success;
}

export const inputsManifestSchema = z.object({
  fields: z.array(z.string().max(128)).min(1, "At least one field name is required").max(50, "Maximum 50 fields"),
  sources: z.array(z.string().max(256)).max(20, "Maximum 20 sources").optional(),
  hash_method: z.string().max(256).optional(),
}).strict();

export const auditLogSchema = z.object({
  agent_id: z.string().min(1, "agent_id is required").max(256),
  session_id: z.string().min(1, "session_id is required").max(128),
  action_type: z.enum(ACTION_TYPES, {
    errorMap: () => ({ message: `action_type must be one of: ${ACTION_TYPES.join(", ")}` }),
  }),
  action_description: z.string().min(1, "action_description is required").max(1000),
  inputs_hash: z
    .string()
    .length(64, "inputs_hash must be a SHA-256 hex string (64 chars)")
    .regex(/^[a-fA-F0-9]+$/, "inputs_hash must be a valid hex string"),
  inputs_manifest: inputsManifestSchema.optional(),
  risk_level: z.enum(RISK_LEVELS, {
    errorMap: () => ({ message: `risk_level must be one of: ${RISK_LEVELS.join(", ")}` }),
  }),
  risk_summary: z.string().max(500).optional(),
  decision: z.enum(DECISIONS, {
    errorMap: () => ({ message: `decision must be one of: ${DECISIONS.join(", ")}` }),
  }),
  context: z.record(z.any()).optional(),
  reversibility_class: z.enum(REVERSIBILITY_CLASSES, {
    errorMap: () => ({ message: `reversibility_class must be one of: ${REVERSIBILITY_CLASSES.join(", ")}` }),
  }).optional(),
  instruction_received_at: z
    .string()
    .datetime({ offset: true, message: "instruction_received_at must be a valid ISO8601 date-time with timezone (e.g. 2026-12-04T08:00:00Z)" })
    .optional(),
  reasoning_started_at: z
    .string()
    .datetime({ offset: true, message: "reasoning_started_at must be a valid ISO8601 date-time with timezone (e.g. 2026-12-04T08:00:01Z)" })
    .optional(),
  action_taken_at: z
    .string()
    .datetime({ offset: true, message: "action_taken_at must be a valid ISO8601 date-time with timezone (e.g. 2026-12-04T08:01:00Z)" })
    .optional(),
  jurisdiction_type: z.enum(JURISDICTION_TYPES, {
    errorMap: () => ({ message: `jurisdiction_type must be one of: ${JURISDICTION_TYPES.join(", ")}` }),
  }).optional(),
  timestamp: z
    .string()
    .refine((v) => !isNaN(Date.parse(v)), { message: "timestamp must be a valid ISO8601 date string" }),
});

export type AgentAuditLog = z.infer<typeof auditLogSchema>;

export function validateTimestampOrdering(
  instruction_received_at: string | null | undefined,
  reasoning_started_at: string | null | undefined,
  action_taken_at: string | null | undefined,
): { valid: boolean; message: string | null } {
  const ira = instruction_received_at ? Date.parse(instruction_received_at) : null;
  const rsa = reasoning_started_at ? Date.parse(reasoning_started_at) : null;
  const ata = action_taken_at ? Date.parse(action_taken_at) : null;
  if (ira !== null && rsa !== null && rsa < ira) {
    return { valid: false, message: "reasoning_started_at must be >= instruction_received_at" };
  }
  if (rsa !== null && ata !== null && ata < rsa) {
    return { valid: false, message: "action_taken_at must be >= reasoning_started_at" };
  }
  if (ira !== null && ata !== null && rsa === null && ata < ira) {
    return { valid: false, message: "action_taken_at must be >= instruction_received_at" };
  }
  return { valid: true, message: null };
}

export function buildTimingBreakdown(meta: Record<string, any>): Record<string, any> | null {
  const ira: string | null = meta.instruction_received_at ?? null;
  const rsa: string | null = meta.reasoning_started_at ?? null;
  const ata: string | null = meta.action_taken_at ?? null;
  const jt: string | null = meta.jurisdiction_type ?? null;
  if (!(ira || rsa || ata || jt)) return null;
  const iraMs = ira ? Date.parse(ira) : null;
  const rsaMs = rsa ? Date.parse(rsa) : null;
  const ataMs = ata ? Date.parse(ata) : null;
  return {
    instruction_received_at: ira,
    reasoning_started_at: rsa,
    action_taken_at: ata,
    jurisdiction_type: jt,
    reasoning_duration_ms: rsaMs !== null && ataMs !== null ? ataMs - rsaMs : null,
    total_duration_ms: iraMs !== null && ataMs !== null ? ataMs - iraMs : null,
  };
}

export const AUDIT_LOG_JSON_SCHEMA = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  $id: "https://kallido.xyz/.well-known/kallido-record-schema.json",
  title: "Kallido Decision Record",
  description: "Use POST /v1/records/audit to anchor a structured Decision Record before the action. Kallido hashes the submitted fields. Check finality separately and keep private reasoning out of the request.",
  type: "object",
  required: [
    "agent_id",
    "session_id",
    "action_type",
    "action_description",
    "inputs_hash",
    "risk_level",
    "decision",
    "timestamp",
  ],
  properties: {
    agent_id: {
      type: "string",
      maxLength: 256,
      description: "Stable label, wallet or DID identifying the agent across sessions.",
      examples: ["7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU", "trading-agent-demo"],
    },
    session_id: {
      type: "string",
      maxLength: 128,
      description: "A distinct ID for this run. Reuse it for related entries.",
      examples: ["demo-session-1"],
    },
    action_type: {
      type: "string",
      enum: ACTION_TYPES,
      description: "Select the category that fits the proposed operation.",
      examples: ["trade_execution", "code_deploy"],
    },
    action_description: {
      type: "string",
      maxLength: 1000,
      description: "Describe the operation and its target in terms a reviewer can check.",
      examples: [
        "Place a sandbox order capped at 12 units",
        "Deploy the demo build to staging",
      ],
    },
    inputs_hash: {
      type: "string",
      pattern: "^[a-fA-F0-9]{64}$",
      description: "SHA-256 of the input bytes, encoded as 64 hex digits. Keep a copy of those bytes for comparison.",
      examples: ["8c180e990a03e34ce59f7e923507409d8601331063323f4615744f6fbd0413be"],
    },
    inputs_manifest: {
      type: "object",
      description: "Describe how to reconstruct the inputs. Share field names and sources only when they are safe to disclose.",
      properties: {
        fields: {
          type: "array",
          items: { type: "string", maxLength: 128 },
          minItems: 1,
          maxItems: 50,
          description: "List the input names in the order used for hashing.",
          examples: [["limit"]],
        },
        sources: {
          type: "array",
          items: { type: "string", maxLength: 256 },
          maxItems: 20,
          description: "Identify the systems that supplied the inputs.",
          examples: [["demo-policy"]],
        },
        hash_method: {
          type: "string",
          maxLength: 256,
          description: "Specify the encoding and ordering needed to reproduce the digest.",
          examples: ["SHA-256 of UTF-8 limit=12 with no trailing newline"],
        },
      },
      required: ["fields"],
      additionalProperties: false,
    },
    risk_level: {
      type: "string",
      enum: RISK_LEVELS,
      description: "Severity assigned by the agent before the action.",
      examples: ["high"],
    },
    risk_summary: {
      type: "string",
      maxLength: 500,
      description: "State the main risk and the constraint used to assess it.",
      examples: ["The test order must stay within the 12-unit cap."],
    },
    decision: {
      type: "string",
      enum: DECISIONS,
      description: "Use approved to proceed, rejected to decline or deferred to wait.",
      examples: ["approved"],
    },
    context: {
      type: "object",
      description: "Extra details suitable for disclosure, such as the policy version.",
      examples: [{ strategy: "demo-limit", environment: "sandbox", version: "demo-1" }],
    },
    instruction_received_at: {
      type: "string",
      format: "date-time",
      description: "Time the trigger reached the agent. Include a time zone.",
      examples: ["2026-12-04T08:00:00Z"],
    },
    reasoning_started_at: {
      type: "string",
      format: "date-time",
      description: "Time the agent began its assessment. Include a time zone and use a time at or after receipt.",
      examples: ["2026-12-04T08:00:01Z"],
    },
    action_taken_at: {
      type: "string",
      format: "date-time",
      description: "Reported execution time with a time zone. It must follow or equal each earlier stage supplied.",
      examples: ["2026-12-04T08:01:00Z"],
    },
    jurisdiction_type: {
      type: "string",
      enum: JURISDICTION_TYPES,
      description: "Identify the source of authority. Choose instruction_following for a direct request, autonomous_inference for an agent decision or human_approved for explicit human review.",
      examples: ["autonomous_inference"],
    },
    reversibility_class: {
      type: "string",
      enum: REVERSIBILITY_CLASSES,
      description: "Indicate whether undoing the action is easy, costly or impossible. The policy check uses a confidence threshold of 0.95 for irreversible actions.",
      examples: ["irreversible"],
    },
    timestamp: {
      type: "string",
      format: "date-time",
      description: "ISO 8601 time assigned to this session entry by its author.",
      examples: ["2026-12-04T08:00:03Z"],
    },
  },
  additionalProperties: false,
  examples: [
    {
      agent_id: "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU",
      session_id: "demo-session-1",
      action_type: "trade_execution",
      action_description: "Place a sandbox order capped at 12 units",
      inputs_hash: "8c180e990a03e34ce59f7e923507409d8601331063323f4615744f6fbd0413be",
      inputs_manifest: {
        fields: ["limit"],
        sources: ["demo-policy"],
        hash_method: "SHA-256 of UTF-8 limit=12 with no trailing newline",
      },
      risk_level: "high",
      risk_summary: "The test order must stay within the 12-unit cap.",
      decision: "approved",
      context: { strategy: "demo-limit", environment: "sandbox" },
      timestamp: "2026-12-04T08:00:03Z",
    },
  ],
};

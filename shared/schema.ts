import { SIGNATURE_RE } from "./chain-format";
import { decisionMetadata } from "./decision-metadata";
import { sql } from 'drizzle-orm';
import {
  bigint,
  check,
  foreignKey,
  date,
  index,
  unique,
  uniqueIndex,
  jsonb,
  pgTable,
  uuid,
  serial,
  timestamp,
  varchar,
  text,
  integer,
  boolean,
  real,
} from "drizzle-orm/pg-core";
import { z } from "zod";

export const sessions = pgTable(
  "sessions",
  {
    sid: varchar("sid").primaryKey(),
    sess: jsonb("sess").notNull(),
    expire: timestamp("expire").notNull(),
  },
  (table) => [index("IDX_session_expire").on(table.expire)],
);

export const users = pgTable("users", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  walletAddress: varchar("wallet_address").unique().notNull(),
  email: varchar("email"),
  firstName: varchar("first_name"),
  lastName: varchar("last_name"),
  companyName: varchar("company_name"),
  isTrial: boolean("is_trial").default(false),
  trialQuota: integer("trial_quota").default(0),
  trialUsed: integer("trial_used").default(0),
  creditBalance: integer("credit_balance").default(0),
  agentName: varchar("agent_name"),
  agentDescription: text("agent_description"),
  agentWebsite: varchar("agent_website"),
  agentCategory: varchar("agent_category"),
  isPublicProfile: boolean("is_public_profile").default(false),
  registrationIpHash: varchar("registration_ip_hash", { length: 64 }),
  webhookUrl: text("webhook_url"),
  webhookSecret: varchar("webhook_secret", { length: 128 }),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export type User = typeof users.$inferSelect;

export const agents = pgTable("agents", {
  id: varchar("id").primaryKey(),
  name: varchar("name").notNull(),
  ownerAccountId: varchar("owner_account_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  lastSeenAt: timestamp("last_seen_at"),
}, (table) => [
  unique("agents_id_owner_unique").on(table.id, table.ownerAccountId),
  index("idx_agents_owner_account").on(table.ownerAccountId),
  index("idx_agents_owner_last_seen").on(table.ownerAccountId, table.lastSeenAt),
]);

export type Agent = typeof agents.$inferSelect;

export const anchors = pgTable("anchors", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  userId: varchar("user_id").notNull().references(() => users.id, { onDelete: 'cascade' }),
  agentId: varchar("agent_id"),
  name: text("name").notNull(),
  hash: text("hash").notNull().unique(),
  mimeType: varchar("mime_type"),
  sizeBytes: integer("size_bytes"),
  author: text("author"),
  authorSignature: text("author_signature"),
  txHash: text("tx_hash"), // Uniqueness is enforced by the partial index below.
  txUrl: text("tx_url"),
  paymentTxHash: text("payment_tx_hash"),
  chainStatus: varchar("chain_status").default("pending"),
  finalizedAt: timestamp("finalized_at"),
  finalityEvidence: jsonb("finality_evidence"),
  sheetUrl: text("sheet_url"),
  isPublic: boolean("is_public").default(true),
  webhookUrl: text("webhook_url"),
  webhookSigningSecret: text("webhook_signing_secret"),
  webhookBaseUrl: text("webhook_base_url"),
  webhookStatus: varchar("webhook_status"),
  webhookLastAttempt: timestamp("webhook_last_attempt"),
  webhookAttempts: integer("webhook_attempts").default(0),
  webhookLeaseToken: varchar("webhook_lease_token", { length: 64 }),
  webhookLeaseExpiresAt: timestamp("webhook_lease_expires_at"),
  chainLatencyMs: integer("chain_latency_ms"),
  authMethod: varchar("auth_method"),
  metadata: jsonb("metadata"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
}, (table) => [
  foreignKey({
    name: "anchors_agent_owner_fk",
    columns: [table.agentId, table.userId],
    foreignColumns: [agents.id, agents.ownerAccountId],
  }),
  uniqueIndex("anchors_tx_hash_unique")
    .on(table.txHash)
    .where(sql`tx_hash IS NOT NULL`),
  uniqueIndex("anchors_payment_tx_hash_unique")
    .on(table.paymentTxHash)
    .where(sql`payment_tx_hash IS NOT NULL`),
  index("idx_anchors_record_lookup")
    .on(table.userId, table.createdAt)
    .where(sql`chain_status = 'confirmed' AND is_public = true`),
  index("idx_anchors_agent_created").on(table.agentId, table.createdAt),
  index("idx_anchor_meta_decision_id")
    .on(sql`(metadata->>'decision_id')`)
    .where(sql`metadata ? 'decision_id'`),
  index("idx_anchor_meta_model_hash")
    .on(sql`(metadata->>'model_hash')`)
    .where(sql`metadata ? 'model_hash'`),
  index("idx_anchor_meta_strategy_hash")
    .on(sql`(metadata->>'strategy_hash')`)
    .where(sql`metadata ? 'strategy_hash'`),
  check("anchors_hash_lowercase", sql`hash = lower(hash)`),
]);

export type Anchor = typeof anchors.$inferSelect;

export interface PublicRecordDetail {
  record_id: string;
  record_ref?: string;
  hash: string;
  name: string;
  author: string | null;
  anchored_at: string | null;
  record_url: string;
  status: "final" | "pending" | "failed";
  chain: {
    id: number;
    name: string;
    tx: string | null;
    explorer_url: string | null;
    status: "final" | "pending" | "failed";
  };
  metadata: unknown;
}

export const recordCallbackOutbox = pgTable("record_callback_outbox", {
  id: text("id").primaryKey().default(sql`gen_random_uuid()::text`),
  anchorId: varchar("anchor_id").notNull(),
  destination: text("destination").notNull(),
  callbackAttempts: integer("callback_attempts").notNull(),
  status: varchar("status").notNull().default("pending"),
  deliveryAttempts: integer("delivery_attempts").notNull().default(0),
  nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true }).notNull().defaultNow(),
  leaseToken: text("lease_token"),
  leaseExpiresAt: timestamp("lease_expires_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  deliveredAt: timestamp("delivered_at", { withTimezone: true }),
}, (table) => [
  index("idx_record_callback_outbox_due").on(table.status, table.nextAttemptAt),
]);

export const FINALITY_SNAPSHOT_VERSION = 3;

export const endorsements = pgTable("endorsements", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  subjectWallet: varchar("subject_wallet").notNull(),
  endorserWallet: varchar("endorser_wallet").notNull(),
  endorserName: varchar("endorser_name").notNull(),
  domain: varchar("domain").notNull(),
  framework: varchar("framework").notNull(),
  title: text("title").notNull(),
  description: text("description"),
  expiresAt: timestamp("expires_at"),
  status: varchar("status").default("active"),
  revokedAt: timestamp("revoked_at"),
  expiryNotifiedAt: timestamp("expiry_notified_at"),
  webhookUrl: text("webhook_url"),
  webhookSecret: varchar("webhook_secret", { length: 128 }),
  createdAt: timestamp("created_at").defaultNow(),
}, (table) => [
  index("idx_endorsements_subject_active")
    .on(table.subjectWallet, table.status, table.createdAt)
    .where(sql`status = 'active'`),
]);

export type Endorsement = typeof endorsements.$inferSelect;


export interface ACPProduct {
  id: string;
  name: string;
  description: string;
  pricing: {
    type: "fixed" | "variable";
    amount: string;
    currency: string;
    note?: string;
  };
  inputs: Record<string, string>;
  outputs: Record<string, string>;
  checkout_requirements?: {
    payer_wallet: string;
    payer_wallet_signature: string;
    message_format: string;
    message_format_example: string;
    signing_algorithm: string;
  };
}

export const MAX_ONCHAIN_FILENAME_LEN = 255;
export const MAX_ONCHAIN_AUTHOR_LEN = 128;

export const sha256HexSchema = z
  .string()
  .length(64, "SHA-256 hash must be exactly 64 hex characters")
  .regex(/^[a-fA-F0-9]+$/, "Must be a valid hex string")
  .transform((v) => v.toLowerCase());

export const acpCheckoutRequestSchema = z.object({
  product_id: z.string(),
  inputs: z.object({
    hash: sha256HexSchema,
    name: z.string().min(1, "Filename is required").max(MAX_ONCHAIN_FILENAME_LEN, `Filename must be at most ${MAX_ONCHAIN_FILENAME_LEN} characters`),
    author: z.string().max(MAX_ONCHAIN_AUTHOR_LEN, `author must be at most ${MAX_ONCHAIN_AUTHOR_LEN} characters`).optional(),
    metadata: decisionMetadata.optional(),
  }).strict(),
  buyer: z.object({
    type: z.enum(["agent", "user"]),
    id: z.string().optional(),
  }).optional(),
  payer_wallet: z.string().optional(),
  payer_wallet_signature: z.string().optional(),
});

export type ACPCheckoutRequest = z.infer<typeof acpCheckoutRequestSchema>;

export interface ACPCheckoutResponse {
  checkout_id: string;
  product_id: string;
  amount: string;
  currency: string;
  status: "pending" | "ready";
  execution: {
    type: "spl_token_transfer";
    mode: "direct";
    chain_id: string;
    network: "mainnet" | "devnet" | "localnet";
    token: string | null;
    token_symbol: "KALLIDO";
    token_decimals: number | null;
    pay_to: string | null;
    amount_base_units: string;
    payer_wallet: string | null;
    instructions: string;
  };
  expires_at: string;
}

export const acpConfirmRequestSchema = z.object({
  checkout_id: z.string(),
  tx_hash: z.string().regex(SIGNATURE_RE, "Transaction signature must be 64 bytes in base58 (Solana)"),
});

export type ACPConfirmRequest = z.infer<typeof acpConfirmRequestSchema>;

export interface ACPConfirmResponse {
  status: "confirmed" | "pending" | "failed";
  checkout_id: string;
  tx_hash: string;
  record_id?: string;
  sheet_url?: string;
  record_url?: string;
  explorer_url?: string;
  message?: string;
}

export const commerceCheckouts = pgTable("commerce_checkouts", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  quote: jsonb("quote").$type<ACPCheckoutResponse>().notNull(),
  agentId: varchar("agent_id").references(() => agents.id),
  productId: varchar("product_id").notNull(),
  hash: text("hash").notNull(),
  name: text("name").notNull(),
  author: text("author"),
  metadata: jsonb("metadata"),
  buyerType: varchar("buyer_type").default("agent"),
  buyerId: varchar("buyer_id"),
  userId: varchar("user_id").references(() => users.id),
  status: varchar("status").default("pending"),
  expectedReceiver: text("expected_receiver"),
  expectedValue: text("expected_value"),
  expectedData: text("expected_data"),
  txHash: text("tx_hash").unique(),             // unique: prevents replay of same tx across checkouts
  anchorId: varchar("anchor_id").references(() => anchors.id),
  expiresAt: timestamp("expires_at").notNull(),
  createdAt: timestamp("created_at").defaultNow(),
  confirmedAt: timestamp("confirmed_at"),
}, (table) => [
  index("idx_checkout_account_time").on(table.userId, table.createdAt),
  check("commerce_checkouts_hash_lowercase", sql`hash = lower(hash)`),
]);

export type CommerceCheckout = typeof commerceCheckouts.$inferSelect;

export const apiKeys = pgTable("api_keys", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  keyHash: varchar("key_hash").notNull().unique(),
  keyPrefix: varchar("key_prefix").notNull(),
  userId: varchar("user_id").notNull().references(() => users.id, { onDelete: 'cascade' }),
  agentId: varchar("agent_id"),
  name: varchar("name").notNull(),
  lastUsedAt: timestamp("last_used_at"),
  requestCount: integer("request_count").default(0),
  isActive: boolean("is_active").default(true),
  previousKeyHash: varchar("previous_key_hash"),
  previousKeyExpiresAt: timestamp("previous_key_expires_at"),
  createdAt: timestamp("created_at").defaultNow(),
}, (table) => [
  foreignKey({
    name: "api_keys_agent_owner_fk",
    columns: [table.agentId, table.userId],
    foreignColumns: [agents.id, agents.ownerAccountId],
  }),
  index("idx_api_keys_agent").on(table.agentId),
]);

export type ApiKey = typeof apiKeys.$inferSelect;


export const visits = pgTable("visits", {
  id: serial("id").primaryKey(),
  ipHash: varchar("ip_hash", { length: 64 }).notNull(),
  userAgent: text("user_agent"),
  isAgent: boolean("is_agent").default(false).notNull(),
  path: varchar("path", { length: 512 }).notNull(),
  utmSource: varchar("utm_source", { length: 128 }),
  utmMedium: varchar("utm_medium", { length: 128 }),
  utmContent: varchar("utm_content", { length: 256 }),
  referrerHost: varchar("referrer_host", { length: 128 }),
  createdAt: timestamp("created_at").defaultNow(),
}, (table) => [
  index("idx_visits_referrer_host")
    .on(table.referrerHost)
    .where(sql`referrer_host IS NOT NULL`),
]);

export const creditPurchases = pgTable("credit_purchases", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  userId: varchar("user_id").notNull().references(() => users.id, { onDelete: 'cascade' }),
  packageId: varchar("package_id").notNull(),
  txHash: varchar("tx_hash").notNull().unique(),
  creditsAdded: integer("credits_added").notNull(),
  priceUsdc: varchar("price_usdc").notNull(),
  network: varchar("network").default("solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp"),
  createdAt: timestamp("created_at").defaultNow(),
});

export const stripeCreditCheckouts = pgTable("stripe_credit_checkouts", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  userId: varchar("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  packageId: varchar("package_id").notNull(),
  credits: integer("credits").notNull(),
  amountUsdCents: integer("amount_usd_cents").notNull(),
  currency: varchar("currency", { length: 3 }).default("usd").notNull(),
  status: varchar("status", { length: 16 }).default("pending").notNull(),
  stripeSessionId: varchar("stripe_session_id").unique(),
  stripePaymentIntentId: varchar("stripe_payment_intent_id").unique(),
  fulfilledAt: timestamp("fulfilled_at", { withTimezone: true }),
  expiresAt: timestamp("expires_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
  index("idx_stripe_credit_checkouts_user_created").on(table.userId, table.createdAt),
  check("stripe_credit_checkouts_status_check", sql`status IN ('pending', 'paid', 'expired')`),
  check("stripe_credit_checkouts_currency_check", sql`currency = 'usd'`),
  check("stripe_credit_checkouts_amount_check", sql`amount_usd_cents > 0`),
  check("stripe_credit_checkouts_credits_check", sql`credits > 0`),
]);

export type StripeCreditCheckout = typeof stripeCreditCheckouts.$inferSelect;

export const conversionEvents = pgTable("conversion_events", {
  id: serial("id").primaryKey(),
  eventType: varchar("event_type", { length: 96 }).notNull(),
  stage: varchar("stage", { length: 32 }).notNull(),
  outcome: varchar("outcome", { length: 32 }).notNull(),
  httpStatus: integer("http_status"),
  httpClass: varchar("http_class", { length: 3 }).notNull(),
  trafficSegment: varchar("traffic_segment", { length: 32 }).notNull(),
  ipHash: varchar("ip_hash", { length: 64 }),
  visitorKey: varchar("visitor_key", { length: 64 }),
  referrerHost: varchar("referrer_host", { length: 128 }),
  utmSource: varchar("utm_source", { length: 128 }),
  dedupKey: varchar("dedup_key", { length: 160 }),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
  index("idx_conversion_events_day_funnel").on(table.createdAt, table.stage, table.outcome),
  index("idx_conversion_events_day_segment").on(table.createdAt, table.trafficSegment),
  index("idx_conversion_events_day_http").on(table.createdAt, table.httpClass),
  index("idx_conversion_events_ip_time").on(table.ipHash, table.createdAt),
  index("idx_conversion_events_visitor_time").on(table.visitorKey, table.createdAt),
  index("idx_conversion_events_dedup_lookup").on(table.dedupKey),
  check("conversion_events_stage_check", sql`stage IN ('cta', 'registration', 'record', 'purchase')`),
  check("conversion_events_outcome_check", sql`outcome IN ('seen', 'clicked', 'started', 'success', 'failure')`),
  check("conversion_events_http_class_check", sql`http_class IN ('0xx', '2xx', '3xx', '4xx', '5xx')`),
  check("conversion_events_http_status_check", sql`http_status IS NULL OR http_status BETWEEN 100 AND 599`),
]);

export const conversionTelemetryWriteFailures = pgTable("conversion_telemetry_write_failures", {
  occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index("idx_conversion_telemetry_write_failures_at").on(table.occurredAt),
]);

export const conversionTelemetryAlertState = pgTable("conversion_telemetry_alert_state", {
  alertKey: text("alert_key").primaryKey(),
  leaseToken: text("lease_token"),
  leaseUntil: timestamp("lease_until", { withTimezone: true }),
  nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true }),
  lastSentAt: timestamp("last_sent_at", { withTimezone: true }),
});

export type ConversionEvent = typeof conversionEvents.$inferSelect;

export const conversionEventDedupKeys = pgTable("conversion_event_dedup_keys", {
  dedupKey: varchar("dedup_key", { length: 160 }).primaryKey(),
  recordId: varchar("record_id").notNull().references(() => anchors.id, { onDelete: "cascade" }),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

export type CreditPurchase = typeof creditPurchases.$inferSelect;

export const creditPurchaseIntents = pgTable("credit_purchase_intents", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  userId: varchar("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  packageId: varchar("package_id").notNull(),
  intentToken: varchar("intent_token").notNull().unique(),
  payerAddress: varchar("payer_address").notNull(),
  priceUsdcRaw: varchar("price_usdc_raw"),
  expiresAt: timestamp("expires_at").notNull(),
  createdAt: timestamp("created_at").defaultNow(),
});

export type CreditPurchaseIntent = typeof creditPurchaseIntents.$inferSelect;

export const agentIncidents = pgTable("agent_incidents", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  walletAddress: varchar("wallet_address").notNull(),
  anchorId: varchar("anchor_id"),
  type: varchar("type").notNull(),
  status: varchar("status").default("proposed").notNull(),
  reason: text("reason"),
  autoConfirmed: boolean("auto_confirmed").default(false),
  detectedAt: timestamp("detected_at").defaultNow(),
  confirmedAt: timestamp("confirmed_at"),
  notes: text("notes"),
}, (table) => [
  index("idx_incidents_wallet").on(table.walletAddress),
  index("idx_incidents_wallet_type_status").on(table.walletAddress, table.type, table.status),
  uniqueIndex("idx_incidents_dedupe")
    .on(table.walletAddress, table.anchorId, table.type, table.reason)
    .where(sql`anchor_id IS NOT NULL AND reason IS NOT NULL`),
  check("chk_incident_type", sql`type IN ('minor', 'major')`),
  check("chk_incident_status", sql`status IN ('proposed', 'confirmed', 'rejected')`),
]);

export type AgentIncident = typeof agentIncidents.$inferSelect;

export const agentOutcomes = pgTable("agent_outcomes", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  anchorId: varchar("anchor_id").notNull().references(() => anchors.id, { onDelete: "cascade" }),
  userId: varchar("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  anchoredConfidence: real("anchored_confidence").notNull(),
  outcomeScore: real("outcome_score").notNull(),
  confidenceGap: real("confidence_gap").notNull(),
  visibility: varchar("visibility").default("public").notNull(),
  submittedAt: timestamp("submitted_at").defaultNow().notNull(),
}, (table) => [
  index("idx_agent_outcomes_user_id").on(table.userId),
  index("idx_agent_outcomes_anchor_id").on(table.anchorId),
  uniqueIndex("idx_agent_outcomes_anchor_unique").on(table.anchorId),
  index("idx_agent_outcomes_user_vis_time").on(table.userId, table.visibility, table.submittedAt),
  index("idx_agent_outcomes_user_time").on(table.userId, table.submittedAt),
  index("idx_agent_outcomes_user_private")
    .on(table.userId, table.submittedAt)
    .where(sql`visibility = 'private'`),
  check("chk_anchored_confidence", sql`anchored_confidence >= 0 AND anchored_confidence <= 1`),
  check("chk_outcome_score", sql`outcome_score >= 0 AND outcome_score <= 1`),
]);

export type AgentOutcome = typeof agentOutcomes.$inferSelect;

export const alignmentChecks = pgTable("alignment_checks", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  userId: varchar("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  anchorId: varchar("anchor_id").notNull().references(() => anchors.id, { onDelete: "cascade" }),
  linkedAnchorId: varchar("linked_anchor_id").references(() => anchors.id, { onDelete: "set null" }),
  intentHash: varchar("intent_hash", { length: 64 }).notNull(),
  alignmentScore: integer("alignment_score"),
  mismatchAt: timestamp("mismatch_at"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (table) => [
  uniqueIndex("idx_alignment_checks_anchor_unique").on(table.anchorId),
  index("idx_alignment_checks_user_time").on(table.userId, table.createdAt),
  index("idx_alignment_checks_mismatch_scan")
    .on(table.createdAt)
    .where(sql`linked_anchor_id IS NULL AND mismatch_at IS NULL`),
  check("chk_alignment_score_range", sql`alignment_score IS NULL OR (alignment_score >= 0 AND alignment_score <= 100)`),
]);

export type AlignmentCheck = typeof alignmentChecks.$inferSelect;

export const trackRecordSnapshots = pgTable("track_record_snapshots", {
  id: serial("id").primaryKey(),
  walletAddress: text("wallet_address").notNull(),
  score: integer("score").notNull().default(0),
  level: text("level").notNull().default("New"),
  anchorTotal: integer("anchor_total").notNull().default(0),
  activeEndorsements: integer("active_endorsements").notNull().default(0),
  snapshotDate: date("snapshot_date").notNull().default(sql`CURRENT_DATE`),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  rank: integer("rank"),
  recordData: jsonb("record_data"),
  finalityVersion: integer("finality_version").notNull().default(0),
}, (table) => [
  uniqueIndex("idx_snapshots_wallet_date").on(table.walletAddress, table.snapshotDate),
]);

export const rankingsSnapshot = pgTable("rankings_snapshot", {
  id: integer("id").primaryKey().default(1),
  entries: jsonb("entries").notNull(),
  computedAt: timestamp("computed_at", { withTimezone: true }).notNull().defaultNow(),
  finalityVersion: integer("finality_version").notNull().default(0),
}, () => [
  check("single_row", sql`id = 1`),
]);

export const fleets = pgTable("fleets", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  ownerUserId: varchar("owner_user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  name: varchar("name", { length: 80 }).notNull(),
  slug: varchar("slug", { length: 60 }).notNull().unique(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (table) => [
  index("idx_fleets_owner").on(table.ownerUserId),
  check("chk_fleet_slug_format", sql`slug ~ '^[a-z0-9][a-z0-9-]{1,58}[a-z0-9]$'`),
]);

export type Fleet = typeof fleets.$inferSelect;

export const fleetMembers = pgTable("fleet_members", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  fleetId: varchar("fleet_id").notNull().references(() => fleets.id, { onDelete: "cascade" }),
  walletAddress: varchar("wallet_address").notNull(),
  recordMethod: varchar("record_method").notNull(),
  addedAt: timestamp("added_at").defaultNow().notNull(),
}, (table) => [
  uniqueIndex("idx_fleet_members_unique").on(table.fleetId, table.walletAddress),
  index("idx_fleet_members_wallet").on(table.walletAddress),
  check("chk_fleet_member_record_method", sql`record_method IN ('owner_wallet', 'signature', 'api_key')`),
]);

export type FleetMember = typeof fleetMembers.$inferSelect;

export const rateLimitCounters = pgTable("rate_limit_counters", {
  bucket: text("bucket").primaryKey(),
  count: integer("count").notNull().default(0),
  resetAt: timestamp("reset_at", { withTimezone: true }).notNull(),
}, (table) => [
  index("rate_limit_counters_reset_at_idx").on(table.resetAt),
]);

export const conversionFailureMarks = pgTable("conversion_failure_marks", {
  id: uuid("id").defaultRandom().primaryKey(),
  occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull(),
}, table => [index("idx_conversion_failure_marks_occurred_at").on(table.occurredAt)]);

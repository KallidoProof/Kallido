CREATE TABLE "agent_incidents" (
	"id" varchar PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"wallet_address" varchar NOT NULL,
	"anchor_id" varchar,
	"type" varchar NOT NULL,
	"status" varchar DEFAULT 'proposed' NOT NULL,
	"reason" text,
	"auto_confirmed" boolean DEFAULT false,
	"detected_at" timestamp DEFAULT now(),
	"confirmed_at" timestamp,
	"notes" text,
	CONSTRAINT "chk_incident_type" CHECK (type IN ('minor', 'major')),
	CONSTRAINT "chk_incident_status" CHECK (status IN ('proposed', 'confirmed', 'rejected'))
);
--> statement-breakpoint
CREATE TABLE "agent_outcomes" (
	"id" varchar PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"anchor_id" varchar NOT NULL,
	"user_id" varchar NOT NULL,
	"anchored_confidence" real NOT NULL,
	"outcome_score" real NOT NULL,
	"confidence_gap" real NOT NULL,
	"visibility" varchar DEFAULT 'public' NOT NULL,
	"submitted_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "chk_anchored_confidence" CHECK (anchored_confidence >= 0 AND anchored_confidence <= 1),
	CONSTRAINT "chk_outcome_score" CHECK (outcome_score >= 0 AND outcome_score <= 1)
);
--> statement-breakpoint
CREATE TABLE "agents" (
	"id" varchar PRIMARY KEY NOT NULL,
	"name" varchar NOT NULL,
	"owner_account_id" varchar NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"last_seen_at" timestamp,
	CONSTRAINT "agents_id_owner_unique" UNIQUE("id","owner_account_id")
);
--> statement-breakpoint
CREATE TABLE "alignment_checks" (
	"id" varchar PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" varchar NOT NULL,
	"anchor_id" varchar NOT NULL,
	"linked_anchor_id" varchar,
	"intent_hash" varchar(64) NOT NULL,
	"alignment_score" integer,
	"mismatch_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "chk_alignment_score_range" CHECK (alignment_score IS NULL OR (alignment_score >= 0 AND alignment_score <= 100))
);
--> statement-breakpoint
CREATE TABLE "anchors" (
	"id" varchar PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" varchar NOT NULL,
	"agent_id" varchar,
	"name" text NOT NULL,
	"hash" text NOT NULL,
	"mime_type" varchar,
	"size_bytes" integer,
	"author" text,
	"author_signature" text,
	"tx_hash" text,
	"tx_url" text,
	"payment_tx_hash" text,
	"chain_status" varchar DEFAULT 'pending',
	"finalized_at" timestamp,
	"finality_evidence" jsonb,
	"sheet_url" text,
	"is_public" boolean DEFAULT true,
	"webhook_url" text,
	"webhook_signing_secret" text,
	"webhook_base_url" text,
	"webhook_status" varchar,
	"webhook_last_attempt" timestamp,
	"webhook_attempts" integer DEFAULT 0,
	"webhook_lease_token" varchar(64),
	"webhook_lease_expires_at" timestamp,
	"chain_latency_ms" integer,
	"auth_method" varchar,
	"metadata" jsonb,
	"created_at" timestamp DEFAULT now(),
	"updated_at" timestamp DEFAULT now(),
	CONSTRAINT "anchors_hash_unique" UNIQUE("hash"),
	CONSTRAINT "anchors_hash_lowercase" CHECK (hash = lower(hash))
);
--> statement-breakpoint
CREATE TABLE "api_keys" (
	"id" varchar PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"key_hash" varchar NOT NULL,
	"key_prefix" varchar NOT NULL,
	"user_id" varchar NOT NULL,
	"agent_id" varchar,
	"name" varchar NOT NULL,
	"last_used_at" timestamp,
	"request_count" integer DEFAULT 0,
	"is_active" boolean DEFAULT true,
	"previous_key_hash" varchar,
	"previous_key_expires_at" timestamp,
	"created_at" timestamp DEFAULT now(),
	CONSTRAINT "api_keys_key_hash_unique" UNIQUE("key_hash")
);
--> statement-breakpoint
CREATE TABLE "commerce_checkouts" (
	"id" varchar PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"quote" jsonb NOT NULL,
	"agent_id" varchar,
	"product_id" varchar NOT NULL,
	"hash" text NOT NULL,
	"name" text NOT NULL,
	"author" text,
	"metadata" jsonb,
	"buyer_type" varchar DEFAULT 'agent',
	"buyer_id" varchar,
	"user_id" varchar,
	"status" varchar DEFAULT 'pending',
	"expected_receiver" text,
	"expected_value" text,
	"expected_data" text,
	"tx_hash" text,
	"anchor_id" varchar,
	"expires_at" timestamp NOT NULL,
	"created_at" timestamp DEFAULT now(),
	"confirmed_at" timestamp,
	CONSTRAINT "commerce_checkouts_tx_hash_unique" UNIQUE("tx_hash"),
	CONSTRAINT "commerce_checkouts_hash_lowercase" CHECK (hash = lower(hash))
);
--> statement-breakpoint
CREATE TABLE "conversion_event_dedup_keys" (
	"dedup_key" varchar(160) PRIMARY KEY NOT NULL,
	"record_id" varchar NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "conversion_events" (
	"id" serial PRIMARY KEY NOT NULL,
	"event_type" varchar(96) NOT NULL,
	"stage" varchar(32) NOT NULL,
	"outcome" varchar(32) NOT NULL,
	"http_status" integer,
	"http_class" varchar(3) NOT NULL,
	"traffic_segment" varchar(32) NOT NULL,
	"ip_hash" varchar(64),
	"visitor_key" varchar(64),
	"referrer_host" varchar(128),
	"utm_source" varchar(128),
	"dedup_key" varchar(160),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "conversion_events_stage_check" CHECK (stage IN ('cta', 'registration', 'record', 'purchase')),
	CONSTRAINT "conversion_events_outcome_check" CHECK (outcome IN ('seen', 'clicked', 'started', 'success', 'failure')),
	CONSTRAINT "conversion_events_http_class_check" CHECK (http_class IN ('0xx', '2xx', '3xx', '4xx', '5xx')),
	CONSTRAINT "conversion_events_http_status_check" CHECK (http_status IS NULL OR http_status BETWEEN 100 AND 599)
);
--> statement-breakpoint
CREATE TABLE "conversion_failure_marks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"occurred_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "conversion_telemetry_alert_state" (
	"alert_key" text PRIMARY KEY NOT NULL,
	"lease_token" text,
	"lease_until" timestamp with time zone,
	"next_attempt_at" timestamp with time zone,
	"last_sent_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "conversion_telemetry_write_failures" (
	"occurred_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "credit_purchase_intents" (
	"id" varchar PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" varchar NOT NULL,
	"package_id" varchar NOT NULL,
	"intent_token" varchar NOT NULL,
	"payer_address" varchar NOT NULL,
	"price_usdc_raw" varchar,
	"expires_at" timestamp NOT NULL,
	"created_at" timestamp DEFAULT now(),
	CONSTRAINT "credit_purchase_intents_intent_token_unique" UNIQUE("intent_token")
);
--> statement-breakpoint
CREATE TABLE "credit_purchases" (
	"id" varchar PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" varchar NOT NULL,
	"package_id" varchar NOT NULL,
	"tx_hash" varchar NOT NULL,
	"credits_added" integer NOT NULL,
	"price_usdc" varchar NOT NULL,
	"network" varchar DEFAULT 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp',
	"created_at" timestamp DEFAULT now(),
	CONSTRAINT "credit_purchases_tx_hash_unique" UNIQUE("tx_hash")
);
--> statement-breakpoint
CREATE TABLE "endorsements" (
	"id" varchar PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"subject_wallet" varchar NOT NULL,
	"endorser_wallet" varchar NOT NULL,
	"endorser_name" varchar NOT NULL,
	"domain" varchar NOT NULL,
	"framework" varchar NOT NULL,
	"title" text NOT NULL,
	"description" text,
	"expires_at" timestamp,
	"status" varchar DEFAULT 'active',
	"revoked_at" timestamp,
	"expiry_notified_at" timestamp,
	"webhook_url" text,
	"webhook_secret" varchar(128),
	"created_at" timestamp DEFAULT now()
);
--> statement-breakpoint
CREATE TABLE "fleet_members" (
	"id" varchar PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"fleet_id" varchar NOT NULL,
	"wallet_address" varchar NOT NULL,
	"record_method" varchar NOT NULL,
	"added_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "chk_fleet_member_record_method" CHECK (record_method IN ('owner_wallet', 'signature', 'api_key'))
);
--> statement-breakpoint
CREATE TABLE "fleets" (
	"id" varchar PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_user_id" varchar NOT NULL,
	"name" varchar(80) NOT NULL,
	"slug" varchar(60) NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "fleets_slug_unique" UNIQUE("slug"),
	CONSTRAINT "chk_fleet_slug_format" CHECK (slug ~ '^[a-z0-9][a-z0-9-]{1,58}[a-z0-9]$')
);
--> statement-breakpoint
CREATE TABLE "rankings_snapshot" (
	"id" integer PRIMARY KEY DEFAULT 1 NOT NULL,
	"entries" jsonb NOT NULL,
	"computed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finality_version" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "single_row" CHECK (id = 1)
);
--> statement-breakpoint
CREATE TABLE "rate_limit_counters" (
	"bucket" text PRIMARY KEY NOT NULL,
	"count" integer DEFAULT 0 NOT NULL,
	"reset_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "record_callback_outbox" (
	"id" text PRIMARY KEY DEFAULT gen_random_uuid()::text NOT NULL,
	"anchor_id" varchar NOT NULL,
	"destination" text NOT NULL,
	"callback_attempts" integer NOT NULL,
	"status" varchar DEFAULT 'pending' NOT NULL,
	"delivery_attempts" integer DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp with time zone DEFAULT now() NOT NULL,
	"lease_token" text,
	"lease_expires_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"delivered_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "sessions" (
	"sid" varchar PRIMARY KEY NOT NULL,
	"sess" jsonb NOT NULL,
	"expire" timestamp NOT NULL
);
--> statement-breakpoint
CREATE TABLE "stripe_credit_checkouts" (
	"id" varchar PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" varchar NOT NULL,
	"package_id" varchar NOT NULL,
	"credits" integer NOT NULL,
	"amount_usd_cents" integer NOT NULL,
	"currency" varchar(3) DEFAULT 'usd' NOT NULL,
	"status" varchar(16) DEFAULT 'pending' NOT NULL,
	"stripe_session_id" varchar,
	"stripe_payment_intent_id" varchar,
	"fulfilled_at" timestamp with time zone,
	"expires_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "stripe_credit_checkouts_stripe_session_id_unique" UNIQUE("stripe_session_id"),
	CONSTRAINT "stripe_credit_checkouts_stripe_payment_intent_id_unique" UNIQUE("stripe_payment_intent_id"),
	CONSTRAINT "stripe_credit_checkouts_status_check" CHECK (status IN ('pending', 'paid', 'expired')),
	CONSTRAINT "stripe_credit_checkouts_currency_check" CHECK (currency = 'usd'),
	CONSTRAINT "stripe_credit_checkouts_amount_check" CHECK (amount_usd_cents > 0),
	CONSTRAINT "stripe_credit_checkouts_credits_check" CHECK (credits > 0)
);
--> statement-breakpoint
CREATE TABLE "track_record_snapshots" (
	"id" serial PRIMARY KEY NOT NULL,
	"wallet_address" text NOT NULL,
	"score" integer DEFAULT 0 NOT NULL,
	"level" text DEFAULT 'New' NOT NULL,
	"anchor_total" integer DEFAULT 0 NOT NULL,
	"active_endorsements" integer DEFAULT 0 NOT NULL,
	"snapshot_date" date DEFAULT CURRENT_DATE NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"rank" integer,
	"record_data" jsonb,
	"finality_version" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "users" (
	"id" varchar PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"wallet_address" varchar NOT NULL,
	"email" varchar,
	"first_name" varchar,
	"last_name" varchar,
	"company_name" varchar,
	"is_trial" boolean DEFAULT false,
	"trial_quota" integer DEFAULT 0,
	"trial_used" integer DEFAULT 0,
	"credit_balance" integer DEFAULT 0,
	"agent_name" varchar,
	"agent_description" text,
	"agent_website" varchar,
	"agent_category" varchar,
	"is_public_profile" boolean DEFAULT false,
	"registration_ip_hash" varchar(64),
	"webhook_url" text,
	"webhook_secret" varchar(128),
	"created_at" timestamp DEFAULT now(),
	"updated_at" timestamp DEFAULT now(),
	CONSTRAINT "users_wallet_address_unique" UNIQUE("wallet_address")
);
--> statement-breakpoint
CREATE TABLE "visits" (
	"id" serial PRIMARY KEY NOT NULL,
	"ip_hash" varchar(64) NOT NULL,
	"user_agent" text,
	"is_agent" boolean DEFAULT false NOT NULL,
	"path" varchar(512) NOT NULL,
	"utm_source" varchar(128),
	"utm_medium" varchar(128),
	"utm_content" varchar(256),
	"referrer_host" varchar(128),
	"created_at" timestamp DEFAULT now()
);
--> statement-breakpoint
ALTER TABLE "agent_outcomes" ADD CONSTRAINT "agent_outcomes_anchor_id_anchors_id_fk" FOREIGN KEY ("anchor_id") REFERENCES "public"."anchors"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_outcomes" ADD CONSTRAINT "agent_outcomes_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agents" ADD CONSTRAINT "agents_owner_account_id_users_id_fk" FOREIGN KEY ("owner_account_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "alignment_checks" ADD CONSTRAINT "alignment_checks_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "alignment_checks" ADD CONSTRAINT "alignment_checks_anchor_id_anchors_id_fk" FOREIGN KEY ("anchor_id") REFERENCES "public"."anchors"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "alignment_checks" ADD CONSTRAINT "alignment_checks_linked_anchor_id_anchors_id_fk" FOREIGN KEY ("linked_anchor_id") REFERENCES "public"."anchors"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "anchors" ADD CONSTRAINT "anchors_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "anchors" ADD CONSTRAINT "anchors_agent_owner_fk" FOREIGN KEY ("agent_id","user_id") REFERENCES "public"."agents"("id","owner_account_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "api_keys" ADD CONSTRAINT "api_keys_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "api_keys" ADD CONSTRAINT "api_keys_agent_owner_fk" FOREIGN KEY ("agent_id","user_id") REFERENCES "public"."agents"("id","owner_account_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commerce_checkouts" ADD CONSTRAINT "commerce_checkouts_agent_id_agents_id_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."agents"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commerce_checkouts" ADD CONSTRAINT "commerce_checkouts_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commerce_checkouts" ADD CONSTRAINT "commerce_checkouts_anchor_id_anchors_id_fk" FOREIGN KEY ("anchor_id") REFERENCES "public"."anchors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "conversion_event_dedup_keys" ADD CONSTRAINT "conversion_event_dedup_keys_record_id_anchors_id_fk" FOREIGN KEY ("record_id") REFERENCES "public"."anchors"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "credit_purchase_intents" ADD CONSTRAINT "credit_purchase_intents_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "credit_purchases" ADD CONSTRAINT "credit_purchases_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fleet_members" ADD CONSTRAINT "fleet_members_fleet_id_fleets_id_fk" FOREIGN KEY ("fleet_id") REFERENCES "public"."fleets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fleets" ADD CONSTRAINT "fleets_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stripe_credit_checkouts" ADD CONSTRAINT "stripe_credit_checkouts_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_incidents_wallet" ON "agent_incidents" USING btree ("wallet_address");--> statement-breakpoint
CREATE INDEX "idx_incidents_wallet_type_status" ON "agent_incidents" USING btree ("wallet_address","type","status");--> statement-breakpoint
CREATE UNIQUE INDEX "idx_incidents_dedupe" ON "agent_incidents" USING btree ("wallet_address","anchor_id","type","reason") WHERE anchor_id IS NOT NULL AND reason IS NOT NULL;--> statement-breakpoint
CREATE INDEX "idx_agent_outcomes_user_id" ON "agent_outcomes" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "idx_agent_outcomes_anchor_id" ON "agent_outcomes" USING btree ("anchor_id");--> statement-breakpoint
CREATE UNIQUE INDEX "idx_agent_outcomes_anchor_unique" ON "agent_outcomes" USING btree ("anchor_id");--> statement-breakpoint
CREATE INDEX "idx_agent_outcomes_user_vis_time" ON "agent_outcomes" USING btree ("user_id","visibility","submitted_at");--> statement-breakpoint
CREATE INDEX "idx_agent_outcomes_user_time" ON "agent_outcomes" USING btree ("user_id","submitted_at");--> statement-breakpoint
CREATE INDEX "idx_agent_outcomes_user_private" ON "agent_outcomes" USING btree ("user_id","submitted_at") WHERE visibility = 'private';--> statement-breakpoint
CREATE INDEX "idx_agents_owner_account" ON "agents" USING btree ("owner_account_id");--> statement-breakpoint
CREATE INDEX "idx_agents_owner_last_seen" ON "agents" USING btree ("owner_account_id","last_seen_at");--> statement-breakpoint
CREATE UNIQUE INDEX "idx_alignment_checks_anchor_unique" ON "alignment_checks" USING btree ("anchor_id");--> statement-breakpoint
CREATE INDEX "idx_alignment_checks_user_time" ON "alignment_checks" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE INDEX "idx_alignment_checks_mismatch_scan" ON "alignment_checks" USING btree ("created_at") WHERE linked_anchor_id IS NULL AND mismatch_at IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "anchors_tx_hash_unique" ON "anchors" USING btree ("tx_hash") WHERE tx_hash IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "anchors_payment_tx_hash_unique" ON "anchors" USING btree ("payment_tx_hash") WHERE payment_tx_hash IS NOT NULL;--> statement-breakpoint
CREATE INDEX "idx_anchors_record_lookup" ON "anchors" USING btree ("user_id","created_at") WHERE chain_status = 'confirmed' AND is_public = true;--> statement-breakpoint
CREATE INDEX "idx_anchors_agent_created" ON "anchors" USING btree ("agent_id","created_at");--> statement-breakpoint
CREATE INDEX "idx_anchor_meta_decision_id" ON "anchors" USING btree ((metadata->>'decision_id')) WHERE metadata ? 'decision_id';--> statement-breakpoint
CREATE INDEX "idx_anchor_meta_model_hash" ON "anchors" USING btree ((metadata->>'model_hash')) WHERE metadata ? 'model_hash';--> statement-breakpoint
CREATE INDEX "idx_anchor_meta_strategy_hash" ON "anchors" USING btree ((metadata->>'strategy_hash')) WHERE metadata ? 'strategy_hash';--> statement-breakpoint
CREATE INDEX "idx_api_keys_agent" ON "api_keys" USING btree ("agent_id");--> statement-breakpoint
CREATE INDEX "idx_checkout_account_time" ON "commerce_checkouts" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE INDEX "idx_conversion_events_day_funnel" ON "conversion_events" USING btree ("created_at","stage","outcome");--> statement-breakpoint
CREATE INDEX "idx_conversion_events_day_segment" ON "conversion_events" USING btree ("created_at","traffic_segment");--> statement-breakpoint
CREATE INDEX "idx_conversion_events_day_http" ON "conversion_events" USING btree ("created_at","http_class");--> statement-breakpoint
CREATE INDEX "idx_conversion_events_ip_time" ON "conversion_events" USING btree ("ip_hash","created_at");--> statement-breakpoint
CREATE INDEX "idx_conversion_events_visitor_time" ON "conversion_events" USING btree ("visitor_key","created_at");--> statement-breakpoint
CREATE INDEX "idx_conversion_events_dedup_lookup" ON "conversion_events" USING btree ("dedup_key");--> statement-breakpoint
CREATE INDEX "idx_conversion_failure_marks_occurred_at" ON "conversion_failure_marks" USING btree ("occurred_at");--> statement-breakpoint
CREATE INDEX "idx_conversion_telemetry_write_failures_at" ON "conversion_telemetry_write_failures" USING btree ("occurred_at");--> statement-breakpoint
CREATE INDEX "idx_endorsements_subject_active" ON "endorsements" USING btree ("subject_wallet","status","created_at") WHERE status = 'active';--> statement-breakpoint
CREATE UNIQUE INDEX "idx_fleet_members_unique" ON "fleet_members" USING btree ("fleet_id","wallet_address");--> statement-breakpoint
CREATE INDEX "idx_fleet_members_wallet" ON "fleet_members" USING btree ("wallet_address");--> statement-breakpoint
CREATE INDEX "idx_fleets_owner" ON "fleets" USING btree ("owner_user_id");--> statement-breakpoint
CREATE INDEX "rate_limit_counters_reset_at_idx" ON "rate_limit_counters" USING btree ("reset_at");--> statement-breakpoint
CREATE INDEX "idx_record_callback_outbox_due" ON "record_callback_outbox" USING btree ("status","next_attempt_at");--> statement-breakpoint
CREATE INDEX "IDX_session_expire" ON "sessions" USING btree ("expire");--> statement-breakpoint
CREATE INDEX "idx_stripe_credit_checkouts_user_created" ON "stripe_credit_checkouts" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "idx_snapshots_wallet_date" ON "track_record_snapshots" USING btree ("wallet_address","snapshot_date");--> statement-breakpoint
CREATE INDEX "idx_visits_referrer_host" ON "visits" USING btree ("referrer_host") WHERE referrer_host IS NOT NULL;
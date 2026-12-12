-- Import engine: durable queue state, learning signals, user automations.
-- Additive and idempotent. The app also applies this lazily at runtime
-- (lib/ingest/ensure-schema.ts), so running it by hand is optional.

ALTER TABLE "statements" ADD COLUMN IF NOT EXISTS "attempts" integer NOT NULL DEFAULT 0;
ALTER TABLE "statements" ADD COLUMN IF NOT EXISTS "stage" varchar(24);
ALTER TABLE "statements" ADD COLUMN IF NOT EXISTS "summary" jsonb;
ALTER TABLE "statements" ADD COLUMN IF NOT EXISTS "supersedes_id" integer;
CREATE INDEX IF NOT EXISTS "statements_queue_idx" ON "statements" ("status", "id")
  WHERE "status" IN ('uploaded', 'processing');

ALTER TABLE "transactions" ADD COLUMN IF NOT EXISTS "category_source" varchar(12);

CREATE TABLE IF NOT EXISTS "ingest_chunks" (
  "user_id" varchar(255) NOT NULL,
  "upload_id" varchar(64) NOT NULL,
  "idx" integer NOT NULL,
  "data" text NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  PRIMARY KEY ("user_id", "upload_id", "idx")
);

CREATE TABLE IF NOT EXISTS "ingest_locks" (
  "lock_key" varchar(300) PRIMARY KEY,
  "holder" varchar(64) NOT NULL,
  "expires_at" timestamp with time zone NOT NULL
);

CREATE TABLE IF NOT EXISTS "ingest_format_memory" (
  "id" serial PRIMARY KEY,
  "user_id" varchar(255) NOT NULL,
  "header_sig" varchar(64) NOT NULL,
  "mapping" jsonb NOT NULL,
  "meta" jsonb NOT NULL,
  "uses" integer NOT NULL DEFAULT 1,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS "ingest_format_memory_user_sig_idx"
  ON "ingest_format_memory" ("user_id", "header_sig");

CREATE TABLE IF NOT EXISTS "txn_tombstones" (
  "id" serial PRIMARY KEY,
  "user_id" varchar(255) NOT NULL,
  "account_id" uuid NOT NULL,
  "statement_id" integer,
  "dedupe_signature" text NOT NULL,
  "occurrence_index" integer NOT NULL DEFAULT 0,
  "posted_date" date NOT NULL,
  "base_amount" numeric(15, 4) NOT NULL,
  "raw_description" text NOT NULL,
  "reference_id" varchar(128),
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS "txn_tombstones_identity_idx"
  ON "txn_tombstones" ("account_id", "dedupe_signature", "occurrence_index");
CREATE INDEX IF NOT EXISTS "txn_tombstones_account_date_idx"
  ON "txn_tombstones" ("user_id", "account_id", "posted_date");

CREATE TABLE IF NOT EXISTS "txn_learning_events" (
  "id" serial PRIMARY KEY,
  "user_id" varchar(255) NOT NULL,
  "kind" varchar(12) NOT NULL,
  "pattern_key" varchar(255) NOT NULL,
  "display_name" varchar(255) NOT NULL,
  "transaction_id" uuid,
  "account_id" uuid,
  "direction" varchar(3) NOT NULL,
  "value" varchar(255),
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);
CREATE INDEX IF NOT EXISTS "txn_learning_events_user_key_idx"
  ON "txn_learning_events" ("user_id", "kind", "pattern_key");

CREATE TABLE IF NOT EXISTS "txn_rules" (
  "id" serial PRIMARY KEY,
  "user_id" varchar(255) NOT NULL,
  "kind" varchar(12) NOT NULL,
  "pattern_key" varchar(255) NOT NULL,
  "display_name" varchar(255) NOT NULL,
  "account_id" uuid,
  "direction" varchar(3),
  "value" varchar(255),
  "status" varchar(8) NOT NULL DEFAULT 'active',
  "hits" integer NOT NULL DEFAULT 0,
  "last_hit_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS "txn_rules_identity_idx"
  ON "txn_rules" ("user_id", "kind", "pattern_key", (coalesce("account_id"::text, '*')));

CREATE TABLE IF NOT EXISTS "txn_rule_prompts" (
  "id" serial PRIMARY KEY,
  "user_id" varchar(255) NOT NULL,
  "fingerprint" varchar(400) NOT NULL,
  "kind" varchar(12) NOT NULL,
  "pattern_key" varchar(255) NOT NULL,
  "display_name" varchar(255) NOT NULL,
  "account_id" uuid,
  "direction" varchar(3),
  "value" varchar(255),
  "evidence" integer NOT NULL DEFAULT 0,
  "affected" integer NOT NULL DEFAULT 0,
  "status" varchar(10) NOT NULL DEFAULT 'pending',
  "snooze_evidence" integer NOT NULL DEFAULT 0,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS "txn_rule_prompts_user_fp_idx"
  ON "txn_rule_prompts" ("user_id", "fingerprint");

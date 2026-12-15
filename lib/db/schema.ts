import {
  pgTable,
  uuid,
  varchar,
  text,
  integer,
  numeric,
  boolean,
  bigint,
  date,
  timestamp,
  jsonb,
  uniqueIndex,
  index,
  serial,
  pgEnum,
  unique,
  customType,
  primaryKey,
  smallint,
} from "drizzle-orm/pg-core";
import { relations } from "drizzle-orm";
import type { UserJSON } from "@clerk/backend";

/** Postgres bytea. Blob I/O goes through raw encode/decode(?, 'base64') SQL, so
 *  this type exists for schema/migration parity and is not selected directly. */
const bytea = customType<{ data: Buffer; driverData: Buffer }>({
  dataType() {
    return "bytea";
  },
});

// ─── Enums ───────────────────────────────────────────────────────────────────

export const accountTypeEnum = pgEnum("account_type", [
  "checking",
  "savings",
  "credit",
  "investment",
  "loan",
  "unknown",
]);

export const statementStatusEnum = pgEnum("statement_status", [
  "uploaded",
  "processing",
  "completed",
  "failed",
]);

export const subcategoryTypeEnum = pgEnum("subcategory_type", [
  "discretionary",
  "semi-discretionary",
  "non-discretionary",
]);

export const flowTypeEnum = pgEnum("flow_type", [
  "inflow",
  "outflow",
  "savings",
  "misc",
]);

// ─── Users (Clerk identity) ──────────────────────────────────────────────────

export const users = pgTable(
  "users",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    clerkUserId: varchar("clerk_user_id", { length: 255 }).notNull(),
    detectTravel: varchar("detect_travel", { length: 3 }).default("Yes").notNull(),
    mainCurrency: varchar("main_currency", { length: 3 }),
    mainCurrencyTransactions: integer("main_currency_transactions").default(0).notNull(),
    mainCurrencyPercentage: numeric("main_currency_percentage", { precision: 5, scale: 2 })
      .default("0.00")
      .notNull(),
    /** Clerk `UserJSON.updated_at` (epoch ms) — used to skip redundant writes */
    clerkUpdatedAtMs: bigint("clerk_updated_at_ms", { mode: "number" }),
    primaryEmail: varchar("primary_email", { length: 255 }),
    firstName: varchar("first_name", { length: 256 }),
    lastName: varchar("last_name", { length: 256 }),
    username: varchar("username", { length: 256 }),
    imageUrl: text("image_url"),
    /** Full Clerk `UserJSON` payload (authoritative mirror) */
    clerkSnapshot: jsonb("clerk_snapshot").$type<UserJSON>(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [uniqueIndex("users_clerk_user_id_idx").on(t.clerkUserId)],
);

// ─── Accounts ────────────────────────────────────────────────────────────────

export const accounts = pgTable(
  "accounts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: varchar("user_id", { length: 255 }).notNull(),
    institutionName: varchar("institution_name", { length: 255 }),
    accountName: varchar("account_name", { length: 255 }).notNull(),
    accountType: accountTypeEnum("account_type").default("unknown").notNull(),
    cardNetwork: varchar("card_network", { length: 20 }),
    maskedNumber: varchar("masked_number", { length: 20 }),
    primaryCurrency: varchar("primary_currency", { length: 3 }).notNull(),
    countryIso: varchar("country_iso", { length: 2 }),
    isActive: boolean("is_active").default(true).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index("accounts_user_id_idx").on(t.userId),
    uniqueIndex("accounts_user_type_mask_currency_idx")
      .on(t.userId, t.accountType, t.maskedNumber, t.primaryCurrency),
  ],
);

// ─── Statements (uploaded files) ─────────────────────────────────────────────

export const statements = pgTable(
  "statements",
  {
    id: serial("id").primaryKey(),
    userId: varchar("user_id", { length: 255 }).notNull(),
    accountId: uuid("account_id").references(() => accounts.id),
    fileName: varchar("file_name", { length: 512 }).notNull(),
    fileSize: integer("file_size").notNull(),
    fileMimeType: varchar("file_mime_type", { length: 128 }).notNull(),
    fileHash: varchar("file_hash", { length: 128 }),
    /** Transient AI-processing payload (base64 JSON), nulled once processed. */
    fileData: text("file_data"),
    /** Durable original file: gzip + AES-256-GCM packed bytes (see packBlob). */
    fileBlob: bytea("file_blob"),
    /** Byte length of file_blob, for storage telemetry. */
    storedSize: integer("stored_size"),
    status: statementStatusEnum("status").default("uploaded").notNull(),
    aiModel: varchar("ai_model", { length: 128 }),
    aiProcessedAt: timestamp("ai_processed_at", { withTimezone: true }),
    aiError: text("ai_error"),
    transactionsImported: integer("transactions_imported").default(0),
    transactionsDuplicate: integer("transactions_duplicate").default(0),
    periodStart: date("period_start"),
    periodEnd: date("period_end"),
    /** Times this statement has been picked up by a worker (retry budget). */
    attempts: integer("attempts").default(0).notNull(),
    /** What the worker is doing now: reading | matching | sorting | saving. */
    stage: varchar("stage", { length: 24 }),
    /** Outcome shown to the user (see IngestSummary). */
    summary: jsonb("summary"),
    /** Earlier upload of the same file name that this one updates. */
    supersedesId: integer("supersedes_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index("statements_user_id_idx").on(t.userId),
    index("statements_file_hash_idx").on(t.userId, t.fileHash),
  ],
);

// ─── System Categories (admin-only template — the "original" hierarchy) ──────

export const systemCategories = pgTable("system_categories", {
  id: serial("id").primaryKey(),
  name: varchar("name", { length: 128 }).notNull(),
  slug: varchar("slug", { length: 128 }).notNull().unique(),
  parentId: integer("parent_id"),
  icon: varchar("icon", { length: 64 }),
  color: varchar("color", { length: 7 }),
  sortOrder: integer("sort_order").default(0).notNull(),
  subcategoryType: subcategoryTypeEnum("subcategory_type"),
  flowType: flowTypeEnum("flow_type").notNull(),
});

// ─── User Categories (per-user clone that can evolve independently) ──────────

export const userCategories = pgTable(
  "user_categories",
  {
    id: serial("id").primaryKey(),
    userId: varchar("user_id", { length: 255 }).notNull(),
    name: varchar("name", { length: 128 }).notNull(),
    slug: varchar("slug", { length: 128 }).notNull(),
    parentId: integer("parent_id"),
    icon: varchar("icon", { length: 64 }),
    color: varchar("color", { length: 7 }),
    sortOrder: integer("sort_order").default(0).notNull(),
    subcategoryType: subcategoryTypeEnum("subcategory_type"),
    flowType: flowTypeEnum("flow_type").notNull(),
    systemCategoryId: integer("system_category_id").references(() => systemCategories.id),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index("user_categories_user_idx").on(t.userId),
    uniqueIndex("user_categories_user_slug_idx").on(t.userId, t.slug),
  ],
);


// ─── Merchants (deduplicated registry) ───────────────────────────────────────

export const merchants = pgTable(
  "merchants",
  {
    id: serial("id").primaryKey(),
    canonicalName: varchar("canonical_name", { length: 255 }).notNull(),
    categoryId: integer("category_id").references(() => userCategories.id),
    mccCode: integer("mcc_code"),
    countryIso: varchar("country_iso", { length: 2 }),
    logoUrl: text("logo_url"),
    transactionCount: integer("transaction_count").default(0).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [uniqueIndex("merchants_name_idx").on(t.canonicalName)],
);

// ─── Transactions (the core financial ledger) ────────────────────────────────

export const transactions = pgTable(
  "transactions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: varchar("user_id", { length: 255 }).notNull(),
    accountId: uuid("account_id")
      .notNull()
      .references(() => accounts.id),
    statementId: integer("statement_id").references(() => statements.id),
    postedDate: date("posted_date").notNull(),
    rawDescription: text("raw_description").notNull(),
    /** Normalized date|amount|description key used with occurrenceIndex for waterproof dedupe. */
    dedupeSignature: text("dedupe_signature").notNull(),
    /** 0-based index among identical signatures in one extract (keeps Starbucks x2 same day). */
    occurrenceIndex: integer("occurrence_index").notNull().default(0),
    referenceId: varchar("reference_id", { length: 128 }),
    merchantId: integer("merchant_id").references(() => merchants.id),
    merchantName: varchar("merchant_name", { length: 255 }),
    categoryId: integer("category_id").references(() => userCategories.id),
    categoryConfidence: numeric("category_confidence", { precision: 3, scale: 2 }),
    /** Who chose the category: user | rule | learned | ai. Null on rows from before this was tracked. */
    categorySource: varchar("category_source", { length: 12 }),
    baseAmount: numeric("base_amount", { precision: 15, scale: 4 }).notNull(),
    baseCurrency: varchar("base_currency", { length: 3 }).notNull(),
    foreignAmount: numeric("foreign_amount", { precision: 15, scale: 4 }),
    foreignCurrency: varchar("foreign_currency", { length: 3 }),
    implicitFxRate: numeric("implicit_fx_rate", { precision: 12, scale: 6 }),
    implicitFxSpreadBps: numeric("implicit_fx_spread_bps", { precision: 8, scale: 2 }),
    countryIso: varchar("country_iso", { length: 2 }),
    isRecurring: boolean("is_recurring").default(false).notNull(),
    warningFlag: boolean("warning_flag").default(false).notNull(),
    aiConfidence: numeric("ai_confidence", { precision: 3, scale: 2 }),
    balanceAfter: numeric("balance_after", { precision: 15, scale: 4 }),
    note: text("note"),
    label: text("label"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index("txn_user_id_idx").on(t.userId),
    index("txn_account_date_idx").on(t.accountId, t.postedDate),
    index("txn_user_category_idx").on(t.userId, t.categoryId),
    index("txn_user_date_idx").on(t.userId, t.postedDate),
    uniqueIndex("txn_dedup_idx").on(
      t.accountId,
      t.dedupeSignature,
      t.occurrenceIndex,
    ),
  ],
);

// ─── Merchant Warning Rules (per-user persistent warning highlights) ─────────

export const merchantWarningRules = pgTable(
  "merchant_warning_rules",
  {
    id: serial("id").primaryKey(),
    userId: varchar("user_id", { length: 255 }).notNull(),
    merchantName: varchar("merchant_name", { length: 255 }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex("merchant_warning_rules_user_merchant_idx").on(t.userId, t.merchantName),
    index("merchant_warning_rules_user_idx").on(t.userId),
  ],
);

// ─── Merchant Label Rules (per-user persistent labels for matching merchants)

export const merchantLabelRules = pgTable(
  "merchant_label_rules",
  {
    id: serial("id").primaryKey(),
    userId: varchar("user_id", { length: 255 }).notNull(),
    merchantName: varchar("merchant_name", { length: 255 }).notNull(),
    label: varchar("label", { length: 20 }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex("merchant_label_rules_user_merchant_idx").on(t.userId, t.merchantName),
    index("merchant_label_rules_user_idx").on(t.userId),
  ],
);

// ─── Ignored transactions (per-user; single item OR all with a name) ────────
// scope 'item': transactionId set, hides exactly one transaction.
// scope 'name': nameKey set (lower(trim(coalesce(merchant_name, raw_description)))),
//   hides every transaction whose display name matches. Ignored rows are removed
//   from ALL analytics, charts, tables, and reads until the rule is deleted.

export const transactionIgnores = pgTable(
  "transaction_ignores",
  {
    id: serial("id").primaryKey(),
    userId: varchar("user_id", { length: 255 }).notNull(),
    scope: varchar("scope", { length: 8 }).notNull(),
    transactionId: uuid("transaction_id"),
    nameKey: varchar("name_key", { length: 255 }),
    displayName: varchar("display_name", { length: 255 }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex("transaction_ignores_user_txn_idx").on(t.userId, t.transactionId),
    uniqueIndex("transaction_ignores_user_name_idx").on(t.userId, t.nameKey),
    index("transaction_ignores_user_idx").on(t.userId),
  ],
);

// ─── Data versions (per-user cache validator) ───────────────────────────────
// Bumped by statement-level triggers installed in lib/data-version.ts on every
// write to a table that feeds the cached reads. Clients drop cached reads taken
// at an older version.

export const userDataVersions = pgTable("user_data_versions", {
  userId: varchar("user_id", { length: 255 }).primaryKey(),
  version: bigint("version", { mode: "number" }).notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
});

// ─── Double-charge watchlist exclusions (per-user permanent dismissals) ─────

export const doubleChargeWatchlistExclusions = pgTable(
  "double_charge_watchlist_exclusions",
  {
    id: serial("id").primaryKey(),
    userId: varchar("user_id", { length: 255 }).notNull(),
    merchantKey: varchar("merchant_key", { length: 96 }).notNull(),
    displayName: varchar("display_name", { length: 255 }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex("double_charge_watchlist_excl_user_key_idx").on(t.userId, t.merchantKey),
    index("double_charge_watchlist_excl_user_idx").on(t.userId),
  ],
);

// ─── Import engine (see lib/ingest) ──────────────────────────────────────────
// Created lazily by ensureIngestSchema(); declared here for schema parity.

/** Pieces of an upload too large for one request. */
export const ingestChunks = pgTable(
  "ingest_chunks",
  {
    userId: varchar("user_id", { length: 255 }).notNull(),
    uploadId: varchar("upload_id", { length: 64 }).notNull(),
    idx: integer("idx").notNull(),
    data: text("data").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.uploadId, t.idx] })],
);

/** Short lease so one import writes to a user's ledger at a time. */
export const ingestLocks = pgTable("ingest_locks", {
  lockKey: varchar("lock_key", { length: 300 }).primaryKey(),
  holder: varchar("holder", { length: 64 }).notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
});

/** Column layout of an export the user has imported before. */
export const ingestFormatMemory = pgTable(
  "ingest_format_memory",
  {
    id: serial("id").primaryKey(),
    userId: varchar("user_id", { length: 255 }).notNull(),
    headerSig: varchar("header_sig", { length: 64 }).notNull(),
    mapping: jsonb("mapping").notNull(),
    meta: jsonb("meta").notNull(),
    uses: integer("uses").default(1).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [uniqueIndex("ingest_format_memory_user_sig_idx").on(t.userId, t.headerSig)],
);

/** A transaction the user deleted. A later upload must not bring it back. */
export const txnTombstones = pgTable(
  "txn_tombstones",
  {
    id: serial("id").primaryKey(),
    userId: varchar("user_id", { length: 255 }).notNull(),
    accountId: uuid("account_id").notNull(),
    statementId: integer("statement_id"),
    dedupeSignature: text("dedupe_signature").notNull(),
    occurrenceIndex: integer("occurrence_index").default(0).notNull(),
    postedDate: date("posted_date").notNull(),
    baseAmount: numeric("base_amount", { precision: 15, scale: 4 }).notNull(),
    rawDescription: text("raw_description").notNull(),
    referenceId: varchar("reference_id", { length: 128 }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex("txn_tombstones_identity_idx").on(t.accountId, t.dedupeSignature, t.occurrenceIndex),
    index("txn_tombstones_account_date_idx").on(t.userId, t.accountId, t.postedDate),
  ],
);

/** One thing the user did by hand: evidence for an automation offer. */
export const txnLearningEvents = pgTable(
  "txn_learning_events",
  {
    id: serial("id").primaryKey(),
    userId: varchar("user_id", { length: 255 }).notNull(),
    /** skip | category | label | rename | ignore */
    kind: varchar("kind", { length: 12 }).notNull(),
    patternKey: varchar("pattern_key", { length: 255 }).notNull(),
    displayName: varchar("display_name", { length: 255 }).notNull(),
    transactionId: uuid("transaction_id"),
    accountId: uuid("account_id"),
    direction: varchar("direction", { length: 3 }).notNull(),
    value: varchar("value", { length: 255 }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index("txn_learning_events_user_key_idx").on(t.userId, t.kind, t.patternKey)],
);

/** An automation the user agreed to. The (user, kind, key, account) identity is unique. */
export const txnRules = pgTable("txn_rules", {
  id: serial("id").primaryKey(),
  userId: varchar("user_id", { length: 255 }).notNull(),
  kind: varchar("kind", { length: 12 }).notNull(),
  patternKey: varchar("pattern_key", { length: 255 }).notNull(),
  displayName: varchar("display_name", { length: 255 }).notNull(),
  accountId: uuid("account_id"),
  direction: varchar("direction", { length: 3 }),
  value: varchar("value", { length: 255 }),
  /** active | paused */
  status: varchar("status", { length: 8 }).default("active").notNull(),
  hits: integer("hits").default(0).notNull(),
  lastHitAt: timestamp("last_hit_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

/** An automation offer and the user's answer to it. */
export const txnRulePrompts = pgTable(
  "txn_rule_prompts",
  {
    id: serial("id").primaryKey(),
    userId: varchar("user_id", { length: 255 }).notNull(),
    fingerprint: varchar("fingerprint", { length: 400 }).notNull(),
    kind: varchar("kind", { length: 12 }).notNull(),
    patternKey: varchar("pattern_key", { length: 255 }).notNull(),
    displayName: varchar("display_name", { length: 255 }).notNull(),
    accountId: uuid("account_id"),
    direction: varchar("direction", { length: 3 }),
    value: varchar("value", { length: 255 }),
    evidence: integer("evidence").default(0).notNull(),
    affected: integer("affected").default(0).notNull(),
    /** pending | accepted | dismissed | snoozed */
    status: varchar("status", { length: 10 }).default("pending").notNull(),
    snoozeEvidence: integer("snooze_evidence").default(0).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [uniqueIndex("txn_rule_prompts_user_fp_idx").on(t.userId, t.fingerprint)],
);

// ─── Category Rules (AI-learned + user-defined merchant → category mapping) ──

export const categoryRules = pgTable(
  "category_rules",
  {
    id: serial("id").primaryKey(),
    userId: varchar("user_id", { length: 255 }),
    merchantPattern: varchar("merchant_pattern", { length: 255 }).notNull(),
    categoryId: integer("category_id")
      .notNull()
      .references(() => userCategories.id),
    confidence: numeric("confidence", { precision: 3, scale: 2 }).default("1.00"),
    source: varchar("source", { length: 16 }).notNull().default("ai"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index("cat_rules_user_idx").on(t.userId)],
);

// ─── Recurring Patterns ──────────────────────────────────────────────────────

export const recurringPatterns = pgTable(
  "recurring_patterns",
  {
    id: serial("id").primaryKey(),
    userId: varchar("user_id", { length: 255 }).notNull(),
    merchantName: varchar("merchant_name", { length: 255 }).notNull(),
    merchantId: integer("merchant_id").references(() => merchants.id),
    categoryId: integer("category_id").references(() => userCategories.id),
    intervalDays: integer("interval_days").notNull(),
    intervalLabel: varchar("interval_label", { length: 32 }).notNull(),
    expectedAmount: numeric("expected_amount", { precision: 15, scale: 4 }).notNull(),
    amountVariance: numeric("amount_variance", { precision: 15, scale: 4 }),
    currency: varchar("currency", { length: 3 }).notNull(),
    nextExpectedDate: date("next_expected_date"),
    lastSeenDate: date("last_seen_date"),
    occurrenceCount: integer("occurrence_count").default(0).notNull(),
    isActive: boolean("is_active").default(true).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index("recurring_user_idx").on(t.userId),
    uniqueIndex("recurring_user_merchant_idx").on(
      t.userId,
      t.merchantName,
      t.intervalLabel,
    ),
  ],
);

// ─── FX Rates (cached market mid rates) ──────────────────────────────────────

export const fxRates = pgTable(
  "fx_rates",
  {
    id: serial("id").primaryKey(),
    baseCurrency: varchar("base_currency", { length: 3 }).notNull(),
    quoteCurrency: varchar("quote_currency", { length: 3 }).notNull(),
    rateDate: date("rate_date").notNull(),
    midRate: numeric("mid_rate", { precision: 14, scale: 8 }).notNull(),
    source: varchar("source", { length: 64 }),
    fetchedAt: timestamp("fetched_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex("fx_rate_pair_date_idx").on(
      t.baseCurrency,
      t.quoteCurrency,
      t.rateDate,
    ),
  ],
);

// ─── Budgets ─────────────────────────────────────────────────────────────────

export const budgets = pgTable(
  "budgets",
  {
    id: serial("id").primaryKey(),
    userId: varchar("user_id", { length: 255 }).notNull(),
    categoryId: integer("category_id").references(() => userCategories.id),
    accountId: uuid("account_id").references(() => accounts.id),
    name: varchar("name", { length: 128 }).notNull(),
    amount: numeric("amount", { precision: 15, scale: 2 }).notNull(),
    currency: varchar("currency", { length: 3 }).notNull(),
    period: varchar("period", { length: 16 }).notNull().default("monthly"),
    rollover: boolean("rollover").default(false).notNull(),
    alertThreshold: numeric("alert_threshold", { precision: 3, scale: 2 }).default("0.80"),
    isActive: boolean("is_active").default(true).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index("budgets_user_idx").on(t.userId)],
);

// ─── Goals ───────────────────────────────────────────────────────────────────

export const goals = pgTable(
  "goals",
  {
    id: serial("id").primaryKey(),
    userId: varchar("user_id", { length: 255 }).notNull(),
    name: varchar("name", { length: 255 }).notNull(),
    targetAmount: numeric("target_amount", { precision: 15, scale: 2 }).notNull(),
    currentAmount: numeric("current_amount", { precision: 15, scale: 2 })
      .default("0")
      .notNull(),
    currency: varchar("currency", { length: 3 }).notNull(),
    targetDate: date("target_date"),
    linkedAccountIds: jsonb("linked_account_ids").$type<string[]>(),
    isCompleted: boolean("is_completed").default(false).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index("goals_user_idx").on(t.userId)],
);

// ─── AI Insights ─────────────────────────────────────────────────────────────

export const monthlyEditions = pgTable("monthly_editions", {
  userId: varchar("user_id", { length: 255 }).primaryKey(),
  issued: timestamp("issued", { withTimezone: true }),
  revision: uuid("revision").defaultRandom().notNull(),
  edition: text("edition"),
  priority: text("priority"),
});

export const aiInsights = pgTable(
  "ai_insights",
  {
    id: serial("id").primaryKey(),
    userId: varchar("user_id", { length: 255 }).notNull(),
    insightType: varchar("insight_type", { length: 64 }).notNull(),
    title: text("title").notNull(),
    body: text("body").notNull(),
    severity: varchar("severity", { length: 16 }).default("info"),
    metadata: jsonb("metadata").$type<Record<string, unknown>>(),
    isRead: boolean("is_read").default(false).notNull(),
    isDismissed: boolean("is_dismissed").default(false).notNull(),
    generatedAt: timestamp("generated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index("insights_user_idx").on(t.userId),
    index("insights_user_type_idx").on(t.userId, t.insightType),
  ],
);

// ─── AI Cost Tracking ────────────────────────────────────────────────────────

export const aiTokenCosts = pgTable("ai_token_costs", {
  id: serial("id").primaryKey(),
  provider: varchar("provider", { length: 32 }).notNull(),
  modelId: varchar("model_id", { length: 128 }).notNull().unique(),
  modelName: varchar("model_name", { length: 128 }).notNull(),
  inputCostPerMtok: numeric("input_cost_per_mtok").notNull(),
  outputCostPerMtok: numeric("output_cost_per_mtok").notNull(),
  contextWindow: integer("context_window"),
  isActive: boolean("is_active").default(true).notNull(),
  effectiveDate: date("effective_date").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

export const aiCosts = pgTable(
  "ai_costs",
  {
    id: serial("id").primaryKey(),
    userId: varchar("user_id", { length: 255 }).notNull(),
    aiModelId: varchar("ai_model_id", { length: 128 }).notNull(),
    aiQuery: varchar("ai_query", { length: 64 }).notNull(),
    inputTokens: integer("input_tokens"),
    inputCost: numeric("input_cost", { precision: 10, scale: 6 }),
    outputTokens: integer("output_tokens"),
    outputCost: numeric("output_cost", { precision: 10, scale: 6 }),
    totalCost: numeric("total_cost", { precision: 10, scale: 6 }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index("ai_costs_user_idx").on(t.userId)],
);

// ─── Net Worth ───────────────────────────────────────────────────────────────
// User-curated balance sheet + projection inputs. One row per asset/liability;
// settings live in their own single-row-per-user table.

export const netWorthKindEnum = pgEnum("net_worth_kind", ["asset", "liability"]);

export const netWorthItems = pgTable(
  "net_worth_items",
  {
    id: serial("id").primaryKey(),
    userId: varchar("user_id", { length: 255 }).notNull(),
    kind: netWorthKindEnum("kind").notNull(),
    /** Free-form sub-bucket: cash, investments, real_estate, retirement, vehicles, business, other (assets) | mortgage, credit_card, student_loan, auto_loan, personal_loan, other (liabilities) */
    category: varchar("category", { length: 32 }).notNull().default("other"),
    label: varchar("label", { length: 128 }).notNull(),
    amount: numeric("amount", { precision: 18, scale: 2 }).notNull().default("0"),
    currency: varchar("currency", { length: 3 }).notNull().default("USD"),
    /** Optional per-line override (decimal, e.g. 0.07 for 7%). When null, the
     *  global default growth rate from net_worth_settings is used. Liabilities
     *  use this as the interest rate (cost of debt). */
    growthRate: numeric("growth_rate", { precision: 6, scale: 4 }),
    notes: text("notes"),
    displayOrder: integer("display_order").default(0).notNull(),
    isActive: boolean("is_active").default(true).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index("nw_items_user_idx").on(t.userId),
    index("nw_items_user_kind_idx").on(t.userId, t.kind),
  ],
);

export const netWorthSettings = pgTable("net_worth_settings", {
  userId: varchar("user_id", { length: 255 }).primaryKey(),
  currency: varchar("currency", { length: 3 }).notNull().default("USD"),
  /** Default annual growth rate applied to assets without an override (decimal, default 0.10 = 10%). */
  defaultGrowthRate: numeric("default_growth_rate", { precision: 6, scale: 4 })
    .default("0.1000")
    .notNull(),
  /** Monthly contribution added to invested assets pre-retirement (positive). */
  monthlyContribution: numeric("monthly_contribution", { precision: 15, scale: 2 })
    .default("0")
    .notNull(),
  /** Optional monthly contribution that continues post-retirement (e.g. excess
   *  social security being reinvested). Defaults to 0. */
  monthlyContributionPost: numeric("monthly_contribution_post", { precision: 15, scale: 2 })
    .default("0")
    .notNull(),
  inflationRate: numeric("inflation_rate", { precision: 6, scale: 4 })
    .default("0.0300")
    .notNull(),
  currentAge: integer("current_age").default(35).notNull(),
  retirementAge: integer("retirement_age").default(65).notNull(),
  /** Date of birth (month + year only). Encrypted at rest -> stored as text. */
  birthMonth: text("birth_month"),
  birthYear: text("birth_year"),
  /** Annual drawdown post-retirement (today's $). */
  annualDrawdown: numeric("annual_drawdown", { precision: 15, scale: 2 })
    .default("0")
    .notNull(),
  /** Optional annual withdrawal pre-retirement (e.g. kids' college, sabbatical). */
  annualDrawdownPre: numeric("annual_drawdown_pre", { precision: 15, scale: 2 })
    .default("0")
    .notNull(),
  /** "real" subtracts inflation from growth; "nominal" leaves it raw. */
  showInflationAdjusted: boolean("show_inflation_adjusted").default(false).notNull(),
  /** Take-home annual income today (earning curve anchor). Encrypted at rest -> text. */
  annualIncome: text("annual_income"),
  /** Nominal annual raise rate; contributions are indexed to it. */
  incomeGrowthRate: numeric("income_growth_rate", { precision: 6, scale: 4 })
    .default("0.0300")
    .notNull(),
  /** Pension / Social Security annual income (today's $). */
  postRetirementIncome: numeric("post_retirement_income", { precision: 15, scale: 2 })
    .default("0")
    .notNull(),
  /** Age at which the pension/SS starts paying out. */
  postRetirementIncomeStartAge: integer("post_retirement_income_start_age")
    .default(67)
    .notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
});

// ─── File Upload Log (append-only, survives statement deletion) ─────────────

export const fileUploadLog = pgTable(
  "file_upload_log",
  {
    id: serial("id").primaryKey(),
    userId: varchar("user_id", { length: 255 }).notNull(),
    fileName: varchar("file_name", { length: 512 }).notNull(),
    fileSize: integer("file_size").notNull(),
    fileHash: varchar("file_hash", { length: 128 }),
    outcome: varchar("outcome", { length: 16 }).notNull().default("processed"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index("file_log_user_hash_idx").on(t.userId, t.fileHash),
    index("file_log_user_name_size_idx").on(t.userId, t.fileName, t.fileSize),
  ],
);

// ─── Relations ───────────────────────────────────────────────────────────────

export const accountsRelations = relations(accounts, ({ many }) => ({
  transactions: many(transactions),
  statements: many(statements),
}));

export const statementsRelations = relations(statements, ({ one, many }) => ({
  account: one(accounts, {
    fields: [statements.accountId],
    references: [accounts.id],
  }),
  transactions: many(transactions),
}));

export const systemCategoriesRelations = relations(systemCategories, ({ one, many }) => ({
  parent: one(systemCategories, {
    fields: [systemCategories.parentId],
    references: [systemCategories.id],
    relationName: "sysCatHierarchy",
  }),
  children: many(systemCategories, { relationName: "sysCatHierarchy" }),
}));

export const userCategoriesRelations = relations(userCategories, ({ one, many }) => ({
  parent: one(userCategories, {
    fields: [userCategories.parentId],
    references: [userCategories.id],
    relationName: "userCatHierarchy",
  }),
  children: many(userCategories, { relationName: "userCatHierarchy" }),
  systemCategory: one(systemCategories, {
    fields: [userCategories.systemCategoryId],
    references: [systemCategories.id],
  }),
  transactions: many(transactions),
}));

export const merchantsRelations = relations(merchants, ({ one, many }) => ({
  category: one(userCategories, {
    fields: [merchants.categoryId],
    references: [userCategories.id],
  }),
  transactions: many(transactions),
}));

export const transactionsRelations = relations(transactions, ({ one }) => ({
  account: one(accounts, {
    fields: [transactions.accountId],
    references: [accounts.id],
  }),
  category: one(userCategories, {
    fields: [transactions.categoryId],
    references: [userCategories.id],
  }),
  merchant: one(merchants, {
    fields: [transactions.merchantId],
    references: [merchants.id],
  }),
  statement: one(statements, {
    fields: [transactions.statementId],
    references: [statements.id],
  }),
}));

export const budgetsRelations = relations(budgets, ({ one }) => ({
  category: one(userCategories, {
    fields: [budgets.categoryId],
    references: [userCategories.id],
  }),
  account: one(accounts, {
    fields: [budgets.accountId],
    references: [accounts.id],
  }),
}));

export const recurringPatternsRelations = relations(recurringPatterns, ({ one }) => ({
  merchant: one(merchants, {
    fields: [recurringPatterns.merchantId],
    references: [merchants.id],
  }),
  category: one(userCategories, {
    fields: [recurringPatterns.categoryId],
    references: [userCategories.id],
  }),
}));

export const goalsRelations = relations(goals, ({ many }) => ({
  accounts: many(accounts),
}));

export const aiInsightsRelations = relations(aiInsights, ({}) => ({}));

export const aiCostsRelations = relations(aiCosts, ({}) => ({}));

// ─── Admin ops (xTRK Admin → FinTRK: Crons / Errors / Messages / Security) ───────────

/** Cron job last success/failure (admin Crons dashboard). */
export const cronRuns = pgTable("cron_runs", {
  cronPath: text("cron_path").primaryKey(),
  lastSuccessAt: timestamp("last_success_at", { withTimezone: true }).notNull(),
  durationMs: integer("duration_ms"),
  summary: jsonb("summary").$type<Record<string, unknown>>(),
  lastFailureAt: timestamp("last_failure_at", { withTimezone: true }),
  failureDurationMs: integer("failure_duration_ms"),
  failureSummary: jsonb("failure_summary").$type<Record<string, unknown>>(),
});

/** Application error log for admin Error Monitor. */
export const errorLogs = pgTable(
  "error_logs",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    clerkUserId: text("clerk_user_id"),
    errorContext: text("error_context").notNull(),
    errorMessage: text("error_message").notNull(),
    errorCode: text("error_code"),
    severity: text("severity").notNull().default("error"),
    pathname: text("pathname"),
    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
    metadata: jsonb("metadata").$type<Record<string, unknown>>(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
    resolvedComment: text("resolved_comment"),
  },
  (t) => [
    index("error_logs_created_at_idx").on(t.createdAt),
    index("error_logs_user_idx").on(t.clerkUserId),
    index("error_logs_context_idx").on(t.errorContext),
    index("error_logs_severity_idx").on(t.severity),
  ],
);

/** In-app feedback submissions (admin Messages). */
export const feedbackSubmissions = pgTable(
  "feedback_submissions",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    clerkUserId: text("clerk_user_id"),
    name: text("name"),
    email: text("email").notNull(),
    appName: text("app_name"),
    sentiment: text("sentiment").notNull(),
    message: text("message"),
    ideaRedesignScreen: text("idea_redesign_screen"),
    ideaOtherTools: text("idea_other_tools"),
    ideaSpreadsheetTracking: text("idea_spreadsheet_tracking"),
    ideaFirstFeature: text("idea_first_feature"),
    ideaFriendDescription: text("idea_friend_description"),
    ideaMissMost: text("idea_miss_most"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index("feedback_submissions_created_at_idx").on(t.createdAt),
    index("feedback_submissions_sentiment_idx").on(t.sentiment),
  ],
);

/** Contact / support form submissions (admin Messages). */
export const contactSubmissions = pgTable(
  "contact_submissions",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    clerkUserId: text("clerk_user_id"),
    fullName: text("full_name").notNull(),
    email: text("email").notNull(),
    country: text("country").notNull().default(""),
    message: text("message").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index("contact_submissions_created_at_idx").on(t.createdAt)],
);

/** Admin action audit buffer (Security page). */
export const adminAuditBuffer = pgTable(
  "admin_audit_buffer",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    adminIdentifier: text("admin_identifier").notNull(),
    action: text("action").notNull(),
    resource: text("resource").notNull(),
    detail: jsonb("detail").$type<Record<string, unknown>>().default({}),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index("admin_audit_buffer_created_at_idx").on(t.createdAt)],
);

/** Key/value admin settings (e.g. vendor checklist). */
export const adminSettings = pgTable("admin_settings", {
  key: text("key").primaryKey(),
  value: jsonb("value").$type<Record<string, unknown>>().notNull().default({}),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
});

/** Single persistent scratch pad per user (global quick note). */
export const userQuickNotes = pgTable(
  "user_quick_notes",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    userId: varchar("user_id", { length: 255 }).notNull(),
    title: text("title").notNull().default(""),
    body: text("body").notNull().default(""),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex("user_quick_notes_user_id_uniq").on(t.userId),
    index("user_quick_notes_user_id_idx").on(t.userId),
  ],
);

/** Append-only page visit durations (visibility-aware client tracker). */
export const pageTimeTracking = pgTable(
  "page_time_tracking",
  {
    id: serial("id").primaryKey(),
    clerkUserId: varchar("clerk_user_id", { length: 255 }).notNull(),
    pathname: varchar("pathname", { length: 512 }).notNull(),
    durationMs: integer("duration_ms").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index("page_time_tracking_user_idx").on(t.clerkUserId),
    index("page_time_tracking_user_path_idx").on(t.clerkUserId, t.pathname),
  ],
);

// ─── Fin AI chat (in-app advisor) ────────────────────────────────────────────
// The chat is strictly read-only over financial data. These two tables plus the
// pre-existing `ai_costs` ledger are the ONLY things it ever writes.

/** Per-user, per-UTC-day token meter backing the daily allowance. */
export const finAiChatUsage = pgTable(
  "fin_ai_chat_usage",
  {
    userId: varchar("user_id", { length: 255 }).notNull(),
    /** UTC calendar day, "YYYY-MM-DD". */
    day: varchar("day", { length: 10 }).notNull(),
    inputTokens: integer("input_tokens").default(0).notNull(),
    cachedInputTokens: integer("cached_input_tokens").default(0).notNull(),
    outputTokens: integer("output_tokens").default(0).notNull(),
    requestCount: integer("request_count").default(0).notNull(),
    /** Internal accounting only; never surfaced as dollars in the UI. */
    costMicroUsd: integer("cost_micro_usd").default(0).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.day], name: "fin_ai_chat_usage_pkey" }),
    index("fin_ai_chat_usage_user_idx").on(t.userId),
  ],
);

/**
 * Rendered financial digest keyed by a fingerprint of the user's data. A hit
 * skips the aggregation pass and, because the bytes are identical, keeps
 * GPT-5.6 prompt caching discounting the prompt prefix.
 */
export const finAiDigestCache = pgTable("fin_ai_digest_cache", {
  userId: varchar("user_id", { length: 255 }).primaryKey(),
  fingerprint: varchar("fingerprint", { length: 32 }).notNull(),
  windowStart: varchar("window_start", { length: 10 }).notNull(),
  digest: text("digest").notNull(),
  charCount: integer("char_count").default(0).notNull(),
  compressionTier: smallint("compression_tier").default(0).notNull(),
  builtAt: timestamp("built_at", { withTimezone: true }).defaultNow().notNull(),
});

/**
 * Break-the-glass decryption sessions (xTRK Admin → Admin → FinTRK).
 * Columns match MktgTRK/lib/fintrk/decryption-session.ts.
 */
export const adminDecryptionSessions = pgTable(
  "admin_decryption_sessions",
  {
    id: serial("id").primaryKey(),
    adminEmail: text("admin_email").notNull(),
    adminUserId: text("admin_user_id"),
    reason: text("reason").notNull(),
    tablesAccessed: text("tables_accessed").array().notNull().default([]),
    accessCount: integer("access_count").notNull().default(0),
    startedAt: timestamp("started_at", { withTimezone: true }).defaultNow().notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    revoked: boolean("revoked").notNull().default(false),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
  },
  (t) => [
    index("admin_decrypt_sessions_active_idx").on(t.expiresAt),
  ],
);

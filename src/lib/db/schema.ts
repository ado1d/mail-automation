import { sql } from "drizzle-orm";
import {
  index,
  integer,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";

const now = sql`(unixepoch() * 1000)`;

/** Connected Gmail accounts. The refresh token is stored sealed (AES-256-GCM). */
export const accounts = sqliteTable(
  "accounts",
  {
    id: text("id").primaryKey(),
    email: text("email").notNull(),
    refreshToken: text("refresh_token").notNull(),
    scopes: text("scopes").notNull(),
    status: text("status", { enum: ["connected", "revoked"] })
      .notNull()
      .default("connected"),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .default(now),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" })
      .notNull()
      .default(now),
  },
  (table) => [uniqueIndex("accounts_email_idx").on(table.email)],
);

/** Key/value runtime configuration, values stored as JSON. */
export const settings = sqliteTable("settings", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .default(now),
});

/** Append-only record of every meaningful action. */
export const auditLog = sqliteTable(
  "audit_log",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    actor: text("actor").notNull(),
    action: text("action").notNull(),
    subjectId: text("subject_id"),
    detail: text("detail").notNull().default("{}"),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .default(now),
  },
  (table) => [index("audit_log_created_idx").on(table.createdAt)],
);

/** People and organisations you correspond with. */
export const contacts = sqliteTable(
  "contacts",
  {
    id: text("id").primaryKey(),
    email: text("email").notNull(),
    name: text("name"),
    /** Per-address override; allowlist rules cover whole domains. */
    allowlisted: integer("allowlisted", { mode: "boolean" })
      .notNull()
      .default(false),
    notes: text("notes"),
    lastContactedAt: integer("last_contacted_at", { mode: "timestamp_ms" }),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .default(now),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" })
      .notNull()
      .default(now),
  },
  (table) => [uniqueIndex("contacts_email_idx").on(table.email)],
);

/** Allow rules. `exact` matches one address, `domain` matches that domain only. */
export const allowlistRules = sqliteTable(
  "allowlist_rules",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    pattern: text("pattern").notNull(),
    mode: text("mode", { enum: ["exact", "domain"] }).notNull(),
    active: integer("active", { mode: "boolean" }).notNull().default(true),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .default(now),
  },
  (table) => [
    uniqueIndex("allowlist_rules_pattern_mode_idx").on(table.pattern, table.mode),
  ],
);

/**
 * Every outbound email attempt, one row from queue to outcome. The unique
 * idempotency key is what stops a retried job from sending twice.
 */
export const messages = sqliteTable(
  "messages",
  {
    id: text("id").primaryKey(),
    accountId: text("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    to: text("to").notNull(),
    cc: text("cc").notNull().default("[]"),
    bcc: text("bcc").notNull().default("[]"),
    subject: text("subject").notNull(),
    body: text("body").notNull(),
    status: text("status", {
      enum: [
        "queued",
        "policy_check",
        "sending",
        "sent",
        "failed",
        "blocked",
        "draft",
      ],
    })
      .notNull()
      .default("queued"),
    source: text("source", {
      enum: ["composer", "autoreply", "campaign", "document", "digest"],
    })
      .notNull(),
    /** The prompt that produced this draft, kept for the logs page. */
    prompt: text("prompt"),
    aiModel: text("ai_model"),
    costCents: integer("cost_cents").notNull().default(0),
    gmailMessageId: text("gmail_message_id"),
    gmailThreadId: text("gmail_thread_id"),
    idempotencyKey: text("idempotency_key").notNull(),
    /** Policy reason code when status is `blocked` or `draft`. */
    blockReason: text("block_reason"),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .default(now),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" })
      .notNull()
      .default(now),
    sentAt: integer("sent_at", { mode: "timestamp_ms" }),
  },
  (table) => [
    uniqueIndex("messages_idempotency_idx").on(table.idempotencyKey),
    index("messages_status_idx").on(table.status),
    index("messages_created_idx").on(table.createdAt),
  ],
);

/** Reusable composer prompts. `defaults` holds tone, length and grounding. */
export const savedPrompts = sqliteTable(
  "saved_prompts",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    promptText: text("prompt_text").notNull(),
    defaults: text("defaults").notNull().default("{}"),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .default(now),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" })
      .notNull()
      .default(now),
  },
  (table) => [uniqueIndex("saved_prompts_name_idx").on(table.name)],
);

/** Durable queue for scheduled sends, digests and campaign steps. */
export const jobs = sqliteTable(
  "jobs",
  {
    id: text("id").primaryKey(),
    kind: text("kind").notNull(),
    payload: text("payload").notNull().default("{}"),
    runAt: integer("run_at", { mode: "timestamp_ms" }).notNull(),
    attempts: integer("attempts").notNull().default(0),
    status: text("status", {
      enum: ["pending", "running", "done", "failed"],
    })
      .notNull()
      .default("pending"),
    lastError: text("last_error"),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .default(now),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" })
      .notNull()
      .default(now),
  },
  (table) => [index("jobs_status_run_at_idx").on(table.status, table.runAt)],
);

export type Account = typeof accounts.$inferSelect;
export type NewAccount = typeof accounts.$inferInsert;
export type AuditEntry = typeof auditLog.$inferSelect;
export type Contact = typeof contacts.$inferSelect;
export type AllowlistRule = typeof allowlistRules.$inferSelect;
export type Message = typeof messages.$inferSelect;
export type MessageStatus = Message["status"];
export type MessageSource = Message["source"];
export type SavedPrompt = typeof savedPrompts.$inferSelect;
export type Job = typeof jobs.$inferSelect;

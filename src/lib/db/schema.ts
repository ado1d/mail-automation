import { sql } from "drizzle-orm";
import {
  index,
  integer,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

const now = sql`now()`;

/** Connected Gmail accounts. The refresh token is stored sealed (AES-256-GCM). */
export const accounts = pgTable(
  "accounts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    email: text("email").notNull(),
    refreshToken: text("refresh_token").notNull(),
    scopes: text("scopes").notNull(),
    status: text("status", { enum: ["connected", "revoked"] })
      .notNull()
      .default("connected"),
    createdAt: timestamp("created_at", { mode: "date", withTimezone: true })
      .notNull()
      .default(now),
    updatedAt: timestamp("updated_at", { mode: "date", withTimezone: true })
      .notNull()
      .default(now),
  },
  (table) => [uniqueIndex("accounts_email_idx").on(table.email)],
);

/** Key/value runtime configuration, values stored as JSON. */
export const settings = pgTable("settings", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
  updatedAt: timestamp("updated_at", { mode: "date", withTimezone: true })
    .notNull()
    .default(now),
});

/** Append-only record of every meaningful action. */
export const auditLog = pgTable(
  "audit_log",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    actor: text("actor").notNull(),
    action: text("action").notNull(),
    subjectId: text("subject_id"),
    detail: text("detail").notNull().default("{}"),
    createdAt: timestamp("created_at", { mode: "date", withTimezone: true })
      .notNull()
      .default(now),
  },
  (table) => [index("audit_log_created_idx").on(table.createdAt)],
);

/** People and organisations you correspond with. */
export const contacts = pgTable(
  "contacts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    email: text("email").notNull(),
    name: text("name"),
    /** Per-address override; allowlist rules cover whole domains. */
    allowlisted: integer("allowlisted", { mode: "boolean" })
      .notNull()
      .default(0),
    notes: text("notes"),
    lastContactedAt: timestamp("last_contacted_at", {
      mode: "date",
      withTimezone: true,
    }),
    createdAt: timestamp("created_at", { mode: "date", withTimezone: true })
      .notNull()
      .default(now),
    updatedAt: timestamp("updated_at", { mode: "date", withTimezone: true })
      .notNull()
      .default(now),
  },
  (table) => [uniqueIndex("contacts_email_idx").on(table.email)],
);

/** Allow rules. `exact` matches one address, `domain` matches that domain only. */
export const allowlistRules = pgTable(
  "allowlist_rules",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    pattern: text("pattern").notNull(),
    mode: text("mode", { enum: ["exact", "domain"] }).notNull(),
    active: integer("active", { mode: "boolean" }).notNull().default(1),
    createdAt: timestamp("created_at", { mode: "date", withTimezone: true })
      .notNull()
      .default(now),
  },
  (table) => [
    uniqueIndex("allowlist_rules_pattern_mode_idx").on(
      table.pattern,
      table.mode,
    ),
  ],
);

/**
 * Every outbound email attempt, one row from queue to outcome. The unique
 * idempotency key is what stops a retried job from sending twice.
 */
export const messages = pgTable(
  "messages",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    accountId: uuid("account_id")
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
        "discarded",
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
    /** What the generation cost, in micro-dollars (see `lib/ai/cost.ts`). */
    costMicros: integer("cost_micros").notNull().default(0),
    gmailMessageId: text("gmail_message_id"),
    gmailThreadId: text("gmail_thread_id"),
    /** Set when the message was pushed into the Gmail Drafts folder. */
    gmailDraftId: text("gmail_draft_id"),
    idempotencyKey: text("idempotency_key").notNull(),
    /** Policy reason code when status is `blocked` or `draft`. */
    blockReason: text("block_reason"),
    createdAt: timestamp("created_at", { mode: "date", withTimezone: true })
      .notNull()
      .default(now),
    updatedAt: timestamp("updated_at", { mode: "date", withTimezone: true })
      .notNull()
      .default(now),
    sentAt: timestamp("sent_at", { mode: "date", withTimezone: true }),
  },
  (table) => [
    uniqueIndex("messages_idempotency_idx").on(table.idempotencyKey),
    index("messages_status_idx").on(table.status),
    index("messages_created_idx").on(table.createdAt),
  ],
);

/** Reusable composer prompts. `defaults` holds tone, length and grounding. */
export const savedPrompts = pgTable(
  "saved_prompts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: text("name").notNull(),
    promptText: text("prompt_text").notNull(),
    defaults: text("defaults").notNull().default("{}"),
    createdAt: timestamp("created_at", { mode: "date", withTimezone: true })
      .notNull()
      .default(now),
    updatedAt: timestamp("updated_at", { mode: "date", withTimezone: true })
      .notNull()
      .default(now),
  },
  (table) => [uniqueIndex("saved_prompts_name_idx").on(table.name)],
);

/** Durable queue for scheduled sends, digests and campaign steps. */
export const jobs = pgTable(
  "jobs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    kind: text("kind").notNull(),
    payload: text("payload").notNull().default("{}"),
    runAt: timestamp("run_at", { mode: "date", withTimezone: true }).notNull(),
    attempts: integer("attempts").notNull().default(0),
    status: text("status", {
      enum: ["pending", "running", "done", "failed"],
    })
      .notNull()
      .default("pending"),
    lastError: text("last_error"),
    createdAt: timestamp("created_at", { mode: "date", withTimezone: true })
      .notNull()
      .default(now),
    updatedAt: timestamp("updated_at", { mode: "date", withTimezone: true })
      .notNull()
      .default(now),
  },
  (table) => [index("jobs_status_run_at_idx").on(table.status, table.runAt)],
);

/**
 * A message held for review. The message row itself carries the content; this
 * table records why it was held and the token an approval must present.
 */
export const drafts = pgTable(
  "drafts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    messageId: uuid("message_id")
      .notNull()
      .references(() => messages.id, { onDelete: "cascade" }),
    reasonBlocked: text("reason_blocked"),
    reviewToken: text("review_token"),
    createdAt: timestamp("created_at", { mode: "date", withTimezone: true })
      .notNull()
      .default(now),
  },
  (table) => [index("drafts_created_idx").on(table.createdAt)],
);

/** A scheduled sequence of emails. */
export const campaigns = pgTable(
  "campaigns",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: text("name").notNull(),
    status: text("status", { enum: ["active", "paused", "done"] })
      .notNull()
      .default("active"),
    /** Optional cron expression for when the campaign starts. */
    scheduleCron: text("schedule_cron"),
    createdAt: timestamp("created_at", { mode: "date", withTimezone: true })
      .notNull()
      .default(now),
    updatedAt: timestamp("updated_at", { mode: "date", withTimezone: true })
      .notNull()
      .default(now),
  },
  (table) => [uniqueIndex("campaigns_name_idx").on(table.name)],
);

/** One step of a campaign. `delayHours` is the wait before this step fires. */
export const campaignSteps = pgTable(
  "campaign_steps",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    campaignId: uuid("campaign_id")
      .notNull()
      .references(() => campaigns.id, { onDelete: "cascade" }),
    stepNo: integer("step_no").notNull(),
    delayHours: integer("delay_hours").notNull().default(0),
    /** The prompt template for this step. */
    template: text("template").notNull(),
    createdAt: timestamp("created_at", { mode: "date", withTimezone: true })
      .notNull()
      .default(now),
  },
  (table) => [
    uniqueIndex("campaign_steps_no_idx").on(table.campaignId, table.stepNo),
  ],
);

/** A contact enrolled in a campaign, with the next step they are due. */
export const enrollments = pgTable(
  "enrollments",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    campaignId: uuid("campaign_id")
      .notNull()
      .references(() => campaigns.id, { onDelete: "cascade" }),
    contactId: uuid("contact_id")
      .notNull()
      .references(() => contacts.id, { onDelete: "cascade" }),
    nextRunAt: timestamp("next_run_at", { mode: "date", withTimezone: true })
      .notNull(),
    state: text("state", {
      enum: ["active", "unsubscribed", "completed"],
    })
      .notNull()
      .default("active"),
    createdAt: timestamp("created_at", { mode: "date", withTimezone: true })
      .notNull()
      .default(now),
    updatedAt: timestamp("updated_at", { mode: "date", withTimezone: true })
      .notNull()
      .default(now),
  },
  (table) => [
    index("enrollments_due_idx").on(table.state, table.nextRunAt),
    uniqueIndex("enrollments_campaign_contact_idx").on(
      table.campaignId,
      table.contactId,
    ),
  ],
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
export type Draft = typeof drafts.$inferSelect;
export type Campaign = typeof campaigns.$inferSelect;
export type CampaignStep = typeof campaignSteps.$inferSelect;
export type Enrollment = typeof enrollments.$inferSelect;
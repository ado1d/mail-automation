import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";

/**
 * PostgreSQL runtime schema. Kept separate from the SQLite schema so the
 * migration source can stay SQLite-shaped while the app writes timestamptz,
 * native booleans and identity sequences on Neon.
 */
export const accounts = pgTable(
  "accounts",
  {
    id: text("id").primaryKey(),
    email: text("email").notNull(),
    refreshToken: text("refresh_token").notNull(),
    scopes: text("scopes").notNull(),
    status: text("status").notNull().default("connected"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex("accounts_email_idx").on(table.email),
    check(
      "accounts_status_check",
      sql`${table.status} in ('connected', 'revoked')`,
    ),
  ],
);

/** Key/value runtime configuration, values stored as JSON. */
export const settings = pgTable("settings", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

/** Append-only record of every meaningful action. */
export const auditLog = pgTable(
  "audit_log",
  {
    id: integer("id")
      .primaryKey()
      .generatedByDefaultAsIdentity(),
    actor: text("actor").notNull(),
    action: text("action").notNull(),
    subjectId: text("subject_id"),
    detail: text("detail").notNull().default("{}"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [index("audit_log_created_idx").on(table.createdAt)],
);

/** People and organisations you correspond with. */
export const contacts = pgTable(
  "contacts",
  {
    id: text("id").primaryKey(),
    email: text("email").notNull(),
    name: text("name"),
    allowlisted: boolean("allowlisted").notNull().default(false),
    notes: text("notes"),
    lastContactedAt: timestamp("last_contacted_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [uniqueIndex("contacts_email_idx").on(table.email)],
);

/** Allow rules. `exact` matches one address, `domain` matches that domain only. */
export const allowlistRules = pgTable(
  "allowlist_rules",
  {
    id: integer("id")
      .primaryKey()
      .generatedByDefaultAsIdentity(),
    pattern: text("pattern").notNull(),
    mode: text("mode").notNull(),
    active: boolean("active").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex("allowlist_rules_pattern_mode_idx").on(table.pattern, table.mode),
    check(
      "allowlist_rules_mode_check",
      sql`${table.mode} in ('exact', 'domain')`,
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
    id: text("id").primaryKey(),
    accountId: text("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    to: text("to").notNull(),
    cc: text("cc").notNull().default("[]"),
    bcc: text("bcc").notNull().default("[]"),
    subject: text("subject").notNull(),
    body: text("body").notNull(),
    attachments: text("attachments"),
    attachmentSummaries: text("attachment_summaries"),
    status: text("status").notNull().default("queued"),
    source: text("source").notNull(),
    prompt: text("prompt"),
    aiModel: text("ai_model"),
    costMicros: bigint("cost_micros", { mode: "number" }).notNull().default(0),
    gmailMessageId: text("gmail_message_id"),
    gmailThreadId: text("gmail_thread_id"),
    gmailDraftId: text("gmail_draft_id"),
    idempotencyKey: text("idempotency_key").notNull(),
    blockReason: text("block_reason"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    sentAt: timestamp("sent_at", { withTimezone: true }),
  },
  (table) => [
    uniqueIndex("messages_idempotency_idx").on(table.idempotencyKey),
    index("messages_status_idx").on(table.status),
    index("messages_created_idx").on(table.createdAt),
    check(
      "messages_status_check",
      sql`${table.status} in ('queued', 'policy_check', 'sending', 'sent', 'failed', 'blocked', 'draft', 'discarded')`,
    ),
    check(
      "messages_source_check",
      sql`${table.source} in ('composer', 'autoreply', 'campaign', 'document', 'digest')`,
    ),
    check("messages_cost_nonnegative_check", sql`${table.costMicros} >= 0`),
  ],
);

/** Reusable composer prompts. `defaults` holds tone, length and grounding. */
export const savedPrompts = pgTable(
  "saved_prompts",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    promptText: text("prompt_text").notNull(),
    defaults: text("defaults").notNull().default("{}"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex("saved_prompts_name_idx").on(table.name),
    uniqueIndex("saved_prompts_name_lower_idx").on(sql`lower(${table.name})`),
  ],
);

/** Durable queue for scheduled sends, digests and campaign steps. */
export const jobs = pgTable(
  "jobs",
  {
    id: text("id").primaryKey(),
    kind: text("kind").notNull(),
    payload: text("payload").notNull().default("{}"),
    runAt: timestamp("run_at", { withTimezone: true }).notNull(),
    attempts: integer("attempts").notNull().default(0),
    status: text("status").notNull().default("pending"),
    lastError: text("last_error"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("jobs_status_run_at_idx").on(table.status, table.runAt),
    check(
      "jobs_status_check",
      sql`${table.status} in ('pending', 'running', 'done', 'failed')`,
    ),
    check("jobs_attempts_nonnegative_check", sql`${table.attempts} >= 0`),
  ],
);

/**
 * A message held for review. The message row itself carries the content; this
 * table records why it was held and the token an approval must present.
 * Multiple rows per message are allowed (matching the SQLite source); enforce
 * a one-active-draft invariant in the service if that is required.
 */
export const drafts = pgTable(
  "drafts",
  {
    id: text("id").primaryKey(),
    messageId: text("message_id")
      .notNull()
      .references(() => messages.id, { onDelete: "cascade" }),
    reasonBlocked: text("reason_blocked"),
    reviewToken: text("review_token"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("drafts_created_idx").on(table.createdAt),
  ],
);

/** A scheduled sequence of emails. */
export const campaigns = pgTable(
  "campaigns",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    status: text("status").notNull().default("active"),
    scheduleCron: text("schedule_cron"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex("campaigns_name_idx").on(table.name),
    uniqueIndex("campaigns_name_lower_idx").on(sql`lower(${table.name})`),
    check(
      "campaigns_status_check",
      sql`${table.status} in ('active', 'paused', 'done')`,
    ),
  ],
);

/** One step of a campaign. `delayHours` is the wait before this step fires. */
export const campaignSteps = pgTable(
  "campaign_steps",
  {
    id: text("id").primaryKey(),
    campaignId: text("campaign_id")
      .notNull()
      .references(() => campaigns.id, { onDelete: "cascade" }),
    stepNo: integer("step_no").notNull(),
    delayHours: integer("delay_hours").notNull().default(0),
    template: text("template").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex("campaign_steps_no_idx").on(table.campaignId, table.stepNo),
    check("campaign_steps_nonnegative_check", sql`${table.stepNo} >= 0`),
    check(
      "campaign_steps_delay_nonnegative_check",
      sql`${table.delayHours} >= 0`,
    ),
  ],
);

/** A contact enrolled in a campaign, with the next step they are due. */
export const enrollments = pgTable(
  "enrollments",
  {
    id: text("id").primaryKey(),
    campaignId: text("campaign_id")
      .notNull()
      .references(() => campaigns.id, { onDelete: "cascade" }),
    contactId: text("contact_id")
      .notNull()
      .references(() => contacts.id, { onDelete: "cascade" }),
    nextRunAt: timestamp("next_run_at", { withTimezone: true }).notNull(),
    state: text("state").notNull().default("active"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("enrollments_due_idx").on(table.state, table.nextRunAt),
    uniqueIndex("enrollments_campaign_contact_idx").on(
      table.campaignId,
      table.contactId,
    ),
    check(
      "enrollments_state_check",
      sql`${table.state} in ('active', 'unsubscribed', 'completed')`,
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
import { and, desc, eq, gte, sql } from "drizzle-orm";
import type { Db } from "../db/client";
import {
  messages,
  type MessageSource,
  type MessageStatus,
} from "../db/schema";

export interface MessageInput {
  id: string;
  accountId: string;
  to: string[];
  cc?: string[];
  bcc?: string[];
  subject: string;
  body: string;
  status: MessageStatus;
  source: MessageSource;
  prompt?: string | null;
  aiModel?: string | null;
  costMicros?: number;
  idempotencyKey: string;
  blockReason?: string | null;
}

export interface MessageRecord {
  id: string;
  accountId: string;
  to: string[];
  cc: string[];
  bcc: string[];
  subject: string;
  body: string;
  status: MessageStatus;
  source: MessageSource;
  prompt: string | null;
  aiModel: string | null;
  costMicros: number;
  gmailMessageId: string | null;
  gmailThreadId: string | null;
  gmailDraftId: string | null;
  idempotencyKey: string;
  blockReason: string | null;
  createdAt: Date;
  updatedAt: Date;
  sentAt: Date | null;
}

/**
 * Storage for outbound messages.
 *
 * A message is one row for its whole life: queued → policy_check → sending →
 * sent, or held as draft/blocked/failed. Writes are keyed by the idempotency
 * key, so a retried job updates its existing row instead of creating a second
 * one.
 */
export function createMessagesRepo(db: Db) {
  return {
    upsert(input: MessageInput): string {
      const now = new Date();

      const [row] = db
        .insert(messages)
        .values({
          id: input.id,
          accountId: input.accountId,
          to: JSON.stringify(input.to),
          cc: JSON.stringify(input.cc ?? []),
          bcc: JSON.stringify(input.bcc ?? []),
          subject: input.subject,
          body: input.body,
          status: input.status,
          source: input.source,
          prompt: input.prompt ?? null,
          aiModel: input.aiModel ?? null,
          costMicros: input.costMicros ?? 0,
          idempotencyKey: input.idempotencyKey,
          blockReason: input.blockReason ?? null,
          createdAt: now,
          updatedAt: now,
        })
        .onConflictDoUpdate({
          target: messages.idempotencyKey,
          set: {
            to: JSON.stringify(input.to),
            cc: JSON.stringify(input.cc ?? []),
            bcc: JSON.stringify(input.bcc ?? []),
            subject: input.subject,
            body: input.body,
            status: input.status,
            prompt: input.prompt ?? null,
            aiModel: input.aiModel ?? null,
            costMicros: input.costMicros ?? 0,
            blockReason: input.blockReason ?? null,
            updatedAt: now,
          },
        })
        .returning({ id: messages.id })
        .all();

      return row.id;
    },

    markSent(
      id: string,
      sent: { gmailMessageId?: string; gmailThreadId?: string; sentAt: Date },
    ): void {
      const result = db
        .update(messages)
        .set({
          status: "sent",
          gmailMessageId: sent.gmailMessageId ?? null,
          gmailThreadId: sent.gmailThreadId ?? null,
          sentAt: sent.sentAt,
          updatedAt: new Date(),
          blockReason: null,
        })
        .where(eq(messages.id, id))
        .run();

      if (result.changes === 0) throw new Error(`message not found: ${id}`);
    },

    /** Moves a message to draft, blocked, discarded or failed, recording why. */
    markHeld(
      id: string,
      status: Extract<
        MessageStatus,
        "draft" | "blocked" | "failed" | "discarded"
      >,
      reason: string,
    ): void {
      const result = db
        .update(messages)
        .set({ status, blockReason: reason, updatedAt: new Date() })
        .where(eq(messages.id, id))
        .run();

      if (result.changes === 0) throw new Error(`message not found: ${id}`);
    },

    /**
     * Rewrites the text of a message.
     *
     * Used by the drafts screen: an operator can fix a held message before
     * approving it. The status is untouched — editing is not approval.
     */
    updateContent(
      id: string,
      content: { subject: string; body: string },
    ): void {
      const result = db
        .update(messages)
        .set({
          subject: content.subject,
          body: content.body,
          updatedAt: new Date(),
        })
        .where(eq(messages.id, id))
        .run();

      if (result.changes === 0) throw new Error(`message not found: ${id}`);
    },

    findById(id: string): MessageRecord | null {
      const row = db.select().from(messages).where(eq(messages.id, id)).get();
      return row ? toRecord(row) : null;
    },

    /**
     * Records that the message was pushed into the Gmail Drafts folder, so
     * the operator can send it from their phone.
     */
    markDraftPushed(id: string, gmailDraftId: string): void {
      const result = db
        .update(messages)
        .set({ gmailDraftId, updatedAt: new Date() })
        .where(eq(messages.id, id))
        .run();

      if (result.changes === 0) throw new Error(`message not found: ${id}`);
    },

    /** Messages in one status, newest first. The drafts screen uses this. */
    listByStatus(status: MessageStatus, limit = 50): MessageRecord[] {
      return db
        .select()
        .from(messages)
        .where(eq(messages.status, status))
        .orderBy(desc(messages.createdAt), sql`rowid desc`)
        .limit(limit)
        .all()
        .map(toRecord);
    },

    listRecent(limit = 50): MessageRecord[] {
      return db
        .select()
        .from(messages)
        // rowid breaks ties for messages created in the same millisecond.
        .orderBy(desc(messages.createdAt), sql`rowid desc`)
        .limit(limit)
        .all()
        .map(toRecord);
    },

    countSentSince(accountId: string, since: Date): number {
      return db
        .select({ value: sql<number>`count(*)` })
        .from(messages)
        .where(
          and(
            eq(messages.accountId, accountId),
            eq(messages.status, "sent"),
            gte(messages.sentAt, since),
          ),
        )
        .get()!.value;
    },

    countSentToRecipientSince(
      accountId: string,
      address: string,
      since: Date,
    ): number {
      if (!address) return 0;

      // Addresses are stored as a JSON array, so match the quoted element. The
      // quotes stop "client@acme.com" from matching "client@acme.com.evil.net".
      const pattern = `%"${escapeLike(address)}"%`;

      return db
        .select({ value: sql<number>`count(*)` })
        .from(messages)
        .where(
          and(
            eq(messages.accountId, accountId),
            eq(messages.status, "sent"),
            gte(messages.sentAt, since),
            sql`${messages.to} like ${pattern} escape '\\'`,
          ),
        )
        .get()!.value;
    },

    /** Replies already sent in one Gmail thread today, for the auto-reply cap. */
    countSentInThreadSince(
      accountId: string,
      threadId: string,
      since: Date,
    ): number {
      if (!threadId) return 0;

      return db
        .select({ value: sql<number>`count(*)` })
        .from(messages)
        .where(
          and(
            eq(messages.accountId, accountId),
            eq(messages.status, "sent"),
            eq(messages.gmailThreadId, threadId),
            gte(messages.sentAt, since),
          ),
        )
        .get()!.value;
    },

    sentKeysSince(accountId: string, since: Date): Set<string> {      const rows = db
        .select({ key: messages.idempotencyKey })
        .from(messages)
        .where(
          and(
            eq(messages.accountId, accountId),
            eq(messages.status, "sent"),
            gte(messages.sentAt, since),
          ),
        )
        .all();

      return new Set(rows.map((row) => row.key));
    },
  };
}

export type MessagesRepo = ReturnType<typeof createMessagesRepo>;

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (character) => `\\${character}`);
}

function parseList(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((v) => typeof v === "string") : [];
  } catch {
    return [];
  }
}

function toRecord(row: typeof messages.$inferSelect): MessageRecord {
  return {
    id: row.id,
    accountId: row.accountId,
    to: parseList(row.to),
    cc: parseList(row.cc),
    bcc: parseList(row.bcc),
    subject: row.subject,
    body: row.body,
    status: row.status,
    source: row.source,
    prompt: row.prompt,
    aiModel: row.aiModel,
    costMicros: row.costMicros,
    gmailMessageId: row.gmailMessageId,
    gmailThreadId: row.gmailThreadId,
    gmailDraftId: row.gmailDraftId,
    idempotencyKey: row.idempotencyKey,
    blockReason: row.blockReason,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    sentAt: row.sentAt,
  };
}

import { and, desc, eq, gte, sql } from "drizzle-orm";
import type { RepoContext } from "../db/context";
import { all, run, queryDb } from "../db/context";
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
export function createMessagesRepo(ctx: RepoContext) {
  const db = queryDb(ctx);
  const messages = ctx.schema.messages;

  // rowid breaks ties for messages created in the same millisecond on SQLite;
  // PostgreSQL has no rowid, so use the immutable id there.
  const tiebreaker = ctx.dialect === "postgresql"
    ? sql`${messages.id} desc`
    : sql`rowid desc`;

  async function findById(id: string): Promise<MessageRecord | null> {
    const rows = await all<typeof messages.$inferSelect>(
      ctx,
      db.select().from(messages).where(eq(messages.id, id)),
    );
    const row = rows[0];
    return row ? toRecord(row) : null;
  }

  return {
    async upsert(input: MessageInput): Promise<string> {
      const now = new Date();

      const rows = await all<{ id: string }>(
        ctx,
        db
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
          .returning({ id: messages.id }),
      );

      return rows[0]?.id;
    },

    async markSent(
      id: string,
      sent: { gmailMessageId?: string; gmailThreadId?: string; sentAt: Date },
    ): Promise<void> {
      const result = await run(
        ctx,
        db.update(messages)
          .set({
            status: "sent",
            gmailMessageId: sent.gmailMessageId ?? null,
            gmailThreadId: sent.gmailThreadId ?? null,
            sentAt: sent.sentAt,
            updatedAt: new Date(),
            blockReason: null,
          })
          .where(eq(messages.id, id)),
      );

      if (result.changes === 0) throw new Error(`message not found: ${id}`);
    },

    /** Moves a message to draft, blocked, discarded or failed, recording why. */
    async markHeld(
      id: string,
      status: Extract<MessageStatus, "draft" | "blocked" | "failed" | "discarded">,
      reason: string,
    ): Promise<void> {
      const result = await run(
        ctx,
        db.update(messages)
          .set({ status, blockReason: reason, updatedAt: new Date() })
          .where(eq(messages.id, id)),
      );

      if (result.changes === 0) throw new Error(`message not found: ${id}`);
    },

    /**
     * Rewrites the text of a message.
     *
     * Used by the drafts screen: an operator can fix a held message before
     * approving it. The status is untouched — editing is not approval.
     */
    async updateContent(
      id: string,
      content: { subject: string; body: string },
    ): Promise<void> {
      const result = await run(
        ctx,
        db.update(messages)
          .set({
            subject: content.subject,
            body: content.body,
            updatedAt: new Date(),
          })
          .where(eq(messages.id, id)),
      );

      if (result.changes === 0) throw new Error(`message not found: ${id}`);
    },

    async markDraftPushed(id: string, gmailDraftId: string): Promise<void> {
      const result = await run(
        ctx,
        db.update(messages)
          .set({ gmailDraftId, updatedAt: new Date() })
          .where(eq(messages.id, id)),
      );

      if (result.changes === 0) throw new Error(`message not found: ${id}`);
    },

    /** Messages in one status, newest first. The drafts screen uses this. */
    async listByStatus(status: MessageStatus, limit = 50): Promise<MessageRecord[]> {
      const rows = await all<typeof messages.$inferSelect>(
        ctx,
        db
          .select()
          .from(messages)
          .where(eq(messages.status, status))
          .orderBy(desc(messages.createdAt), tiebreaker)
          .limit(limit),
      );
      return rows.map(toRecord);
    },

    async listRecent(limit = 50): Promise<MessageRecord[]> {
      const rows = await all<typeof messages.$inferSelect>(
        ctx,
        db
          .select()
          .from(messages)
          // rowid breaks ties for messages created in the same millisecond.
          .orderBy(desc(messages.createdAt), tiebreaker)
          .limit(limit),
      );
      return rows.map(toRecord);
    },

    async countSentSince(accountId: string, since: Date): Promise<number> {
      const rows = await all<{ value: number }>(
        ctx,
        db.select({ value: sql<number>`count(*)` })
          .from(messages)
          .where(
            and(
              eq(messages.accountId, accountId),
              eq(messages.status, "sent"),
              gte(messages.sentAt, since),
            ),
          ),
      );
      return Number(rows[0]?.value ?? 0);
    },

    async countSentToRecipientSince(
      accountId: string,
      address: string,
      since: Date,
    ): Promise<number> {
      if (!address) return 0;

      // Addresses are stored as a JSON array, so match the quoted element. The
      // quotes stop "client@acme.com" from matching "client@acme.com.evil.net".
      const pattern = `%"${escapeLike(address)}"%`;

      const rows = await all<{ value: number }>(
        ctx,
        db.select({ value: sql<number>`count(*)` })
          .from(messages)
          .where(
            and(
              eq(messages.accountId, accountId),
              eq(messages.status, "sent"),
              gte(messages.sentAt, since),
              sql`${messages.to} like ${pattern} escape '\\'`,
            ),
          ),
      );
      return Number(rows[0]?.value ?? 0);
    },

    /** Replies already sent in one Gmail thread today, for the auto-reply cap. */
    async countSentInThreadSince(
      accountId: string,
      threadId: string,
      since: Date,
    ): Promise<number> {
      if (!threadId) return 0;

      const rows = await all<{ value: number }>(
        ctx,
        db.select({ value: sql<number>`count(*)` })
          .from(messages)
          .where(
            and(
              eq(messages.accountId, accountId),
              eq(messages.status, "sent"),
              eq(messages.gmailThreadId, threadId),
              gte(messages.sentAt, since),
            ),
          ),
      );
      return Number(rows[0]?.value ?? 0);
    },

    async sentKeysSince(accountId: string, since: Date): Promise<Set<string>> {
      const rows = await all<{ key: string }>(
        ctx,
        db.select({ key: messages.idempotencyKey })
          .from(messages)
          .where(
            and(
              eq(messages.accountId, accountId),
              eq(messages.status, "sent"),
              gte(messages.sentAt, since),
            ),
          ),
      );

      return new Set(rows.map((row) => row.key));
    },

    findById,
    /** The row a retry would collide with while the first attempt is in flight. */
    async findSendingByIdempotencyKey(
      accountId: string,
      idempotencyKey: string,
    ): Promise<MessageRecord | null> {
      const rows = await all<typeof messages.$inferSelect>(
        ctx,
        db
          .select()
          .from(messages)
          .where(
            and(
              eq(messages.accountId, accountId),
              eq(messages.idempotencyKey, idempotencyKey),
              eq(messages.status, "sending"),
            ),
          ),
      );
      const row = rows[0];
      return row ? toRecord(row) : null;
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
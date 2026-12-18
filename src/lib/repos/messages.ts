import { and, desc, eq, gte, inArray, lt, or, sql } from "drizzle-orm";
import type { RepoContext } from "../db/context";
import { all, run, queryDb } from "../db/context";
import type { AttachmentSummary, StoredAttachment } from "../mail/attachments";
import { messages, type MessageSource, type MessageStatus } from "../db/schema";

export interface MessageInput {
  id: string;
  accountId: string;
  to: string[];
  cc?: string[];
  bcc?: string[];
  subject: string;
  body: string;
  attachments?: StoredAttachment[];
  attachmentSummaries?: AttachmentSummary[];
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
  attachments: StoredAttachment[];
  attachmentSummaries: AttachmentSummary[];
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

export interface MessageSummary {
  id: string;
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
  /** Attachment metadata only; the bytes stay out of list queries. */
  attachments: AttachmentSummary[];
}

interface MessageRow {
  id: string;
  to: string;
  cc: string;
  bcc: string;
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
  attachmentSummaries: string | null;
}

function toSummaryRow(row: MessageRow): MessageSummary {
  return {
    id: row.id,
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
    attachments: parseSummaries(row.attachmentSummaries),
  };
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
  const tiebreaker =
    ctx.dialect === "postgresql" ? sql`${messages.id} desc` : sql`rowid desc`;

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
      // Content is authoritative: derive summaries from it whenever it is
      // present, so a partial write can't produce a row whose list view hides
      // attachments the send still uses. Callers that pass both must keep the
      // two consistent; summaries without bytes are not a sendable message.
      const attachments = input.attachments ?? [];
      const summaries =
        attachments.length > 0
          ? attachments.map((attachment) => ({
              filename: attachment.filename,
              mimeType: attachment.mimeType,
              size: attachment.size,
            }))
          : (input.attachmentSummaries ?? []);
      // A same-key update that omits attachments must not wipe the existing
      // bytes/summaries (the idempotency key is not a content hash).
      const preserveAttachments = input.attachments === undefined;
      const attachmentJson = JSON.stringify(input.attachments ?? []);
      const summaryJson = JSON.stringify(summaries);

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
            attachments: attachmentJson,
            attachmentSummaries: summaryJson,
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
              attachments: preserveAttachments
                ? sql`${messages.attachments}`
                : attachmentJson,
              attachmentSummaries: preserveAttachments
                ? sql`${messages.attachmentSummaries}`
                : summaryJson,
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
        db
          .update(messages)
          .set({
            status: "sent",
            gmailMessageId: sent.gmailMessageId ?? null,
            gmailThreadId: sent.gmailThreadId ?? null,
            sentAt: sent.sentAt,
            updatedAt: new Date(),
            blockReason: null,
          })
          .where(and(eq(messages.id, id), eq(messages.status, "sending"))),
      );

      if (result.changes === 0)
        throw new Error(`message not found or not sending: ${id}`);
    },

    /** Moves a message to draft, blocked, discarded or failed, recording why. */
    async markHeld(
      id: string,
      status: Extract<
        MessageStatus,
        "draft" | "blocked" | "failed" | "discarded"
      >,
      reason: string,
    ): Promise<void> {
      const result = await run(
        ctx,
        db
          .update(messages)
          .set({ status, blockReason: reason, updatedAt: new Date() })
          .where(eq(messages.id, id)),
      );

      if (result.changes === 0) throw new Error(`message not found: ${id}`);
    },

    /**
     * Rewrites the text of a reviewable message (draft or blocked).
     *
     * Used by the drafts screen: an operator can fix a held message before
     * approving it. The status is untouched — editing is not approval.
     * Returns false when the row left the queue (sent/discarded) concurrently,
     * so an edit can't rewrite a message that already sent.
     */
    async updateContent(
      id: string,
      content: { subject: string; body: string },
    ): Promise<boolean> {
      const result = await run(
        ctx,
        db
          .update(messages)
          .set({
            subject: content.subject,
            body: content.body,
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(messages.id, id),
              inArray(messages.status, ["draft", "blocked"]),
            ),
          ),
      );
      return result.changes > 0;
    },

    /** Claims a reviewable row for sending; false if it left the queue. */
    async claimForSending(id: string): Promise<boolean> {
      const result = await run(
        ctx,
        db
          .update(messages)
          .set({ status: "sending", updatedAt: new Date() })
          .where(
            and(
              eq(messages.id, id),
              inArray(messages.status, ["draft", "blocked"]),
            ),
          ),
      );
      return result.changes > 0;
    },

    /**
     * Records the Gmail draft id on a row still awaiting review. A row
     * discarded while the push was in flight is left untouched.
     */
    async markDraftPushed(id: string, gmailDraftId: string): Promise<boolean> {
      const result = await run(
        ctx,
        db
          .update(messages)
          .set({ gmailDraftId, updatedAt: new Date() })
          .where(
            and(
              eq(messages.id, id),
              inArray(messages.status, ["draft", "blocked"]),
            ),
          ),
      );

      // false: the row left the queue while the push was in flight. The Gmail
      // draft still exists; the caller warns instead of failing the push.
      return result.changes > 0;
    },

    /** Messages in one status, newest first. The drafts screen uses this. */
    async listByStatus(
      status: MessageStatus,
      limit = 50,
    ): Promise<MessageRecord[]> {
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
        db
          .select({ value: sql<number>`count(*)` })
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
        db
          .select({ value: sql<number>`count(*)` })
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
        db
          .select({ value: sql<number>`count(*)` })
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
        db
          .select({ key: messages.idempotencyKey })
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

    /** List rows without the attachment bytes, for the review queue/history. */
    async listByStatusSummaries(
      status: MessageStatus,
      limit = 50,
    ): Promise<MessageSummary[]> {
      const rows = await all<MessageRow>(
        ctx,
        db
          .select({
            id: messages.id,
            to: messages.to,
            cc: messages.cc,
            bcc: messages.bcc,
            subject: messages.subject,
            body: messages.body,
            status: messages.status,
            source: messages.source,
            prompt: messages.prompt,
            aiModel: messages.aiModel,
            costMicros: messages.costMicros,
            gmailMessageId: messages.gmailMessageId,
            gmailThreadId: messages.gmailThreadId,
            gmailDraftId: messages.gmailDraftId,
            idempotencyKey: messages.idempotencyKey,
            blockReason: messages.blockReason,
            createdAt: messages.createdAt,
            updatedAt: messages.updatedAt,
            sentAt: messages.sentAt,
            attachmentSummaries: messages.attachmentSummaries,
          })
          .from(messages)
          .where(eq(messages.status, status))
          .orderBy(desc(messages.createdAt), tiebreaker)
          .limit(limit),
      );
      return rows.map(toSummaryRow);
    },

    async listRecentSummaries(limit = 50): Promise<MessageSummary[]> {
      const rows = await all<MessageRow>(
        ctx,
        db
          .select({
            id: messages.id,
            to: messages.to,
            cc: messages.cc,
            bcc: messages.bcc,
            subject: messages.subject,
            body: messages.body,
            status: messages.status,
            source: messages.source,
            prompt: messages.prompt,
            aiModel: messages.aiModel,
            costMicros: messages.costMicros,
            gmailMessageId: messages.gmailMessageId,
            gmailThreadId: messages.gmailThreadId,
            gmailDraftId: messages.gmailDraftId,
            idempotencyKey: messages.idempotencyKey,
            blockReason: messages.blockReason,
            createdAt: messages.createdAt,
            updatedAt: messages.updatedAt,
            sentAt: messages.sentAt,
            attachmentSummaries: messages.attachmentSummaries,
          })
          .from(messages)
          .orderBy(desc(messages.createdAt), tiebreaker)
          .limit(limit),
      );
      return rows.map(toSummaryRow);
    },

    /**
     * Ids and timestamps only, for bulk operations that must not materialize
     * message rows. Keyset (not offset) pagination: rows are discarded while
     * paging, so an offset would skip everything that shifts up behind it.
     * Covers both review states (held drafts and blocked messages).
     */
    async listDraftPage(
      limit = 500,
      cursor?: { createdAt: Date; id: string },
    ): Promise<Array<{ id: string; createdAt: Date }>> {
      const condition = cursor
        ? and(
            eq(messages.status, "draft"),
            or(
              lt(messages.createdAt, cursor.createdAt),
              and(
                eq(messages.createdAt, cursor.createdAt),
                lt(messages.id, cursor.id),
              ),
            ),
          )
        : eq(messages.status, "draft");

      const rows = await all<{ id: string; createdAt: Date }>(
        ctx,
        db
          .select({ id: messages.id, createdAt: messages.createdAt })
          .from(messages)
          .where(condition)
          .orderBy(desc(messages.createdAt), sql`${messages.id} desc`)
          .limit(limit),
      );
      return rows;
    },

    /**
     * Conditional discard: only rows still awaiting review can move. Returns
     * false when the row was approved/sent concurrently, so the caller reports
     * it as skipped instead of overwriting a newer state.
     */
    async markDiscarded(id: string): Promise<boolean> {
      const result = await run(
        ctx,
        db
          .update(messages)
          .set({
            status: "discarded",
            blockReason: "discarded by the user",
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(messages.id, id),
              inArray(messages.status, ["draft", "blocked"]),
            ),
          ),
      );
      return result.changes > 0;
    },

    /** Content-only read for editing; never loads attachment blobs. */
    async getEditContent(id: string): Promise<{
      id: string;
      status: MessageStatus;
      subject: string;
      body: string;
    } | null> {
      const rows = await all<{
        id: string;
        status: MessageStatus;
        subject: string;
        body: string;
      }>(
        ctx,
        db
          .select({
            id: messages.id,
            status: messages.status,
            subject: messages.subject,
            body: messages.body,
          })
          .from(messages)
          .where(eq(messages.id, id)),
      );
      return rows[0] ?? null;
    },

    /**
     * Summaries for a known set of ids, still without attachment bytes. Used
     * by the review queue so listing never parses base64 content.
     */
    async listSummariesByIds(ids: string[]): Promise<MessageSummary[]> {
      if (ids.length === 0) return [];
      const rows = await all<MessageRow>(
        ctx,
        db
          .select({
            id: messages.id,
            to: messages.to,
            cc: messages.cc,
            bcc: messages.bcc,
            subject: messages.subject,
            body: messages.body,
            status: messages.status,
            source: messages.source,
            prompt: messages.prompt,
            aiModel: messages.aiModel,
            costMicros: messages.costMicros,
            gmailMessageId: messages.gmailMessageId,
            gmailThreadId: messages.gmailThreadId,
            gmailDraftId: messages.gmailDraftId,
            idempotencyKey: messages.idempotencyKey,
            blockReason: messages.blockReason,
            createdAt: messages.createdAt,
            updatedAt: messages.updatedAt,
            sentAt: messages.sentAt,
            attachmentSummaries: messages.attachmentSummaries,
          })
          .from(messages)
          .where(inArray(messages.id, ids))
          .orderBy(desc(messages.createdAt), sql`${messages.id} desc`),
      );
      return rows.map(toSummaryRow);
    },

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

function parseAttachments(raw: string | null): StoredAttachment[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is StoredAttachment =>
        typeof item === "object" &&
        item !== null &&
        typeof (item as StoredAttachment).filename === "string" &&
        typeof (item as StoredAttachment).mimeType === "string" &&
        (item as StoredAttachment).mimeType.length > 0 &&
        typeof (item as StoredAttachment).size === "number" &&
        Number.isFinite((item as StoredAttachment).size) &&
        typeof (item as StoredAttachment).contentBase64 === "string" &&
        /^[A-Za-z0-9+/]*={0,2}$/.test((item as StoredAttachment).contentBase64),
    );
  } catch {
    return [];
  }
}

function parseSummaries(raw: string | null): AttachmentSummary[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is AttachmentSummary =>
        typeof item === "object" &&
        item !== null &&
        typeof (item as AttachmentSummary).filename === "string" &&
        typeof (item as AttachmentSummary).mimeType === "string" &&
        (item as AttachmentSummary).mimeType.length > 0 &&
        typeof (item as AttachmentSummary).size === "number" &&
        Number.isFinite((item as AttachmentSummary).size),
    );
  } catch {
    return [];
  }
}

function parseList(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((v) => typeof v === "string")
      : [];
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
    attachments: parseAttachments(row.attachments),
    attachmentSummaries: parseSummaries(row.attachmentSummaries),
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

import { desc, eq } from "drizzle-orm";
import type { Db } from "../db/client";
import { drafts } from "../db/schema";

export interface DraftInput {
  id: string;
  messageId: string;
  reasonBlocked?: string | null;
  reviewToken?: string | null;
}

export interface DraftRecord {
  id: string;
  messageId: string;
  reasonBlocked: string | null;
  reviewToken: string | null;
  createdAt: Date;
}

/**
 * The review queue.
 *
 * A draft row exists only while a message is waiting for a human. The message
 * itself holds the content; this table records why it was held and which
 * message it belongs to, so the drafts screen can join the two.
 */
export function createDraftsRepo(db: Db) {
  return {
    upsert(input: DraftInput): string {
      const [row] = db
        .insert(drafts)
        .values({
          id: input.id,
          messageId: input.messageId,
          reasonBlocked: input.reasonBlocked ?? null,
          reviewToken: input.reviewToken ?? null,
          createdAt: new Date(),
        })
        .onConflictDoUpdate({
          target: drafts.id,
          set: {
            messageId: input.messageId,
            reasonBlocked: input.reasonBlocked ?? null,
            reviewToken: input.reviewToken ?? null,
          },
        })
        .returning({ id: drafts.id })
        .all();

      return row.id;
    },

    findByMessageId(messageId: string): DraftRecord | null {
      const row = db
        .select()
        .from(drafts)
        .where(eq(drafts.messageId, messageId))
        .get();

      return row ? toRecord(row) : null;
    },

    list(limit = 50): DraftRecord[] {
      return db
        .select()
        .from(drafts)
        .orderBy(desc(drafts.createdAt))
        .limit(limit)
        .all()
        .map(toRecord);
    },

    delete(id: string): void {
      db.delete(drafts).where(eq(drafts.id, id)).run();
    },
  };
}

export type DraftsRepo = ReturnType<typeof createDraftsRepo>;

function toRecord(row: typeof drafts.$inferSelect): DraftRecord {
  return {
    id: row.id,
    messageId: row.messageId,
    reasonBlocked: row.reasonBlocked,
    reviewToken: row.reviewToken,
    createdAt: row.createdAt,
  };
}

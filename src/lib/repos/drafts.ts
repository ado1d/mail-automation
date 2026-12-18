import { desc, eq } from "drizzle-orm";
import type { RepoContext } from "../db/context";
import { all, run, queryDb } from "../db/context";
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
export function createDraftsRepo(ctx: RepoContext) {
  const db = queryDb(ctx);
  const drafts = ctx.schema.drafts;

  return {
    async upsert(input: DraftInput): Promise<string> {
      const rows = await all<{ id: string }>(
        ctx,
        db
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
          .returning({ id: drafts.id }),
      );

      return rows[0]?.id;
    },

    async findByMessageId(messageId: string): Promise<DraftRecord | null> {
      const rows = await all<typeof drafts.$inferSelect>(
        ctx,
        db.select().from(drafts).where(eq(drafts.messageId, messageId)),
      );
      const row = rows[0];
      return row ? toRecord(row) : null;
    },

    async list(limit = 50): Promise<DraftRecord[]> {
      const rows = await all<typeof drafts.$inferSelect>(
        ctx,
        db.select().from(drafts).orderBy(desc(drafts.createdAt)).limit(limit),
      );
      return rows.map(toRecord);
    },

    async delete(id: string): Promise<void> {
      await run(ctx, db.delete(drafts).where(eq(drafts.id, id)));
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
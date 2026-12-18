import { asc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import type { RepoContext } from "../db/context";
import { all, run, queryDb } from "../db/context";
import { savedPrompts } from "../db/schema";

const defaultsSchema = z
  .object({
    tone: z.enum(["neutral", "warm", "formal", "direct", "apologetic"]).optional(),
    length: z.enum(["short", "medium", "detailed"]).optional(),
    language: z.string().trim().min(1).optional(),
    signOff: z.string().trim().min(1).optional(),
  })
  // An older template may carry keys this version no longer knows.
  .catch({});

export type PromptDefaults = z.infer<typeof defaultsSchema>;

export interface SavedPromptInput {
  id: string;
  name: string;
  promptText: string;
  defaults?: PromptDefaults;
}

export interface SavedPromptRecord {
  id: string;
  name: string;
  promptText: string;
  defaults: PromptDefaults;
  createdAt: Date;
  updatedAt: Date;
}

/**
 * Reusable composer prompts. Uniqueness is by name: saving a template twice
 * should refine it, not fork it into two identical buttons.
 */
export function createSavedPromptsRepo(ctx: RepoContext) {
  const db = queryDb(ctx);
  const savedPrompts = ctx.schema.savedPrompts;

  return {
    async upsert(input: SavedPromptInput): Promise<string> {
      const name = input.name.trim();
      const promptText = input.promptText.trim();

      if (!name) throw new Error("a template needs a name");
      if (!promptText) throw new Error("a template needs a prompt");

      const defaults = defaultsSchema.parse(input.defaults ?? {});
      const now = new Date();

      // Template names are a UI affordance, not an identifier: "Intro" and
      // "intro" are the same button, so match case-insensitively and update in
      // place rather than growing a second row.
      const existingRows = await all<{ id: string }>(
        ctx,
        db
          .select({ id: savedPrompts.id })
          .from(savedPrompts)
          .where(sql`lower(${savedPrompts.name}) = lower(${name})`),
      );
      const existing = existingRows[0];

      if (existing) {
        await run(
          ctx,
          db.update(savedPrompts)
            .set({
              name,
              promptText,
              defaults: JSON.stringify(defaults),
              updatedAt: now,
            })
            .where(eq(savedPrompts.id, existing.id)),
        );
        return existing.id;
      }

      const rows = await all<{ id: string }>(
        ctx,
        db
          .insert(savedPrompts)
          .values({
            id: input.id,
            name,
            promptText,
            defaults: JSON.stringify(defaults),
            createdAt: now,
            updatedAt: now,
          })
          .onConflictDoUpdate({
            target: savedPrompts.name,
            set: {
              promptText,
              defaults: JSON.stringify(defaults),
              updatedAt: now,
            },
          })
          .returning({ id: savedPrompts.id }),
      );

      return rows[0]?.id;
    },

    async list(): Promise<SavedPromptRecord[]> {
      const rows = await all<typeof savedPrompts.$inferSelect>(
        ctx,
        db
          .select()
          .from(savedPrompts)
          .orderBy(asc(savedPrompts.createdAt), asc(savedPrompts.id)),
      );
      return rows.map(toRecord);
    },

    async get(id: string): Promise<SavedPromptRecord | null> {
      const rows = await all<typeof savedPrompts.$inferSelect>(
        ctx,
        db.select().from(savedPrompts).where(eq(savedPrompts.id, id)),
      );
      const row = rows[0];
      return row ? toRecord(row) : null;
    },

    async findByName(name: string): Promise<SavedPromptRecord | null> {
      const rows = await all<typeof savedPrompts.$inferSelect>(
        ctx,
        db.select().from(savedPrompts).where(eq(savedPrompts.name, name.trim())),
      );
      const row = rows[0];
      return row ? toRecord(row) : null;
    },

    async remove(id: string): Promise<void> {
      await run(ctx, db.delete(savedPrompts).where(eq(savedPrompts.id, id)));
    },
  };
}

export type SavedPromptsRepo = ReturnType<typeof createSavedPromptsRepo>;

function toRecord(row: typeof savedPrompts.$inferSelect): SavedPromptRecord {
  return {
    id: row.id,
    name: row.name,
    promptText: row.promptText,
    defaults: readDefaults(row.defaults),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function readDefaults(raw: string): PromptDefaults {
  try {
    return defaultsSchema.parse(JSON.parse(raw));
  } catch {
    return {};
  }
}
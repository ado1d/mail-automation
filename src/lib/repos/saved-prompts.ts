import { asc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import type { Db } from "../db/client";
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
export function createSavedPromptsRepo(db: Db) {
  return {
    upsert(input: SavedPromptInput): string {
      const name = input.name.trim();
      const promptText = input.promptText.trim();

      if (!name) throw new Error("a template needs a name");
      if (!promptText) throw new Error("a template needs a prompt");

      const defaults = defaultsSchema.parse(input.defaults ?? {});
      const now = new Date();

      // Template names are a UI affordance, not an identifier: "Intro" and
      // "intro" are the same button, so match case-insensitively and update in
      // place rather than growing a second row.
      const existing = db
        .select({ id: savedPrompts.id })
        .from(savedPrompts)
        .where(sql`lower(${savedPrompts.name}) = lower(${name})`)
        .get();

      if (existing) {
        db.update(savedPrompts)
          .set({
            name,
            promptText,
            defaults: JSON.stringify(defaults),
            updatedAt: now,
          })
          .where(eq(savedPrompts.id, existing.id))
          .run();
        return existing.id;
      }

      const [row] = db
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
        .returning({ id: savedPrompts.id })
        .all();

      return row.id;
    },

    list(): SavedPromptRecord[] {
      return db
        .select()
        .from(savedPrompts)
        .orderBy(asc(savedPrompts.createdAt), asc(savedPrompts.id))
        .all()
        .map(toRecord);
    },

    get(id: string): SavedPromptRecord | null {
      const row = db
        .select()
        .from(savedPrompts)
        .where(eq(savedPrompts.id, id))
        .get();
      return row ? toRecord(row) : null;
    },

    findByName(name: string): SavedPromptRecord | null {
      const row = db
        .select()
        .from(savedPrompts)
        .where(eq(savedPrompts.name, name.trim()))
        .get();
      return row ? toRecord(row) : null;
    },

    remove(id: string): void {
      db.delete(savedPrompts).where(eq(savedPrompts.id, id)).run();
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

import { eq } from "drizzle-orm";
import type { Db } from "../db/client";
import { settings } from "../db/schema";

/**
 * JSON-valued key/value settings. Reads never throw on corrupt data — they
 * fall back, because a bad settings row must not take the app down.
 */
export function createSettingsRepo(db: Db) {
  return {
    get<T>(key: string, fallback: T): T {
      const row = db
        .select({ value: settings.value })
        .from(settings)
        .where(eq(settings.key, key))
        .get();
      return row ? parseOr(row.value, fallback) : fallback;
    },

    set(key: string, value: unknown): void {
      const now = new Date();
      const serialised = JSON.stringify(value);
      db.insert(settings)
        .values({ key, value: serialised, updatedAt: now })
        .onConflictDoUpdate({
          target: settings.key,
          set: { value: serialised, updatedAt: now },
        })
        .run();
    },

    all(): Record<string, unknown> {
      const rows = db.select().from(settings).all();
      const result: Record<string, unknown> = {};
      for (const row of rows) {
        const parsed = tryParse(row.value);
        result[row.key] = parsed.ok ? parsed.value : null;
      }
      return result;
    },
  };
}

export type SettingsRepo = ReturnType<typeof createSettingsRepo>;

function parseOr<T>(raw: string, fallback: T): T {
  const parsed = tryParse(raw);
  return parsed.ok ? (parsed.value as T) : fallback;
}

function tryParse(raw: string): { ok: true; value: unknown } | { ok: false } {
  try {
    return { ok: true, value: JSON.parse(raw) };
  } catch {
    return { ok: false };
  }
}

import { eq } from "drizzle-orm";
import type { RepoContext } from "../db/context";
import { all, run, queryDb } from "../db/context";

/**
 * JSON-valued key/value settings. Reads never throw on corrupt data — they
 * fall back, because a bad settings row must not take the app down.
 */
export function createSettingsRepo(ctx: RepoContext) {
  const db = queryDb(ctx);
  const settings = ctx.schema.settings;

  return {
    async get<T>(key: string, fallback: T): Promise<T> {
      const rows = await all<{ value: string }>(
        ctx,
        db.select({ value: settings.value }).from(settings).where(eq(settings.key, key)),
      );
      const row = rows[0];
      return row ? parseOr(row.value, fallback) : fallback;
    },

    async set(key: string, value: unknown): Promise<void> {
      const now = new Date();
      const serialised = JSON.stringify(value);
      await run(
        ctx,
        db.insert(settings)
          .values({ key, value: serialised, updatedAt: now })
          .onConflictDoUpdate({
            target: settings.key,
            set: { value: serialised, updatedAt: now },
          }),
      );
    },

    async all(): Promise<Record<string, unknown>> {
      const rows = await all<{ key: string; value: string }>(
        ctx,
        db.select().from(settings),
      );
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
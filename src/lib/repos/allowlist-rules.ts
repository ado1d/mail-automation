import { eq } from "drizzle-orm";
import type { DatabaseHandle } from "../db/client";
import { allowlistRules } from "../db/schema";
import { parseAllowPattern, type AllowRule } from "../policy/allowlist";

export interface AllowRuleRow extends AllowRule {
  id: number;
  active: boolean;
}

/**
 * Domain and address allow rules. Patterns are validated on the way in so a
 * typo cannot silently widen the allowlist.
 */
export function createAllowlistRepo(dbHandle: DatabaseHandle) {
  const { db, dialect } = dbHandle;

  function list(options: { includeInactive?: boolean } = {}): AllowRuleRow[] {
    return db
      .select()
      .from(allowlistRules)
      .orderBy(allowlistRules.pattern)
      .all()
      .filter((row) => options.includeInactive || row.active)
      .map((row) => ({
        id: row.id,
        pattern: row.pattern,
        mode: row.mode,
        active: row.active,
      }));
  }

  return {
    add(input: { pattern: string; mode: "exact" | "domain" }): number {
      const rule = parseAllowPattern(input);

      if (dialect === "postgresql") {
        const [row] = db
          .insert(allowlistRules)
          .values({
            pattern: rule.pattern,
            mode: rule.mode,
            active: true,
            createdAt: new Date(),
          })
          .onConflictDoUpdate({
            target: [allowlistRules.pattern, allowlistRules.mode],
            set: { active: true },
          })
          .returning({ id: allowlistRules.id })
          .all();
        return row.id;
      } else {
        // SQLite: use run() and lastInsertRowid
        const result = db
          .insert(allowlistRules)
          .values({
            pattern: rule.pattern,
            mode: rule.mode,
            active: true,
            createdAt: new Date(),
          })
          .onConflictDoUpdate({
            target: [allowlistRules.pattern, allowlistRules.mode],
            set: { active: true },
          })
          .run();
        return Number(result.lastInsertRowid);
      }
    },

    list,

    /** The shape the policy engine consumes. */
    activeRules(): AllowRule[] {
      return list().map(({ pattern, mode }) => ({ pattern, mode }));
    },

    setActive(id: number, active: boolean): void {
      const result = db
        .update(allowlistRules)
        .set({ active })
        .where(eq(allowlistRules.id, id))
        .run();

      if (result.changes === 0) throw new Error(`allowlist rule not found: ${id}`);
    },

    remove(id: number): void {
      db.delete(allowlistRules).where(eq(allowlistRules.id, id)).run();
    },
  };
}

export type AllowlistRepo = ReturnType<typeof createAllowlistRepo>;

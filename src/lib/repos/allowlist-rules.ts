import { eq } from "drizzle-orm";
import type { RepoContext } from "../db/context";
import { all, run, queryDb } from "../db/context";
import { parseAllowPattern, type AllowRule } from "../policy/allowlist";

export interface AllowRuleRow extends AllowRule {
  id: number;
  active: boolean;
}

/**
 * Domain and address allow rules. Patterns are validated on the way in so a
 * typo cannot silently widen the allowlist.
 */
export function createAllowlistRepo(ctx: RepoContext) {
  const db = queryDb(ctx);
  const allowlistRules = ctx.schema.allowlistRules;

  async function list(options: { includeInactive?: boolean } = {}): Promise<AllowRuleRow[]> {
    const rows = await all<typeof allowlistRules.$inferSelect>(
      ctx,
      db.select().from(allowlistRules).orderBy(allowlistRules.pattern),
    );
    return rows
      .filter((row) => options.includeInactive || row.active)
      .map((row) => ({
        id: row.id,
        pattern: row.pattern,
        mode: row.mode,
        active: row.active,
      }));
  }

  return {
    async add(input: { pattern: string; mode: "exact" | "domain" }): Promise<number> {
      const rule = parseAllowPattern(input);

      const rows = await all<{ id: number }>(
        ctx,
        db.insert(allowlistRules)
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
          .returning({ id: allowlistRules.id }),
      );

      return rows[0]?.id;
    },

    list,

    /** The shape the policy engine consumes. */
    async activeRules(): Promise<AllowRule[]> {
      return (await list()).map(({ pattern, mode }) => ({ pattern, mode }));
    },

    async setActive(id: number, active: boolean): Promise<void> {
      const result = await run(
        ctx,
        db.update(allowlistRules)
          .set({ active })
          .where(eq(allowlistRules.id, id)),
      );

      if (result.changes === 0) throw new Error(`allowlist rule not found: ${id}`);
    },

    async remove(id: number): Promise<void> {
      await run(ctx, db.delete(allowlistRules).where(eq(allowlistRules.id, id)));
    },
  };
}

export type AllowlistRepo = ReturnType<typeof createAllowlistRepo>;
import { desc } from "drizzle-orm";
import type { RepoContext } from "../db/context";
import { all, queryDb } from "../db/context";

export interface AuditInput {
  actor: string;
  action: string;
  subjectId?: string | null;
  detail?: Record<string, unknown>;
}

export interface AuditRecord {
  id: number;
  actor: string;
  action: string;
  subjectId: string | null;
  detail: Record<string, unknown>;
  createdAt: Date;
}

/** Append-only log. There is deliberately no update or delete method. */
export function createAuditRepo(ctx: RepoContext) {
  const db = queryDb(ctx);
  const auditLog = ctx.schema.auditLog;

  return {
    async record(input: AuditInput): Promise<number> {
      const rows = await all<{ id: number }>(
        ctx,
        db
          .insert(auditLog)
          .values({
            actor: input.actor,
            action: input.action,
            subjectId: input.subjectId ?? null,
            detail: JSON.stringify(input.detail ?? {}),
            createdAt: new Date(),
          })
          .returning({ id: auditLog.id }),
      );

      return rows[0]?.id;
    },

    async recent(limit = 50): Promise<AuditRecord[]> {
      const rows = await all<typeof auditLog.$inferSelect>(
        ctx,
        db.select().from(auditLog).orderBy(desc(auditLog.id)).limit(limit),
      );
      return rows.map((row) => ({
        id: row.id,
        actor: row.actor,
        action: row.action,
        subjectId: row.subjectId,
        detail: parseDetail(row.detail),
        createdAt: row.createdAt,
      }));
    },
  };
}

export type AuditRepo = ReturnType<typeof createAuditRepo>;

function parseDetail(raw: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}
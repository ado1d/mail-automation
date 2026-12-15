import { desc } from "drizzle-orm";
import type { Db } from "../db/client";
import { auditLog } from "../db/schema";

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
export function createAuditRepo(db: Db) {
  return {
    record(input: AuditInput): number {
      const result = db
        .insert(auditLog)
        .values({
          actor: input.actor,
          action: input.action,
          subjectId: input.subjectId ?? null,
          detail: JSON.stringify(input.detail ?? {}),
          createdAt: new Date(),
        })
        .run();
      return Number(result.lastInsertRowid);
    },

    recent(limit = 50): AuditRecord[] {
      return db
        .select()
        .from(auditLog)
        .orderBy(desc(auditLog.id))
        .limit(limit)
        .all()
        .map((row) => ({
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

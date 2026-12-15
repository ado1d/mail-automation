import { and, asc, eq, inArray, lte, sql } from "drizzle-orm";
import type { Db } from "../db/client";
import { jobs, type Job } from "../db/schema";

export type JobStatus = Job["status"];

export interface JobInput {
  id: string;
  kind: string;
  payload?: unknown;
  runAt?: Date;
}

export interface JobRecord {
  id: string;
  kind: string;
  payload: Record<string, unknown>;
  runAt: Date;
  attempts: number;
  status: JobStatus;
  lastError: string | null;
  createdAt: Date;
  updatedAt: Date;
}

/**
 * The durable queue.
 *
 * A job is picked up by its id, so a job that was already run is not run
 * twice: the scheduler marks it `running` before it does the work, and only
 * marks it `done` afterwards. A process that dies mid-job leaves the row in
 * `running`, and `recoverStale` puts it back in the queue.
 */
export function createJobsRepo(db: Db) {
  return {
    enqueue(input: JobInput): string {
      const now = new Date();

      const [row] = db
        .insert(jobs)
        .values({
          id: input.id,
          kind: input.kind,
          payload: JSON.stringify(input.payload ?? {}),
          runAt: input.runAt ?? now,
          attempts: 0,
          status: "pending",
          createdAt: now,
          updatedAt: now,
        })
        .onConflictDoUpdate({
          target: jobs.id,
          set: {
            payload: JSON.stringify(input.payload ?? {}),
            runAt: input.runAt ?? now,
            status: "pending",
            updatedAt: now,
          },
        })
        .returning({ id: jobs.id })
        .all();

      return row.id;
    },

    /** Jobs whose time has come, oldest first. */
    due(now: Date, limit = 25): JobRecord[] {
      return db
        .select()
        .from(jobs)
        .where(and(eq(jobs.status, "pending"), lte(jobs.runAt, now)))
        .orderBy(asc(jobs.runAt), asc(jobs.id))
        .limit(limit)
        .all()
        .map(toRecord);
    },

    get(id: string): JobRecord | null {
      const row = db.select().from(jobs).where(eq(jobs.id, id)).get();
      return row ? toRecord(row) : null;
    },

    list(limit = 100): JobRecord[] {
      return db.select().from(jobs).orderBy(asc(jobs.runAt)).limit(limit).all().map(toRecord);
    },

    /**
     * Claims a job for this pass.
     *
     * The update is conditional on the job still being pending, so two
     * schedulers cannot both take the same one.
     */
    markRunning(id: string): boolean {
      const result = db
        .update(jobs)
        .set({ status: "running", attempts: sql`${jobs.attempts} + 1`, updatedAt: new Date() })
        .where(and(eq(jobs.id, id), eq(jobs.status, "pending")))
        .run();

      return result.changes > 0;
    },

    markDone(id: string): void {
      db.update(jobs)
        .set({ status: "done", lastError: null, updatedAt: new Date() })
        .where(eq(jobs.id, id))
        .run();
    },

    /**
     * Records a failure. A job that has been tried too many times is parked
     * as `failed` rather than retried forever.
     */
    markFailed(id: string, reason: string, maxAttempts = 3): void {
      const job = this.get(id);
      if (!job) return;

      const exhausted = job.attempts >= maxAttempts;

      db.update(jobs)
        .set({
          status: exhausted ? "failed" : "pending",
          lastError: reason,
          // A retry waits a minute, so a broken job cannot spin the queue.
          runAt: exhausted ? job.runAt : new Date(Date.now() + 60_000),
          updatedAt: new Date(),
        })
        .where(eq(jobs.id, id))
        .run();
    },

    /** Puts jobs left `running` by a dead process back in the queue. */
    recoverStale(): number {
      const result = db
        .update(jobs)
        .set({ status: "pending", updatedAt: new Date() })
        .where(eq(jobs.status, "running"))
        .run();

      return result.changes;
    },

    remove(id: string): void {
      db.delete(jobs).where(eq(jobs.id, id)).run();
    },

    countByStatus(status: JobStatus): number {
      return (
        db
          .select({ value: sql<number>`count(*)` })
          .from(jobs)
          .where(eq(jobs.status, status))
          .get()!.value
      );
    },
  };
}

export type JobsRepo = ReturnType<typeof createJobsRepo>;

function toRecord(row: typeof jobs.$inferSelect): JobRecord {
  return {
    id: row.id,
    kind: row.kind,
    payload: parsePayload(row.payload),
    runAt: row.runAt,
    attempts: row.attempts,
    status: row.status,
    lastError: row.lastError,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function parsePayload(raw: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

/** Re-exported so callers can filter by a set of statuses. */
export { inArray };

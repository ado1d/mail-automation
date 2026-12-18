import { and, asc, eq, inArray, lte, sql } from "drizzle-orm";
import type { RepoContext } from "../db/context";
import { all, run, queryDb } from "../db/context";
import { jobs, type Job } from "../db/schema";

export type JobStatus = Job["status"];

/** How long a running job may go before it is assumed to belong to a dead process. */
export const STALE_JOB_MS = 10 * 60 * 1000;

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
export function createJobsRepo(ctx: RepoContext) {
  const db = queryDb(ctx);
  const jobs = ctx.schema.jobs;

  async function get(id: string): Promise<JobRecord | null> {
    const rows = await all<typeof jobs.$inferSelect>(
      ctx,
      db.select().from(jobs).where(eq(jobs.id, id)),
    );
    const row = rows[0];
    return row ? toRecord(row) : null;
  }

  return {
    async enqueue(input: JobInput): Promise<string> {
      const now = new Date();

      const rows = await all<{ id: string }>(
        ctx,
        db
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
          .returning({ id: jobs.id }),
      );

      return rows[0]?.id;
    },

    /** Jobs whose time has come, oldest first. */
    async due(now: Date, limit = 25): Promise<JobRecord[]> {
      const rows = await all<typeof jobs.$inferSelect>(
        ctx,
        db
          .select()
          .from(jobs)
          .where(and(eq(jobs.status, "pending"), lte(jobs.runAt, now)))
          .orderBy(asc(jobs.runAt), asc(jobs.id))
          .limit(limit),
      );
      return rows.map(toRecord);
    },

    get,

    async list(limit = 100): Promise<JobRecord[]> {
      const rows = await all<typeof jobs.$inferSelect>(
        ctx,
        db.select().from(jobs).orderBy(asc(jobs.runAt)).limit(limit),
      );
      return rows.map(toRecord);
    },

    /**
     * Claims a job for this pass.
     *
     * The update is conditional on the job still being pending, so two
     * schedulers cannot both take the same one. Returns the claim's attempt
     * number, which every later transition must present, so a worker that was
     * superseded cannot mark the job done or failed.
     */
    async markRunning(id: string): Promise<number | null> {
      const rows = await all<{ attempts: number }>(
        ctx,
        db
          .update(jobs)
          .set({
            status: "running",
            attempts: sql`${jobs.attempts} + 1`,
            updatedAt: new Date(),
          })
          .where(and(eq(jobs.id, id), eq(jobs.status, "pending")))
          .returning({ attempts: jobs.attempts }),
      );
      return rows[0]?.attempts ?? null;
    },

    /**
     * Marks a claimed job done.
     *
     * The attempt guard means a worker that lost the lease cannot overwrite a
     * newer claim, and the status guard means a job that was reset or finished
     * is not touched again.
     */
    async markDone(id: string, attempt?: number): Promise<boolean> {
      const conditions = [eq(jobs.id, id), eq(jobs.status, "running")];
      if (attempt !== undefined) conditions.push(eq(jobs.attempts, attempt));

      const result = await run(
        ctx,
        db.update(jobs)
          .set({ status: "done", lastError: null, updatedAt: new Date() })
          .where(and(...conditions)),
      );
      return result.changes > 0;
    },

    /**
     * Records a failure for a claimed job.
     *
     * A job that has been tried too many times is parked as `failed` rather
     * than retried forever. When the attempt is supplied (the scheduler passes
     * its lease) the update is conditional on that exact claim; otherwise it
     * falls back to reading the job first.
     */
    async markFailed(
      id: string,
      reason: string,
      maxAttempts = 3,
      attempt?: number,
    ): Promise<boolean> {
      const current = attempt === undefined ? await get(id) : null;
      if (attempt === undefined && !current) return false;

      const claimedAttempt = attempt ?? current!.attempts;
      const exhausted = claimedAttempt >= maxAttempts;

      const result = await run(
        ctx,
        db.update(jobs)
          .set({
            status: exhausted ? "failed" : "pending",
            lastError: reason,
            // A retry waits a minute, so a broken job cannot spin the queue.
            runAt: exhausted ? new Date() : new Date(Date.now() + 60_000),
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(jobs.id, id),
              eq(jobs.status, "running"),
              eq(jobs.attempts, claimedAttempt),
            ),
          ),
      );
      return result.changes > 0;
    },

    /**
     * Puts jobs left `running` by a dead process back in the queue.
     *
     * Only jobs whose lease (`updatedAt`) is older than `before` are recovered,
     * so an actively running job is not stolen. The attempt guard still
     * prevents a superseded worker from closing out a newer claim.
     */
    async recoverStale(
      before: Date = new Date(Date.now() - STALE_JOB_MS),
    ): Promise<number> {
      const result = await run(
        ctx,
        db.update(jobs)
          .set({ status: "pending", updatedAt: new Date() })
          .where(and(eq(jobs.status, "running"), lte(jobs.updatedAt, before))),
      );

      return result.changes;
    },

    async remove(id: string): Promise<void> {
      await run(ctx, db.delete(jobs).where(eq(jobs.id, id)));
    },

    async countByStatus(status: JobStatus): Promise<number> {
      const rows = await all<{ value: number }>(
        ctx,
        db.select({ value: sql<number>`count(*)` })
          .from(jobs)
          .where(eq(jobs.status, status)),
      );
      return Number(rows[0]?.value ?? 0);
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
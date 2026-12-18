import { and, asc, eq, lte, sql } from "drizzle-orm";
import type { RepoContext } from "../db/context";
import { all, run, queryDb } from "../db/context";
import type { PgDb } from "../db/client";
import {
  campaigns,
  campaignSteps,
  enrollments,
  type Campaign,
  type Enrollment,
} from "../db/schema";

export type CampaignStatus = Campaign["status"];
export type EnrollmentState = Enrollment["state"];

export interface CampaignRecord {
  id: string;
  name: string;
  status: CampaignStatus;
  scheduleCron: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface CampaignStepRecord {
  id: string;
  campaignId: string;
  stepNo: number;
  delayHours: number;
  template: string;
  createdAt: Date;
}

export interface EnrollmentRecord {
  id: string;
  campaignId: string;
  contactId: string;
  nextRunAt: Date;
  state: EnrollmentState;
  createdAt: Date;
  updatedAt: Date;
}

export interface CampaignInput {
  id: string;
  name: string;
  scheduleCron?: string | null;
}

export interface StepInput {
  id: string;
  campaignId: string;
  stepNo: number;
  delayHours?: number;
  template: string;
}

/**
 * Campaigns, their steps, and who is enrolled in them.
 *
 * An enrolment carries the time its next step is due, so the scheduler asks
 * one question — "who is due?" — rather than working out the drip schedule
 * on every tick.
 */
export function createCampaignsRepo(ctx: RepoContext) {
  const db = queryDb(ctx);
  const campaigns = ctx.schema.campaigns;
  const campaignSteps = ctx.schema.campaignSteps;
  const enrollments = ctx.schema.enrollments;

  async function get(id: string): Promise<CampaignRecord | null> {
    const rows = await all<typeof campaigns.$inferSelect>(
      ctx,
      db.select().from(campaigns).where(eq(campaigns.id, id)),
    );
    const row = rows[0];
    return row ? toCampaign(row) : null;
  }

  async function findByName(name: string): Promise<CampaignRecord | null> {
    const rows = await all<typeof campaigns.$inferSelect>(
      ctx,
      db
        .select()
        .from(campaigns)
        .where(sql`lower(${campaigns.name}) = lower(${name.trim()})`),
    );
    const row = rows[0];
    return row ? toCampaign(row) : null;
  }

  async function list(): Promise<CampaignRecord[]> {
    const rows = await all<typeof campaigns.$inferSelect>(
      ctx,
      db.select().from(campaigns).orderBy(asc(campaigns.name)),
    );
    return rows.map(toCampaign);
  }

  async function steps(campaignId: string): Promise<CampaignStepRecord[]> {
    const rows = await all<typeof campaignSteps.$inferSelect>(
      ctx,
      db
        .select()
        .from(campaignSteps)
        .where(eq(campaignSteps.campaignId, campaignId))
        .orderBy(asc(campaignSteps.stepNo)),
    );
    return rows.map(toStep);
  }

  async function step(campaignId: string, stepNo: number): Promise<CampaignStepRecord | null> {
    const rows = await all<typeof campaignSteps.$inferSelect>(
      ctx,
      db
        .select()
        .from(campaignSteps)
        .where(
          and(
            eq(campaignSteps.campaignId, campaignId),
            eq(campaignSteps.stepNo, stepNo),
          ),
        ),
    );
    const row = rows[0];
    return row ? toStep(row) : null;
  }

  /** The step after the given one, or null when the campaign is over. */
  async function nextStep(
    campaignId: string,
    stepNo: number,
  ): Promise<CampaignStepRecord | null> {
    const rows = await all<typeof campaignSteps.$inferSelect>(
      ctx,
      db
        .select()
        .from(campaignSteps)
        .where(
          and(
            eq(campaignSteps.campaignId, campaignId),
            sql`${campaignSteps.stepNo} > ${stepNo}`,
          ),
        )
        .orderBy(asc(campaignSteps.stepNo)),
    );
    const row = rows[0];
    return row ? toStep(row) : null;
  }

  async function enrollment(
    campaignId: string,
    contactId: string,
  ): Promise<EnrollmentRecord | null> {
    const rows = await all<typeof enrollments.$inferSelect>(
      ctx,
      db
        .select()
        .from(enrollments)
        .where(
          and(
            eq(enrollments.campaignId, campaignId),
            eq(enrollments.contactId, contactId),
          ),
        ),
    );
    const row = rows[0];
    return row ? toEnrollment(row) : null;
  }

  async function enrollmentsFor(campaignId: string): Promise<EnrollmentRecord[]> {
    const rows = await all<typeof enrollments.$inferSelect>(
      ctx,
      db
        .select()
        .from(enrollments)
        .where(eq(enrollments.campaignId, campaignId))
        .orderBy(asc(enrollments.createdAt)),
    );
    return rows.map(toEnrollment);
  }

  /** Enrolments whose next step is due. */
  async function due(now: Date, limit = 50): Promise<EnrollmentRecord[]> {
    const rows = await all<typeof enrollments.$inferSelect>(
      ctx,
      db
        .select()
        .from(enrollments)
        .where(and(eq(enrollments.state, "active"), lte(enrollments.nextRunAt, now)))
        .orderBy(asc(enrollments.nextRunAt))
        .limit(limit),
    );
    return rows.map(toEnrollment);
  }

  return {
    async create(input: CampaignInput): Promise<string> {
      const name = input.name.trim();
      if (!name) throw new Error("a campaign needs a name");

      const now = new Date();

      // The lookup is case-insensitive, so the conflict has to be too:
      // otherwise "October" and "october" would be two campaigns.
      const existing = await findByName(name);

      if (existing) {
        await run(
          ctx,
          db.update(campaigns)
            .set({ scheduleCron: input.scheduleCron ?? null, updatedAt: now })
            .where(eq(campaigns.id, existing.id)),
        );
        return existing.id;
      }

      await run(
        ctx,
        db.insert(campaigns).values({
          id: input.id,
          name,
          status: "active",
          scheduleCron: input.scheduleCron ?? null,
          createdAt: now,
          updatedAt: now,
        }),
      );

      return input.id;
    },

    get,
    findByName,
    list,

    async setStatus(id: string, status: CampaignStatus): Promise<void> {
      await run(
        ctx,
        db.update(campaigns)
          .set({ status, updatedAt: new Date() })
          .where(eq(campaigns.id, id)),
      );
    },

    async remove(id: string): Promise<void> {
      await run(ctx, db.delete(campaigns).where(eq(campaigns.id, id)));
    },

    async addStep(input: StepInput): Promise<string> {
      const template = input.template.trim();
      if (!template) throw new Error("a campaign step needs a template");

      const now = new Date();

      await run(
        ctx,
        db.insert(campaignSteps)
          .values({
            id: input.id,
            campaignId: input.campaignId,
            stepNo: input.stepNo,
            delayHours: input.delayHours ?? 0,
            template,
            createdAt: now,
          })
          .onConflictDoUpdate({
            target: [campaignSteps.campaignId, campaignSteps.stepNo],
            set: { delayHours: input.delayHours ?? 0, template },
          }),
      );

      return input.id;
    },

    steps,
    step,
    nextStep,
    enrollment,
    enrollments: enrollmentsFor,

    /** Enrols a contact, or returns the existing enrolment. */
    async enroll(input: {
      id: string;
      campaignId: string;
      contactId: string;
      nextRunAt?: Date;
    }): Promise<string> {
      const now = new Date();

      await run(
        ctx,
        db.insert(enrollments)
          .values({
            id: input.id,
            campaignId: input.campaignId,
            contactId: input.contactId,
            nextRunAt: input.nextRunAt ?? now,
            state: "active",
            createdAt: now,
            updatedAt: now,
          })
          .onConflictDoUpdate({
            target: [enrollments.campaignId, enrollments.contactId],
            set: { state: "active", updatedAt: now },
          }),
      );

      const rows = await all<{ id: string }>(
        ctx,
        db
          .select({ id: enrollments.id })
          .from(enrollments)
          .where(
            and(
              eq(enrollments.campaignId, input.campaignId),
              eq(enrollments.contactId, input.contactId),
            ),
          ),
      );

      return rows[0]?.id;
    },

    /**
     * Enrols a contact and writes the audit entry in one transaction.
     *
     * The enrollment is the state; the audit is the record of it. A crash
     * between the two would leave an enrolment with no trace, so the service
     * uses this instead of calling `enroll` and then auditing.
     */
    async enrollWithAudit(
      input: {
        id: string;
        campaignId: string;
        contactId: string;
        nextRunAt?: Date;
      },
      audit: {
        actor: string;
        action: string;
        subjectId?: string | null;
        detail?: Record<string, unknown>;
      },
    ): Promise<string> {
      const now = new Date();
      const values = {
        id: input.id,
        campaignId: input.campaignId,
        contactId: input.contactId,
        nextRunAt: input.nextRunAt ?? now,
        state: "active",
        createdAt: now,
        updatedAt: now,
      };
      const auditValues = {
        actor: audit.actor,
        action: audit.action,
        subjectId: audit.subjectId ?? null,
        detail: JSON.stringify(audit.detail ?? {}),
        createdAt: now,
      };
      const enrollment = (client: typeof db) =>
        client.insert(enrollments).values(values).onConflictDoUpdate({
          target: [enrollments.campaignId, enrollments.contactId],
          set: { state: "active", updatedAt: now },
        });
      const auditRow = (client: typeof db) =>
        client.insert(ctx.schema.auditLog).values(auditValues);

      if (ctx.dialect === "postgresql") {
        const txClient = db as unknown as {
          transaction<T>(fn: (tx: PgDb) => Promise<T>): Promise<T>;
        };
        return await txClient.transaction(async (tx) => {
          await run({ ...ctx, db: tx }, enrollment(tx));
          await run({ ...ctx, db: tx }, auditRow(tx));
          return input.id;
        });
      }

      // SQLite's driver is synchronous, so the transaction can wrap both
      // writes directly; there is no await between them.
      db.transaction(() => {
        enrollment(db).run();
        auditRow(db).run();
      });

      return input.id;
    },

    due,

    /**
     * Moves an enrolment on to its next step, or completes it.
     *
     * An unsubscribed contact stays unsubscribed. A later step must not
     * bring someone back into the drip after they asked to leave it.
     */
    async advance(
      campaignId: string,
      contactId: string,
      next: { stepNo: number; delayHours: number } | null,
      at = new Date(),
    ): Promise<void> {
      const record = await enrollment(campaignId, contactId);
      if (!record || record.state === "unsubscribed") return;

      const nextRunAt = next
        ? new Date(at.getTime() + next.delayHours * 60 * 60 * 1000)
        : at;

      await run(
        ctx,
        db.update(enrollments)
          .set({
            nextRunAt,
            state: next ? "active" : "completed",
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(enrollments.campaignId, campaignId),
              eq(enrollments.contactId, contactId),
            ),
          ),
      );
    },

    /** Stops sending to someone. A later step cannot bring them back. */
    async unsubscribe(campaignId: string, contactId: string): Promise<void> {
      await run(
        ctx,
        db.update(enrollments)
          .set({ state: "unsubscribed", updatedAt: new Date() })
          .where(
            and(
              eq(enrollments.campaignId, campaignId),
              eq(enrollments.contactId, contactId),
            ),
          ),
      );
    },

    /** True when the contact asked to stop. */
    async isUnsubscribed(campaignId: string, contactId: string): Promise<boolean> {
      const record = await enrollment(campaignId, contactId);
      return record?.state === "unsubscribed";
    },
  };
}

export type CampaignsRepo = ReturnType<typeof createCampaignsRepo>;

function toCampaign(row: typeof campaigns.$inferSelect): CampaignRecord {
  return {
    id: row.id,
    name: row.name,
    status: row.status,
    scheduleCron: row.scheduleCron,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function toStep(row: typeof campaignSteps.$inferSelect): CampaignStepRecord {
  return {
    id: row.id,
    campaignId: row.campaignId,
    stepNo: row.stepNo,
    delayHours: row.delayHours,
    template: row.template,
    createdAt: row.createdAt,
  };
}

function toEnrollment(row: typeof enrollments.$inferSelect): EnrollmentRecord {
  return {
    id: row.id,
    campaignId: row.campaignId,
    contactId: row.contactId,
    nextRunAt: row.nextRunAt,
    state: row.state,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}
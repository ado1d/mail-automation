import { and, asc, eq, lte, sql } from "drizzle-orm";
import type { Db } from "../db/client";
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
export function createCampaignsRepo(db: Db) {
  return {
    create(input: CampaignInput): string {
      const name = input.name.trim();
      if (!name) throw new Error("a campaign needs a name");

      const now = new Date();

      // The lookup is case-insensitive, so the conflict has to be too:
      // otherwise "October" and "october" would be two campaigns.
      const existing = db
        .select({ id: campaigns.id })
        .from(campaigns)
        .where(sql`lower(${campaigns.name}) = lower(${name})`)
        .get();

      if (existing) {
        db.update(campaigns)
          .set({ scheduleCron: input.scheduleCron ?? null, updatedAt: now })
          .where(eq(campaigns.id, existing.id))
          .run();

        return existing.id;
      }

      db.insert(campaigns)
        .values({
          id: input.id,
          name,
          status: "active",
          scheduleCron: input.scheduleCron ?? null,
          createdAt: now,
          updatedAt: now,
        })
        .run();

      return input.id;
    },

    get(id: string): CampaignRecord | null {
      const row = db.select().from(campaigns).where(eq(campaigns.id, id)).get();
      return row ? toCampaign(row) : null;
    },

    findByName(name: string): CampaignRecord | null {
      const row = db
        .select()
        .from(campaigns)
        .where(sql`lower(${campaigns.name}) = lower(${name.trim()})`)
        .get();
      return row ? toCampaign(row) : null;
    },

    list(): CampaignRecord[] {
      return db.select().from(campaigns).orderBy(asc(campaigns.name)).all().map(toCampaign);
    },

    setStatus(id: string, status: CampaignStatus): void {
      db.update(campaigns)
        .set({ status, updatedAt: new Date() })
        .where(eq(campaigns.id, id))
        .run();
    },

    remove(id: string): void {
      db.delete(campaigns).where(eq(campaigns.id, id)).run();
    },

    addStep(input: StepInput): string {
      const template = input.template.trim();
      if (!template) throw new Error("a campaign step needs a template");

      const now = new Date();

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
        })
        .run();

      return input.id;
    },

    steps(campaignId: string): CampaignStepRecord[] {
      return db
        .select()
        .from(campaignSteps)
        .where(eq(campaignSteps.campaignId, campaignId))
        .orderBy(asc(campaignSteps.stepNo))
        .all()
        .map(toStep);
    },

    step(campaignId: string, stepNo: number): CampaignStepRecord | null {
      const row = db
        .select()
        .from(campaignSteps)
        .where(
          and(
            eq(campaignSteps.campaignId, campaignId),
            eq(campaignSteps.stepNo, stepNo),
          ),
        )
        .get();
      return row ? toStep(row) : null;
    },

    /** The step after the given one, or null when the campaign is over. */
    nextStep(campaignId: string, stepNo: number): CampaignStepRecord | null {
      const row = db
        .select()
        .from(campaignSteps)
        .where(
          and(
            eq(campaignSteps.campaignId, campaignId),
            sql`${campaignSteps.stepNo} > ${stepNo}`,
          ),
        )
        .orderBy(asc(campaignSteps.stepNo))
        .get();
      return row ? toStep(row) : null;
    },

    /** Enrols a contact, or returns the existing enrolment. */
    enroll(input: {
      id: string;
      campaignId: string;
      contactId: string;
      nextRunAt?: Date;
    }): string {
      const now = new Date();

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
        })
        .run();

      const row = db
        .select({ id: enrollments.id })
        .from(enrollments)
        .where(
          and(
            eq(enrollments.campaignId, input.campaignId),
            eq(enrollments.contactId, input.contactId),
          ),
        )
        .get();

      return row!.id;
    },

    /** Enrolments whose next step is due. */
    due(now: Date, limit = 50): EnrollmentRecord[] {
      return db
        .select()
        .from(enrollments)
        .where(and(eq(enrollments.state, "active"), lte(enrollments.nextRunAt, now)))
        .orderBy(asc(enrollments.nextRunAt))
        .limit(limit)
        .all()
        .map(toEnrollment);
    },

    enrollment(
      campaignId: string,
      contactId: string,
    ): EnrollmentRecord | null {
      const row = db
        .select()
        .from(enrollments)
        .where(
          and(
            eq(enrollments.campaignId, campaignId),
            eq(enrollments.contactId, contactId),
          ),
        )
        .get();
      return row ? toEnrollment(row) : null;
    },

    enrollments(campaignId: string): EnrollmentRecord[] {
      return db
        .select()
        .from(enrollments)
        .where(eq(enrollments.campaignId, campaignId))
        .orderBy(asc(enrollments.createdAt))
        .all()
        .map(toEnrollment);
    },

    /**
     * Moves an enrolment on to its next step, or completes it.
     *
     * An unsubscribed contact stays unsubscribed. A later step must not
     * bring someone back into the drip after they asked to leave it.
     */
    advance(
      campaignId: string,
      contactId: string,
      next: { stepNo: number; delayHours: number } | null,
      at = new Date(),
    ): void {
      const enrollment = this.enrollment(campaignId, contactId);
      if (!enrollment || enrollment.state === "unsubscribed") return;

      const nextRunAt = next
        ? new Date(at.getTime() + next.delayHours * 60 * 60 * 1000)
        : at;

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
        )
        .run();
    },

    /** Stops sending to someone. A later step cannot bring them back. */
    unsubscribe(campaignId: string, contactId: string): void {
      db.update(enrollments)
        .set({ state: "unsubscribed", updatedAt: new Date() })
        .where(
          and(
            eq(enrollments.campaignId, campaignId),
            eq(enrollments.contactId, contactId),
          ),
        )
        .run();
    },

    /** True when the contact asked to stop. */
    isUnsubscribed(campaignId: string, contactId: string): boolean {
      const record = this.enrollment(campaignId, contactId);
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

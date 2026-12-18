import { beforeEach, describe, expect, it } from "vitest";
import { createDatabase, type DatabaseHandle } from "../db/client";
import { sqliteContext } from "../db/context";
import { createCampaignsRepo } from "./campaigns";
import { createContactsRepo } from "./contacts";
import { createAuditRepo } from "./audit";

let handle: DatabaseHandle;
let repo: ReturnType<typeof createCampaignsRepo>;

beforeEach(async () => {
  handle = createDatabase(":memory:");
  repo = createCampaignsRepo(sqliteContext(handle.db));

  // An enrolment points at a contact, and the database enforces that.
  const contacts = createContactsRepo(sqliteContext(handle.db));
  await contacts.upsert({ id: "c1", email: "sam@acme.com", name: "Sam" });
  await contacts.upsert({ id: "c2", email: "lee@acme.com", name: "Lee" });
});

describe("campaigns repo", () => {
  it("creates an active campaign", async () => {
    await repo.create({ id: "camp-1", name: "October newsletter" });

    const campaign = await repo.get("camp-1");
    expect(campaign?.name).toBe("October newsletter");
    expect(campaign?.status).toBe("active");
  });

  it("refuses a campaign without a name", async () => {
    await expect(repo.create({ id: "camp-1", name: "   " })).rejects.toThrow();
  });

  it("finds a campaign by name, ignoring case", async () => {
    await repo.create({ id: "camp-1", name: "October Newsletter" });

    expect((await repo.findByName("october newsletter"))?.id).toBe("camp-1");
  });

  it("updates rather than duplicates a campaign with the same name", async () => {
    await repo.create({ id: "camp-1", name: "October" });
    await repo.create({ id: "camp-2", name: "october", scheduleCron: "0 9 * * 1" });

    expect(await repo.list()).toHaveLength(1);
    expect((await repo.get("camp-1"))?.scheduleCron).toBe("0 9 * * 1");
  });

  it("changes the status", async () => {
    await repo.create({ id: "camp-1", name: "October" });
    await repo.setStatus("camp-1", "paused");

    expect((await repo.get("camp-1"))?.status).toBe("paused");
  });

  it("adds steps in order", async () => {
    await repo.create({ id: "camp-1", name: "October" });
    await repo.addStep({
      id: "step-2",
      campaignId: "camp-1",
      stepNo: 2,
      delayHours: 48,
      template: "Second",
    });
    await repo.addStep({
      id: "step-1",
      campaignId: "camp-1",
      stepNo: 1,
      template: "First",
    });

    expect((await repo.steps("camp-1")).map((step) => step.stepNo)).toEqual([1, 2]);
  });

  it("refuses a step without a template", async () => {
    await repo.create({ id: "camp-1", name: "October" });

    await expect(
      repo.addStep({
        id: "step-1",
        campaignId: "camp-1",
        stepNo: 1,
        template: "  ",
      }),
    ).rejects.toThrow();
  });

  it("finds the step after the given one", async () => {
    await repo.create({ id: "camp-1", name: "October" });
    await repo.addStep({ id: "s1", campaignId: "camp-1", stepNo: 1, template: "A" });
    await repo.addStep({
      id: "s2",
      campaignId: "camp-1",
      stepNo: 2,
      delayHours: 24,
      template: "B",
    });

    expect((await repo.nextStep("camp-1", 1))?.stepNo).toBe(2);
    expect(await repo.nextStep("camp-1", 2)).toBeNull();
  });

  it("enrols a contact", async () => {
    await repo.create({ id: "camp-1", name: "October" });
    await repo.enroll({ id: "e1", campaignId: "camp-1", contactId: "c1" });

    const enrollment = await repo.enrollment("camp-1", "c1");
    expect(enrollment?.state).toBe("active");
  });

  it("does not enrol the same contact twice", async () => {
    await repo.create({ id: "camp-1", name: "October" });
    await repo.enroll({ id: "e1", campaignId: "camp-1", contactId: "c1" });
    await repo.enroll({ id: "e2", campaignId: "camp-1", contactId: "c1" });

    expect(await repo.enrollments("camp-1")).toHaveLength(1);
  });

  it("lists only the enrolments that are due", async () => {
    const now = new Date("2026-01-01T12:00:00Z");
    await repo.create({ id: "camp-1", name: "October" });
    await repo.enroll({
      id: "e1",
      campaignId: "camp-1",
      contactId: "c1",
      nextRunAt: new Date("2026-01-01T11:00:00Z"),
    });
    await repo.enroll({
      id: "e2",
      campaignId: "camp-1",
      contactId: "c2",
      nextRunAt: new Date("2026-01-01T13:00:00Z"),
    });

    expect((await repo.due(now)).map((row) => row.contactId)).toEqual(["c1"]);
  });

  it("does not list an unsubscribed enrolment as due", async () => {
    const now = new Date("2026-01-01T12:00:00Z");
    await repo.create({ id: "camp-1", name: "October" });
    await repo.enroll({ id: "e1", campaignId: "camp-1", contactId: "c1" });
    await repo.unsubscribe("camp-1", "c1");

    expect(await repo.due(now)).toHaveLength(0);
    expect(await repo.isUnsubscribed("camp-1", "c1")).toBe(true);
  });

  it("moves an enrolment on to the next step", async () => {
    await repo.create({ id: "camp-1", name: "October" });
    await repo.enroll({ id: "e1", campaignId: "camp-1", contactId: "c1" });

    const at = new Date("2026-01-01T12:00:00Z");
    await repo.advance("camp-1", "c1", { stepNo: 2, delayHours: 24 }, at);

    const enrollment = await repo.enrollment("camp-1", "c1");
    expect(enrollment?.state).toBe("active");
    expect(enrollment?.nextRunAt.getTime()).toBe(
      at.getTime() + 24 * 60 * 60 * 1000,
    );
  });

  it("completes an enrolment when there is no next step", async () => {
    await repo.create({ id: "camp-1", name: "October" });
    await repo.enroll({ id: "e1", campaignId: "camp-1", contactId: "c1" });

    await repo.advance("camp-1", "c1", null);

    expect((await repo.enrollment("camp-1", "c1"))?.state).toBe("completed");
  });

  it("keeps an unsubscribed contact unsubscribed when a step is advanced", async () => {
    await repo.create({ id: "camp-1", name: "October" });
    await repo.enroll({ id: "e1", campaignId: "camp-1", contactId: "c1" });
    await repo.unsubscribe("camp-1", "c1");

    await repo.advance("camp-1", "c1", { stepNo: 2, delayHours: 24 });

    expect(await repo.isUnsubscribed("camp-1", "c1")).toBe(true);
  });

  it("removes a campaign", async () => {
    await repo.create({ id: "camp-1", name: "October" });
    await repo.remove("camp-1");

    expect(await repo.get("camp-1")).toBeNull();
  });

  it("writes the enrolment and the audit entry together", async () => {
    await repo.create({ id: "camp-1", name: "October" });
    const audit = createAuditRepo(sqliteContext(handle.db));

    const id = await repo.enrollWithAudit(
      { id: "e1", campaignId: "camp-1", contactId: "c1" },
      {
        actor: "system",
        action: "campaign.enrolled",
        subjectId: "e1",
        detail: { campaignId: "camp-1", contactId: "c1" },
      },
    );

    expect(id).toBe("e1");
    expect((await repo.enrollment("camp-1", "c1"))?.state).toBe("active");

    const [entry] = await audit.recent(1);
    expect(entry.action).toBe("campaign.enrolled");
    expect(entry.subjectId).toBe("e1");
  });
});
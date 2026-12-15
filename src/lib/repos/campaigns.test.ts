import { beforeEach, describe, expect, it } from "vitest";
import { createDatabase, type DatabaseHandle } from "../db/client";
import { createCampaignsRepo } from "./campaigns";
import { createContactsRepo } from "./contacts";

let handle: DatabaseHandle;
let repo: ReturnType<typeof createCampaignsRepo>;

beforeEach(() => {
  handle = createDatabase(":memory:");
  repo = createCampaignsRepo(handle.db);

  // An enrolment points at a contact, and the database enforces that.
  const contacts = createContactsRepo(handle.db);
  contacts.upsert({ id: "c1", email: "sam@acme.com", name: "Sam" });
  contacts.upsert({ id: "c2", email: "lee@acme.com", name: "Lee" });
});

describe("campaigns repo", () => {
  it("creates an active campaign", () => {
    repo.create({ id: "camp-1", name: "October newsletter" });

    const campaign = repo.get("camp-1");
    expect(campaign?.name).toBe("October newsletter");
    expect(campaign?.status).toBe("active");
  });

  it("refuses a campaign without a name", () => {
    expect(() => repo.create({ id: "camp-1", name: "   " })).toThrow();
  });

  it("finds a campaign by name, ignoring case", () => {
    repo.create({ id: "camp-1", name: "October Newsletter" });

    expect(repo.findByName("october newsletter")?.id).toBe("camp-1");
  });

  it("updates rather than duplicates a campaign with the same name", () => {
    repo.create({ id: "camp-1", name: "October" });
    repo.create({ id: "camp-2", name: "october", scheduleCron: "0 9 * * 1" });

    expect(repo.list()).toHaveLength(1);
    expect(repo.get("camp-1")?.scheduleCron).toBe("0 9 * * 1");
  });

  it("changes the status", () => {
    repo.create({ id: "camp-1", name: "October" });
    repo.setStatus("camp-1", "paused");

    expect(repo.get("camp-1")?.status).toBe("paused");
  });

  it("adds steps in order", () => {
    repo.create({ id: "camp-1", name: "October" });
    repo.addStep({
      id: "step-2",
      campaignId: "camp-1",
      stepNo: 2,
      delayHours: 48,
      template: "Second",
    });
    repo.addStep({
      id: "step-1",
      campaignId: "camp-1",
      stepNo: 1,
      template: "First",
    });

    expect(repo.steps("camp-1").map((step) => step.stepNo)).toEqual([1, 2]);
  });

  it("refuses a step without a template", () => {
    repo.create({ id: "camp-1", name: "October" });

    expect(() =>
      repo.addStep({
        id: "step-1",
        campaignId: "camp-1",
        stepNo: 1,
        template: "  ",
      }),
    ).toThrow();
  });

  it("finds the step after the given one", () => {
    repo.create({ id: "camp-1", name: "October" });
    repo.addStep({ id: "s1", campaignId: "camp-1", stepNo: 1, template: "A" });
    repo.addStep({
      id: "s2",
      campaignId: "camp-1",
      stepNo: 2,
      delayHours: 24,
      template: "B",
    });

    expect(repo.nextStep("camp-1", 1)?.stepNo).toBe(2);
    expect(repo.nextStep("camp-1", 2)).toBeNull();
  });

  it("enrols a contact", () => {
    repo.create({ id: "camp-1", name: "October" });
    repo.enroll({ id: "e1", campaignId: "camp-1", contactId: "c1" });

    const enrollment = repo.enrollment("camp-1", "c1");
    expect(enrollment?.state).toBe("active");
  });

  it("does not enrol the same contact twice", () => {
    repo.create({ id: "camp-1", name: "October" });
    repo.enroll({ id: "e1", campaignId: "camp-1", contactId: "c1" });
    repo.enroll({ id: "e2", campaignId: "camp-1", contactId: "c1" });

    expect(repo.enrollments("camp-1")).toHaveLength(1);
  });

  it("lists only the enrolments that are due", () => {
    const now = new Date("2026-01-01T12:00:00Z");
    repo.create({ id: "camp-1", name: "October" });
    repo.enroll({
      id: "e1",
      campaignId: "camp-1",
      contactId: "c1",
      nextRunAt: new Date("2026-01-01T11:00:00Z"),
    });
    repo.enroll({
      id: "e2",
      campaignId: "camp-1",
      contactId: "c2",
      nextRunAt: new Date("2026-01-01T13:00:00Z"),
    });

    expect(repo.due(now).map((row) => row.contactId)).toEqual(["c1"]);
  });

  it("does not list an unsubscribed enrolment as due", () => {
    const now = new Date("2026-01-01T12:00:00Z");
    repo.create({ id: "camp-1", name: "October" });
    repo.enroll({ id: "e1", campaignId: "camp-1", contactId: "c1" });
    repo.unsubscribe("camp-1", "c1");

    expect(repo.due(now)).toHaveLength(0);
    expect(repo.isUnsubscribed("camp-1", "c1")).toBe(true);
  });

  it("moves an enrolment on to the next step", () => {
    repo.create({ id: "camp-1", name: "October" });
    repo.enroll({ id: "e1", campaignId: "camp-1", contactId: "c1" });

    const at = new Date("2026-01-01T12:00:00Z");
    repo.advance("camp-1", "c1", { stepNo: 2, delayHours: 24 }, at);

    const enrollment = repo.enrollment("camp-1", "c1");
    expect(enrollment?.state).toBe("active");
    expect(enrollment?.nextRunAt.getTime()).toBe(
      at.getTime() + 24 * 60 * 60 * 1000,
    );
  });

  it("completes an enrolment when there is no next step", () => {
    repo.create({ id: "camp-1", name: "October" });
    repo.enroll({ id: "e1", campaignId: "camp-1", contactId: "c1" });

    repo.advance("camp-1", "c1", null);

    expect(repo.enrollment("camp-1", "c1")?.state).toBe("completed");
  });

  it("keeps an unsubscribed contact unsubscribed when a step is advanced", () => {
    repo.create({ id: "camp-1", name: "October" });
    repo.enroll({ id: "e1", campaignId: "camp-1", contactId: "c1" });
    repo.unsubscribe("camp-1", "c1");

    repo.advance("camp-1", "c1", { stepNo: 2, delayHours: 24 });

    expect(repo.isUnsubscribed("camp-1", "c1")).toBe(true);
  });

  it("removes a campaign", () => {
    repo.create({ id: "camp-1", name: "October" });
    repo.remove("camp-1");

    expect(repo.get("camp-1")).toBeNull();
  });
});

import { beforeEach, describe, expect, it, vi } from "vitest";
import { createDatabase, type DatabaseHandle } from "../db/client";
import { sqliteContext } from "../db/context";
import { createJobsRepo } from "../repos/jobs";
import { createCampaignsRepo } from "../repos/campaigns";
import { createContactsRepo } from "../repos/contacts";
import { createAuditRepo } from "../repos/audit";
import { createCampaignService, campaignStepJobId } from "./service";
import type { AppConfig } from "../config";
import type { EmailWriter } from "../ai/writer";
import type { OutboundEmail } from "../mail/types";
import type { SendMeta, SendResult, SendService } from "../send/service";

const config = { limits: { perCampaignRun: 25 } } as unknown as AppConfig;

function writerFake() {
  const generate = vi.fn(async () => [
    {
      draft: { subject: "Hello", body: "Hi there." },
      model: "test-model",
      costMicros: 100,
    },
  ]);

  return { generate } as unknown as EmailWriter & { generate: typeof generate };
}

function sendFake(decision: "send" | "draft" | "block" = "send") {
  const send = vi.fn(
    async (_email: OutboundEmail, _meta: SendMeta): Promise<SendResult> => ({
      messageId: "m-1",
      decision,
      reasons:
        decision === "send"
          ? []
          : [
              {
                code: "recipient_not_allowlisted",
                message: "held",
                severity: "draft",
              },
            ],
      idempotencyKey: "key-1",
    }),
  );

  return { send } as unknown as SendService & { send: typeof send };
}

let handle: DatabaseHandle;

beforeEach(() => {
  handle = createDatabase(":memory:");
});

/**
 * The clock the service sees.
 *
 * An enrolment created with the default `nextRunAt` is due from the real
 * clock, so the injected clock sits an hour ahead of it for the same reason
 * the scheduler test does.
 */
const NOW = new Date(Date.now() + 60 * 60 * 1000);

function build(overrides: { send?: SendService } = {}) {
  const jobs = createJobsRepo(sqliteContext(handle.db));
  const campaigns = createCampaignsRepo(sqliteContext(handle.db));
  const contacts = createContactsRepo(sqliteContext(handle.db));
  const audit = createAuditRepo(sqliteContext(handle.db));
  const writer = writerFake();
  const send = (overrides.send ?? sendFake()) as SendService & {
    send: ReturnType<typeof sendFake>["send"];
  };

  const service = createCampaignService({
    config,
    campaigns,
    contacts,
    jobs,
    writer: () => writer,
    send: () => send,
    audit,
    now: () => NOW,
  });

  return { service, jobs, campaigns, contacts, audit, writer, send };
}

describe("campaign service", () => {
  it("does not need a model to plan a campaign", async () => {
    const jobs = createJobsRepo(sqliteContext(handle.db));
    const campaigns = createCampaignsRepo(sqliteContext(handle.db));
    const contacts = createContactsRepo(sqliteContext(handle.db));

    // No writer at all: planning a sequence needs no model, so a missing
    // API key must not stop the operator from setting one up.
    const service = createCampaignService({
      config,
      campaigns,
      contacts,
      jobs,
      send: () => sendFake(),
      audit: createAuditRepo(sqliteContext(handle.db)),
      now: () => NOW,
    });

    const id = await service.create({
      id: "camp-1",
      name: "October",
      steps: [{ id: "s1", stepNo: 1, template: "First" }],
    });

    expect(id).toBe("camp-1");
    expect(await campaigns.steps("camp-1")).toHaveLength(1);
  });

  it("creates a campaign with its steps", async () => {
    const { service, campaigns } = build();

    const id = await service.create({
      id: "camp-1",
      name: "October",
      steps: [
        { id: "s1", stepNo: 1, template: "First" },
        { id: "s2", stepNo: 2, delayHours: 48, template: "Second" },
      ],
    });

    expect(id).toBe("camp-1");
    expect(await campaigns.steps("camp-1")).toHaveLength(2);
  });

  it("records the campaign in the audit trail", async () => {
    const { service, audit } = build();

    await service.create({
      id: "camp-1",
      name: "October",
      steps: [{ id: "s1", stepNo: 1, template: "First" }],
    });

    expect(
      (await audit.recent(10)).some((entry) => entry.action === "campaign.created"),
    ).toBe(true);
  });

  it("enrols a contact", async () => {
    const { service, campaigns, contacts } = build();
    await service.create({
      id: "camp-1",
      name: "October",
      steps: [{ id: "s1", stepNo: 1, template: "First" }],
    });
    await contacts.upsert({ id: "c1", email: "sam@acme.com", name: "Sam" });

    await service.enroll({ id: "e1", campaignId: "camp-1", contactId: "c1" });

    expect((await campaigns.enrollment("camp-1", "c1"))?.state).toBe("active");
  });

  it("refuses to enrol into a campaign that does not exist", async () => {
    const { service } = build();

    await expect(
      service.enroll({ id: "e1", campaignId: "nope", contactId: "c1" }),
    ).rejects.toThrow(/no such campaign/);
  });

  it("refuses to enrol a contact that does not exist", async () => {
    const { service } = build();
    await service.create({
      id: "camp-1",
      name: "October",
      steps: [{ id: "s1", stepNo: 1, template: "First" }],
    });

    await expect(
      service.enroll({ id: "e1", campaignId: "camp-1", contactId: "nope" }),
    ).rejects.toThrow(/no such contact/);
  });

  it("queues a job for every due enrolment", async () => {
    const { service, jobs, contacts } = build();
    await service.create({
      id: "camp-1",
      name: "October",
      steps: [{ id: "s1", stepNo: 1, template: "First" }],
    });
    await contacts.upsert({ id: "c1", email: "sam@acme.com", name: "Sam" });
    await service.enroll({ id: "e1", campaignId: "camp-1", contactId: "c1" });

    const queued = await service.queueDue();

    expect(queued).toBe(1);
    expect((await jobs.get(campaignStepJobId("camp-1", "c1")))?.kind).toBe(
      "campaign.step",
    );
  });

  it("does not queue a job twice for the same enrolment", async () => {
    const { service, jobs, contacts } = build();
    await service.create({
      id: "camp-1",
      name: "October",
      steps: [{ id: "s1", stepNo: 1, template: "First" }],
    });
    await contacts.upsert({ id: "c1", email: "sam@acme.com", name: "Sam" });
    await service.enroll({ id: "e1", campaignId: "camp-1", contactId: "c1" });

    await service.queueDue();
    await service.queueDue();

    expect(await jobs.list()).toHaveLength(1);
  });

  it("sends a step and reports it as sent", async () => {
    const { service, contacts, send } = build();
    await service.create({
      id: "camp-1",
      name: "October",
      steps: [{ id: "s1", stepNo: 1, template: "First" }],
    });
    await contacts.upsert({ id: "c1", email: "sam@acme.com", name: "Sam" });
    await service.enroll({ id: "e1", campaignId: "camp-1", contactId: "c1" });

    const outcome = await service.runNow({
      campaignId: "camp-1",
      contactId: "c1",
    });

    expect(outcome).toEqual({ sent: 1, held: 0, skipped: 0, failed: 0 });
    const email = send.send.mock.calls[0][0] as OutboundEmail;
    expect(email.to).toEqual(["sam@acme.com"]);
  });

  it("reports a held step as held rather than sent", async () => {
    const { service, contacts } = build({ send: sendFake("draft") });
    await service.create({
      id: "camp-1",
      name: "October",
      steps: [{ id: "s1", stepNo: 1, template: "First" }],
    });
    await contacts.upsert({ id: "c1", email: "sam@acme.com", name: "Sam" });
    await service.enroll({ id: "e1", campaignId: "camp-1", contactId: "c1" });

    const outcome = await service.runNow({
      campaignId: "camp-1",
      contactId: "c1",
    });

    expect(outcome.held).toBe(1);
    expect(outcome.sent).toBe(0);
  });

  it("moves the enrolment on after the step is sent", async () => {
    const { service, campaigns, contacts } = build();
    await service.create({
      id: "camp-1",
      name: "October",
      steps: [
        { id: "s1", stepNo: 1, template: "First" },
        { id: "s2", stepNo: 2, delayHours: 24, template: "Second" },
      ],
    });
    await contacts.upsert({ id: "c1", email: "sam@acme.com", name: "Sam" });
    await service.enroll({ id: "e1", campaignId: "camp-1", contactId: "c1" });

    await service.runNow({ campaignId: "camp-1", contactId: "c1" });

    const enrollment = await campaigns.enrollment("camp-1", "c1");
    expect(enrollment?.nextRunAt.getTime()).toBe(
      NOW.getTime() + 24 * 60 * 60 * 1000,
    );
  });

  it("skips a contact who unsubscribed", async () => {
    const { service, contacts, send } = build();
    await service.create({
      id: "camp-1",
      name: "October",
      steps: [{ id: "s1", stepNo: 1, template: "First" }],
    });
    await contacts.upsert({ id: "c1", email: "sam@acme.com", name: "Sam" });
    await service.enroll({ id: "e1", campaignId: "camp-1", contactId: "c1" });
    await service.unsubscribe("camp-1", "c1");

    const outcome = await service.runNow({
      campaignId: "camp-1",
      contactId: "c1",
    });

    expect(outcome.skipped).toBe(1);
    expect(send.send).not.toHaveBeenCalled();
  });

  it("skips a paused campaign", async () => {
    const { service, campaigns, contacts, send } = build();
    await service.create({
      id: "camp-1",
      name: "October",
      steps: [{ id: "s1", stepNo: 1, template: "First" }],
    });
    await campaigns.setStatus("camp-1", "paused");
    await contacts.upsert({ id: "c1", email: "sam@acme.com", name: "Sam" });
    await service.enroll({ id: "e1", campaignId: "camp-1", contactId: "c1" });

    const outcome = await service.runNow({
      campaignId: "camp-1",
      contactId: "c1",
    });

    expect(outcome.skipped).toBe(1);
    expect(send.send).not.toHaveBeenCalled();
  });

  it("skips a contact who is not enrolled", async () => {
    const { service, contacts, send } = build();
    await service.create({
      id: "camp-1",
      name: "October",
      steps: [{ id: "s1", stepNo: 1, template: "First" }],
    });
    await contacts.upsert({ id: "c1", email: "sam@acme.com", name: "Sam" });

    const outcome = await service.runNow({
      campaignId: "camp-1",
      contactId: "c1",
    });

    expect(outcome.skipped).toBe(1);
    expect(send.send).not.toHaveBeenCalled();
  });

  it("keeps an unsubscribed contact unsubscribed", async () => {
    const { service, campaigns, contacts } = build();
    await service.create({
      id: "camp-1",
      name: "October",
      steps: [{ id: "s1", stepNo: 1, template: "First" }],
    });
    await contacts.upsert({ id: "c1", email: "sam@acme.com", name: "Sam" });
    await service.enroll({ id: "e1", campaignId: "camp-1", contactId: "c1" });

    await service.unsubscribe("camp-1", "c1");

    expect(await campaigns.isUnsubscribed("camp-1", "c1")).toBe(true);
  });
});
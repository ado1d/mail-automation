import { beforeEach, describe, expect, it, vi } from "vitest";
import { createDatabase, type DatabaseHandle } from "../db/client";
import { sqliteContext } from "../db/context";
import { createJobsRepo } from "../repos/jobs";
import { createCampaignsRepo } from "../repos/campaigns";
import { createContactsRepo } from "../repos/contacts";
import { createAuditRepo } from "../repos/audit";
import { createScheduler } from "./service";
import type { AppConfig } from "../config";
import type { EmailWriter } from "../ai/writer";
import type { OutboundEmail } from "../mail/types";
import type { SendMeta, SendResult, SendService } from "../send/service";

const config = {
  scheduler: { tickSeconds: 60, digestHour: 8 },
} as unknown as AppConfig;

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
 * The clock the scheduler sees.
 *
 * A job enqueued with the default `runAt` is due from the real clock, so the
 * injected clock has to sit at or after that moment for the job to be picked
 * up. It sits an hour ahead of the real clock, which keeps every "is it due
 * yet" assertion meaningful.
 */
const NOW = new Date(Date.now() + 60 * 60 * 1000);

/** A job that was due an hour ago. */
function dueAt() {
  return new Date(Date.now() - 60 * 60 * 1000);
}

function build(
  overrides: {
    writer?: EmailWriter;
    send?: SendService;
    queueDue?: () => number | Promise<number>;
  } = {},
) {
  const jobs = createJobsRepo(sqliteContext(handle.db));
  const campaigns = createCampaignsRepo(sqliteContext(handle.db));
  const contacts = createContactsRepo(sqliteContext(handle.db));
  const audit = createAuditRepo(sqliteContext(handle.db));

  const writer = overrides.writer ?? writerFake();
  const send = (overrides.send ?? sendFake()) as SendService & {
    send: ReturnType<typeof sendFake>["send"];
  };

  const scheduler = createScheduler({
    config,
    jobs,
    campaigns,
    contacts,
    writer: () => writer,
    send: () => send,
    queueDue: overrides.queueDue,
    audit,
    selfAddress: "me@acme.com",
    now: () => NOW,
  });

  return { scheduler, jobs, campaigns, contacts, audit, writer, send };
}

describe("scheduler service", () => {
  it("queues due enrolments before it reads the queue", async () => {
    const jobs = createJobsRepo(sqliteContext(handle.db));

    const { scheduler } = build({
      queueDue: async () => {
        await jobs.enqueue({
          id: "j-queued",
          kind: "digest",
          payload: { to: "me@acme.com" },
          runAt: dueAt(),
        });
        return 1;
      },
    });

    const outcome = await scheduler.tick();

    // The job the queueing step created is picked up in the same pass,
    // rather than waiting for the next tick.
    expect(outcome.ran).toBe(1);
    expect((await jobs.get("j-queued"))?.status).toBe("done");
  });

  it("runs a due job and marks it done", async () => {
    const { scheduler, jobs } = build();
    await jobs.enqueue({
      id: "j1",
      kind: "digest",
      payload: { to: "me@acme.com" },
      runAt: dueAt(),
    });

    const outcome = await scheduler.tick();

    expect(outcome).toEqual({ ran: 1, failed: 0, skipped: 0 });
    expect((await jobs.get("j1"))?.status).toBe("done");
  });

  it("sends the digest to the address in the payload", async () => {
    const { scheduler, jobs, send } = build();
    await jobs.enqueue({
      id: "j1",
      kind: "digest",
      payload: { to: "me@acme.com" },
      runAt: dueAt(),
    });

    await scheduler.tick();

    const email = send.send.mock.calls[0][0] as OutboundEmail;
    expect(email.to).toEqual(["me@acme.com"]);
  });

  it("falls back to the account address when the digest has none", async () => {
    const { scheduler, jobs, send } = build();
    await jobs.enqueue({ id: "j1", kind: "digest", payload: {}, runAt: dueAt() });

    await scheduler.tick();

    const email = send.send.mock.calls[0][0] as OutboundEmail;
    expect(email.to).toEqual(["me@acme.com"]);
  });

  it("does not run a job that is not due yet", async () => {
    const { scheduler, jobs } = build();
    await jobs.enqueue({
      id: "j1",
      kind: "digest",
      runAt: new Date(NOW.getTime() + 60 * 60 * 1000),
    });

    const outcome = await scheduler.tick();

    expect(outcome.ran).toBe(0);
  });

  it("marks a failing job as failed and records it", async () => {
    const { scheduler, jobs, audit } = build({
      writer: {
        generate: vi.fn(async () => {
          throw new Error("the model said no");
        }),
      } as unknown as EmailWriter,
    });

    await jobs.enqueue({ id: "j1", kind: "digest", payload: {}, runAt: dueAt() });

    const outcome = await scheduler.tick();

    expect(outcome.failed).toBe(1);
    expect((await jobs.get("j1"))?.lastError).toContain("the model said no");
    expect(
      (await audit.recent(10)).some((entry) => entry.action === "job.failed"),
    ).toBe(true);
  });

  it("does not run the same job twice", async () => {
    const { scheduler, jobs } = build();
    await jobs.enqueue({ id: "j1", kind: "digest", payload: {}, runAt: dueAt() });

    await scheduler.tick();
    const second = await scheduler.tick();

    expect(second.ran).toBe(0);
  });

  it("recovers a job left running by a dead process", async () => {
    const { scheduler, jobs } = build();
    await jobs.enqueue({ id: "j1", kind: "digest", payload: {}, runAt: dueAt() });
    await jobs.markRunning("j1");

    // Age the lease past the stale threshold before the tick recovers it.
    handle.raw
      .prepare("update jobs set updated_at = ? where id = ?")
      .run(Date.now() - 60 * 60 * 1000, "j1");

    const outcome = await scheduler.tick();

    expect(outcome.ran).toBe(1);
  });

  it("fails a job of an unknown kind", async () => {
    const { scheduler, jobs } = build();
    await jobs.enqueue({ id: "j1", kind: "nonsense", payload: {}, runAt: dueAt() });

    const outcome = await scheduler.tick();

    expect(outcome.failed).toBe(1);
    expect((await jobs.get("j1"))?.lastError).toContain("unknown job kind");
  });

  it("sends a campaign step to the enrolled contact", async () => {
    const { scheduler, jobs, campaigns, contacts, send } = build();
    await campaigns.create({ id: "camp-1", name: "October" });
    await campaigns.addStep({
      id: "s1",
      campaignId: "camp-1",
      stepNo: 1,
      template: "Say hello",
    });
    await contacts.upsert({ id: "c1", email: "sam@acme.com", name: "Sam" });
    await campaigns.enroll({ id: "e1", campaignId: "camp-1", contactId: "c1" });

    await jobs.enqueue({
      id: "j1",
      kind: "campaign.step",
      payload: { campaignId: "camp-1", contactId: "c1" },
      runAt: dueAt(),
    });

    await scheduler.tick();

    const email = send.send.mock.calls[0][0] as OutboundEmail;
    expect(email.to).toEqual(["sam@acme.com"]);
  });

  it("moves the enrolment on after the step is sent", async () => {
    const { scheduler, jobs, campaigns, contacts } = build();
    await campaigns.create({ id: "camp-1", name: "October" });
    await campaigns.addStep({
      id: "s1",
      campaignId: "camp-1",
      stepNo: 1,
      template: "Say hello",
    });
    await campaigns.addStep({
      id: "s2",
      campaignId: "camp-1",
      stepNo: 2,
      delayHours: 24,
      template: "Say hello again",
    });
    await contacts.upsert({ id: "c1", email: "sam@acme.com", name: "Sam" });
    await campaigns.enroll({ id: "e1", campaignId: "camp-1", contactId: "c1" });

    await jobs.enqueue({
      id: "j1",
      kind: "campaign.step",
      payload: { campaignId: "camp-1", contactId: "c1" },
      runAt: dueAt(),
    });

    await scheduler.tick();

    const enrollment = await campaigns.enrollment("camp-1", "c1");
    expect(enrollment?.state).toBe("active");
    expect(enrollment?.nextRunAt.getTime()).toBe(
      NOW.getTime() + 24 * 60 * 60 * 1000,
    );
  });

  it("does not send a campaign step to an unsubscribed contact", async () => {
    const { scheduler, jobs, campaigns, contacts, send } = build();
    await campaigns.create({ id: "camp-1", name: "October" });
    await campaigns.addStep({
      id: "s1",
      campaignId: "camp-1",
      stepNo: 1,
      template: "Say hello",
    });
    await contacts.upsert({ id: "c1", email: "sam@acme.com", name: "Sam" });
    await campaigns.enroll({ id: "e1", campaignId: "camp-1", contactId: "c1" });
    await campaigns.unsubscribe("camp-1", "c1");

    await jobs.enqueue({
      id: "j1",
      kind: "campaign.step",
      payload: { campaignId: "camp-1", contactId: "c1" },
      runAt: dueAt(),
    });

    await scheduler.tick();

    expect(send.send).not.toHaveBeenCalled();
  });

  it("does not send a step of a paused campaign", async () => {
    const { scheduler, jobs, campaigns, contacts, send } = build();
    await campaigns.create({ id: "camp-1", name: "October" });
    await campaigns.setStatus("camp-1", "paused");
    await campaigns.addStep({
      id: "s1",
      campaignId: "camp-1",
      stepNo: 1,
      template: "Say hello",
    });
    await contacts.upsert({ id: "c1", email: "sam@acme.com", name: "Sam" });
    await campaigns.enroll({ id: "e1", campaignId: "camp-1", contactId: "c1" });

    await jobs.enqueue({
      id: "j1",
      kind: "campaign.step",
      payload: { campaignId: "camp-1", contactId: "c1" },
      runAt: dueAt(),
    });

    await scheduler.tick();

    expect(send.send).not.toHaveBeenCalled();
  });

  it("fails a campaign step whose contact is not enrolled", async () => {
    const { scheduler, jobs, campaigns } = build();
    await campaigns.create({ id: "camp-1", name: "October" });
    await campaigns.addStep({
      id: "s1",
      campaignId: "camp-1",
      stepNo: 1,
      template: "Say hello",
    });

    await jobs.enqueue({
      id: "j1",
      kind: "campaign.step",
      payload: { campaignId: "camp-1", contactId: "c1" },
      runAt: dueAt(),
    });

    const outcome = await scheduler.tick();

    expect(outcome.failed).toBe(1);
  });

  it("does nothing when there is no work", async () => {
    const { scheduler } = build();

    expect(await scheduler.tick()).toEqual({ ran: 0, failed: 0, skipped: 0 });
  });
});
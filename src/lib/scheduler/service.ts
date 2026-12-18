import type { AppConfig } from "../config";
import type { EmailWriter } from "../ai/writer";
import type { OutboundEmail } from "../mail/types";
import type { SendService } from "../send/service";
import type { AuditRepo } from "../repos/audit";
import type { CampaignsRepo } from "../repos/campaigns";
import type { ContactsRepo } from "../repos/contacts";
import type { JobsRepo } from "../repos/jobs";
import { createLogger } from "../logging/logger";

const logger = createLogger("scheduler.service");

export interface TickOutcome {
  /** Jobs that ran and finished. */
  ran: number;
  /** Jobs that ran and threw. */
  failed: number;
  /** Jobs another pass had already claimed. */
  skipped: number;
}

export interface SchedulerDeps {
  config: AppConfig;
  jobs: JobsRepo;
  campaigns: CampaignsRepo;
  contacts: ContactsRepo;
  /**
   * The model that writes a campaign step or a digest.
   *
   * Built on demand: an empty queue needs no model, so a missing API key
   * must not stop the scheduler from running at all.
   */
  writer?: () => EmailWriter;
  /** The send path. Built on demand, for the same reason. */
  send?: () => SendService;
  /**
   * Turns due enrolments into jobs.
   *
   * Called at the top of every tick: a campaign step becomes work only once
   * somebody queues it, and the tick is the thing that runs.
   */
  queueDue?: () => number | Promise<number>;
  audit: AuditRepo;
  /** The address the daily digest goes to. */
  selfAddress: string;
  now?: () => Date;
}

/**
 * The in-process scheduler.
 *
 * It ticks once a minute, pulls whatever is due out of the `jobs` table and
 * runs it. The queue is in the database rather than in memory on purpose:
 * a restart resumes where it left off, and a job that was already claimed
 * is not claimed twice.
 */
export function createScheduler(deps: SchedulerDeps) {
  const now = deps.now ?? (() => new Date());
  let timer: ReturnType<typeof setInterval> | null = null;

  /**
   * One pass over the queue.
   *
   * Each job is claimed before it runs, so two passes overlapping cannot
   * send the same email twice.
   */
  async function tick(): Promise<TickOutcome> {
    const outcome: TickOutcome = { ran: 0, failed: 0, skipped: 0 };

    // A job left running by a process that died goes back in the queue.
    await deps.jobs.recoverStale();

    // Enrolments that are due become jobs before the queue is read, so a
    // campaign step is never left waiting for someone to queue it by hand.
    await deps.queueDue?.();

    const due = await deps.jobs.due(now(), 50);

    for (const job of due) {
      const attempt = await deps.jobs.markRunning(job.id);
      if (attempt === null) {
        outcome.skipped += 1;
        continue;
      }

      try {
        await runJob(job.kind, job.payload);
        if (await deps.jobs.markDone(job.id, attempt)) {
          outcome.ran += 1;
        } else {
          logger.warn("job state changed before it was marked done", {
            id: job.id,
            kind: job.kind,
            attempt,
          });
        }
      } catch (error) {
        const reason = error instanceof Error ? error.message : "unknown error";
        logger.warn("job failed", { id: job.id, kind: job.kind, reason });
        if (!(await deps.jobs.markFailed(job.id, reason, 3, attempt))) {
          logger.warn("job state changed before it was marked failed", {
            id: job.id,
            kind: job.kind,
            attempt,
          });
        }
        await deps.audit.record({
          actor: "system",
          action: "job.failed",
          subjectId: job.id,
          detail: { kind: job.kind, reason },
        });
        outcome.failed += 1;
      }
    }

    return outcome;
  }

  async function runJob(
    kind: string,
    payload: Record<string, unknown>,
  ): Promise<void> {
    switch (kind) {
      case "campaign.step":
        await runCampaignStep(payload);
        return;
      case "digest":
        await runDigest(payload);
        return;
      default:
        throw new Error(`unknown job kind: ${kind}`);
    }
  }

  /**
   * Sends one campaign step to one enrolled contact.
   *
   * An unsubscribed contact is skipped, not sent to: the check happens here
   * as well as in the enrolment query, so a job that was queued before the
   * unsubscribe still respects it.
   */
  async function runCampaignStep(
    payload: Record<string, unknown>,
  ): Promise<void> {
    const campaignId = String(payload.campaignId ?? "");
    const contactId = String(payload.contactId ?? "");
    if (!campaignId || !contactId) {
      throw new Error("a campaign step job needs a campaign and a contact");
    }

    const campaign = await deps.campaigns.get(campaignId);
    if (!campaign) throw new Error(`no such campaign: ${campaignId}`);
    if (campaign.status !== "active") {
      throw new Error(`campaign ${campaign.name} is ${campaign.status}`);
    }

    const enrollment = await deps.campaigns.enrollment(campaignId, contactId);
    if (!enrollment) throw new Error("the contact is not enrolled");
    if (enrollment.state === "unsubscribed") {
      logger.info("skipping an unsubscribed contact", { campaignId, contactId });
      return;
    }

    const contact = (await deps.contacts.list()).find(
      (c) => c.id === contactId,
    );
    if (!contact) throw new Error(`no such contact: ${contactId}`);

    const steps = await deps.campaigns.steps(campaignId);
    if (steps.length === 0) throw new Error("the campaign has no steps");

    const [step] = steps;
    if (!step) throw new Error("the campaign has no steps");

    const drafts = await deps.writer!().generate({
      prompt: step.template,
      grounding: {
        contact: { name: contact.name, email: contact.email },
      },
    });

    const [draft] = drafts;
    if (!draft) throw new Error("the model returned no draft");

    const email: OutboundEmail = {
      to: [contact.email],
      subject: draft.draft.subject,
      body: draft.draft.body,
    };

    const result = await deps.send!().send(email, {
      source: "campaign",
      prompt: step.template,
      aiModel: draft.model,
      costMicros: draft.costMicros,
    });

    const next = await deps.campaigns.nextStep(campaignId, step.stepNo);
    await deps.campaigns.advance(campaignId, contactId, next, now());

    await deps.audit.record({
      actor: "system",
      action: "campaign.step.sent",
      subjectId: result.messageId,
      detail: {
        campaignId,
        contactId,
        stepNo: step.stepNo,
        decision: result.decision,
        gmailMessageId: result.gmailMessageId,
      },
    });
  }

  /**
   * Sends the daily digest: what came in, what went out, what is waiting.
   */
  async function runDigest(payload: Record<string, unknown>): Promise<void> {
    const recipient = String(payload.to ?? deps.selfAddress);
    if (!recipient) throw new Error("the digest needs an address to go to");

    const drafts = await deps.writer!().generate({
      prompt:
        "Summarise today's mail: what needs a reply, what is waiting for approval, and what went out. Keep it under 200 words.",
    });

    const [draft] = drafts;
    if (!draft) throw new Error("the model returned no draft");

    const email: OutboundEmail = {
      to: [recipient],
      subject: draft.draft.subject,
      body: draft.draft.body,
    };

    const result = await deps.send!().send(email, {
      source: "digest",
      prompt: "Daily digest",
      aiModel: draft.model,
      costMicros: draft.costMicros,
    });

    await deps.audit.record({
      actor: "system",
      action: "digest.sent",
      subjectId: result.messageId,
      detail: { recipient, decision: result.decision },
    });
  }

  /**
   * Starts ticking.
   *
   * The interval is unref'd where possible so the process can still exit
   * cleanly; a scheduler that keeps the event loop alive is a scheduler you
   * cannot stop.
   */
  function start(): void {
    if (timer) return;

    const seconds = Math.max(5, deps.config.scheduler.tickSeconds);
    timer = setInterval(() => {
      void tick().catch((error) => {
        logger.error("tick failed", {
          reason: error instanceof Error ? error.message : "unknown error",
        });
      });
    }, seconds * 1000);

    if (typeof timer.unref === "function") timer.unref();
    logger.info("scheduler started", { tickSeconds: seconds });
  }

  function stop(): void {
    if (!timer) return;
    clearInterval(timer);
    timer = null;
  }

  return { tick, start, stop };
}

export type Scheduler = ReturnType<typeof createScheduler>;

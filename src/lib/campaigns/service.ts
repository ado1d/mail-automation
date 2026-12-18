import type { AppConfig } from "../config";
import type { EmailWriter } from "../ai/writer";
import type { OutboundEmail } from "../mail/types";
import type { SendService } from "../send/service";
import type { AuditRepo } from "../repos/audit";
import type { CampaignsRepo } from "../repos/campaigns";
import type { ContactsRepo } from "../repos/contacts";
import type { JobsRepo } from "../repos/jobs";
import { createLogger } from "../logging/logger";

const logger = createLogger("campaigns.service");

export interface CampaignRunOutcome {
  /** Steps that were sent. */
  sent: number;
  /** Steps that were held for review. */
  held: number;
  /** Steps that were skipped, e.g. an unsubscribed contact. */
  skipped: number;
  /** Steps that threw. */
  failed: number;
}

export interface CampaignServiceDeps {
  config: AppConfig;
  campaigns: CampaignsRepo;
  contacts: ContactsRepo;
  jobs: JobsRepo;
  /**
   * The model that writes each step.
   *
   * Built on demand: setting a campaign up does not need a model, so a
   * missing API key must not stop the operator from planning a sequence.
   */
  writer?: () => EmailWriter;
  /**
   * The send path.
   *
   * Built on demand: a campaign needs a connected account to send, but not
   * to be planned.
   */
  send?: () => SendService;
  audit: AuditRepo;
  now?: () => Date;
}

export interface CampaignCreateInput {
  id: string;
  name: string;
  scheduleCron?: string | null;
  steps: {
    id: string;
    stepNo: number;
    delayHours?: number;
    template: string;
  }[];
}

/** The job id for a campaign step. Stable, so a re-queue is not a duplicate. */
export function campaignStepJobId(
  campaignId: string,
  contactId: string,
): string {
  return `campaign:${campaignId}:${contactId}`;
}

/**
 * Campaigns: the drip sequences and the people enrolled in them.
 *
 * The service does two jobs. It turns a campaign into durable `jobs` rows so
 * the scheduler can pick them up, and it can send a single step right now,
 * without waiting for a tick.
 */
export function createCampaignService(deps: CampaignServiceDeps) {
  const now = deps.now ?? (() => new Date());

  /** Creates a campaign and its steps. */
  async function create(input: CampaignCreateInput): Promise<string> {
    const campaignId = await deps.campaigns.create({
      id: input.id,
      name: input.name,
      scheduleCron: input.scheduleCron ?? null,
    });

    for (const step of input.steps) {
      await deps.campaigns.addStep({
        id: step.id,
        campaignId,
        stepNo: step.stepNo,
        delayHours: step.delayHours ?? 0,
        template: step.template,
      });
    }

    await deps.audit.record({
      actor: "system",
      action: "campaign.created",
      subjectId: campaignId,
      detail: { name: input.name, steps: input.steps.length },
    });

    return campaignId;
  }

  /** Enrols a contact, starting at the first step. */
  async function enroll(input: {
    id: string;
    campaignId: string;
    contactId: string;
  }): Promise<string> {
    const campaign = await deps.campaigns.get(input.campaignId);
    if (!campaign) {
      throw new Error(`no such campaign: ${input.campaignId}`);
    }

    const contact = (await deps.contacts.list()).find(
      (c) => c.id === input.contactId,
    );
    if (!contact) {
      throw new Error(`no such contact: ${input.contactId}`);
    }

    const enrollmentId = await deps.campaigns.enrollWithAudit(
      {
        id: input.id,
        campaignId: input.campaignId,
        contactId: input.contactId,
        nextRunAt: now(),
      },
      {
        actor: "system",
        action: "campaign.enrolled",
        subjectId: input.id,
        detail: { campaignId: input.campaignId, contactId: input.contactId },
      },
    );

    return enrollmentId;
  }

  /**
   * Queues a job for every enrolment that is due.
   *
   * The job id is derived from the campaign and the contact, so queueing the
   * same enrolment twice does not create a second job.
   */
  async function queueDue(limit = 50): Promise<number> {
    const due = await deps.campaigns.due(now(), limit);
    let queued = 0;

    for (const enrollment of due) {
      await deps.jobs.enqueue({
        id: campaignStepJobId(enrollment.campaignId, enrollment.contactId),
        kind: "campaign.step",
        payload: {
          campaignId: enrollment.campaignId,
          contactId: enrollment.contactId,
        },
        runAt: enrollment.nextRunAt,
      });
      queued += 1;
    }

    return queued;
  }

  /**
   * Sends one step to one contact, right now.
   *
   * The same checks the scheduler makes are made here: an inactive campaign,
   * a contact who is not enrolled, and a contact who unsubscribed all stop
   * the send.
   */
  async function runNow(input: {
    campaignId: string;
    contactId: string;
  }): Promise<CampaignRunOutcome> {
    const outcome: CampaignRunOutcome = { sent: 0, held: 0, skipped: 0, failed: 0 };

    const campaign = await deps.campaigns.get(input.campaignId);
    if (!campaign) throw new Error(`no such campaign: ${input.campaignId}`);

    if (campaign.status !== "active") {
      logger.info("skipping an inactive campaign", {
        campaignId: campaign.id,
        status: campaign.status,
      });
      outcome.skipped += 1;
      return outcome;
    }

    const enrollment = await deps.campaigns.enrollment(
      input.campaignId,
      input.contactId,
    );
    if (!enrollment) {
      logger.info("skipping a contact who is not enrolled", {
        campaignId: input.campaignId,
        contactId: input.contactId,
      });
      outcome.skipped += 1;
      return outcome;
    }

    if (enrollment.state === "unsubscribed") {
      logger.info("skipping an unsubscribed contact", {
        campaignId: input.campaignId,
        contactId: input.contactId,
      });
      outcome.skipped += 1;
      return outcome;
    }

    const contact = (await deps.contacts.list()).find(
      (c) => c.id === input.contactId,
    );
    if (!contact) throw new Error(`no such contact: ${input.contactId}`);

    const steps = await deps.campaigns.steps(input.campaignId);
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

    const next = await deps.campaigns.nextStep(input.campaignId, step.stepNo);
    await deps.campaigns.advance(input.campaignId, input.contactId, next, now());

    await deps.audit.record({
      actor: "system",
      action: "campaign.step.sent",
      subjectId: result.messageId,
      detail: {
        campaignId: input.campaignId,
        contactId: input.contactId,
        stepNo: step.stepNo,
        decision: result.decision,
        gmailMessageId: result.gmailMessageId,
      },
    });

    if (result.decision === "send") {
      outcome.sent += 1;
    } else if (result.decision === "draft") {
      outcome.held += 1;
    } else {
      outcome.skipped += 1;
    }

    return outcome;
  }

  /** Stops sending to someone. A later step cannot bring them back. */
  async function unsubscribe(campaignId: string, contactId: string): Promise<void> {
    await deps.campaigns.unsubscribe(campaignId, contactId);

    await deps.audit.record({
      actor: "system",
      action: "campaign.unsubscribed",
      subjectId: `${campaignId}:${contactId}`,
      detail: { campaignId, contactId },
    });
  }

  return { create, enroll, queueDue, runNow, unsubscribe };
}

export type CampaignService = ReturnType<typeof createCampaignService>;
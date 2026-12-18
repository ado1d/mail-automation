import { randomUUID } from "node:crypto";
import type { AppConfig } from "../config";
import type { MessageSource } from "../db/schema";
import type { MailProvider, OutboundEmail } from "../mail/types";
import {
  evaluateSend,
  type PolicyDecision,
  type PolicyReason,
} from "../policy/evaluate";
import { normalizeRecipients } from "../policy/recipients";
import { summarizeAttachments, toStoredAttachments } from "../mail/attachments";
import type { AllowlistRepo } from "../repos/allowlist-rules";
import type { AuditRepo } from "../repos/audit";
import type { ContactsRepo } from "../repos/contacts";
import type { DraftsRepo } from "../repos/drafts";
import type { MessagesRepo } from "../repos/messages";
import { createLogger } from "../logging/logger";

const logger = createLogger("send.service");

/** How long a `sending` row may stay open before it is treated as stuck. */
const STUCK_SEND_GRACE_MS = 5 * 60 * 1000;

/** Local midnight, so "today's cap" matches the operator's day. */
export function startOfLocalDay(at: Date): Date {
  return new Date(at.getFullYear(), at.getMonth(), at.getDate());
}

export interface SendMeta {
  source: MessageSource;
  /** The user has explicitly approved this exact message. */
  confirmed?: boolean;
  prompt?: string | null;
  aiModel?: string | null;
  costMicros?: number;
  /** Campaign sources only: sends already made in the current run. */
  campaignSendsThisRun?: number;
}

export interface SendResult {
  messageId: string;
  decision: PolicyDecision;
  reasons: PolicyReason[];
  idempotencyKey: string;
  gmailMessageId?: string;
}

export interface SendServiceDeps {
  config: AppConfig;
  accountId: string;
  provider: MailProvider;
  messages: MessagesRepo;
  allowlist: AllowlistRepo;
  contacts: ContactsRepo;
  audit: AuditRepo;
  /** Optional: when present, held messages join the review queue. */
  drafts?: DraftsRepo;
  now?: () => Date;
}

/**
 * The only path from a composed email to Gmail.
 *
 * Responsibilities are deliberately narrow: gather the state the policy engine
 * needs, ask it, persist the outcome, then send if and only if it said send.
 * Anything that is not a send is stored as a draft or block with its reasons,
 * so the approval screen has something to show and the audit log has a record.
 */
export function createSendService(deps: SendServiceDeps) {
  const now = deps.now ?? (() => new Date());

  return {
    async send(email: OutboundEmail, meta: SendMeta): Promise<SendResult> {
      const at = now();
      const since = startOfLocalDay(at);
      const { valid } = normalizeRecipients([
        ...email.to,
        ...(email.cc ?? []),
        ...(email.bcc ?? []),
      ]);

      const allowlistedContacts = await deps.contacts.list({
        allowlistedOnly: true,
      });
      const allowRules = [
        ...(await deps.allowlist.activeRules()),
        ...allowlistedContacts.map((contact) => ({
          pattern: contact.email,
          mode: "exact" as const,
        })),
      ];

      const sentToRecipientToday: Record<string, number> = {};
      for (const address of valid) {
        sentToRecipientToday[address] = await deps.messages.countSentToRecipientSince(
          deps.accountId,
          address,
          since,
        );
      }

      const threadReplies =
        meta.source === "autoreply" && email.threadId
          ? await deps.messages.countSentInThreadSince(
              deps.accountId,
              email.threadId,
              since,
            )
          : 0;

      const verdict = evaluateSend(
        email,
        {
          killSwitch: deps.config.killSwitch,
          maxRecipients: deps.config.limits.maxRecipientsPerMessage,
          dailyCap: deps.config.limits.dailyEmails,
          perRecipientCap: deps.config.limits.perRecipientPerDay,
          allowlist: allowRules,
          sentToday: await deps.messages.countSentSince(deps.accountId, since),
          sentToRecipientToday,
          usedIdempotencyKeys: await deps.messages.sentKeysSince(deps.accountId, since),
          autoReplyThreadCap: deps.config.limits.autoRepliesPerThread,
          threadReplies,
          campaignSendsThisRun: meta.campaignSendsThisRun,
          campaignRunCap: deps.config.limits.perCampaignRun,
        },
        {
          source: meta.source,
          confirmed: meta.confirmed,
          accountId: deps.accountId,
          now: at,
        },
      );

      const reasonCodes = verdict.reasons.map((reason) => reason.code);
      const storedAttachments = email.attachments
        ? toStoredAttachments(email.attachments)
        : [];
      const base = {
        accountId: deps.accountId,
        to: email.to,
        cc: email.cc,
        bcc: email.bcc,
        subject: email.subject,
        body: email.body,
        attachments: storedAttachments,
        attachmentSummaries: summarizeAttachments(storedAttachments),
        source: meta.source,
        prompt: meta.prompt,
        aiModel: meta.aiModel,
        costMicros: meta.costMicros,
        idempotencyKey: verdict.idempotencyKey,
        id: randomUUID(),
      };

      // A previous attempt with this idempotency key may still be in flight, or
      // may have died after handing the message to Gmail. Either way, never
      // send a second time: hold the row for review instead.
      const inFlight = await deps.messages.findSendingByIdempotencyKey(
        deps.accountId,
        verdict.idempotencyKey,
      );
      if (inFlight) {
        const ageMs = at.getTime() - new Date(inFlight.updatedAt).getTime();
        const recovered = ageMs > STUCK_SEND_GRACE_MS;

        if (recovered) {
          await deps.messages.markHeld(
            inFlight.id,
            "blocked",
            "stuck_sending_recovery",
          );
          await deps.audit.record({
            actor: "system",
            action: "message.recovery",
            subjectId: inFlight.id,
            detail: { reason: "stuck_sending", ageMs },
          });
          logger.warn("recovered a stuck sending message", {
            messageId: inFlight.id,
            ageMs,
          });
        } else {
          logger.warn("message send already in flight", { messageId: inFlight.id });
        }

        return {
          messageId: inFlight.id,
          decision: "block",
          reasons: [
            {
              code: recovered ? "stuck_send_recovered" : "send_in_progress",
              message: recovered
                ? "A previous attempt with this message was stuck and has been held for review."
                : "A previous attempt with this message is still in flight.",
              severity: "block",
            },
          ],
          idempotencyKey: verdict.idempotencyKey,
        };
      }

      if (verdict.decision === "block") {
        const messageId = await deps.messages.upsert({
          ...base,
          status: "blocked",
          blockReason: reasonCodes.join(","),
        });
        logger.warn("message blocked", {
          messageId,
          reasons: reasonCodes,
          source: meta.source,
          recipients: verdict.recipients,
        });
        await deps.audit.record({
          actor: "system",
          action: "message.blocked",
          subjectId: messageId,
          detail: { reasons: reasonCodes, recipients: verdict.recipients },
        });
        return {
          messageId,
          decision: "block",
          reasons: verdict.reasons,
          idempotencyKey: verdict.idempotencyKey,
        };
      }

      if (verdict.decision === "draft") {
        const messageId = await deps.messages.upsert({
          ...base,
          status: "draft",
          blockReason: reasonCodes.join(","),
        });
        await deps.audit.record({
          actor: "system",
          action: "message.drafted",
          subjectId: messageId,
          detail: { reasons: reasonCodes, recipients: verdict.recipients },
        });
        // Put it in the review queue so the drafts screen can show it.
        await deps.drafts?.upsert({
          id: randomUUID(),
          messageId,
          reasonBlocked: reasonCodes.join(","),
          reviewToken: randomUUID(),
        });
        logger.info("message held as draft", {
          messageId,
          reasons: reasonCodes,
          source: meta.source,
          recipients: verdict.recipients,
        });
        return {
          messageId,
          decision: "draft",
          reasons: verdict.reasons,
          idempotencyKey: verdict.idempotencyKey,
        };
      }

      const messageId = await deps.messages.upsert({
        ...base,
        status: "sending",
        blockReason: null,
      });

      try {
        const sent = await deps.provider.send(email);

        await deps.messages.markSent(messageId, {
          gmailMessageId: sent.id,
          gmailThreadId: sent.threadId || email.threadId,
          sentAt: now(),
        });

        for (const address of verdict.recipients) {
          if (await deps.contacts.findByEmail(address)) {
            await deps.contacts.touchLastContacted(address, at);
          }
        }

        await deps.audit.record({
          actor: "system",
          action: "message.sent",
          subjectId: messageId,
          detail: {
            recipients: verdict.recipients,
            gmailMessageId: sent.id,
            source: meta.source,
          },
        });
        logger.info("message sent", {
          messageId,
          gmailMessageId: sent.id,
          source: meta.source,
          recipients: verdict.recipients,
        });

        return {
          messageId,
          decision: "send",
          reasons: [],
          idempotencyKey: verdict.idempotencyKey,
          gmailMessageId: sent.id,
        };
      } catch (error) {
        const reason = error instanceof Error ? error.message : "unknown error";
        await deps.messages.markHeld(messageId, "failed", reason);
        await deps.audit.record({
          actor: "system",
          action: "message.failed",
          subjectId: messageId,
          detail: { reason, recipients: verdict.recipients },
        });
        throw error;
      }
    },
  };
}

export type SendService = ReturnType<typeof createSendService>;
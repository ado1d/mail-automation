import { randomUUID } from "node:crypto";
import type { AppConfig } from "../config";
import type { MessageRecord } from "../repos/messages";
import type { DraftsRepo } from "../repos/drafts";
import type { AuditRepo } from "../repos/audit";
import type { AllowlistRepo } from "../repos/allowlist-rules";
import type { ContactsRepo } from "../repos/contacts";
import type { MessagesRepo } from "../repos/messages";
import {
  MailAuthError,
  MailConfigError,
  type MailProvider,
  type OutboundEmail,
} from "../mail/types";
import {
  evaluateSend,
  type PolicyDecision,
  type PolicyReason,
} from "../policy/evaluate";
import { normalizeRecipients } from "../policy/recipients";
import { createLogger } from "../logging/logger";

const logger = createLogger("drafts.service");

export interface DraftSummary {
  id: string;
  subject: string;
  body: string;
  to: string[];
  reason: string | null;
  source: MessageRecord["source"];
  createdAt: Date;
  gmailDraftId: string | null;
}

export interface ApproveOutcome {
  decision: PolicyDecision;
  reasons: PolicyReason[];
  messageId: string;
  gmailMessageId?: string;
}

export interface DraftsServiceDeps {
  config: AppConfig;
  accountId: string;
  messages: MessagesRepo;
  drafts: DraftsRepo;
  allowlist: AllowlistRepo;
  contacts: ContactsRepo;
  audit: AuditRepo;
  provider: MailProvider;
  now?: () => Date;
}

/**
 * The review queue for messages the policy engine held back.
 *
 * Nothing here can send a message that policy would not allow. Approving a
 * draft re-runs the full policy check with `confirmed: true` — the approval
 * waives the "you asked for this" rules (bulk and document confirmation), and
 * nothing else. A draft to a recipient who is not on the allowlist still does
 * not send; it comes back with the reason.
 */
export function createDraftsService(deps: DraftsServiceDeps) {
  const now = deps.now ?? (() => new Date());

  async function loadDraft(id: string): Promise<MessageRecord> {
    const message = await deps.messages.findById(id);
    if (!message) throw new Error(`draft not found: ${id}`);
    if (message.status !== "draft" && message.status !== "blocked") {
      throw new Error(`message ${id} is not awaiting review`);
    }
    return message;
  }

  function toEmail(message: MessageRecord): OutboundEmail {
    return {
      to: message.to,
      cc: message.cc,
      bcc: message.bcc,
      subject: message.subject,
      body: message.body,
      threadId: message.gmailThreadId ?? undefined,
    };
  }

  return {
    /** Every message waiting for a decision, newest first. */
    async list(): Promise<DraftSummary[]> {
      const drafts = await deps.drafts.list(100);
      const messages = await Promise.all(
        drafts.map((draft) => deps.messages.findById(draft.messageId)),
      );

      const summaries: DraftSummary[] = [];
      drafts.forEach((draft, index) => {
        const message = messages[index];
        if (!message) return;

        summaries.push({
          id: message.id,
          subject: message.subject,
          body: message.body,
          to: message.to,
          reason: draft.reasonBlocked ?? message.blockReason,
          source: message.source,
          createdAt: message.createdAt,
          gmailDraftId: message.gmailDraftId,
        });
      });

      return summaries;
    },

    /**
     * Edits the text of a held message.
     *
     * The message keeps its draft status: editing is not approval, and the
     * policy engine gets to see the edited text before anything leaves.
     */
    async edit(id: string, change: { subject?: string; body?: string }) {
      const message = await loadDraft(id);

      const subject = change.subject?.trim();
      const body = change.body?.trim();

      if (subject !== undefined && !subject) {
        throw new Error("a subject is required");
      }
      if (body !== undefined && !body) {
        throw new Error("a body is required");
      }

      await deps.messages.updateContent(message.id, {
        subject: subject ?? message.subject,
        body: body ?? message.body,
      });

      await deps.audit.record({
        actor: "user",
        action: "draft.edited",
        subjectId: message.id,
        detail: {
          subjectChanged: subject !== undefined && subject !== message.subject,
          bodyChanged: body !== undefined && body !== message.body,
        },
      });

      return { id: message.id };
    },

    /**
     * Approves a draft: re-runs the policy engine and sends if it allows.
     *
     * `confirmed: true` is what the approval means. It waives the rules that
     * exist to make a human look twice at a bulk or document-driven send. Every
     * other rule — the allowlist, the caps, the content scan — still applies.
     */
    async approve(id: string): Promise<ApproveOutcome> {
      const message = await loadDraft(id);
      const at = now();
      const since = new Date(at.getFullYear(), at.getMonth(), at.getDate());
      const email = toEmail(message);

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
        sentToRecipientToday[address] =
          await deps.messages.countSentToRecipientSince(
            deps.accountId,
            address,
            since,
          );
      }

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
          usedIdempotencyKeys: await deps.messages.sentKeysSince(
            deps.accountId,
            since,
          ),
          autoReplyThreadCap: deps.config.limits.autoRepliesPerThread,
        },
        {
          source: message.source,
          confirmed: true,
          accountId: deps.accountId,
          now: at,
        },
      );

      if (verdict.decision !== "send") {
        await deps.audit.record({
          actor: "user",
          action: "draft.approval_blocked",
          subjectId: message.id,
          detail: { reasons: verdict.reasons.map((reason) => reason.code) },
        });
        logger.warn("approval did not pass policy", {
          messageId: message.id,
          decision: verdict.decision,
          reasons: verdict.reasons.map((reason) => reason.code),
        });

        return {
          decision: verdict.decision,
          reasons: verdict.reasons,
          messageId: message.id,
        };
      }

      try {
        const sent = await deps.provider.send(email);

        await deps.messages.markSent(message.id, {
          gmailMessageId: sent.id,
          gmailThreadId: sent.threadId,
          sentAt: at,
        });

        const draft = await deps.drafts.findByMessageId(message.id);
        if (draft) await deps.drafts.delete(draft.id);

        await deps.audit.record({
          actor: "user",
          action: "draft.approved",
          subjectId: message.id,
          detail: {
            gmailMessageId: sent.id,
            recipients: verdict.recipients,
          },
        });
        logger.info("draft approved and sent", {
          messageId: message.id,
          gmailMessageId: sent.id,
          recipients: verdict.recipients,
        });

        return {
          decision: "send",
          reasons: [],
          messageId: message.id,
          gmailMessageId: sent.id,
        };
      } catch (error) {
        // The message was never sent, so it stays in the review queue for a
        // later attempt. A dead refresh token is a distinct, fixable reason
        // (reconnect Gmail); any other provider failure is a retryable one.
        const code = error instanceof MailAuthError
          ? "gmail_reconnect_required"
          : error instanceof MailConfigError
            ? "gmail_api_disabled"
            : "send_failed";
        await deps.messages.markHeld(message.id, "draft", code);
        await deps.audit.record({
          actor: "user",
          action: "draft.approval_failed",
          subjectId: message.id,
          detail: { reason: code },
        });
        throw error;
      }
    },

    /** Drops the draft. The message row is kept with a `discarded` status. */
    async discard(id: string): Promise<void> {
      const message = await loadDraft(id);

      await deps.messages.markHeld(message.id, "discarded", "discarded by the user");

      const draft = await deps.drafts.findByMessageId(message.id);
      if (draft) await deps.drafts.delete(draft.id);

      await deps.audit.record({
        actor: "user",
        action: "draft.discarded",
        subjectId: message.id,
        detail: {},
      });
    },

    /**
     * Pushes the draft into the Gmail Drafts folder.
     *
     * The point is to send it from a phone. The local copy stays a draft
     * because the operator has not approved it — Gmail's Drafts folder is a
     * staging area, not the outbox.
     */
    async pushToGmail(id: string): Promise<{ gmailDraftId: string }> {
      const message = await loadDraft(id);
      const email = toEmail(message);

      const result = await deps.provider.createDraft(email);
      await deps.messages.markDraftPushed(message.id, result.draftId);

      await deps.audit.record({
        actor: "user",
        action: "draft.pushed_to_gmail",
        subjectId: message.id,
        detail: { gmailDraftId: result.draftId },
      });
      logger.info("draft pushed to Gmail", {
        messageId: message.id,
        gmailDraftId: result.draftId,
      });

      return { gmailDraftId: result.draftId };
    },
  };
}

export type DraftsService = ReturnType<typeof createDraftsService>;

/** A fresh review token for a held message. */
export function newReviewToken(): string {
  return randomUUID();
}
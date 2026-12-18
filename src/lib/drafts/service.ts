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
import { HttpError } from "../errors";
import {
  fromStoredAttachments,
  type AttachmentSummary,
} from "../mail/attachments";

const logger = createLogger("drafts.service");

export interface DraftSummary {
  id: string;
  subject: string;
  body: string;
  to: string[];
  attachments: AttachmentSummary[];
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
  /** True when the operator must explicitly confirm before this can send. */
  requiresConfirmation?: boolean;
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
    if (!message) throw new HttpError(404, `draft not found: ${id}`);
    if (message.status !== "draft" && message.status !== "blocked") {
      throw new HttpError(409, `message ${id} is not awaiting review`);
    }
    return message;
  }

  /**
   * An empty body needs an explicit human confirmation before it can be sent,
   * but it is not an automatic refusal: the operator can confirm and send an
   * attachment-only message if that is genuinely what they want. Returns a
   * "confirmation required" outcome (and audits it) when the operator has not
   * acknowledged yet.
   */
  async function requireEmptyBodyConfirmation(
    message: MessageRecord,
  ): Promise<ApproveOutcome> {
    await deps.audit.record({
      actor: "user",
      action: "draft.approval_rejected",
      subjectId: message.id,
      detail: { reason: "empty_body_confirmation_required" },
    });
    logger.warn("approval needs confirmation: draft has no body", {
      messageId: message.id,
    });

    return {
      decision: "block",
      requiresConfirmation: true,
      reasons: [
        {
          code: "empty_body_confirmation_required",
          message:
            "This draft has no message body. Add a body, or confirm you want to send it without one.",
          severity: "block",
        },
      ],
      messageId: message.id,
    };
  }

  function toEmail(message: MessageRecord): OutboundEmail {
    return {
      to: message.to,
      cc: message.cc,
      bcc: message.bcc,
      subject: message.subject,
      body: message.body,
      threadId: message.gmailThreadId ?? undefined,
      attachments:
        message.attachments.length > 0
          ? fromStoredAttachments(message.attachments)
          : undefined,
    };
  }

  /**
   * Discards one queued message. Returns "skipped" when it is no longer
   * waiting for review (approved/sent concurrently), so the caller never
   * overwrites a newer state.
   */
  async function discardById(id: string): Promise<"discarded" | "skipped"> {
    if (!(await deps.messages.markDiscarded(id))) {
      // Not reviewable. If it was already discarded, clean up a stale draft
      // row so a retry can't leave it behind; leave sending/sent rows alone.
      const current = await deps.messages.findById(id);
      if (current?.status === "discarded") {
        const stale = await deps.drafts.findByMessageId(id);
        if (stale) await deps.drafts.delete(stale.id);
      }
      return "skipped";
    }

    const draft = await deps.drafts.findByMessageId(id);
    if (draft) await deps.drafts.delete(draft.id);

    await deps.audit.record({
      actor: "user",
      action: "draft.discarded",
      subjectId: id,
      detail: {},
    });
    return "discarded";
  }

  return {
    /** Every message waiting for a decision, newest first. */
    async list(): Promise<DraftSummary[]> {
      const drafts = await deps.drafts.list(100);
      if (drafts.length === 0) return [];

      // Summaries only: listing must not pull attachment blobs for the queue.
      const messages = await deps.messages.listSummariesByIds(
        drafts.map((draft) => draft.messageId),
      );
      const byId = new Map(messages.map((message) => [message.id, message]));

      const summaries: DraftSummary[] = [];
      for (const draft of drafts) {
        const message = byId.get(draft.messageId);
        if (!message) continue;

        summaries.push({
          id: message.id,
          subject: message.subject,
          body: message.body,
          to: message.to,
          attachments: message.attachments,
          reason: draft.reasonBlocked ?? message.blockReason,
          source: message.source,
          createdAt: message.createdAt,
          gmailDraftId: message.gmailDraftId,
        });
      }

      return summaries;
    },

    /**
     * Edits the text of a held message.
     *
     * The message keeps its draft status: editing is not approval, and the
     * policy engine gets to see the edited text before anything leaves.
     */
    async edit(id: string, change: { subject?: string; body?: string }) {
      const message = await deps.messages.getEditContent(id);
      if (!message) throw new HttpError(404, `draft not found: ${id}`);
      if (message.status !== "draft" && message.status !== "blocked") {
        throw new HttpError(409, `message ${id} is not awaiting review`);
      }

      const subject = change.subject?.trim();
      const body = change.body?.trim();

      if (subject !== undefined && !subject) {
        throw new HttpError(422, "a subject is required");
      }
      if (body !== undefined && !body) {
        throw new HttpError(422, "a body is required");
      }

      // Conditional: a concurrent approve/discard must not let this write
      // rewrite a message that already left the review queue.
      const updated = await deps.messages.updateContent(message.id, {
        subject: subject ?? message.subject,
        body: body ?? message.body,
      });
      if (!updated) {
        throw new HttpError(409, `message ${id} is not awaiting review`);
      }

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
    async approve(
      id: string,
      options: { acknowledgeEmptyBody?: boolean } = {},
    ): Promise<ApproveOutcome> {
      const message = await loadDraft(id);
      const acknowledge = options.acknowledgeEmptyBody === true;
      const emptyBody = message.body.trim() === "";

      if (emptyBody && !acknowledge) {
        return requireEmptyBodyConfirmation(message);
      }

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

      // An acknowledged empty body waives only the policy's soft hold for a
      // missing body; any other hold/block still applies.
      const reasons =
        acknowledge && emptyBody
          ? verdict.reasons.filter(
              (reason) =>
                !(reason.code === "empty_body" && reason.severity === "draft"),
            )
          : verdict.reasons;

      if (verdict.decision !== "send" && reasons.length > 0) {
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

      if (emptyBody && acknowledge) {
        await deps.audit.record({
          actor: "user",
          action: "draft.approval_empty_body_override",
          subjectId: message.id,
          detail: { reason: "empty_body" },
        });
        logger.warn("approval override: sending without a body", {
          messageId: message.id,
        });
      }

      // Claim the row before sending so a concurrent discard can't slip in
      // between the check and the send. If the claim fails, someone else
      // discarded/approved it; don't send it.
      if (!(await deps.messages.claimForSending(message.id))) {
        return {
          decision: "block",
          reasons: [
            {
              code: "not_reviewable",
              message: "That message is no longer waiting for review.",
              severity: "block",
            },
          ],
          messageId: message.id,
        };
      }

      let sent: Awaited<ReturnType<DraftsServiceDeps["provider"]["send"]>>;
      try {
        sent = await deps.provider.send(email);
      } catch (error) {
        // The message was never sent, so it stays in the review queue for a
        // later attempt. A dead refresh token is a distinct, fixable reason
        // (reconnect Gmail); any other provider failure is a retryable one.
        const code =
          error instanceof MailAuthError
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

      // The message was sent. Finalization failures (markSent, draft-row
      // delete, audit) must not re-queue it: that would risk a duplicate send.
      // Leave the row in flight for the stale-send recovery and log it.
      try {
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
      } catch (error) {
        logger.error("approved send could not be finalized locally", {
          messageId: message.id,
          gmailMessageId: sent.id,
          error: error instanceof Error ? error.message : String(error),
        });
      }

      return {
        decision: "send",
        reasons: [],
        messageId: message.id,
        gmailMessageId: sent.id,
      };
    },

    /** Drops the draft. The message row is kept with a `discarded` status. */
    async discard(id: string): Promise<void> {
      // Content-only read: discarding never needs attachment blobs.
      const message = await deps.messages.getEditContent(id);
      if (!message) throw new HttpError(404, `draft not found: ${id}`);
      if (message.status !== "draft" && message.status !== "blocked") {
        throw new HttpError(409, `message ${id} is not awaiting review`);
      }
      if ((await discardById(message.id)) === "skipped") {
        throw new HttpError(409, `message ${id} is not awaiting review`);
      }
    },

    /**
     * Drops every queued draft.
     *
     * Each draft is discarded independently: one failure (for example a row
     * that vanished) is reported and the rest still go through, so a single
     * bad row cannot block clearing the queue.
     */
    async discardAll(): Promise<{
      discarded: number;
      skipped: number;
      failed: Array<{ id: string; reason: string }>;
    }> {
      const failed: Array<{ id: string; reason: string }> = [];
      let discarded = 0;
      let skipped = 0;

      // Keyset pagination: rows are discarded as we go, so an offset would
      // skip everything that shifts up behind it. The cursor is the last row
      // we saw, which stays valid as the queue shrinks under us.
      let cursor: { createdAt: Date; id: string } | undefined;

      for (;;) {
        const page = await deps.messages.listDraftPage(500, cursor);
        if (page.length === 0) break;

        for (const row of page) {
          try {
            if ((await discardById(row.id)) === "discarded") discarded += 1;
            else skipped += 1;
          } catch (error) {
            failed.push({
              id: row.id,
              reason: error instanceof Error ? error.message : "unknown error",
            });
          }
        }

        if (page.length < 500) break;
        const last = page[page.length - 1];
        cursor = { createdAt: last.createdAt, id: last.id };
      }

      return { discarded, skipped, failed };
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
      const pushed = await deps.messages.markDraftPushed(
        message.id,
        result.draftId,
      );
      if (!pushed) {
        // The row left the queue while the push was in flight; the Gmail draft
        // still exists, so warn rather than fail an action that partly worked.
        logger.warn("draft pushed but the message is no longer reviewable", {
          messageId: message.id,
          gmailDraftId: result.draftId,
        });
      }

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

import type { AppConfig } from "../config";
import type { EmailWriter } from "../ai/writer";
import type { InboundThread, MailProvider, OutboundEmail } from "../mail/types";
import { isAllowlisted, type AllowRule } from "../policy/allowlist";
import type { AuditRepo } from "../repos/audit";
import type { ContactsRepo } from "../repos/contacts";
import type { MessagesRepo } from "../repos/messages";
import { startOfLocalDay, type SendService } from "../send/service";
import {
  canAutoSend,
  classifyThread,
  extractAddress,
} from "./classifier";
import { createLogger } from "../logging/logger";
import type { AppSettings } from "../settings/service";

const logger = createLogger("autoreply.service");

export interface AutoReplyDeps {
  config: AppConfig;
  accountId: string;
  provider: MailProvider;
  writer: EmailWriter;
  send: SendService;
  messages: MessagesRepo;
  contacts: ContactsRepo;
  allowlist: { activeRules(): Promise<AllowRule[]> };
  audit: AuditRepo;
  /** Runtime overrides for the switch and the confidence threshold. */
  settings?: { get(): Promise<AppSettings> };
  now?: () => Date;
}

export interface WatchOutcome {
  /** Threads that were read this pass. */
  scanned: number;
  /** Replies that went out on their own. */
  autoSent: number;
  /** Replies that were written but held for review. */
  held: number;
  /** Threads that were skipped, with the reason. */
  skipped: Array<{ threadId: string; reason: string }>;
}

export type ThreadOutcome =
  | "sent"
  | "held"
  | { skipped: string };

/**
 * The inbox watcher.
 *
 * It polls for unread mail, decides thread by thread whether an answer is
 * warranted, and only sends on its own when three independent conditions hold:
 * the sender is allowlisted, the classifier is confident, and the thread has
 * not already had its automatic replies. Anything else is left alone, with the
 * reason recorded so the user can see why.
 */
export function createAutoReplyService(deps: AutoReplyDeps) {
  const now = deps.now ?? (() => new Date());

  /** The saved settings win over the environment defaults. */
  async function runtime(): Promise<Pick<
    AppSettings,
    "autoReplyEnabled" | "autoReplyMinConfidence"
  >> {
    if (deps.settings) {
      const saved = await deps.settings.get();
      return {
        autoReplyEnabled: saved.autoReplyEnabled,
        autoReplyMinConfidence: saved.autoReplyMinConfidence,
      };
    }

    return {
      autoReplyEnabled: deps.config.autoreply.enabled,
      autoReplyMinConfidence: deps.config.autoreply.minConfidence,
    };
  }

  async function allowRules(): Promise<AllowRule[]> {
    const contacts = await deps.contacts.list({ allowlistedOnly: true });
    return [
      ...(await deps.allowlist.activeRules()),
      ...contacts.map((contact) => ({ pattern: contact.email, mode: "exact" as const })),
    ];
  }

  /**
   * Handles one thread: classify it, and either answer it or explain why it
   * was left alone.
   */
  async function handleThread(thread: InboundThread): Promise<ThreadOutcome> {
    const latest = thread.messages[thread.messages.length - 1];
    if (!latest) return { skipped: "The thread is empty." };

    const sender = extractAddress(latest.from);
    if (!sender) return { skipped: "The sender has no address." };

    const classification = classifyThread(thread);

    const threadReplies = thread.id
      ? await deps.messages.countSentInThreadSince(
          deps.accountId,
          thread.id,
          startOfLocalDay(now()),
        )
      : 0;

    const verdict = canAutoSend({
      classification,
      senderAllowed: isAllowlisted(sender, await allowRules()),
      minConfidence: (await runtime()).autoReplyMinConfidence,
      threadReplies,
      threadCap: deps.config.limits.autoRepliesPerThread,
    });

    await deps.audit.record({
      actor: "system",
      action: "autoreply.classified",
      subjectId: thread.id || null,
      detail: {
        kind: classification.kind,
        confidence: classification.confidence,
        needsReply: classification.needsReply,
        suspicious: classification.suspicious,
        reason: classification.reason,
        allowed: verdict.allowed,
      },
    });

    if (!verdict.allowed) {
      return { skipped: verdict.reason };
    }

    const reply = await deps.writer.replyTo({
      thread: {
        subject: thread.subject,
        messages: thread.messages.slice(-20).map((message) => ({
          from: message.from,
          body: message.body,
        })),
      },
    });

    const email: OutboundEmail = {
      to: [sender],
      subject: reply.draft.subject,
      body: reply.draft.body,
      threadId: thread.id,
      ...(latest.id ? { inReplyTo: latest.id } : {}),
    };

    const result = await deps.send.send(email, {
      source: "autoreply",
      prompt: `Auto-reply to thread ${thread.id || "unknown"}`,
      aiModel: reply.model,
      costMicros: reply.costMicros,
    });

    if (result.decision === "send") {
      deps.audit.record({
        actor: "system",
        action: "autoreply.sent",
        subjectId: result.messageId,
        detail: { threadId: thread.id, gmailMessageId: result.gmailMessageId },
      });
      return "sent";
    }

    // The policy engine had the final say, so the reply waits for a person.
    return "held";
  }

  return {
    /**
     * One polling pass over the inbox.
     *
     * `maxResults` bounds how much is read in a single pass so a large mailbox
     * does not turn into one very long run.
     */
    async watch(options: { maxResults?: number } = {}): Promise<WatchOutcome> {
      const outcome: WatchOutcome = {
        scanned: 0,
        autoSent: 0,
        held: 0,
        skipped: [],
      };

      if (!(await runtime()).autoReplyEnabled) {
        outcome.skipped.push({
          threadId: "",
          reason: "Auto-reply is switched off.",
        });
        return outcome;
      }

      const messages = await deps.provider.listMessages({
        q: "is:unread -label:spam -label:trash",
        maxResults: options.maxResults ?? 25,
      });

      // One pass per thread, judged on its newest message.
      const threadIds = [
        ...new Set(messages.map((message) => message.threadId).filter(Boolean)),
      ];

      for (const threadId of threadIds) {
        outcome.scanned += 1;

        try {
          const thread = await deps.provider.getThread(threadId);
          const result = await handleThread(thread);

          if (result === "sent") outcome.autoSent += 1;
          if (result === "held") outcome.held += 1;
          if (typeof result === "object") {
            outcome.skipped.push({ threadId, reason: result.skipped });
          }
        } catch (error) {
          const reason = error instanceof Error ? error.message : "unknown error";
          logger.warn("thread skipped", { threadId, reason });
          outcome.skipped.push({ threadId, reason });
        }
      }

      return outcome;
    },

    handleThread,
  };
}

export type AutoReplyService = ReturnType<typeof createAutoReplyService>;

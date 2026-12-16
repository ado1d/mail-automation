import type { AppConfig } from "../config";
import type { MailAttachment, OutboundEmail } from "../mail/types";
import type { SendService } from "../send/service";
import type { ExtractedRecipient } from "./extract";
import { createLogger } from "../logging/logger";

const logger = createLogger("documents.batch");

export interface BatchRecipient {
  email: string;
  name: string;
  note: string;
}

export interface BatchRequest {
  subject: string;
  body: string;
  recipients: BatchRecipient[];
  /** Files every recipient receives, e.g. the resume being applied with. */
  attachments?: MailAttachment[];
  /** The operator ticked this box on the confirmation screen. */
  confirmed: boolean;
}

export type BatchOutcome = "sent" | "held" | "blocked" | "failed";

export interface BatchRecipientResult {
  email: string;
  outcome: BatchOutcome;
  messageId?: string;
  /** Why it did not go out, in plain language. */
  reason?: string;
}

export interface BatchResult {
  sent: number;
  held: number;
  blocked: number;
  failed: number;
  /** Recipients that were not attempted because the run cap was reached. */
  skipped: number;
  results: BatchRecipientResult[];
}

export interface BatchServiceDeps {
  config: AppConfig;
  send: SendService;
  now?: () => Date;
}

/**
 * Sends one personalised email per recipient.
 *
 * The batch is deliberately not one message with many `to` addresses: each
 * person gets their own copy with their own name in it, so a reply comes
 * back to them and not to the whole list.
 *
 * Nothing goes out without `confirmed`. The policy engine enforces that too,
 * but this service refuses earlier so the operator gets a clear reason
 * instead of a policy reason code.
 */
export function createBatchService(deps: BatchServiceDeps) {
  const now = deps.now ?? (() => new Date());

  function personalise(body: string, recipient: BatchRecipient): string {
    const name = recipient.name.trim();
    const note = recipient.note.trim();

    let text = body
      .replace(/\{\{\s*name\s*\}\}/gi, name || recipient.email)
      .replace(/\{\{\s*email\s*\}\}/gi, recipient.email)
      .replace(/\{\{\s*note\s*\}\}/gi, note);

    // A name in the document is usually better than none at all, so an
    // unresolved {{name}} falls back to the first word of the address.
    if (/\{\{[^}]*\}\}/.test(text)) {
      text = text.replace(/\{\{\s*name\s*\}\}/gi, firstWord(name || recipient.email));
    }

    if (note && !text.includes(note)) {
      text = `${text}\n\n${note}`;
    }

    return text.trim();
  }

  async function send(request: BatchRequest): Promise<BatchResult> {
    const results: BatchRecipientResult[] = [];

    if (!request.confirmed) {
      for (const recipient of request.recipients) {
        results.push({
          email: recipient.email,
          outcome: "held",
          reason: "The batch was not confirmed.",
        });
      }

      return tally(results, 0);
    }

    // One run sends at most the campaign cap. The rest wait for the next run
    // rather than being squeezed in.
    const cap = deps.config.limits.perCampaignRun;
    const attempt = request.recipients.slice(0, cap);
    const skipped = request.recipients.length - attempt.length;

    for (const recipient of attempt) {
      const email: OutboundEmail = {
        to: [recipient.email],
        subject: request.subject,
        body: personalise(request.body, recipient),
        attachments: request.attachments?.length
          ? request.attachments
          : undefined,
      };

      try {
        const result = await deps.send.send(email, {
          source: "document",
          confirmed: true,
          prompt: `Bulk send to ${request.recipients.length} recipients`,
          campaignSendsThisRun: results.filter((r) => r.outcome === "sent").length,
        });

        if (result.decision === "send") {
          results.push({
            email: recipient.email,
            outcome: "sent",
            messageId: result.messageId,
          });
        } else if (result.decision === "draft") {
          results.push({
            email: recipient.email,
            outcome: "held",
            messageId: result.messageId,
            reason: result.reasons.map((reason) => reason.message).join(" "),
          });
        } else {
          results.push({
            email: recipient.email,
            outcome: "blocked",
            messageId: result.messageId,
            reason: result.reasons.map((reason) => reason.message).join(" "),
          });
        }
      } catch (error) {
        const reason = error instanceof Error ? error.message : "unknown error";
        logger.warn("batch recipient failed", { email: recipient.email, reason });
        results.push({ email: recipient.email, outcome: "failed", reason });
      }
    }

    if (skipped > 0) {
      logger.info("batch capped", {
        attempted: attempt.length,
        skipped,
        cap,
        at: now().toISOString(),
      });
    }

    return tally(results, skipped);
  }

  return { send };
}

export type BatchService = ReturnType<typeof createBatchService>;

function tally(
  results: BatchRecipientResult[],
  skipped: number,
): BatchResult {
  return {
    sent: results.filter((result) => result.outcome === "sent").length,
    held: results.filter((result) => result.outcome === "held").length,
    blocked: results.filter((result) => result.outcome === "blocked").length,
    failed: results.filter((result) => result.outcome === "failed").length,
    skipped,
    results,
  };
}

function firstWord(value: string): string {
  const [first] = value.trim().split(/\s+/);
  return first || value;
}

/** Re-exported so the UI can show the same shape the extractor produced. */
export type { ExtractedRecipient };

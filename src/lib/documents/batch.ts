import type { AppConfig } from "../config";
import type { MailAttachment, OutboundEmail } from "../mail/types";
import type { SendService } from "../send/service";
import type { ExtractedRecipient } from "./extract";
import { createLogger } from "../logging/logger";

const logger = createLogger("documents.batch");

/** Review/blocked rows we will write per request before deferring the rest. */
const MAX_ROW_WRITES = 200;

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
  results: BatchRecipientResult[];
}

export interface BatchServiceDeps {
  config: AppConfig;
  send: SendService;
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
      text = text.replace(
        /\{\{\s*name\s*\}\}/gi,
        firstWord(name || recipient.email),
      );
    }

    if (note && !text.includes(note)) {
      text = `${text}\n\n${note}`;
    }

    return text.trim();
  }

  async function send(request: BatchRequest): Promise<BatchResult> {
    const results: BatchRecipientResult[] = [];
    const recipients = dedupeRecipients(request.recipients);

    if (!request.confirmed) {
      for (const recipient of recipients) {
        results.push({
          email: recipient.email,
          outcome: "held",
          reason: "The batch was not confirmed.",
        });
      }

      return tally(results);
    }

    let rowWrites = 0;

    // Sends are not capped here: the policy engine's daily/kill caps stop the
    // run and defer the rest, and the operator asked for every recipient to be
    // attempted. This budget only bounds review/blocked rows written per
    // request, so a queue cannot be flooded with drafts by one request.
    for (const [index, recipient] of recipients.entries()) {
      if (rowWrites >= MAX_ROW_WRITES) {
        for (const remaining of recipients.slice(index)) {
          results.push({
            email: remaining.email,
            outcome: "held",
            reason: `Stopped: ${MAX_ROW_WRITES} review/blocked rows already written. Send the rest in a separate batch.`,
          });
        }
        break;
      }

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
          prompt: `Bulk send to ${recipients.length} recipients`,
        });

        if (result.decision === "send") {
          results.push({
            email: recipient.email,
            outcome: "sent",
            messageId: result.messageId,
          });
        } else if (result.decision === "draft") {
          const codes = result.reasons.map((reason) => reason.code);
          rowWrites += 1;
          if (
            codes.includes("daily_cap_reached") ||
            codes.includes("kill_switch")
          ) {
            // A global cap or the kill switch would hold every remaining
            // recipient too. Stop instead of writing a draft row per person.
            for (const remaining of recipients.slice(index + 1)) {
              results.push({
                email: remaining.email,
                outcome: "held",
                reason: "Stopped: the daily limit or kill switch is active.",
              });
            }
            break;
          }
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
          rowWrites += 1;
        }
      } catch (error) {
        const reason = error instanceof Error ? error.message : "unknown error";
        logger.warn("batch recipient failed", {
          email: recipient.email,
          reason,
        });
        results.push({ email: recipient.email, outcome: "failed", reason });
      }
    }

    return tally(results);
  }

  return { send };
}

function dedupeRecipients(recipients: BatchRecipient[]): BatchRecipient[] {
  const seen = new Set<string>();
  const unique: BatchRecipient[] = [];
  for (const recipient of recipients) {
    const key = recipient.email.trim().toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(recipient);
  }
  return unique;
}

export type BatchService = ReturnType<typeof createBatchService>;

function tally(results: BatchRecipientResult[]): BatchResult {
  return {
    sent: results.filter((result) => result.outcome === "sent").length,
    held: results.filter((result) => result.outcome === "held").length,
    blocked: results.filter((result) => result.outcome === "blocked").length,
    failed: results.filter((result) => result.outcome === "failed").length,
    results,
  };
}

function firstWord(value: string): string {
  const [first] = value.trim().split(/\s+/);
  return first || value;
}

/** Re-exported so the UI can show the same shape the extractor produced. */
export type { ExtractedRecipient };

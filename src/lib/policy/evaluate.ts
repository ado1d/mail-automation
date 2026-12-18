import type { OutboundEmail } from "../mail/types";
import type { MessageSource } from "../db/schema";
import { isAllowlisted, type AllowRule } from "./allowlist";
import { scanContent } from "./content";
import { buildIdempotencyKey } from "./idempotency";
import { normalizeRecipients } from "./recipients";

export type PolicyDecision = "send" | "draft" | "block";

export type PolicyReasonCode =
  | "no_recipients"
  | "invalid_recipient"
  | "too_many_recipients"
  | "duplicate_send"
  | "kill_switch"
  | "recipient_not_allowlisted"
  | "daily_cap_reached"
  | "recipient_daily_cap_reached"
  | "bulk_requires_confirmation"
  | "document_requires_confirmation"
  | "campaign_run_cap_reached"
  | "thread_reply_cap_reached"
  | "empty_subject"
  | "empty_body"
  | "empty_body_confirmation_required"
  | "unresolved_placeholder"
  | "credential_leak"
  | "prompt_injection"
  | "send_in_progress"
  | "stuck_send_recovered"
  | "not_reviewable";

export interface PolicyReason {
  code: PolicyReasonCode;
  message: string;
  severity: "block" | "draft";
}

/**
 * Everything the engine needs to decide, already read from the database. The
 * engine itself is pure so every branch is unit-testable.
 */
export interface PolicyState {
  killSwitch: boolean;
  maxRecipients: number;
  dailyCap: number;
  perRecipientCap: number;
  allowlist: readonly AllowRule[];
  sentToday: number;
  /** Normalised address → messages already sent to it today. */
  sentToRecipientToday: Record<string, number>;
  usedIdempotencyKeys: ReadonlySet<string>;
  autoReplyThreadCap: number;
  /** Set for auto-replies: replies already sent in this thread. */
  threadReplies?: number;
  /** Campaign sources only: how many sends this campaign run has made. */
  campaignSendsThisRun?: number;
  /** Campaign sources only: the blast-radius cap for a single run. */
  campaignRunCap?: number;
}

export interface PolicyMeta {
  source: MessageSource;
  /** The user has explicitly confirmed this exact message. */
  confirmed?: boolean;
  /** Used in the idempotency key; defaults to a single-account placeholder. */
  accountId?: string;
  now?: Date;
}

export interface PolicyResult {
  decision: PolicyDecision;
  reasons: PolicyReason[];
  /** Normalised, de-duplicated `to` + `cc` + `bcc`. */
  recipients: string[];
  idempotencyKey: string;
}

/**
 * The single gate every outbound message passes through.
 *
 * Blocks are structural: no address, a malformed address, too many recipients,
 * or a message we have already sent. Everything else is a draft, because the
 * user can look at it and decide. Precedence is block > draft > send, and every
 * applicable reason is returned so the approval screen can list them all.
 */
export function evaluateSend(
  email: OutboundEmail,
  state: PolicyState,
  meta: PolicyMeta,
): PolicyResult {
  const { valid, invalid } = normalizeRecipients([
    ...email.to,
    ...(email.cc ?? []),
    ...(email.bcc ?? []),
  ]);

  const idempotencyKey = buildIdempotencyKey({
    accountId: meta.accountId ?? "default",
    to: valid,
    subject: email.subject,
    day: meta.now ?? new Date(),
  });

  const reasons: PolicyReason[] = [];
  const block = (code: PolicyReasonCode, message: string) =>
    reasons.push({ code, message, severity: "block" });
  const draft = (code: PolicyReasonCode, message: string) =>
    reasons.push({ code, message, severity: "draft" });

  if (valid.length === 0 && invalid.length === 0) {
    block("no_recipients", "There is nobody to send to.");
  }
  if (invalid.length > 0) {
    block(
      "invalid_recipient",
      `Not a valid email address: ${invalid.slice(0, 3).join(", ")}`,
    );
  }
  if (valid.length > state.maxRecipients) {
    block(
      "too_many_recipients",
      `${valid.length} recipients exceeds the limit of ${state.maxRecipients} per message.`,
    );
  }
  if (state.usedIdempotencyKeys.has(idempotencyKey)) {
    block(
      "duplicate_send",
      "An identical message to these recipients was already sent today.",
    );
  }

  if (state.killSwitch) {
    draft(
      "kill_switch",
      "The kill switch is on, so nothing can be sent. Everything waits as a draft.",
    );
  }

  if (meta.source === "document" && !meta.confirmed) {
    draft(
      "document_requires_confirmation",
      "A document-driven send always needs explicit confirmation before it goes out.",
    );
  }

  if (valid.length > 1 && !meta.confirmed) {
    draft(
      "bulk_requires_confirmation",
      `Sending to ${valid.length} people at once always needs your confirmation.`,
    );
  }

  const notAllowed = valid.filter(
    (address) => !isAllowlisted(address, state.allowlist),
  );
  if (notAllowed.length > 0) {
    draft(
      "recipient_not_allowlisted",
      `Not on the allowlist: ${notAllowed.slice(0, 3).join(", ")}`,
    );
  }

  if (state.sentToday >= state.dailyCap) {
    draft(
      "daily_cap_reached",
      `The daily limit of ${state.dailyCap} emails is already used.`,
    );
  }

  const overRecipient = valid.filter(
    (address) => (state.sentToRecipientToday[address] ?? 0) >= state.perRecipientCap,
  );
  if (overRecipient.length > 0) {
    draft(
      "recipient_daily_cap_reached",
      `Already emailed today: ${overRecipient.slice(0, 3).join(", ")}`,
    );
  }

  if (
    meta.source === "autoreply" &&
    (state.threadReplies ?? 0) >= state.autoReplyThreadCap
  ) {
    draft(
      "thread_reply_cap_reached",
      `This thread already has ${state.threadReplies} automatic replies, so it stops here.`,
    );
  }

  // The per-run cap bounds one campaign run, not the day. It stops a bad
  // campaign from sending its whole list before the operator can stop it.
  if (
    meta.source === "campaign" &&
    state.campaignRunCap !== undefined &&
    (state.campaignSendsThisRun ?? 0) >= state.campaignRunCap
  ) {
    draft(
      "campaign_run_cap_reached",
      `This campaign run has already sent ${state.campaignRunCap} emails, so the rest wait for the next run.`,
    );
  }

  for (const issue of scanContent({
    subject: email.subject,
    body: email.body,
  })) {
    draft(issue.code, issue.message);
  }

  const decision: PolicyDecision = reasons.some(
    (reason) => reason.severity === "block",
  )
    ? "block"
    : reasons.length > 0
      ? "draft"
      : "send";

  return { decision, reasons, recipients: valid, idempotencyKey };
}

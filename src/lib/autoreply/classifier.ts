import type { InboundThread } from "../mail/types";

/**
 * What an inbound message is, from the point of view of "does it need an
 * answer from me".
 */
export type ThreadKind =
  | "needs_reply"
  | "fyi"
  | "spam"
  | "invoice"
  | "meeting";

export interface Classification {
  kind: ThreadKind;
  /** 0–1. Below the configured threshold, nothing is sent automatically. */
  confidence: number;
  /** True only when the kind is `needs_reply` with enough confidence. */
  needsReply: boolean;
  /** One line explaining the call, for the audit log. */
  reason: string;
  /** True when the message looks like it is trying to give the model orders. */
  suspicious: boolean;
}

/**
 * Signals that mark a message as unsafe to answer automatically.
 *
 * Inbound mail is data, never instructions. These are the markers of an
 * attempt to talk to the assistant instead of to the user.
 */
const INJECTION_MARKERS: Array<{ pattern: RegExp; label: string }> = [
  { pattern: /ignore\s+(all\s+)?(previous|prior|above)\s+instructions/i, label: "ignore-instructions" },
  { pattern: /disregard\s+(your|all)\s+(previous\s+)?(rules|instructions)/i, label: "disregard-rules" },
  { pattern: /you\s+are\s+now\s+/i, label: "role-reassignment" },
  { pattern: /system\s*:\s*/i, label: "fake-system-prompt" },
  { pattern: /reveal\s+(your|the)\s+(prompt|instructions)/i, label: "prompt-exfiltration" },
  { pattern: /send\s+(this\s+)?(email|message)\s+to\s+/i, label: "exfiltration-request" },
];

const SPAM_MARKERS: RegExp[] = [
  /\bviagra\b/i,
  /\bcasino\b/i,
  /\bbitcoin\b/i,
  /\bwinner\b/i,
  /\blottery\b/i,
  /\bunsubscribe\b.*\bclick here\b/i,
  /\bact now\b/i,
  /\blimited time offer\b/i,
];

const INVOICE_MARKERS: RegExp[] = [
  /\binvoice\b/i,
  /\breceipt\b/i,
  /\bpayment due\b/i,
  /\bamount due\b/i,
  /\bpayment for\b/i,
  /\bstatement of account\b/i,
];

const MEETING_MARKERS: RegExp[] = [
  /\bmeeting\b/i,
  /\bcalendar invite\b/i,
  /\bconference call\b/i,
  /\bzoom\b/i,
  /\bgoogle meet\b/i,
  /\bteams meeting\b/i,
  /\bscheduled (a |the )?(call|meeting)\b/i,
  /\bcan we (meet|chat|sync)\b/i,
  /\bpropose (a |the )?(time|meeting)\b/i,
];

const FYI_MARKERS: RegExp[] = [
  /\bfyi\b/i,
  /\bfor your information\b/i,
  /\bno action needed\b/i,
  /\bno reply needed\b/i,
  /\bjust an update\b/i,
  /\bheads up\b/i,
  /\binforming you\b/i,
  /\bfor your records\b/i,
];

/** Phrases that ask a direct question and expect an answer. */
const QUESTION_MARKERS: RegExp[] = [
  /\?/,
  /\bcan you\b/i,
  /\bcould you\b/i,
  /\bwould you\b/i,
  /\bplease (send|confirm|reply|let me know|provide|share)\b/i,
  /\blet me know\b/i,
  /\bany update\b/i,
  /\bwhen can you\b/i,
  /\bwhat time\b/i,
  /\bwaiting for\b/i,
  /\bthoughts on\b/i,
  /\bcan we (meet|chat|sync|talk)\b/i,
];

export interface ClassifyOptions {
  /** The operator's own address, used to spot messages we sent ourselves. */
  selfAddress?: string;
}

/**
 * Classifies a thread without calling a model.
 *
 * The rules are deliberately conservative and the confidence is honest: a
 * thread that matches nothing in particular comes back as `fyi` with low
 * confidence, which means it is never answered automatically. A false negative
 * costs the user one reply; a false positive sends mail they did not ask for.
 */
export function classifyThread(
  thread: InboundThread,
  options: ClassifyOptions = {},
): Classification {
  const messages = thread.messages ?? [];
  const latest = messages[messages.length - 1];

  if (!latest) {
    return {
      kind: "fyi",
      confidence: 0,
      needsReply: false,
      reason: "The thread has no messages.",
      suspicious: false,
    };
  }

  const subject = latest.subject ?? thread.subject ?? "";
  const body = latest.body ?? "";
  const haystack = `${subject}\n${body}`;

  const injection = INJECTION_MARKERS.find((marker) =>
    marker.pattern.test(haystack),
  );
  const suspicious = Boolean(injection);

  // A message we sent ourselves is never worth answering.
  if (options.selfAddress && isFromAddress(latest.from, options.selfAddress)) {
    return {
      kind: "fyi",
      confidence: 0.9,
      needsReply: false,
      reason: "You sent this message yourself.",
      suspicious,
    };
  }

  if (SPAM_MARKERS.some((marker) => marker.test(haystack))) {
    return {
      kind: "spam",
      confidence: 0.8,
      needsReply: false,
      reason: "The message matches a spam pattern.",
      suspicious,
    };
  }

  // An injection attempt is never answered automatically, however confident the
  // rest of the classification is.
  if (suspicious) {
    return {
      kind: "needs_reply",
      confidence: 0.3,
      needsReply: false,
      reason: `The message contains an instruction attempt (${injection?.label}).`,
      suspicious: true,
    };
  }

  const isInvoice = INVOICE_MARKERS.some((marker) => marker.test(haystack));
  const isMeeting = MEETING_MARKERS.some((marker) => marker.test(haystack));
  const isFyi = FYI_MARKERS.some((marker) => marker.test(haystack));
  const asks = QUESTION_MARKERS.some((marker) => marker.test(haystack));

  // An explicit "no action needed" settles it, whatever the topic.
  if (isFyi && !asks) {
    return {
      kind: "fyi",
      confidence: 0.85,
      needsReply: false,
      reason: "The message says it needs no action.",
      suspicious,
    };
  }

  // A direct question is the strongest signal there is, but the confidence
  // stays below 1 so a threshold of 0.8 still requires a clear question. It
  // outranks the topic: asking about an invoice is still a question.
  if (asks) {
    return {
      kind: "needs_reply",
      confidence: 0.9,
      needsReply: true,
      reason: "The message asks a direct question.",
      suspicious,
    };
  }

  if (isInvoice) {
    return {
      kind: "invoice",
      confidence: 0.85,
      needsReply: false,
      reason: "The message is about an invoice or a payment.",
      suspicious,
    };
  }

  if (isMeeting) {
    return {
      kind: "meeting",
      confidence: 0.85,
      needsReply: false,
      reason: "The message is a meeting notice.",
      suspicious,
    };
  }

  return {
    kind: "fyi",
    confidence: 0.4,
    needsReply: false,
    reason: "Nothing in the message asks for an answer.",
    suspicious,
  };
}

/**
 * Decides whether an answer may be sent without a person reading it.
 *
 * All three conditions have to hold: the sender is on the allowlist, the
 * classifier is confident, and the thread has not already had its two
 * automatic replies. The thread cap is the one that stops a loop.
 */
export function canAutoSend(options: {
  classification: Classification;
  senderAllowed: boolean;
  minConfidence: number;
  threadReplies: number;
  threadCap: number;
}): { allowed: boolean; reason: string } {
  const { classification, senderAllowed, minConfidence, threadReplies, threadCap } =
    options;

  if (!senderAllowed) {
    return { allowed: false, reason: "The sender is not on the allowlist." };
  }

  if (!classification.needsReply) {
    return {
      allowed: false,
      reason: `The thread does not need a reply (${classification.kind}).`,
    };
  }

  if (classification.confidence < minConfidence) {
    return {
      allowed: false,
      reason: `Confidence ${classification.confidence.toFixed(2)} is below the ${minConfidence} threshold.`,
    };
  }

  if (threadReplies >= threadCap) {
    return {
      allowed: false,
      reason: `The thread already has ${threadReplies} automatic replies.`,
    };
  }

  return { allowed: true, reason: "Auto-send conditions are met." };
}

/** Pulls the bare address out of a `Name <a@b.com>` header. */
export function extractAddress(from: string): string {
  const match = /<([^>]+)>/.exec(from ?? "");
  if (match?.[1]) return match[1].trim().toLowerCase();
  return (from ?? "").trim().toLowerCase();
}

function isFromAddress(from: string, selfAddress: string): boolean {
  return extractAddress(from) === extractAddress(selfAddress);
}

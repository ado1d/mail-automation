import { z } from "zod";
import type { MailAttachment, OutboundEmail } from "../mail/types";
import { normalizeRecipients } from "../policy/recipients";

/** Raised for input that should never reach the policy engine. */
export class EmailValidationError extends Error {
  constructor(
    message: string,
    readonly issues: string[] = [],
  ) {
    super(message);
    this.name = "EmailValidationError";
  }
}

const MAX_SUBJECT = 300;
const MAX_BODY = 200_000;

const shape = z.object({
  to: z.array(z.string()).min(1, "at least one recipient is required"),
  cc: z.array(z.string()).optional(),
  bcc: z.array(z.string()).optional(),
  subject: z.string(),
  body: z.string(),
  threadId: z.string().trim().min(1).optional(),
  inReplyTo: z.string().trim().min(1).optional(),
  references: z.array(z.string()).optional(),
});

/**
 * The one place raw request data becomes an `OutboundEmail`.
 *
 * This is a shape and hygiene check, not a safety check: policy lives in
 * `evaluateSend`. The job here is to make sure a message that reaches policy is
 * something Gmail can actually send — valid addresses, one-line subject, no
 * header-injection newlines.
 *
 * Attachments arrive already decoded: base64 on the wire, bytes from here on,
 * so a file is validated once and then travels untouched.
 */
export function buildOutboundEmail(
  input: unknown,
  options: { attachments?: MailAttachment[] } = {},
): OutboundEmail {
  const parsed = shape.safeParse(input);
  if (!parsed.success) {
    throw new EmailValidationError(
      "the message is missing required fields",
      parsed.error.issues.map(
        (issue) => `${issue.path.join(".") || "root"}: ${issue.message}`,
      ),
    );
  }

  const data = parsed.data;
  const subject = data.subject.trim();
  const body = data.body.replace(/\r\n/g, "\n").trim();

  const issues: string[] = [];

  if (!subject) issues.push("subject: a subject is required");
  if (subject.length > MAX_SUBJECT) {
    issues.push(`subject: keep it under ${MAX_SUBJECT} characters`);
  }
  if (/[\r\n]/.test(data.subject)) {
    issues.push("subject: must be a single line");
  }
  if (!body) issues.push("body: a body is required");
  if (body.length > MAX_BODY) {
    issues.push(`body: keep it under ${MAX_BODY} characters`);
  }

  const to = normalizeRecipients(dropBlanks(data.to));
  const cc = normalizeRecipients(dropBlanks(data.cc ?? []));
  const bcc = normalizeRecipients(dropBlanks(data.bcc ?? []));

  for (const [field, list] of [
    ["to", to],
    ["cc", cc],
    ["bcc", bcc],
  ] as const) {
    if (list.invalid.length > 0) {
      issues.push(`${field}: not a valid address: ${list.invalid.join(", ")}`);
    }
  }

  if (to.valid.length === 0) {
    issues.push("to: at least one valid recipient is required");
  }

  // A blank cc line in the UI arrives as [""], which is not an error.
  const ccClean = cc.valid.filter((address) => !to.valid.includes(address));
  const bccClean = bcc.valid.filter(
    (address) => !to.valid.includes(address) && !ccClean.includes(address),
  );

  if (issues.length > 0) {
    throw new EmailValidationError(
      `the message is not sendable: ${issues.join("; ")}`,
      issues,
    );
  }

  return {
    to: to.valid,
    cc: ccClean,
    bcc: bccClean,
    subject,
    body,
    attachments: options.attachments?.length ? options.attachments : undefined,
    threadId: data.threadId,
    inReplyTo: data.inReplyTo,
    references: data.references?.filter(Boolean),
  };
}

/** For the API layer: a body shaped like an error response. */
export function describeValidationError(error: EmailValidationError): {
  error: string;
  issues: string[];
} {
  return { error: error.message, issues: error.issues };
}

/** A blank line in a recipients box is not an address, and not an error. */
function dropBlanks(addresses: readonly string[]): string[] {
  return addresses.filter((address) => address.trim() !== "");
}

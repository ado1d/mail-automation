import { randomBytes } from "node:crypto";

export interface MimeAttachment {
  filename: string;
  mimeType: string;
  /** The file's bytes, exactly as they will arrive. */
  content: Buffer;
}

export interface MimeInput {
  from: string;
  to: string[];
  cc?: string[];
  bcc?: string[];
  subject: string;
  body: string;
  inReplyTo?: string;
  references?: string[];
  attachments?: MimeAttachment[];
}

const CRLF = "\r\n";
const MAX_BASE64_LINE = 76;

/**
 * Removes CR/LF and control characters so a value cannot break out of its
 * header and inject extra recipients. Header injection is the classic way a
 * "helpful" AI draft turns into a BCC to an attacker.
 */
function sanitizeHeaderValue(value: string): string {
  return value.replace(/[\r\n\u0000-\u001f\u007f]+/g, " ").trim();
}

function encodeWord(value: string): string {
  if (/^[\x20-\x7e]*$/.test(value)) return value;
  return `=?UTF-8?B?${Buffer.from(value, "utf8").toString("base64")}?=`;
}

function wrapBase64(value: string): string {
  const chunks: string[] = [];
  for (let index = 0; index < value.length; index += MAX_BASE64_LINE) {
    chunks.push(value.slice(index, index + MAX_BASE64_LINE));
  }
  return chunks.join(CRLF);
}

function addressList(addresses: string[]): string {
  return addresses.map(sanitizeHeaderValue).join(", ");
}

/**
 * A file name is user input that lands inside a quoted header parameter, so
 * quotes and backslashes are removed rather than escaped: there is no legal
 * file name that needs them, and removing them cannot produce an invalid
 * quoted string.
 */
function sanitizeFilename(value: string): string {
  const cleaned = value
    .replace(/[\r\n\u0000-\u001f\u007f]+/g, " ")
    .replace(/["\\]/g, "")
    .trim();
  return cleaned || "attachment";
}

/** Anything that is not `type/subtype` tokens becomes a safe binary type. */
function sanitizeMimeType(value: string): string {
  const trimmed = value.trim();
  return /^[A-Za-z0-9!#$&+.^_`|~-]+\/[A-Za-z0-9!#$&+.^_`|~-]+$/.test(trimmed)
    ? trimmed
    : "application/octet-stream";
}

function bodyPart(body: string): string[] {
  return [
    "Content-Type: text/plain; charset=UTF-8",
    "Content-Transfer-Encoding: base64",
    "",
    wrapBase64(Buffer.from(body, "utf8").toString("base64")),
  ];
}

function attachmentPart(attachment: MimeAttachment): string[] {
  const filename = sanitizeFilename(attachment.filename);
  return [
    `Content-Type: ${sanitizeMimeType(attachment.mimeType)}; name="${filename}"`,
    `Content-Disposition: attachment; filename="${filename}"`,
    "Content-Transfer-Encoding: base64",
    "",
    wrapBase64(attachment.content.toString("base64")),
  ];
}

/**
 * Builds a standards-compliant plain-text MIME message for the Gmail API.
 *
 * With attachments the message becomes `multipart/mixed`: the text is the
 * first part and each file is a base64 part of its own. Pure and synchronous,
 * so it is fully unit-testable.
 */
export function buildMimeMessage(input: MimeInput): string {
  const subject = sanitizeHeaderValue(input.subject);
  if (!subject) throw new Error("subject must not be empty");

  const recipients = input.to.filter((address) => address.trim() !== "");
  if (recipients.length === 0) throw new Error("at least one recipient is required");

  // An empty body is allowed so an explicit override can send an
  // attachment-only message; MIME permits an empty text part. Policy and the
  // approval guard still prevent unintended empty-body sends.
  const headers: string[] = [
    `From: ${sanitizeHeaderValue(input.from)}`,
    `To: ${addressList(recipients)}`,
  ];

  if (input.cc?.length) headers.push(`Cc: ${addressList(input.cc)}`);
  if (input.bcc?.length) headers.push(`Bcc: ${addressList(input.bcc)}`);

  headers.push(`Subject: ${encodeWord(subject)}`);
  headers.push("MIME-Version: 1.0");

  if (input.inReplyTo) {
    headers.push(`In-Reply-To: ${sanitizeHeaderValue(input.inReplyTo)}`);
  }
  if (input.references?.length) {
    // References is a whitespace-separated list, unlike To/Cc/Bcc.
    headers.push(
      `References: ${input.references.map(sanitizeHeaderValue).join(" ")}`,
    );
  }

  const attachments = input.attachments ?? [];

  if (attachments.length === 0) {
    const single = [...headers, ...bodyPart(input.body)];
    return `${single.join(CRLF)}${CRLF}`;
  }

  // A random boundary cannot collide with the content, and no client can
  // predict it, so no file body can be read as a delimiter.
  const boundary = `----=_Mail_${randomBytes(12).toString("hex")}`;
  const parts: string[] = [
    ...headers,
    `Content-Type: multipart/mixed; boundary="${boundary}"`,
    // End the top-level header block before the first boundary. Without this
    // blank line mail clients read the boundary and text-part headers as outer
    // headers and deliver only the attachment, dropping the body.
    "",
  ];

  const sections = [bodyPart(input.body), ...attachments.map(attachmentPart)];
  for (const section of sections) {
    parts.push(`--${boundary}`, ...section);
  }
  parts.push(`--${boundary}--`, "");

  return `${parts.join(CRLF)}${CRLF}`;
}

/** Gmail's `raw` field wants URL-safe base64. */
export function toBase64Url(value: string): string {
  return Buffer.from(value, "utf8").toString("base64url");
}

import { EmailValidationError } from "../compose/email-builder";
import type { MailAttachment } from "./types";

/** Gmail caps a message at 25 MB; three files at 10 MB is well inside it. */
export const MAX_ATTACHMENT_FILES = 3;
export const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;

/** What the browser sends: bytes as base64, because JSON has no binary. */
export interface AttachmentInput {
  filename: string;
  mimeType?: string;
  contentBase64: string;
}

/** What a message row stores: JSON has no Buffer, so bytes stay base64. */
export interface StoredAttachment {
  filename: string;
  mimeType: string;
  size: number;
  contentBase64: string;
}

/** Metadata only, for list screens that must not drag base64 along. */
export interface AttachmentSummary {
  filename: string;
  mimeType: string;
  size: number;
}

export function toStoredAttachments(
  attachments: readonly MailAttachment[],
): StoredAttachment[] {
  return attachments.map((attachment) => ({
    filename: attachment.filename,
    mimeType: attachment.mimeType,
    size: attachment.content.byteLength,
    contentBase64: attachment.content.toString("base64"),
  }));
}

export function fromStoredAttachments(
  attachments: readonly StoredAttachment[],
): MailAttachment[] {
  return attachments.map((attachment) => ({
    filename: attachment.filename,
    mimeType: attachment.mimeType,
    content: Buffer.from(attachment.contentBase64, "base64"),
  }));
}

export function summarizeAttachments(
  attachments: readonly StoredAttachment[],
): AttachmentSummary[] {
  return attachments.map(({ filename, mimeType, size }) => ({
    filename,
    mimeType,
    size,
  }));
}

const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;

/**
 * The most base64 that can encode `MAX_ATTACHMENT_BYTES`, padding included.
 *
 * Checked before decoding so a single huge string cannot be expanded into an
 * even larger buffer just to be rejected on the total afterwards.
 */
const MAX_ENCODED_CHARS = Math.ceil(MAX_ATTACHMENT_BYTES / 3) * 4 + 3;

/**
 * Turns the wire shape into bytes the mail layer can carry.
 *
 * The checks here are about deliverability, not trust: an attachment is the
 * operator's own file, so there is no type allowlist to enforce. What must hold
 * is that the bytes are really base64, the names are present, and one request
 * cannot push a mailbox past Gmail's limit.
 */
export function decodeAttachments(
  input: readonly AttachmentInput[] | undefined,
): MailAttachment[] {
  if (!input || input.length === 0) return [];

  if (input.length > MAX_ATTACHMENT_FILES) {
    throw new EmailValidationError(
      "the attachments are not sendable",
      [`attachments: at most ${MAX_ATTACHMENT_FILES} files are allowed`],
    );
  }

  const issues: string[] = [];
  const decoded: MailAttachment[] = [];
  let total = 0;

  for (const [index, item] of input.entries()) {
    const position = `attachments.${index}`;
    const filename = item.filename.trim();
    const base64 = item.contentBase64.replace(/\s+/g, "");

    if (!filename) {
      issues.push(`${position}: the file needs a name`);
      continue;
    }
    if (filename.length > 200) {
      issues.push(`${position}: keep the file name under 200 characters`);
      continue;
    }
    if (base64.length > MAX_ENCODED_CHARS) {
      issues.push(
        `${position}: ${filename} is too large; keep the total under ${
          MAX_ATTACHMENT_BYTES / (1024 * 1024)
        } MB`,
      );
      continue;
    }
    if (!base64 || !BASE64.test(base64)) {
      issues.push(`${position}: ${filename} is not valid base64`);
      continue;
    }

    const content = Buffer.from(base64, "base64");
    if (content.length === 0) {
      issues.push(`${position}: ${filename} is empty`);
      continue;
    }

    total += content.length;
    decoded.push({
      filename,
      mimeType: item.mimeType?.trim() || "application/octet-stream",
      content,
    });
  }

  if (total > MAX_ATTACHMENT_BYTES) {
    issues.push(
      `attachments: keep the total under ${MAX_ATTACHMENT_BYTES / (1024 * 1024)} MB`,
    );
  }

  if (issues.length > 0) {
    throw new EmailValidationError(
      `the attachments are not sendable: ${issues.join("; ")}`,
      issues,
    );
  }

  return decoded;
}

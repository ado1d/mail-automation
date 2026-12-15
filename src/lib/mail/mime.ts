export interface MimeInput {
  from: string;
  to: string[];
  cc?: string[];
  bcc?: string[];
  subject: string;
  body: string;
  inReplyTo?: string;
  references?: string[];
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
 * Builds a standards-compliant plain-text MIME message for the Gmail API.
 * Pure and synchronous, so it is fully unit-testable.
 */
export function buildMimeMessage(input: MimeInput): string {
  const subject = sanitizeHeaderValue(input.subject);
  if (!subject) throw new Error("subject must not be empty");

  const recipients = input.to.filter((address) => address.trim() !== "");
  if (recipients.length === 0) throw new Error("at least one recipient is required");

  if (!input.body.trim()) throw new Error("body must not be empty");

  const headers: string[] = [
    `From: ${sanitizeHeaderValue(input.from)}`,
    `To: ${addressList(recipients)}`,
  ];

  if (input.cc?.length) headers.push(`Cc: ${addressList(input.cc)}`);
  if (input.bcc?.length) headers.push(`Bcc: ${addressList(input.bcc)}`);

  headers.push(`Subject: ${encodeWord(subject)}`);
  headers.push("MIME-Version: 1.0");
  headers.push("Content-Type: text/plain; charset=UTF-8");
  headers.push("Content-Transfer-Encoding: base64");

  if (input.inReplyTo) {
    headers.push(`In-Reply-To: ${sanitizeHeaderValue(input.inReplyTo)}`);
  }
  if (input.references?.length) {
    // References is a whitespace-separated list, unlike To/Cc/Bcc.
    headers.push(
      `References: ${input.references.map(sanitizeHeaderValue).join(" ")}`,
    );
  }

  const body = wrapBase64(Buffer.from(input.body, "utf8").toString("base64"));
  return `${headers.join(CRLF)}${CRLF}${CRLF}${body}`;
}

/** Gmail's `raw` field wants URL-safe base64. */
export function toBase64Url(value: string): string {
  return Buffer.from(value, "utf8").toString("base64url");
}

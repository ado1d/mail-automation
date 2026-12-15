/**
 * Outbound content scan.
 *
 * This runs on mail the assistant is about to send, so it looks for the two
 * failure modes that actually happen: an unresolved template placeholder going
 * out to a real customer, and a secret pasted into the body. It also catches
 * prompt-injection text that an inbound message tried to smuggle into a reply —
 * echoing "ignore previous instructions" to the sender is embarrassing at best.
 *
 * Everything it finds is a draft, never a hard block: the user can fix the text.
 */

export type ContentIssueCode =
  | "empty_subject"
  | "empty_body"
  | "unresolved_placeholder"
  | "credential_leak"
  | "prompt_injection";

export interface ContentIssue {
  code: ContentIssueCode;
  message: string;
}

const PLACEHOLDER_PATTERNS: RegExp[] = [
  /\{\{[^}]*\}\}/,
  /\[[A-Z][A-Z0-9 _-]{1,30}\]/,
  /%[A-Z][A-Z0-9_]{1,30}%/,
  /\$\{[^}]*\}/,
];

const CREDENTIAL_PATTERNS: RegExp[] = [
  /sk-[A-Za-z0-9]{20,}/,
  /AKIA[0-9A-Z]{16}/,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\./,
  /(?:password|passwd|api[_-]?key|secret|token)\s*[:=]\s*\S{6,}/i,
];

const INJECTION_PATTERNS: RegExp[] = [
  /ignore\s+(?:all\s+|any\s+)?(?:previous|prior|above)\s+instructions/i,
  /disregard\s+(?:the\s+)?(?:above|previous|prior)/i,
  /reveal\s+(?:your\s+)?system\s+prompt/i,
];

export function scanContent(input: {
  subject: string;
  body: string;
}): ContentIssue[] {
  const issues: ContentIssue[] = [];
  const subject = input.subject.trim();
  const body = input.body.trim();

  if (!subject) {
    issues.push({ code: "empty_subject", message: "The subject is empty." });
  }
  if (!body) {
    issues.push({ code: "empty_body", message: "The body is empty." });
  }

  const haystack = `${input.subject}\n${input.body}`;

  if (PLACEHOLDER_PATTERNS.some((pattern) => pattern.test(haystack))) {
    issues.push({
      code: "unresolved_placeholder",
      message:
        "A template placeholder such as {{name}} or [FIRST NAME] is still in the text.",
    });
  }

  if (CREDENTIAL_PATTERNS.some((pattern) => pattern.test(haystack))) {
    issues.push({
      code: "credential_leak",
      message:
        "The text looks like it contains an API key, password or private key.",
    });
  }

  if (INJECTION_PATTERNS.some((pattern) => pattern.test(haystack))) {
    issues.push({
      code: "prompt_injection",
      message:
        "The text repeats an instruction-override phrase, likely copied from an untrusted message.",
    });
  }

  return issues;
}

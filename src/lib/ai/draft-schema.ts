import { z } from "zod";
import type { EmailDraft } from "./types";

/**
 * The shape the model must return, as JSON Schema for the provider's
 * Structured Outputs and as Zod for our own validation.
 *
 * Both are written out rather than derived: the provider's strict mode only
 * accepts a subset of JSON Schema (every object needs `additionalProperties:
 * false` and a complete `required` list), and that is easier to read here than
 * to infer from a converter's output.
 */
export const draftEnvelopeSchema = {
  type: "object",
  properties: {
    drafts: {
      type: "array",
      description: "One entry per requested variation, in the order requested.",
      items: {
        type: "object",
        properties: {
          subject: {
            type: "string",
            description: "Plain-text subject line, at most 78 characters.",
          },
          body: {
            type: "string",
            description: "Plain-text body with blank lines between paragraphs.",
          },
          questions: {
            type: "array",
            description:
              "Facts you needed but could not find. Empty when the context was sufficient.",
            items: { type: "string" },
          },
        },
        required: ["subject", "body", "questions"],
        additionalProperties: false,
      },
    },
  },
  required: ["drafts"],
  additionalProperties: false,
} as const;

const draftSchema = z.object({
  subject: z.string().trim().min(1, "a draft needs a subject"),
  body: z.string().trim().min(1, "a draft needs a body"),
  questions: z.array(z.string().trim().min(1)).default([]),
});

export const draftEnvelopeZod = z.object({
  drafts: z.array(draftSchema).min(1, "the model returned no drafts"),
});

export class DraftFormatError extends Error {
  constructor(message: string, readonly raw: string) {
    super(message);
    this.name = "DraftFormatError";
  }
}

/**
 * Parses the model's JSON and applies the fixes that are safe to apply:
 * trimming, collapsing runs of blank lines, and dropping a `Re:` prefix that
 * was invented for a message that is not a reply.
 */
export function parseDrafts(
  raw: string,
  options: { isReply?: boolean } = {},
): EmailDraft[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new DraftFormatError("the model did not return valid JSON", raw);
  }

  const result = draftEnvelopeZod.safeParse(parsed);
  if (!result.success) {
    throw new DraftFormatError(
      `the model returned an unexpected shape: ${result.error.issues
        .map((issue) => `${issue.path.join(".") || "root"}: ${issue.message}`)
        .join("; ")}`,
      raw,
    );
  }

  return result.data.drafts.map((draft) => normaliseDraft(draft, options));
}

export function normaliseDraft(
  draft: EmailDraft,
  options: { isReply?: boolean } = {},
): EmailDraft {
  const subject = singleLine(draft.subject).slice(0, 200);
  const withoutReplyPrefix = options.isReply
    ? subject
    : subject.replace(/^re:\s*/i, "").trim() || subject;

  return {
    subject: withoutReplyPrefix,
    body: draft.body
      .replace(/\r\n/g, "\n")
      .replace(/[ \t]+$/gm, "")
      .replace(/\n{3,}/g, "\n\n")
      .trim(),
    questions: draft.questions.map(singleLine).filter(Boolean),
  };
}

function singleLine(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

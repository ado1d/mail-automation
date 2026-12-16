import { z } from "zod";

const toneSchema = z.enum([
  "neutral",
  "warm",
  "formal",
  "direct",
  "apologetic",
]);

const lengthSchema = z.enum(["short", "medium", "detailed"]);

const groundingSchema = z.object({
  contact: z
    .object({
      name: z.string().trim().max(200).optional(),
      email: z.string().trim().max(320).optional(),
    })
    .optional(),
  thread: z
    .object({
      subject: z.string().trim().max(300).optional(),
      messages: z
        .array(
          z.object({
            from: z.string().trim().max(320),
            body: z.string().max(20_000),
          }),
        )
        .max(50),
    })
    .optional(),
  file: z
    .object({
      name: z.string().trim().min(1).max(200),
      text: z.string().min(1).max(2_000_000),
    })
    .optional(),
  facts: z.string().trim().max(20_000).optional(),
});

/**
 * The wire contract for `POST /api/compose`.
 *
 * Limits are generous but present: they keep a runaway client from turning one
 * request into a six-figure token bill, and they bound what the prompt builder
 * has to handle.
 */
export const composeRequestSchema = z.object({
  prompt: z.string().trim().min(1, "an instruction is required").max(8_000),
  tone: toneSchema.optional(),
  length: lengthSchema.optional(),
  language: z.string().trim().max(60).optional(),
  signOff: z.string().trim().max(120).optional(),
  variations: z.number().int().min(1).max(3).optional(),
  isReply: z.boolean().optional(),
  grounding: groundingSchema.optional(),
});

export const refineRequestSchema = z.object({
  draft: z.object({
    subject: z.string().trim().max(300),
    body: z.string().trim().min(1).max(200_000),
  }),
  instruction: z.string().trim().min(1, "an instruction is required").max(2_000),
  language: z.string().trim().max(60).optional(),
  isReply: z.boolean().optional(),
  grounding: groundingSchema.optional(),
});

/** One file on the wire. Size and count are enforced in `decodeAttachments`. */
export const attachmentRequestSchema = z
  .array(
    z.object({
      filename: z.string().trim().min(1, "the file needs a name").max(200),
      mimeType: z.string().trim().max(120).optional(),
      contentBase64: z.string().min(1, "the file is empty"),
    }),
  )
  .max(3, "at most 3 files are allowed");

export const savePromptSchema = z.object({
  name: z.string().trim().min(1).max(120),
  promptText: z.string().trim().min(1).max(8_000),
  defaults: z
    .object({
      tone: toneSchema.optional(),
      length: lengthSchema.optional(),
      language: z.string().trim().max(60).optional(),
      signOff: z.string().trim().max(120).optional(),
    })
    .optional(),
});

export const sendRequestSchema = z.object({
  to: z.array(z.string()).min(1),
  cc: z.array(z.string()).optional(),
  bcc: z.array(z.string()).optional(),
  subject: z.string(),
  body: z.string(),
  threadId: z.string().trim().min(1).optional(),
  inReplyTo: z.string().trim().min(1).optional(),
  references: z.array(z.string()).optional(),
  /** Files to carry, base64-encoded because JSON has no binary. */
  attachments: attachmentRequestSchema.optional(),
  /** The operator has seen exactly this text and approved it. */
  confirmed: z.boolean().optional(),
  source: z
    .enum(["composer", "autoreply", "campaign", "document", "digest"])
    .optional(),
  prompt: z.string().trim().max(8_000).optional(),
  aiModel: z.string().trim().max(80).optional(),
  costMicros: z.number().int().min(0).max(10_000_000).optional(),
});

export type ComposeRequestBody = z.infer<typeof composeRequestSchema>;
export type RefineRequestBody = z.infer<typeof refineRequestSchema>;
export type SendRequestBody = z.infer<typeof sendRequestSchema>;

/** Flattens a Zod error into field-level messages for the UI. */
export function fieldErrors(error: z.ZodError): Record<string, string> {
  const result: Record<string, string> = {};
  for (const issue of error.issues) {
    const key = issue.path.join(".") || "root";
    if (!result[key]) result[key] = issue.message;
  }
  return result;
}

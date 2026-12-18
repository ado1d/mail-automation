import { z } from "zod";
import { connection } from "next/server";
import { getContainer, getSendService } from "@/lib/container";
import { handleRouteError, readJsonLimited } from "@/lib/api/respond";
import { attachmentRequestSchema } from "@/lib/compose/request";
import { decodeAttachments } from "@/lib/mail/attachments";
import {
  checkRateLimit,
  rateLimitResponse,
  requestKey,
} from "@/lib/api/rate-limit";
import { createBatchService } from "@/lib/documents/batch";

const MAX_BATCH_RECIPIENTS = 500;
// The composer allows 10 MiB of decoded attachments; base64 expands them by
// ~4/3 (~14 MB) plus JSON overhead, so the raw body ceiling must sit above
// that. decodeAttachments still enforces the 10 MiB decoded limit.
const MAX_BATCH_BYTES = 15_000_000;

const batchSchema = z.object({
  subject: z.string().trim().min(1, "a subject is required"),
  body: z.string().trim().min(1, "a body is required"),
  recipients: z
    .array(
      z.object({
        email: z.string().trim().min(1),
        name: z.string().trim().default(""),
        note: z.string().trim().default(""),
      }),
    )
    .min(1, "there is nobody to send to")
    .max(
      MAX_BATCH_RECIPIENTS,
      `Too many recipients for one request (max ${MAX_BATCH_RECIPIENTS}). Split the list and send the rest in another batch.`,
    ),
  /** Files every recipient receives, e.g. the resume the document mentions. */
  attachments: attachmentRequestSchema.optional(),
  /** The operator ticked the confirmation box. */
  confirmed: z.boolean().default(false),
});

/**
 * Sends one personalised email per recipient.
 *
 * The confirmation flag is the whole point of the endpoint: without it
 * nothing goes out, and the reply says how many were held and why.
 */
export async function POST(request: Request): Promise<Response> {
  await connection();

  try {
    const limit = checkRateLimit(
      requestKey(request, "documents-batch"),
      6,
      60_000,
    );
    if (!limit.allowed) return rateLimitResponse(limit);

    const body = batchSchema.parse(
      await readJsonLimited(request, MAX_BATCH_BYTES),
    );
    const container = getContainer();

    const service = createBatchService({
      config: container.config,
      send: await getSendService(),
    });

    const result = await service.send({
      subject: body.subject,
      body: body.body,
      recipients: body.recipients,
      attachments: decodeAttachments(body.attachments),
      confirmed: body.confirmed,
    });

    return Response.json({ result });
  } catch (error) {
    return handleRouteError(error, "sending the batch failed");
  }
}

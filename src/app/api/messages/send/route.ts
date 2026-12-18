import { connection } from "next/server";
import { getSendService, getContainer } from "@/lib/container";
import { buildOutboundEmail } from "@/lib/compose/email-builder";
import { sendRequestSchema } from "@/lib/compose/request";
import { decodeAttachments } from "@/lib/mail/attachments";
import { handleRouteError, readJson } from "@/lib/api/respond";
import {
  checkRateLimit,
  rateLimitResponse,
  requestKey,
} from "@/lib/api/rate-limit";

/**
 * The only HTTP path that can send.
 *
 * `buildOutboundEmail` rejects anything Gmail cannot send, then the send
 * service asks the policy engine whether this message is allowed to leave. A
 * `draft` or `block` verdict is a successful API call with a decision the UI
 * must show — not an error, and never a silent no-op.
 */
export async function POST(request: Request): Promise<Response> {
  await connection();

  try {
    // The send path is the one route where a runaway caller could actually put
    // mail in someone's inbox, so it gets the tightest budget.
    const limit = checkRateLimit(
      requestKey(request, "send"),
      getContainer().config.rateLimit.requestsPerMinute,
      60_000,
    );
    if (!limit.allowed) return rateLimitResponse(limit);
  } catch {
    // A limiter failure must never block a legitimate send.
  }

  try {
    const body = sendRequestSchema.parse(await readJson(request));
    const email = buildOutboundEmail(body, {
      attachments: decodeAttachments(body.attachments),
    });

    const result = await (await getSendService()).send(email, {
      source: body.source ?? "composer",
      confirmed: body.confirmed,
      prompt: body.prompt ?? null,
      aiModel: body.aiModel ?? null,
      costMicros: body.costMicros ?? 0,
    });

    return Response.json({
      messageId: result.messageId,
      decision: result.decision,
      reasons: result.reasons,
      idempotencyKey: result.idempotencyKey,
      gmailMessageId: result.gmailMessageId ?? null,
    });
  } catch (error) {
    return handleRouteError(error, "send failed");
  }
}

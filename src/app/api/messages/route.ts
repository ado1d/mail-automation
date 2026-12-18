import { connection } from "next/server";
import { getContainer } from "@/lib/container";
import { handleRouteError } from "@/lib/api/respond";
import { type AttachmentSummary } from "@/lib/mail/attachments";
import {
  checkRateLimit,
  rateLimitResponse,
  requestKey,
} from "@/lib/api/rate-limit";
import type { MessageStatus } from "@/lib/db/schema";

const STATUSES: MessageStatus[] = [
  "queued",
  "policy_check",
  "sending",
  "sent",
  "failed",
  "blocked",
  "draft",
  "discarded",
];

/**
 * Lists outbound messages.
 *
 * `?status=draft` is what the review screen uses; without it the most recent
 * messages come back regardless of status, which is what the history view
 * wants.
 */
export async function GET(request: Request): Promise<Response> {
  await connection();

  try {
    const limit = checkRateLimit(
      requestKey(request, "messages"),
      getContainer().config.rateLimit.requestsPerMinute,
      60_000,
    );
    if (!limit.allowed) return rateLimitResponse(limit);

    const url = new URL(request.url);
    const statusParam = url.searchParams.get("status");
    const limitParam = Number(url.searchParams.get("limit") ?? "50");
    const limitSize = Number.isFinite(limitParam)
      ? Math.min(Math.max(Math.trunc(limitParam), 1), 200)
      : 50;

    const { messages } = getContainer();

    if (statusParam) {
      if (!STATUSES.includes(statusParam as MessageStatus)) {
        return Response.json(
          { error: `Unknown status "${statusParam}".` },
          { status: 400 },
        );
      }

      const records = await messages.listByStatusSummaries(
        statusParam as MessageStatus,
        limitSize,
      );
      return Response.json({ messages: records.map(toSummary) });
    }

    const records = await messages.listRecentSummaries(limitSize);
    return Response.json({ messages: records.map(toSummary) });
  } catch (error) {
    return handleRouteError(error, "listing messages failed");
  }
}

/** The message shape the UI needs. The body is included for held messages. */
function toSummary(message: {
  id: string;
  to: string[];
  subject: string;
  body: string;
  status: MessageStatus;
  source: string;
  blockReason: string | null;
  gmailMessageId: string | null;
  gmailDraftId: string | null;
  aiModel: string | null;
  costMicros: number;
  attachments: AttachmentSummary[];
  createdAt: Date;
}) {
  return {
    id: message.id,
    to: message.to,
    subject: message.subject,
    body: message.body,
    status: message.status,
    source: message.source,
    reason: message.blockReason,
    gmailMessageId: message.gmailMessageId,
    gmailDraftId: message.gmailDraftId,
    aiModel: message.aiModel,
    costMicros: message.costMicros,
    attachments: message.attachments,
    createdAt: message.createdAt,
  };
}

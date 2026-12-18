import { connection } from "next/server";
import { getContainer, getMailProvider } from "@/lib/container";
import { handleRouteError } from "@/lib/api/respond";
import {
  checkRateLimit,
  rateLimitResponse,
  requestKey,
} from "@/lib/api/rate-limit";

interface ThreadSummary {
  id: string;
  subject: string;
  snippet: string;
  messageCount: number;
  lastDate: string;
}

/**
 * Lists recent Gmail threads.
 *
 * The composer uses this to attach the existing conversation to a draft, so
 * the reply lands in the thread and the model can see what was already said.
 */
export async function GET(request: Request): Promise<Response> {
  await connection();

  try {
    const limit = checkRateLimit(
      requestKey(request, "threads"),
      getContainer().config.rateLimit.requestsPerMinute,
      60_000,
    );
    if (!limit.allowed) return rateLimitResponse(limit);

    const url = new URL(request.url);
    const maxResults = Number(url.searchParams.get("limit") ?? "20");
    const size = Number.isFinite(maxResults)
      ? Math.min(Math.max(Math.trunc(maxResults), 1), 50)
      : 20;
    const query = url.searchParams.get("q") ?? undefined;

    const container = getContainer();
    const provider = await getMailProvider(container);
    const messages = await provider.listMessages({
      maxResults: size,
      ...(query ? { q: query } : {}),
    });

    // Gmail returns messages, not threads; the composer only needs the thread
    // id and a one-line preview of each conversation.
    const byThread = new Map<string, ThreadSummary>();

    for (const message of messages) {
      if (!message.threadId) continue;
      const existing = byThread.get(message.threadId);
      if (!existing) {
        byThread.set(message.threadId, {
          id: message.threadId,
          subject: message.subject,
          snippet: message.snippet,
          messageCount: 1,
          lastDate: message.date,
        });
        continue;
      }
      existing.messageCount += 1;
      if (message.date > existing.lastDate) {
        existing.lastDate = message.date;
        existing.snippet = message.snippet;
      }
    }

    const threads = [...byThread.values()].sort((a, b) =>
      b.lastDate.localeCompare(a.lastDate),
    );

    return Response.json({ threads });
  } catch (error) {
    return handleRouteError(error, "listing threads failed");
  }
}

import { connection } from "next/server";
import { getDraftsService } from "@/lib/container";
import { handleRouteError } from "@/lib/api/respond";
import {
  checkRateLimit,
  rateLimitResponse,
  requestKey,
} from "@/lib/api/rate-limit";

/**
 * Clears the whole review queue.
 *
 * Every queued draft is discarded independently; the response reports how many
 * went through and which ones failed, so the operator can retry the rest.
 *
 * Same-origin only (no cross-site form posts) and rate limited: this is a
 * destructive bulk action on an otherwise unauthenticated local app.
 */
export async function POST(request: Request): Promise<Response> {
  await connection();

  const origin = request.headers.get("origin");
  if (origin && origin !== new URL(request.url).origin) {
    return Response.json({ error: "Cross-origin request rejected." }, { status: 403 });
  }

  const limit = checkRateLimit(requestKey(request, "messages-discard-all"), 6, 60_000);
  if (!limit.allowed) return rateLimitResponse(limit);

  try {
    const result = await (await getDraftsService()).discardAll();
    return Response.json(result);
  } catch (error) {
    return handleRouteError(error, "discarding drafts failed");
  }
}
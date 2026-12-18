import { connection } from "next/server";
import { z } from "zod";
import { getAutoReplyService } from "@/lib/container";
import { handleRouteError, readJson } from "@/lib/api/respond";
import {
  checkRateLimit,
  rateLimitResponse,
  requestKey,
} from "@/lib/api/rate-limit";

const watchSchema = z.object({
  maxResults: z.number().int().min(1).max(100).optional(),
});

/**
 * Runs one pass of the inbox watcher.
 *
 * The scheduler calls this on a timer; the settings page calls it so the
 * operator can see what the watcher would do without waiting for the next
 * tick.
 */
export async function POST(request: Request): Promise<Response> {
  await connection();

  try {
    const limit = checkRateLimit(
      requestKey(request, "autoreply-watch"),
      6,
      60_000,
    );
    if (!limit.allowed) return rateLimitResponse(limit);

    const body = watchSchema.safeParse(await readJson(request).catch(() => ({})));
    const { maxResults } = body.success ? body.data : {};

    const outcome = await (await getAutoReplyService()).watch({ maxResults });

    return Response.json(outcome);
  } catch (error) {
    return handleRouteError(error, "watching the inbox failed");
  }
}

import { connection } from "next/server";
import { getContainer, getMailProvider } from "@/lib/container";
import { handleRouteError } from "@/lib/api/respond";
import {
  checkRateLimit,
  rateLimitResponse,
  requestKey,
} from "@/lib/api/rate-limit";

/**
 * Reads one thread in full.
 *
 * The composer attaches this to the draft as context: the model sees what was
 * already said, so a reply answers the actual question instead of restating
 * the opening message.
 */
export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  await connection();

  try {
    const limit = checkRateLimit(
      requestKey(request, "thread"),
      getContainer().config.rateLimit.requestsPerMinute,
      60_000,
    );
    if (!limit.allowed) return rateLimitResponse(limit);

    const { id } = await context.params;
    const provider = await getMailProvider(getContainer());
    const thread = await provider.getThread(id);

    return Response.json({ thread });
  } catch (error) {
    return handleRouteError(error, "reading thread failed");
  }
}

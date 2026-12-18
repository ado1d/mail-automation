import { connection } from "next/server";
import { getDraftsService } from "@/lib/container";
import { handleRouteError } from "@/lib/api/respond";
import {
  checkRateLimit,
  rateLimitResponse,
  requestKey,
} from "@/lib/api/rate-limit";

/**
 * Copies a held message into the Gmail Drafts folder.
 *
 * This is how a draft reaches a phone: Gmail's own drafts list can be opened
 * anywhere. The local copy stays held, because pushing is not approving.
 */
export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  await connection();

  try {
    const limit = checkRateLimit(requestKey(request, "push"), 20, 60_000);
    if (!limit.allowed) return rateLimitResponse(limit);

    const { id } = await context.params;
    const result = await (await getDraftsService()).pushToGmail(id);

    return Response.json({ messageId: id, gmailDraftId: result.gmailDraftId });
  } catch (error) {
    return handleRouteError(error, "pushing draft failed");
  }
}

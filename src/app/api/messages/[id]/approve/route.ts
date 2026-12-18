import { connection } from "next/server";
import { getDraftsService } from "@/lib/container";
import { handleRouteError } from "@/lib/api/respond";
import {
  checkRateLimit,
  rateLimitResponse,
  requestKey,
} from "@/lib/api/rate-limit";

/**
 * Approves a held message.
 *
 * The approval is not a bypass: the policy engine runs again inside the
 * service, with `confirmed: true`. That waives the "you asked for this"
 * rules and nothing else, so a draft to a recipient who is not on the
 * allowlist still does not go out — it comes back with the reason.
 */
export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  await connection();

  try {
    const limit = checkRateLimit(requestKey(request, "approve"), 20, 60_000);
    if (!limit.allowed) return rateLimitResponse(limit);

    const { id } = await context.params;
    const payload = (await request.json().catch(() => ({}))) as {
      acknowledgeEmptyBody?: boolean;
    };
    const result = await (await getDraftsService()).approve(id, {
      acknowledgeEmptyBody: payload.acknowledgeEmptyBody === true,
    });

    return Response.json({
      messageId: result.messageId,
      decision: result.decision,
      reasons: result.reasons,
      requiresConfirmation: result.requiresConfirmation ?? false,
      gmailMessageId: result.gmailMessageId ?? null,
    });
  } catch (error) {
    return handleRouteError(error, "approving draft failed");
  }
}

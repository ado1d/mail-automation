import { connection } from "next/server";
import { getContainer } from "@/lib/container";
import { handleRouteError } from "@/lib/api/respond";
import { getMailStatus } from "@/lib/mail/status";
import {
  checkRateLimit,
  rateLimitResponse,
  requestKey,
} from "@/lib/api/rate-limit";

/**
 * Reports whether the stored Gmail account is usable.
 *
 * The refresh token is validated lazily by calling the Gmail profile. A dead
 * token is marked revoked in the database, so the operator gets the same
 * "reconnect" prompt everywhere instead of a 500 on every send.
 */
export async function GET(request: Request): Promise<Response> {
  await connection();

  try {
    const limit = checkRateLimit(
      requestKey(request, "auth-status"),
      getContainer().config.rateLimit.requestsPerMinute,
      60_000,
    );
    if (!limit.allowed) return rateLimitResponse(limit);

    return Response.json(await getMailStatus(getContainer()));
  } catch (error) {
    return handleRouteError(error, "checking Gmail status failed");
  }
}

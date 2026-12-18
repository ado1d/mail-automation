import { z } from "zod";
import { connection } from "next/server";
import { getContainer, getCampaignService } from "@/lib/container";
import { handleRouteError, readJson } from "@/lib/api/respond";
import {
  checkRateLimit,
  rateLimitResponse,
  requestKey,
} from "@/lib/api/rate-limit";

const runSchema = z.object({
  campaignId: z.string().min(1),
  contactId: z.string().min(1),
});

/**
 * Sends one campaign step to one contact, now.
 *
 * The scheduler does this on its own; this route is for the operator who
 * wants a step to go out without waiting for the next tick.
 */
export async function POST(request: Request): Promise<Response> {
  await connection();

  try {
    const limit = checkRateLimit(
      requestKey(request, "campaigns.run"),
      getContainer().config.rateLimit.requestsPerMinute,
      60_000,
    );
    if (!limit.allowed) return rateLimitResponse(limit);

    const input = runSchema.parse(await readJson(request));
    const outcome = await (await getCampaignService()).runNow(input);

    return Response.json({ outcome });
  } catch (error) {
    return handleRouteError(error, "running a campaign step failed");
  }
}

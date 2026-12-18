import { z } from "zod";
import { connection } from "next/server";
import { getContainer, getCampaignService } from "@/lib/container";
import { handleRouteError, readJson } from "@/lib/api/respond";
import {
  checkRateLimit,
  rateLimitResponse,
  requestKey,
} from "@/lib/api/rate-limit";

const enrollSchema = z.object({
  id: z.string().min(1),
  campaignId: z.string().min(1),
  contactId: z.string().min(1),
});

/** Enrols a contact in a campaign, starting at the first step. */
export async function POST(request: Request): Promise<Response> {
  await connection();

  try {
    const limit = checkRateLimit(
      requestKey(request, "campaigns.enroll"),
      getContainer().config.rateLimit.requestsPerMinute,
      60_000,
    );
    if (!limit.allowed) return rateLimitResponse(limit);

    const input = enrollSchema.parse(await readJson(request));
    const enrollmentId = await (await getCampaignService()).enroll(input);

    return Response.json({ enrollmentId }, { status: 201 });
  } catch (error) {
    return handleRouteError(error, "enrolling a contact failed");
  }
}

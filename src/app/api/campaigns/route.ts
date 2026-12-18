import { z } from "zod";
import { connection } from "next/server";
import { getContainer, getCampaignService } from "@/lib/container";
import { handleRouteError, readJson } from "@/lib/api/respond";
import {
  checkRateLimit,
  rateLimitResponse,
  requestKey,
} from "@/lib/api/rate-limit";

const stepSchema = z.object({
  id: z.string().min(1),
  stepNo: z.number().int().min(1),
  delayHours: z.number().min(0).optional(),
  template: z.string().min(1),
});

const createSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  scheduleCron: z.string().nullish(),
  steps: z.array(stepSchema).min(1),
});

/** Lists the campaigns and who is enrolled in each. */
export async function GET(request: Request): Promise<Response> {
  await connection();

  try {
    const limit = checkRateLimit(
      requestKey(request, "campaigns"),
      getContainer().config.rateLimit.requestsPerMinute,
      60_000,
    );
    if (!limit.allowed) return rateLimitResponse(limit);

    const { campaigns } = getContainer();
    const list = await campaigns.list();
    const detailed = await Promise.all(
      list.map(async (campaign) => ({
        ...campaign,
        steps: await campaigns.steps(campaign.id),
        enrollments: await campaigns.enrollments(campaign.id),
      })),
    );

    return Response.json({ campaigns: detailed });
  } catch (error) {
    return handleRouteError(error, "listing campaigns failed");
  }
}

/** Creates a campaign with its drip steps. */
export async function POST(request: Request): Promise<Response> {
  await connection();

  try {
    const limit = checkRateLimit(
      requestKey(request, "campaigns"),
      getContainer().config.rateLimit.requestsPerMinute,
      60_000,
    );
    if (!limit.allowed) return rateLimitResponse(limit);

    const input = createSchema.parse(await readJson(request));
    const campaignId = await (await getCampaignService()).create(input);

    return Response.json({ campaignId }, { status: 201 });
  } catch (error) {
    return handleRouteError(error, "creating a campaign failed");
  }
}

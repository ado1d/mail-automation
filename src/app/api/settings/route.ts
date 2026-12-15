import { z } from "zod";
import { connection } from "next/server";
import { getContainer, getSettingsService } from "@/lib/container";
import { handleRouteError, readJson } from "@/lib/api/respond";
import {
  checkRateLimit,
  rateLimitResponse,
  requestKey,
} from "@/lib/api/rate-limit";

const settingsSchema = z
  .object({
    autoReplyEnabled: z.boolean().optional(),
    autoReplyMinConfidence: z.number().min(0.1).max(1).optional(),
    watcherPollSeconds: z.number().int().min(10).max(3600).optional(),
    schedulerTickSeconds: z.number().int().min(5).max(3600).optional(),
    digestHour: z.number().int().min(0).max(23).optional(),
    killSwitch: z.boolean().optional(),
  })
  .refine((value) => Object.keys(value).length > 0, {
    message: "send at least one setting to change",
  });

/**
 * Reads and changes the operator-adjustable settings.
 *
 * The settings live in the database so a change takes effect without a
 * restart. The environment supplies the defaults; this API only overrides
 * what it is given.
 */
export async function GET(request: Request): Promise<Response> {
  await connection();

  try {
    const limit = checkRateLimit(
      requestKey(request, "settings"),
      getContainer().config.rateLimit.requestsPerMinute,
      60_000,
    );
    if (!limit.allowed) return rateLimitResponse(limit);

    return Response.json({ settings: getSettingsService().get() });
  } catch (error) {
    return handleRouteError(error, "reading settings failed");
  }
}

/** Applies a partial update. Only the named fields change. */
export async function PATCH(request: Request): Promise<Response> {
  await connection();

  try {
    const limit = checkRateLimit(
      requestKey(request, "settings"),
      getContainer().config.rateLimit.requestsPerMinute,
      60_000,
    );
    if (!limit.allowed) return rateLimitResponse(limit);

    const patch = settingsSchema.parse(await readJson(request));

    return Response.json({ settings: getSettingsService().update(patch) });
  } catch (error) {
    return handleRouteError(error, "updating settings failed");
  }
}

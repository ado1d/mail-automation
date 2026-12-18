import { connection } from "next/server";
import { getContainer } from "@/lib/container";
import { handleRouteError } from "@/lib/api/respond";
import {
  checkRateLimit,
  rateLimitResponse,
  requestKey,
} from "@/lib/api/rate-limit";
import { getScheduler } from "@/lib/scheduler/runner";

/**
 * The state of the queue.
 *
 * Counts rather than the rows themselves: the page that shows this wants to
 * say "3 waiting", not list three job payloads.
 */
export async function GET(request: Request): Promise<Response> {
  await connection();

  try {
    const limit = checkRateLimit(
      requestKey(request, "scheduler-tick"),
      getContainer().config.rateLimit.requestsPerMinute,
      60_000,
    );
    if (!limit.allowed) return rateLimitResponse(limit);

    const { jobs } = getContainer();
    const [pending, running, done, failed] = await Promise.all([
      jobs.countByStatus("pending"),
      jobs.countByStatus("running"),
      jobs.countByStatus("done"),
      jobs.countByStatus("failed"),
    ]);

    return Response.json({
      queue: { pending, running, done, failed },
    });
  } catch (error) {
    return handleRouteError(error, "reading the queue failed");
  }
}

/**
 * Runs one pass over the queue.
 *
 * The scheduler ticks on a timer; this route is for the operator who wants
 * the queue drained now rather than at the next tick.
 */
export async function POST(request: Request): Promise<Response> {
  await connection();

  try {
    const limit = checkRateLimit(
      requestKey(request, "scheduler-tick"),
      6,
      60_000,
    );
    if (!limit.allowed) return rateLimitResponse(limit);

    const outcome = await (await getScheduler()).tick();

    return Response.json({ outcome });
  } catch (error) {
    return handleRouteError(error, "ticking the scheduler failed");
  }
}

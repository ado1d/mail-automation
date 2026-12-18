import { z } from "zod";
import { connection } from "next/server";
import { getContainer } from "@/lib/container";
import {
  badRequest,
  handleRouteError,
  readJson,
  unprocessable,
} from "@/lib/api/respond";
import { parseAllowPattern } from "@/lib/policy/allowlist";
import {
  checkRateLimit,
  rateLimitResponse,
  requestKey,
} from "@/lib/api/rate-limit";

const addRuleSchema = z
  .object({
    pattern: z.string().min(1).max(320).optional(),
    patterns: z.array(z.string().min(1).max(320)).min(1).max(200).optional(),
    mode: z.enum(["exact", "domain"]).default("exact"),
  })
  .refine((body) => Boolean(body.pattern) || Boolean(body.patterns?.length), {
    message: "Provide a pattern or a list of patterns",
    path: ["pattern"],
  });

/**
 * Lists the active allowlist rules.
 */
export async function GET(request: Request): Promise<Response> {
  await connection();

  try {
    const limit = checkRateLimit(
      requestKey(request, "allowlist"),
      getContainer().config.rateLimit.requestsPerMinute,
      60_000,
    );
    if (!limit.allowed) return rateLimitResponse(limit);

    const { allowlist } = getContainer();
    const rules = await allowlist.list();
    return Response.json({ rules });
  } catch (error) {
    return handleRouteError(error, "listing allowlist rules failed");
  }
}

/**
 * Adds allowlist rules. Each pattern is validated before it is stored, so a
 * typo cannot silently widen the allowlist. A single `pattern` and a batch
 * `patterns` are both accepted; a batch counts as one request against the rate
 * limit so queuing a whole review queue does not throttle itself.
 */
export async function POST(request: Request): Promise<Response> {
  await connection();

  try {
    const limit = checkRateLimit(
      requestKey(request, "allowlist"),
      getContainer().config.rateLimit.requestsPerMinute,
      60_000,
    );
    if (!limit.allowed) return rateLimitResponse(limit);

    const body = addRuleSchema.parse(await readJson(request));
    const raw = body.patterns ?? [body.pattern as string];

    const parsed = [];
    for (const pattern of raw) {
      try {
        parsed.push(parseAllowPattern({ pattern, mode: body.mode }));
      } catch (error) {
        return unprocessable({
          error: error instanceof Error ? error.message : "invalid rule",
          issues: [error instanceof Error ? error.message : "invalid rule"],
        });
      }
    }

    const { allowlist, audit } = getContainer();
    const added = await Promise.all(
      parsed.map(async (rule) => {
        const id = await allowlist.add({ pattern: rule.pattern, mode: rule.mode });
        await audit.record({
          actor: "user",
          action: "allowlist.added",
          subjectId: String(id),
          detail: { pattern: rule.pattern, mode: rule.mode },
        });
        return { id, pattern: rule.pattern, mode: rule.mode };
      }),
    );

    // Keep the single-rule response shape the original caller expects.
    if (body.pattern && !body.patterns) {
      return Response.json(added[0]);
    }

    return Response.json({ rules: added });
  } catch (error) {
    return handleRouteError(error, "adding allowlist rule failed");
  }
}

/**
 * Removes one allowlist rule by id. The address stops being sendable on the
 * next approval; already sent mail is untouched.
 */
export async function DELETE(request: Request): Promise<Response> {
  await connection();

  try {
    const limit = checkRateLimit(
      requestKey(request, "allowlist"),
      getContainer().config.rateLimit.requestsPerMinute,
      60_000,
    );
    if (!limit.allowed) return rateLimitResponse(limit);

    const id = Number(new URL(request.url).searchParams.get("id"));
    if (!Number.isInteger(id) || id < 1) {
      return badRequest({
        error: "A numeric rule id is required",
        issues: ["id must be a positive integer"],
      });
    }

    const { allowlist, audit } = getContainer();
    await allowlist.remove(id);
    await audit.record({
      actor: "user",
      action: "allowlist.removed",
      subjectId: String(id),
    });

    return Response.json({ removed: id });
  } catch (error) {
    return handleRouteError(error, "removing allowlist rule failed");
  }
}

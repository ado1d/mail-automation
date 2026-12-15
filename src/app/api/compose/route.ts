import { connection } from "next/server";
import { getComposeService } from "@/lib/container";
import { composeRequestSchema } from "@/lib/compose/request";
import { handleRouteError, readJson } from "@/lib/api/respond";

/**
 * Generates draft text. Nothing is sent here: the response goes back to the
 * composer, where the operator edits and confirms. That separation is what
 * makes "always show the draft first" structural rather than a matter of
 * remembering to check a flag.
 */
export async function POST(request: Request): Promise<Response> {
  await connection();

  try {
    const body = composeRequestSchema.parse(await readJson(request));
    const { isReply, ...composeRequest } = body;

    const outcome = await getComposeService().generate(composeRequest, {
      isReply,
    });

    return Response.json({
      drafts: outcome.drafts.map((item) => ({
        subject: item.draft.subject,
        body: item.draft.body,
        questions: item.draft.questions,
        warnings: item.warnings,
      })),
      model: outcome.model,
      totalCostMicros: outcome.totalCostMicros,
    });
  } catch (error) {
    return handleRouteError(error, "compose failed");
  }
}

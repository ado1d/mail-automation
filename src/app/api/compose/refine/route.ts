import { connection } from "next/server";
import { getComposeService } from "@/lib/container";
import { refineRequestSchema } from "@/lib/compose/request";
import { handleRouteError, readJson } from "@/lib/api/respond";

/** Applies one instruction to the draft the operator is looking at. */
export async function POST(request: Request): Promise<Response> {
  await connection();

  try {
    const body = refineRequestSchema.parse(await readJson(request));
    const result = await getComposeService().refine(body);

    return Response.json({
      subject: result.draft.subject,
      body: result.draft.body,
      questions: result.draft.questions,
      warnings: result.warnings,
      model: result.model,
      costMicros: result.costMicros,
    });
  } catch (error) {
    return handleRouteError(error, "refine failed");
  }
}

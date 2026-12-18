import { connection } from "next/server";
import { getDraftsService } from "@/lib/container";
import { handleRouteError, readJson } from "@/lib/api/respond";
import { z } from "zod";

const editSchema = z.object({
  subject: z.string().max(300).optional(),
  body: z.string().max(200_000).optional(),
});

/**
 * Edits a held message.
 *
 * Editing is not approval: the message keeps its draft status, and the policy
 * engine still gets to see the edited text before anything leaves.
 */
export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  await connection();

  try {
    const { id } = await context.params;
    const body = editSchema.parse(await readJson(request));

    await (await getDraftsService()).edit(id, body);
    return Response.json({ messageId: id });
  } catch (error) {
    return handleRouteError(error, "editing draft failed");
  }
}

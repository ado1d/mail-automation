import { connection } from "next/server";
import { getDraftsService } from "@/lib/container";
import { handleRouteError } from "@/lib/api/respond";

/**
 * Throws a held message away.
 *
 * The message row stays in the table with a `discarded` status: the history
 * shows what was considered and dropped, which matters when the same draft
 * would otherwise reappear every day.
 */
export async function POST(
  _request: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  await connection();

  try {
    const { id } = await context.params;
    await (await getDraftsService()).discard(id);

    return Response.json({ messageId: id, discarded: true });
  } catch (error) {
    return handleRouteError(error, "discarding draft failed");
  }
}

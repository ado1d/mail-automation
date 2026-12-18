import { connection } from "next/server";
import { getDraftsService } from "@/lib/container";
import { handleRouteError, readJsonLimited } from "@/lib/api/respond";
import {
  checkRateLimit,
  rateLimitResponse,
  requestKey,
} from "@/lib/api/rate-limit";
import { z } from "zod";

const editSchema = z
  .object({
    subject: z.string().max(300).optional(),
    body: z.string().max(200_000).optional(),
  })
  .refine((value) => value.subject !== undefined || value.body !== undefined, {
    message: "provide a subject or body to change",
    path: [],
  });

// The Zod body cap counts UTF-16 units (200k), and a multibyte body can be
// several bytes per unit, so the streamed ceiling is ~1 MB to accept the
// largest schema-valid edit while still bounding memory.
const MAX_EDIT_BYTES = 1_000_000;

/**
 * Edits a held message.
 *
 * The message keeps its draft status: editing is not approval, and the policy
 * engine still gets to see the edited text before anything leaves.
 */
export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  await connection();

  const { id } = await context.params;
  const limit = checkRateLimit(
    requestKey(request, `messages-edit-${id}`),
    120,
    60_000,
  );
  if (!limit.allowed) return rateLimitResponse(limit);

  try {
    // readJsonLimited counts the stream as it arrives, so a chunked body that
    // omits content-length is rejected instead of being buffered whole.
    const body = editSchema.parse(
      await readJsonLimited(request, MAX_EDIT_BYTES),
    );

    await (await getDraftsService()).edit(id, body);
    return Response.json({ messageId: id });
  } catch (error) {
    return handleRouteError(error, "editing draft failed");
  }
}

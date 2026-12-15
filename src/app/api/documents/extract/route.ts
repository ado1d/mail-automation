import { z } from "zod";
import { connection } from "next/server";
import { getLlmProvider } from "@/lib/container";
import { handleRouteError, readJson } from "@/lib/api/respond";
import {
  checkRateLimit,
  rateLimitResponse,
  requestKey,
} from "@/lib/api/rate-limit";
import {
  ExtractionFormatError,
  extractRecipients,
} from "@/lib/documents/extract";

const extractSchema = z.object({
  text: z.string().trim().min(1, "the document text is required"),
  filename: z.string().trim().min(1).max(200),
  instruction: z.string().trim().max(2_000).optional(),
});

/**
 * Reads a document and works out who it is addressed to.
 *
 * The model cannot invent a recipient: the schema only holds addresses it
 * found in the text, and one it could not read is reported as invalid rather
 * than dropped, so the operator can fix it by hand.
 */
export async function POST(request: Request): Promise<Response> {
  await connection();

  try {
    const limit = checkRateLimit(
      requestKey(request, "documents-extract"),
      6,
      60_000,
    );
    if (!limit.allowed) return rateLimitResponse(limit);

    const body = extractSchema.parse(await readJson(request));

    let result;
    try {
      result = await extractRecipients(getLlmProvider(), {
        text: body.text,
        filename: body.filename,
        instruction: body.instruction,
      });
    } catch (error) {
      if (error instanceof ExtractionFormatError) {
        return Response.json(
          { error: "The document could not be read into a recipient list." },
          { status: 422 },
        );
      }
      throw error;
    }

    return Response.json({
      extraction: result.extraction,
      model: result.model,
      costMicros: result.costMicros,
    });
  } catch (error) {
    return handleRouteError(error, "extracting recipients failed");
  }
}

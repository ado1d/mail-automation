import { connection } from "next/server";
import { handleRouteError } from "@/lib/api/respond";
import {
  checkRateLimit,
  rateLimitResponse,
  requestKey,
} from "@/lib/api/rate-limit";
import {
  DocumentParseError,
  MAX_DOCUMENT_BYTES,
  parseDocument,
} from "@/lib/documents/parse";

/**
 * Reads an uploaded file and returns its text.
 *
 * The response is the text, not a file id: the document never touches the
 * disk, and the extraction call that follows takes the text directly.
 */
export async function POST(request: Request): Promise<Response> {
  await connection();

  try {
    const limit = checkRateLimit(
      requestKey(request, "documents-upload"),
      6,
      60_000,
    );
    if (!limit.allowed) return rateLimitResponse(limit);

    // A body that is not multipart makes `formData()` throw; that is a bad
    // request, not a server fault, so answer 400 instead of 500.
    let form: FormData;
    try {
      form = await request.formData();
    } catch {
      return Response.json(
        { error: "Attach a file in the `file` field." },
        { status: 400 },
      );
    }

    const file = form.get("file");

    if (!(file instanceof File)) {
      return Response.json(
        { error: "Attach a file in the `file` field." },
        { status: 400 },
      );
    }

    if (file.size === 0) {
      return Response.json({ error: "The file is empty." }, { status: 400 });
    }

    if (file.size > MAX_DOCUMENT_BYTES) {
      return Response.json(
        {
          error: `The file is too large. The limit is ${Math.round(
            MAX_DOCUMENT_BYTES / 1024 / 1024,
          )} MB.`,
        },
        { status: 413 },
      );
    }

    const bytes = Buffer.from(await file.arrayBuffer());

    let parsed;
    try {
      parsed = await parseDocument({ bytes, filename: file.name });
    } catch (error) {
      if (error instanceof DocumentParseError) {
        return Response.json({ error: error.message }, { status: 422 });
      }
      throw error;
    }

    if (!parsed.text.trim()) {
      return Response.json(
        { error: "The document has no readable text." },
        { status: 422 },
      );
    }

    return Response.json({
      filename: parsed.filename,
      kind: parsed.kind,
      text: parsed.text,
    });
  } catch (error) {
    return handleRouteError(error, "reading the document failed");
  }
}

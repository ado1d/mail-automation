import { connection } from "next/server";
import { getComposeService, getEmailWriter } from "@/lib/container";
import { composeRequestSchema } from "@/lib/compose/request";
import { readJson } from "@/lib/api/respond";
import { parseDrafts } from "@/lib/ai/draft-schema";
import { scanContent } from "@/lib/policy/content";
import { createLogger } from "@/lib/logging/logger";

const logger = createLogger("api.compose.stream");

/**
 * Streams a draft as the model writes it.
 *
 * The envelope is still JSON, because the schema still applies — the point of
 * streaming here is that the operator sees the draft forming instead of
 * staring at a spinner for eight seconds. The client accumulates the text and
 * parses it once the stream ends; the `done` event carries the parsed drafts so
 * a client that missed a chunk still gets a usable result.
 */
export async function POST(request: Request): Promise<Response> {
  await connection();

  let body: unknown;
  try {
    body = await readJson(request);
  } catch (error) {
    const message = error instanceof Error ? error.message : "bad request";
    return new Response(sse({ type: "error", error: message }), {
      status: 422,
      headers: streamHeaders(),
    });
  }

  const parsed = composeRequestSchema.safeParse(body);
  if (!parsed.success) {
    return new Response(
      sse({
        type: "error",
        error: parsed.error.issues[0]?.message ?? "invalid request",
      }),
      { status: 422, headers: streamHeaders() },
    );
  }

  const { isReply, ...composeRequest } = parsed.data;

  const encoder = new TextEncoder();

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let text = "";

      try {
        for await (const chunk of getEmailWriter().stream(composeRequest)) {
          text += chunk;
          controller.enqueue(
            encoder.encode(sse({ type: "delta", text: chunk })),
          );
        }

        const drafts = parseDrafts(text, { isReply }).map((draft) => ({
          subject: draft.subject,
          body: draft.body,
          questions: draft.questions,
          warnings: scanContent(draft),
        }));

        const outcome = await getComposeService().generate(composeRequest, {
          isReply,
        });

        controller.enqueue(
          encoder.encode(
            sse({
              type: "done",
              drafts,
              model: outcome.model,
              totalCostMicros: outcome.totalCostMicros,
            }),
          ),
        );
      } catch (error) {
        const message = error instanceof Error ? error.message : "unknown error";
        logger.error("stream failed", { reason: message });
        controller.enqueue(
          encoder.encode(sse({ type: "error", error: message })),
        );
      } finally {
        controller.close();
      }
    },
  });

  return new Response(stream, { headers: streamHeaders() });
}

function streamHeaders(): Record<string, string> {
  return {
    "content-type": "text/event-stream; charset=utf-8",
    "cache-control": "no-cache, no-transform",
    connection: "keep-alive",
    "x-accel-buffering": "no",
  };
}

function sse(payload: Record<string, unknown>): string {
  return `data: ${JSON.stringify(payload)}\n\n`;
}

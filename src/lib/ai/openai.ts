import { DEFAULT_MODEL } from "./cost";
import type { LlmCompletion, LlmCompletionRequest, LlmProvider } from "./types";

const DEFAULT_BASE_URL = "https://api.openai.com/v1";

export class OpenAiError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
    this.name = "OpenAiError";
  }
}

export interface OpenAiProviderConfig {
  apiKey: string;
  model?: string;
  baseUrl?: string;
  /** "low" is enough for drafting and keeps latency down. */
  reasoningEffort?: "none" | "low" | "medium" | "high";
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

interface ResponsesApiBody {
  id?: string;
  status?: string;
  model?: string;
  output?: Array<{
    type?: string;
    content?: Array<{ type?: string; text?: string; refusal?: string }>;
  }>;
  usage?: {
    input_tokens?: number;
    output_tokens?: number;
    input_tokens_details?: { cached_tokens?: number };
  };
  error?: { message?: string; code?: string };
}

/** One frame of the Responses API event stream. */
interface StreamEvent {
  type: string;
  delta?: string;
  error?: { message?: string; code?: string };
}

/**
 * A thin Responses API client.
 *
 * Hand-rolled like the OAuth client: an injected `fetch` keeps the tests
 * offline, and we only need one endpoint. Structured Outputs via
 * `text.format` guarantees the JSON shape, so there is no parsing heuristics
 * to maintain.
 */
export function createOpenAiProvider(
  config: OpenAiProviderConfig,
): LlmProvider {
  const model = config.model || DEFAULT_MODEL;
  const baseUrl = (config.baseUrl ?? DEFAULT_BASE_URL).replace(/\/$/, "");
  const doFetch = config.fetchImpl ?? fetch;

  if (!config.apiKey) {
    throw new OpenAiError(
      "OPENAI_API_KEY is not configured. Add it to .env.local and restart.",
      401,
    );
  }

  return {
    model,

    async complete(request: LlmCompletionRequest): Promise<LlmCompletion> {
      const controller = new AbortController();
      const timeout = setTimeout(
        () => controller.abort(),
        config.timeoutMs ?? 60_000,
      );

      let response: Response;
      try {
        response = await doFetch(`${baseUrl}/responses`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${config.apiKey}`,
          },
          body: JSON.stringify({
            model,
            input: [
              { role: "system", content: request.system },
              { role: "user", content: request.user },
            ],
            reasoning: { effort: config.reasoningEffort ?? "low" },
            max_output_tokens: request.maxOutputTokens ?? 2_000,
            text: {
              format: {
                type: "json_schema",
                name: request.schemaName,
                strict: true,
                schema: request.schema,
              },
            },
          }),
          signal: controller.signal,
        });
      } catch (error) {
        const reason = error instanceof Error ? error.message : "network error";
        throw new OpenAiError(`could not reach OpenAI: ${reason}`, 503);
      } finally {
        clearTimeout(timeout);
      }

      const body = (await response.json().catch(() => null)) as
        | ResponsesApiBody
        | null;

      if (!response.ok) {
        // The provider's message can name the key's last characters; keep our
        // own message short and leave the detail in the log line only.
        const detail = body?.error?.code ?? body?.error?.message ?? "no detail";
        throw new OpenAiError(
          `OpenAI returned ${response.status} (${detail})`,
          response.status,
        );
      }

      if (!body) {
        throw new OpenAiError("OpenAI returned an empty body", 502);
      }

      const text = extractText(body);
      if (!text) {
        throw new OpenAiError(
          body.status === "incomplete"
            ? "OpenAI stopped before finishing the draft"
            : "OpenAI returned no text",
          502,
        );
      }

      return {
        text,
        model: body.model ?? model,
        usage: {
          inputTokens: body.usage?.input_tokens ?? 0,
          outputTokens: body.usage?.output_tokens ?? 0,
          cachedInputTokens: body.usage?.input_tokens_details?.cached_tokens ?? 0,
        },
      };
    },

    async *stream(request: LlmCompletionRequest): AsyncIterable<string> {
      const controller = new AbortController();
      const timeout = setTimeout(
        () => controller.abort(),
        config.timeoutMs ?? 60_000,
      );

      let response: Response;
      try {
        response = await doFetch(`${baseUrl}/responses`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${config.apiKey}`,
            accept: "text/event-stream",
          },
          body: JSON.stringify({
            model,
            input: [
              { role: "system", content: request.system },
              { role: "user", content: request.user },
            ],
            reasoning: { effort: config.reasoningEffort ?? "low" },
            max_output_tokens: request.maxOutputTokens ?? 2_000,
            stream: true,
            text: {
              format: {
                type: "json_schema",
                name: request.schemaName,
                strict: true,
                schema: request.schema,
              },
            },
          }),
          signal: controller.signal,
        });
      } catch (error) {
        const reason = error instanceof Error ? error.message : "network error";
        throw new OpenAiError(`could not reach OpenAI: ${reason}`, 503);
      } finally {
        clearTimeout(timeout);
      }

      if (!response.ok) {
        const body = (await response.json().catch(() => null)) as
          | ResponsesApiBody
          | null;
        const detail = body?.error?.code ?? body?.error?.message ?? "no detail";
        throw new OpenAiError(
          `OpenAI returned ${response.status} (${detail})`,
          response.status,
        );
      }

      if (!response.body) {
        throw new OpenAiError("OpenAI returned an empty stream", 502);
      }

      yield* readEventStream(response.body);
    },
  };
}

/**
 * Reads a `text/event-stream` and yields the text deltas.
 *
 * The Responses API sends one JSON object per `data:` line. Only two event
 * types matter here: `response.output_text.delta` carries the text, and
 * `response.failed` carries the reason the stream ended early. Everything else
 * is bookkeeping and is skipped.
 */
export async function* readEventStream(
  body: ReadableStream<Uint8Array>,
): AsyncIterable<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;

      buffer += decoder.decode(value, { stream: true });

      let newline = buffer.indexOf("\n");
      while (newline !== -1) {
        const line = buffer.slice(0, newline).replace(/\r$/, "");
        buffer = buffer.slice(newline + 1);
        newline = buffer.indexOf("\n");

        if (!line.startsWith("data:")) continue;

        const payload = line.slice(5).trim();
        if (!payload || payload === "[DONE]") continue;

        let event: StreamEvent;
        try {
          event = JSON.parse(payload) as StreamEvent;
        } catch {
          // A malformed frame is not worth failing the whole draft over; the
          // completion event will report the real problem if there is one.
          continue;
        }

        if (event.type === "response.output_text.delta" && event.delta) {
          yield event.delta;
        } else if (event.type === "response.failed") {
          throw new OpenAiError(
            event.error?.message ?? "OpenAI stopped mid-stream",
            502,
          );
        }
      }
    }
  } finally {
    reader.releaseLock();
  }
}

function extractText(body: ResponsesApiBody): string {
  const parts: string[] = [];

  for (const item of body.output ?? []) {
    if (item.type !== "message") continue;
    for (const content of item.content ?? []) {
      if (content.type === "output_text" && content.text) parts.push(content.text);
      if (content.type === "refusal") {
        throw new OpenAiError(
          `the model refused this request: ${content.refusal ?? "no reason given"}`,
          422,
        );
      }
    }
  }

  return parts.join("").trim();
}

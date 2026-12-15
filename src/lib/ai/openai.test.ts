import { describe, expect, it, vi } from "vitest";
import { createOpenAiProvider, OpenAiError } from "./openai";

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function completionBody(overrides: Record<string, unknown> = {}) {
  return {
    id: "resp_1",
    status: "completed",
    model: "gpt-6-luna",
    output: [
      {
        type: "reasoning",
        content: [],
      },
      {
        type: "message",
        content: [{ type: "output_text", text: '{"drafts":[]}' }],
      },
    ],
    usage: {
      input_tokens: 1200,
      output_tokens: 300,
      input_tokens_details: { cached_tokens: 800 },
    },
    ...overrides,
  };
}

const request = {
  system: "system prompt",
  user: "user prompt",
  schemaName: "email_drafts",
  schema: { type: "object", properties: {}, required: [], additionalProperties: false },
};

function provider(fetchImpl: typeof fetch) {
  return createOpenAiProvider({
    apiKey: "sk-test-secret-value",
    fetchImpl,
    timeoutMs: 50,
  });
}

describe("OpenAI provider", () => {
  it("defaults to gpt-6-luna", () => {
    expect(provider(vi.fn()).model).toBe("gpt-6-luna");
  });

  it("refuses to build without an API key", () => {
    expect(() =>
      createOpenAiProvider({ apiKey: "", fetchImpl: vi.fn() }),
    ).toThrow(/OPENAI_API_KEY/);
  });

  it("posts the prompt and the strict schema", async () => {
    const fetchImpl = vi.fn(async () => jsonResponse(completionBody()));
    await provider(fetchImpl as unknown as typeof fetch).complete(request);

    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://api.openai.com/v1/responses");

    const body = JSON.parse(String(init.body));
    expect(body.model).toBe("gpt-6-luna");
    expect(body.input).toEqual([
      { role: "system", content: "system prompt" },
      { role: "user", content: "user prompt" },
    ]);
    expect(body.text.format).toMatchObject({
      type: "json_schema",
      name: "email_drafts",
      strict: true,
    });
    expect(body.reasoning).toEqual({ effort: "low" });
  });

  it("authenticates with the bearer token and never in the URL", async () => {
    const fetchImpl = vi.fn(async () => jsonResponse(completionBody()));
    await provider(fetchImpl as unknown as typeof fetch).complete(request);

    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).not.toContain("sk-test");
    expect((init.headers as Record<string, string>).authorization).toBe(
      "Bearer sk-test-secret-value",
    );
  });

  it("extracts the text and the usage, including cached tokens", async () => {
    const result = await provider(
      vi.fn(async () => jsonResponse(completionBody())) as unknown as typeof fetch,
    ).complete(request);

    expect(result.text).toBe('{"drafts":[]}');
    expect(result.model).toBe("gpt-6-luna");
    expect(result.usage).toEqual({
      inputTokens: 1200,
      outputTokens: 300,
      cachedInputTokens: 800,
    });
  });

  it("reports a provider error with the status but not the key", async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse({ error: { code: "invalid_api_key" } }, 401),
    );

    await expect(
      provider(fetchImpl as unknown as typeof fetch).complete(request),
    ).rejects.toThrow(/401 \(invalid_api_key\)/);

    try {
      await provider(fetchImpl as unknown as typeof fetch).complete(request);
    } catch (error) {
      expect((error as OpenAiError).status).toBe(401);
      expect((error as Error).message).not.toContain("sk-test-secret-value");
    }
  });

  it("turns a refusal into an error", async () => {
    const body = completionBody({
      output: [
        {
          type: "message",
          content: [{ type: "refusal", refusal: "I cannot help with that." }],
        },
      ],
    });

    await expect(
      provider(vi.fn(async () => jsonResponse(body)) as unknown as typeof fetch).complete(
        request,
      ),
    ).rejects.toThrow(/refused/i);
  });

  it("reports an incomplete response instead of returning half a draft", async () => {
    const body = completionBody({ status: "incomplete", output: [] });

    await expect(
      provider(vi.fn(async () => jsonResponse(body)) as unknown as typeof fetch).complete(
        request,
      ),
    ).rejects.toThrow(/stopped before finishing/i);
  });

  it("surfaces a network failure as a 503", async () => {
    const fetchImpl = vi.fn(async () => {
      throw new Error("ECONNREFUSED");
    });

    await expect(
      provider(fetchImpl as unknown as typeof fetch).complete(request),
    ).rejects.toThrow(/could not reach OpenAI: ECONNREFUSED/);
  });

  it("survives a body that is not JSON", async () => {
    const fetchImpl = vi.fn(
      async () => new Response("<html>bad gateway</html>", { status: 502 }),
    );

    await expect(
      provider(fetchImpl as unknown as typeof fetch).complete(request),
    ).rejects.toThrow(/502/);
  });
});

/** Builds a `text/event-stream` response from raw SSE frames. */
function eventStreamResponse(frames: string[], status = 200) {
  const body = frames.map((frame) => `${frame}\n\n`).join("");

  return new Response(body, {
    status,
    headers: { "content-type": "text/event-stream" },
  });
}

/** Drains a provider's stream and returns the concatenated text. */
async function collect(
  iterable: AsyncIterable<string>,
): Promise<string> {
  const chunks: string[] = [];
  for await (const chunk of iterable) chunks.push(chunk);
  return chunks.join("");
}

describe("OpenAI provider — streaming", () => {
  it("yields the text deltas as they arrive", async () => {
    const fetchImpl = vi.fn(async () =>
      eventStreamResponse([
        'data: {"type":"response.output_text.delta","delta":"{\\"drafts\\":"}',
        'data: {"type":"response.output_text.delta","delta":"[]}"}',
        "data: [DONE]",
      ]),
    );

    const text = await collect(
      provider(fetchImpl as unknown as typeof fetch).stream!(request),
    );

    expect(text).toBe('{"drafts":[]}');
  });

  it("asks the API for a stream", async () => {
    const fetchImpl = vi.fn(async () => eventStreamResponse(["data: [DONE]"]));

    await collect(provider(fetchImpl as unknown as typeof fetch).stream!(request));

    const [, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    const body = JSON.parse(String(init.body));
    expect(body.stream).toBe(true);
    expect((init.headers as Record<string, string>).accept).toBe(
      "text/event-stream",
    );
  });

  it("skips frames it does not understand", async () => {
    const fetchImpl = vi.fn(async () =>
      eventStreamResponse([
        'data: {"type":"response.created"}',
        "data: not json at all",
        'data: {"type":"response.output_text.delta","delta":"hello"}',
        "data: [DONE]",
      ]),
    );

    const text = await collect(
      provider(fetchImpl as unknown as typeof fetch).stream!(request),
    );

    expect(text).toBe("hello");
  });

  it("turns a failed stream into an error", async () => {
    const fetchImpl = vi.fn(async () =>
      eventStreamResponse([
        'data: {"type":"response.failed","error":{"message":"the model stopped"}}',
      ]),
    );

    await expect(
      collect(provider(fetchImpl as unknown as typeof fetch).stream!(request)),
    ).rejects.toThrow(/the model stopped/);
  });

  it("reports a non-OK stream response with its status", async () => {
    const fetchImpl = vi.fn(async () =>
      eventStreamResponse(['data: {"error":{"code":"invalid_api_key"}}'], 401),
    );

    await expect(
      collect(provider(fetchImpl as unknown as typeof fetch).stream!(request)),
    ).rejects.toThrow(/401/);
  });
});

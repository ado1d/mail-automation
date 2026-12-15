import { describe, expect, it, vi } from "vitest";
import type { LlmCompletion, LlmCompletionRequest, LlmProvider } from "./types";
import { createEmailWriter } from "./writer";

function provider(
  reply: string,
  usage = { inputTokens: 1_000, outputTokens: 250 },
): LlmProvider & { calls: LlmCompletionRequest[] } {
  const calls: LlmCompletionRequest[] = [];

  return {
    model: "gpt-6-luna",
    calls,
    async complete(request: LlmCompletionRequest): Promise<LlmCompletion> {
      calls.push(request);
      return { text: reply, usage, model: "gpt-6-luna" };
    },
  };
}

function envelope(...drafts: Array<[string, string]>) {
  return JSON.stringify({
    drafts: drafts.map(([subject, body]) => ({ subject, body, questions: [] })),
  });
}

describe("email writer — generate", () => {
  it("returns one validated draft", async () => {
    const writer = createEmailWriter(provider(envelope(["Invoice 42", "Due Friday."])));
    const [result] = await writer.generate({ prompt: "follow up on invoice 42" });

    expect(result.draft).toEqual({
      subject: "Invoice 42",
      body: "Due Friday.",
      questions: [],
    });
  });

  it("returns every variation it was given", async () => {
    const writer = createEmailWriter(
      provider(envelope(["A", "Body A"], ["B", "Body B"], ["C", "Body C"])),
    );
    const results = await writer.generate({ prompt: "nudge", variations: 3 });

    expect(results.map((r) => r.draft.subject)).toEqual(["A", "B", "C"]);
  });

  it("records the model, tokens and cost", async () => {
    const writer = createEmailWriter(
      provider(envelope(["A", "B"]), { inputTokens: 2_000, outputTokens: 500 }),
    );
    const [result] = await writer.generate({ prompt: "nudge" });

    expect(result.model).toBe("gpt-6-luna");
    expect(result.usage).toEqual({ inputTokens: 2_000, outputTokens: 500 });
    expect(result.costMicros).toBe(450);
  });

  it("sends the tone, length and grounding to the model", async () => {
    const fake = provider(envelope(["A", "B"]));
    await createEmailWriter(fake).generate({
      prompt: "reply about the contract",
      tone: "formal",
      length: "short",
      grounding: {
        contact: { name: "Sam", email: "sam@acme.com" },
        facts: "The contract ends on 1 May.",
      },
    });

    const [request] = fake.calls;
    expect(request.user).toMatch(/Tone: formal/);
    expect(request.user).toMatch(/under 80 words/);
    expect(request.user).toContain("Sam <sam@acme.com>");
    expect(request.user).toContain("The contract ends on 1 May.");
  });

  it("marks the reply case so a Re: subject survives", async () => {
    const writer = createEmailWriter(provider(envelope(["Re: Invoice 42", "B"])));
    const [result] = await writer.generate(
      { prompt: "answer the question" },
      { isReply: true },
    );

    expect(result.draft.subject).toBe("Re: Invoice 42");
  });

  it("scales the output budget with the request", async () => {
    const fake = provider(envelope(["A", "B"]));
    const writer = createEmailWriter(fake);

    await writer.generate({ prompt: "one", length: "short" });
    await writer.generate({ prompt: "three", length: "detailed", variations: 3 });

    const [small, large] = fake.calls;
    expect(large.maxOutputTokens ?? 0).toBeGreaterThan(small.maxOutputTokens ?? 0);
    expect(large.maxOutputTokens ?? 0).toBeLessThanOrEqual(4_000);
  });

  it("propagates a malformed response instead of guessing", async () => {
    const writer = createEmailWriter(provider('{"nope":true}'));

    await expect(writer.generate({ prompt: "x" })).rejects.toThrow(
      /unexpected shape/i,
    );
  });
});

describe("email writer — refine", () => {
  it("puts the current draft in the prompt", async () => {
    const fake = provider(envelope(["Invoice 42", "Shorter now."]));
    await createEmailWriter(fake).refine({
      draft: { subject: "Invoice 42", body: "A long body that needs to shrink." },
      instruction: "make it shorter",
    });

    const [request] = fake.calls;
    expect(request.user).toContain("<current-draft>");
    expect(request.user).toContain("A long body that needs to shrink.");
    expect(request.user).toContain("make it shorter");
    expect(request.user).toMatch(/keep every fact/i);
  });

  it("returns a single draft, not a list", async () => {
    const writer = createEmailWriter(
      provider(envelope(["A", "One"], ["B", "Two"])),
    );
    const result = await writer.refine({
      draft: { subject: "A", body: "Body" },
      instruction: "tighten",
    });

    expect(result.draft.body).toBe("One");
  });

  it("rejects an empty instruction", async () => {
    const writer = createEmailWriter(provider(envelope(["A", "B"])));
    await expect(
      writer.refine({ draft: { subject: "A", body: "B" }, instruction: "  " }),
    ).rejects.toThrow(/instruction/i);
  });

  it("keeps the grounding when refining", async () => {
    const fake = provider(envelope(["A", "B"]));
    await createEmailWriter(fake).refine({
      draft: { subject: "A", body: "B" },
      instruction: "add the deadline",
      grounding: { facts: "Due 1 May." },
    });

    expect(fake.calls[0].user).toContain("Due 1 May.");
  });
});

describe("email writer — provider seam", () => {
  it("asks for the same schema name every time", async () => {
    const fake = provider(envelope(["A", "B"]));
    const writer = createEmailWriter(fake);

    await writer.generate({ prompt: "x" });
    await writer.refine({ draft: { subject: "A", body: "B" }, instruction: "y" });

    expect(fake.calls.map((call) => call.schemaName)).toEqual([
      "email_drafts",
      "email_drafts",
    ]);
  });

  it("reuses one system prompt across calls so the cache can hit", async () => {
    const fake = provider(envelope(["A", "B"]));
    const writer = createEmailWriter(fake);

    await writer.generate({ prompt: "x" });
    await writer.generate({ prompt: "y" });

    expect(fake.calls[0].system).toBe(fake.calls[1].system);
  });

  it("does not call the provider when the instruction is empty", async () => {
    const complete = vi.fn();
    const writer = createEmailWriter({ model: "gpt-6-luna", complete });

    await expect(writer.generate({ prompt: "   " })).rejects.toThrow(
      /instruction/i,
    );
    expect(complete).not.toHaveBeenCalled();
  });
});

describe("email writer — streaming", () => {
  it("streams the draft text when the provider can", async () => {
    const fake: LlmProvider = {
      model: "gpt-6-luna",
      async complete() {
        throw new Error("complete should not be used when streaming");
      },
      async *stream() {
        yield '{"drafts":[';
        yield '{"subject":"A","body":"B","questions":[]}]}';
      },
    };

    const chunks: string[] = [];
    for await (const chunk of createEmailWriter(fake).stream({
      prompt: "follow up",
    })) {
      chunks.push(chunk);
    }

    expect(chunks.join("")).toContain('"subject":"A"');
  });

  it("falls back to one chunk when the provider cannot stream", async () => {
    const fake = provider(envelope(["A", "B"]));

    const chunks: string[] = [];
    for await (const chunk of createEmailWriter(fake).stream({
      prompt: "follow up",
    })) {
      chunks.push(chunk);
    }

    expect(chunks).toHaveLength(1);
    expect(chunks[0]).toContain('"subject":"A"');
  });

  it("sends the same prompt and schema as a normal generation", async () => {
    const fake = provider(envelope(["A", "B"]));
    const writer = createEmailWriter(fake);

    for await (const _chunk of writer.stream({
      prompt: "reply about the contract",
      tone: "formal",
      grounding: { contact: { name: "Sam", email: "sam@acme.com" } },
    })) {
      // Drain.
    }

    const [request] = fake.calls;
    expect(request.schemaName).toBe("email_drafts");
    expect(request.user).toMatch(/Tone: formal/);
    expect(request.user).toContain("Sam <sam@acme.com>");
  });
});

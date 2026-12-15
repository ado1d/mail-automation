import { describe, expect, it } from "vitest";
import {
  composeRequestSchema,
  fieldErrors,
  refineRequestSchema,
  savePromptSchema,
  sendRequestSchema,
} from "./request";

describe("composeRequestSchema", () => {
  it("accepts the minimum request", () => {
    const parsed = composeRequestSchema.parse({ prompt: "follow up" });
    expect(parsed.prompt).toBe("follow up");
    expect(parsed.variations).toBeUndefined();
  });

  it("accepts every control", () => {
    const parsed = composeRequestSchema.parse({
      prompt: "x",
      tone: "warm",
      length: "detailed",
      language: "French",
      signOff: "— Sam",
      variations: 3,
      isReply: true,
    });
    expect(parsed).toMatchObject({ tone: "warm", variations: 3, isReply: true });
  });

  it("rejects an empty prompt", () => {
    expect(composeRequestSchema.safeParse({ prompt: "  " }).success).toBe(false);
  });

  it("rejects an unknown tone", () => {
    expect(
      composeRequestSchema.safeParse({ prompt: "x", tone: "sarcastic" }).success,
    ).toBe(false);
  });

  it("rejects more than three variations", () => {
    expect(
      composeRequestSchema.safeParse({ prompt: "x", variations: 4 }).success,
    ).toBe(false);
  });

  it("rejects an enormous prompt", () => {
    expect(
      composeRequestSchema.safeParse({ prompt: "x".repeat(9_000) }).success,
    ).toBe(false);
  });

  it("accepts all four kinds of grounding", () => {
    const parsed = composeRequestSchema.parse({
      prompt: "x",
      grounding: {
        contact: { name: "Sam", email: "sam@acme.com" },
        thread: { subject: "Invoice", messages: [{ from: "sam@acme.com", body: "hi" }] },
        file: { name: "contract.pdf", text: "terms" },
        facts: "net 30",
      },
    });
    expect(parsed.grounding?.thread?.messages).toHaveLength(1);
  });

  it("rejects a thread with too many messages", () => {
    const messages = Array.from({ length: 51 }, () => ({ from: "a@b.com", body: "x" }));
    expect(
      composeRequestSchema.safeParse({ prompt: "x", grounding: { thread: { messages } } })
        .success,
    ).toBe(false);
  });

  it("rejects a file without a name", () => {
    expect(
      composeRequestSchema.safeParse({
        prompt: "x",
        grounding: { file: { name: "  ", text: "abc" } },
      }).success,
    ).toBe(false);
  });
});

describe("refineRequestSchema", () => {
  it("accepts a draft and an instruction", () => {
    const parsed = refineRequestSchema.parse({
      draft: { subject: "Invoice", body: "Body" },
      instruction: "shorter",
    });
    expect(parsed.instruction).toBe("shorter");
  });

  it("rejects an empty instruction", () => {
    expect(
      refineRequestSchema.safeParse({
        draft: { subject: "S", body: "B" },
        instruction: "",
      }).success,
    ).toBe(false);
  });

  it("rejects an empty draft body", () => {
    expect(
      refineRequestSchema.safeParse({
        draft: { subject: "S", body: "" },
        instruction: "shorter",
      }).success,
    ).toBe(false);
  });
});

describe("savePromptSchema", () => {
  it("accepts a name, text and defaults", () => {
    expect(
      savePromptSchema.parse({
        name: "Unpaid invoice",
        promptText: "Follow up about invoice {{number}}",
        defaults: { tone: "direct", length: "short" },
      }).defaults?.tone,
    ).toBe("direct");
  });

  it("rejects an empty name", () => {
    expect(
      savePromptSchema.safeParse({ name: " ", promptText: "x" }).success,
    ).toBe(false);
  });
});

describe("sendRequestSchema", () => {
  it("accepts the minimum send", () => {
    expect(
      sendRequestSchema.parse({ to: ["a@acme.com"], subject: "S", body: "B" }).to,
    ).toEqual(["a@acme.com"]);
  });

  it("rejects a negative cost", () => {
    expect(
      sendRequestSchema.safeParse({
        to: ["a@acme.com"],
        subject: "S",
        body: "B",
        costMicros: -1,
      }).success,
    ).toBe(false);
  });

  it("rejects an unknown source", () => {
    expect(
      sendRequestSchema.safeParse({
        to: ["a@acme.com"],
        subject: "S",
        body: "B",
        source: "magic",
      }).success,
    ).toBe(false);
  });
});

describe("fieldErrors", () => {
  it("keeps the first message per field", () => {
    const result = composeRequestSchema.safeParse({ prompt: "" });
    expect(result.success).toBe(false);
    if (result.success) return;

    const errors = fieldErrors(result.error);
    expect(Object.keys(errors)).toEqual(["prompt"]);
    expect(errors.prompt).toMatch(/instruction is required/);
  });
});

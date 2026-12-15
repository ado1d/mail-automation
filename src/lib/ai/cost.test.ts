import { describe, expect, it } from "vitest";
import { costMicros, priceFor } from "./cost";

describe("model pricing", () => {
  it("knows the price of the models we ship with", () => {
    expect(priceFor("gpt-6-luna")).toEqual({
      input: 0.1,
      cachedInput: 0.01,
      output: 0.5,
    });
  });

  it("falls back to the default model for an unknown id", () => {
    expect(priceFor("some-future-model")).toEqual(priceFor("gpt-6-luna"));
  });
});

describe("costMicros", () => {
  it("prices input and output at micro-dollar precision", () => {
    // 2000 input × $0.10/1M + 500 output × $0.50/1M = $0.00045
    expect(
      costMicros("gpt-6-luna", { inputTokens: 2000, outputTokens: 500 }),
    ).toBe(450);
  });

  it("charges cached input at a tenth of the uncached rate", () => {
    expect(
      costMicros("gpt-6-luna", {
        inputTokens: 2000,
        outputTokens: 500,
        cachedInputTokens: 1000,
      }),
    ).toBe(360);
  });

  it("is zero for an empty usage record", () => {
    expect(costMicros("gpt-6-luna", { inputTokens: 0, outputTokens: 0 })).toBe(0);
  });

  it("never bills more cached tokens than were sent", () => {
    const clamped = costMicros("gpt-6-luna", {
      inputTokens: 100,
      outputTokens: 0,
      cachedInputTokens: 5000,
    });
    const allCached = costMicros("gpt-6-luna", {
      inputTokens: 100,
      outputTokens: 0,
      cachedInputTokens: 100,
    });

    expect(clamped).toBe(allCached);
  });

  it("rejects a negative token count", () => {
    expect(() =>
      costMicros("gpt-6-luna", { inputTokens: -1, outputTokens: 0 }),
    ).toThrow(/negative/i);
  });
});

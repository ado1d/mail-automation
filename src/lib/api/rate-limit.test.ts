import { beforeEach, describe, expect, it } from "vitest";
import {
  checkRateLimit,
  rateLimitResponse,
  requestKey,
  resetRateLimitsForTests,
} from "./rate-limit";

beforeEach(() => {
  resetRateLimitsForTests();
});

describe("checkRateLimit", () => {
  it("allows a request under the limit", () => {
    const result = checkRateLimit("k", 3, 60_000, 1_000);
    expect(result.allowed).toBe(true);
    expect(result.remaining).toBe(2);
  });

  it("blocks once the limit is reached", () => {
    const now = 1_000;
    checkRateLimit("k", 2, 60_000, now);
    checkRateLimit("k", 2, 60_000, now);

    const result = checkRateLimit("k", 2, 60_000, now);
    expect(result.allowed).toBe(false);
    expect(result.remaining).toBe(0);
  });

  it("keeps separate budgets per key", () => {
    checkRateLimit("a", 1, 60_000, 1_000);
    expect(checkRateLimit("b", 1, 60_000, 1_000).allowed).toBe(true);
  });

  it("lets a hit slide out of the window", () => {
    const first = 1_000;
    checkRateLimit("k", 1, 60_000, first);

    // Still inside the window.
    expect(checkRateLimit("k", 1, 60_000, first + 30_000).allowed).toBe(false);

    // The window has passed, so the budget is back.
    expect(
      checkRateLimit("k", 1, 60_000, first + 120_000).allowed,
    ).toBe(true);
  });

  it("allows everything when the limit is zero", () => {
    const result = checkRateLimit("k", 0, 60_000, 1_000);
    expect(result.allowed).toBe(true);
  });

  it("reports when the window resets", () => {
    const result = checkRateLimit("k", 5, 60_000, 1_000);
    expect(result.resetAt).toBe(61_000);
  });
});

describe("rateLimitResponse", () => {
  it("returns 429 with a retry hint", () => {
    const response = rateLimitResponse({
      allowed: false,
      remaining: 0,
      resetAt: Date.now() + 5_000,
    });

    expect(response.status).toBe(429);
    expect(response.headers.get("Retry-After")).toBeTruthy();
    expect(response.headers.get("X-RateLimit-Remaining")).toBe("0");
  });

  it("explains itself in the body", async () => {
    const response = rateLimitResponse({
      allowed: false,
      remaining: 0,
      resetAt: Date.now() + 1_000,
    });

    const body = (await response.json()) as { error: string };
    expect(body.error).toMatch(/too many requests/i);
  });
});

describe("requestKey", () => {
  it("separates scopes", () => {
    const request = new Request("http://localhost:3100/api/compose");
    expect(requestKey(request, "compose")).not.toBe(
      requestKey(request, "send"),
    );
  });

  it("separates paths", () => {
    const a = new Request("http://localhost:3100/api/compose");
    const b = new Request("http://localhost:3100/api/prompts");
    expect(requestKey(a, "x")).not.toBe(requestKey(b, "x"));
  });

  it("is stable for the same request", () => {
    const request = new Request("http://localhost:3100/api/compose");
    expect(requestKey(request, "compose")).toBe(
      requestKey(request, "compose"),
    );
  });
});

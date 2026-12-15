import { describe, expect, it } from "vitest";
import { buildIdempotencyKey } from "./idempotency";

const base = {
  accountId: "acc-1",
  to: ["client@acme.com"],
  subject: "Invoice 42",
  day: new Date("2026-03-01T10:00:00Z"),
};

describe("buildIdempotencyKey", () => {
  it("is deterministic", () => {
    expect(buildIdempotencyKey(base)).toBe(buildIdempotencyKey({ ...base }));
  });

  it("ignores recipient order, case and duplicates", () => {
    const a = buildIdempotencyKey({
      ...base,
      to: ["b@acme.com", "a@acme.com"],
    });
    const b = buildIdempotencyKey({
      ...base,
      to: ["a@acme.com", " B@acme.com", "a@acme.com"],
    });
    expect(a).toBe(b);
  });

  it("changes with the account", () => {
    expect(buildIdempotencyKey({ ...base, accountId: "acc-2" })).not.toBe(
      buildIdempotencyKey(base),
    );
  });

  it("changes with the subject", () => {
    expect(buildIdempotencyKey({ ...base, subject: "Invoice 43" })).not.toBe(
      buildIdempotencyKey(base),
    );
  });

  it("changes with the recipients", () => {
    expect(buildIdempotencyKey({ ...base, to: ["other@acme.com"] })).not.toBe(
      buildIdempotencyKey(base),
    );
  });

  it("changes with the day, so the same note can be resent tomorrow", () => {
    expect(
      buildIdempotencyKey({ ...base, day: new Date("2026-03-02T01:00:00Z") }),
    ).not.toBe(buildIdempotencyKey(base));
  });

  it("is a stable hex digest", () => {
    expect(buildIdempotencyKey(base)).toMatch(/^[0-9a-f]{64}$/);
  });
});

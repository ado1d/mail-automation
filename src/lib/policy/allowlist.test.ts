import { describe, expect, it } from "vitest";
import { isAllowlisted, normalizeAddress, parseAllowPattern } from "./allowlist";

describe("normalizeAddress", () => {
  it("trims and lowercases", () => {
    expect(normalizeAddress("  Client@ACME.com ")).toBe("client@acme.com");
  });
});

describe("parseAllowPattern", () => {
  it("accepts a bare domain", () => {
    expect(parseAllowPattern({ pattern: " ACME.com ", mode: "domain" })).toEqual({
      pattern: "acme.com",
      mode: "domain",
    });
  });

  it("accepts an exact address", () => {
    expect(
      parseAllowPattern({ pattern: "Boss@Acme.com", mode: "exact" }),
    ).toEqual({ pattern: "boss@acme.com", mode: "exact" });
  });

  it("rejects a domain that contains an @", () => {
    expect(() => parseAllowPattern({ pattern: "a@b.com", mode: "domain" })).toThrow(
      /domain/i,
    );
  });

  it("rejects an exact rule that is not an address", () => {
    expect(() => parseAllowPattern({ pattern: "acme.com", mode: "exact" })).toThrow(
      /address/i,
    );
  });

  it("rejects an empty pattern", () => {
    expect(() => parseAllowPattern({ pattern: "   ", mode: "domain" })).toThrow(
      /empty/i,
    );
  });
});

describe("isAllowlisted", () => {
  const rules = [
    { pattern: "boss@acme.com", mode: "exact" as const },
    { pattern: "acme.com", mode: "domain" as const },
  ];

  it("matches an exact address case-insensitively", () => {
    expect(isAllowlisted("BOSS@acme.com", rules)).toBe(true);
  });

  it("matches any address on an allowed domain", () => {
    expect(isAllowlisted("anyone@acme.com", rules)).toBe(true);
  });

  it("does not match a subdomain of an allowed domain", () => {
    // Subdomains are separate tenants in most organisations; require an
    // explicit rule rather than inheriting trust downward.
    expect(isAllowlisted("someone@mail.acme.com", rules)).toBe(false);
  });

  it("does not match a lookalike domain", () => {
    expect(isAllowlisted("someone@notacme.com", rules)).toBe(false);
    expect(isAllowlisted("someone@acme.com.evil.net", rules)).toBe(false);
  });

  it("returns false when there are no rules", () => {
    expect(isAllowlisted("boss@acme.com", [])).toBe(false);
  });

  it("returns false for a malformed address", () => {
    expect(isAllowlisted("not-an-address", rules)).toBe(false);
  });
});

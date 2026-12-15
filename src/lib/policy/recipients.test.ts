import { describe, expect, it } from "vitest";
import { normalizeRecipients } from "./recipients";

describe("normalizeRecipients", () => {
  it("returns valid addresses lowercased and trimmed", () => {
    expect(normalizeRecipients([" Client@Acme.com "])).toEqual({
      valid: ["client@acme.com"],
      invalid: [],
    });
  });

  it("drops duplicates that differ only by case", () => {
    expect(
      normalizeRecipients(["A@acme.com", "a@acme.com", " b@acme.com "]).valid,
    ).toEqual(["a@acme.com", "b@acme.com"]);
  });

  it("separates malformed addresses instead of throwing", () => {
    const result = normalizeRecipients(["ok@acme.com", "nope", "a@b", ""]);
    expect(result.valid).toEqual(["ok@acme.com"]);
    expect(result.invalid).toEqual(["nope", "a@b", ""]);
  });

  it("rejects addresses carrying CR or LF", () => {
    const result = normalizeRecipients(["ok@acme.com\r\nBcc: evil@x.com"]);
    expect(result.valid).toEqual([]);
    expect(result.invalid).toHaveLength(1);
  });

  it("accepts plus addressing and subdomains", () => {
    expect(
      normalizeRecipients(["team+ops@mail.acme.co.uk"]).valid,
    ).toEqual(["team+ops@mail.acme.co.uk"]);
  });
});

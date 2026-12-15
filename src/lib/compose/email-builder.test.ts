import { describe, expect, it } from "vitest";
import { buildOutboundEmail, EmailValidationError } from "./email-builder";

const minimal = {
  to: ["client@acme.com"],
  subject: "Invoice 42",
  body: "Hi Sam, invoice 42 is attached.",
};

describe("buildOutboundEmail", () => {
  it("builds a message from the minimum fields", () => {
    expect(buildOutboundEmail(minimal)).toEqual({
      to: ["client@acme.com"],
      cc: [],
      bcc: [],
      subject: "Invoice 42",
      body: "Hi Sam, invoice 42 is attached.",
      threadId: undefined,
      inReplyTo: undefined,
      references: undefined,
    });
  });

  it("normalises and de-duplicates addresses", () => {
    const email = buildOutboundEmail({
      ...minimal,
      to: [" Client@Acme.com ", "client@acme.com", "second@acme.com"],
    });
    expect(email.to).toEqual(["client@acme.com", "second@acme.com"]);
  });

  it("drops an address from cc that is already in to", () => {
    const email = buildOutboundEmail({
      ...minimal,
      cc: ["client@acme.com", "copy@acme.com"],
    });
    expect(email.cc).toEqual(["copy@acme.com"]);
  });

  it("drops an address from bcc that is already in to or cc", () => {
    const email = buildOutboundEmail({
      ...minimal,
      cc: ["copy@acme.com"],
      bcc: ["client@acme.com", "copy@acme.com", "quiet@acme.com"],
    });
    expect(email.bcc).toEqual(["quiet@acme.com"]);
  });

  it("ignores a blank cc entry", () => {
    expect(buildOutboundEmail({ ...minimal, cc: [""] }).cc).toEqual([]);
  });

  it("rejects a message with no recipient", () => {
    expect(() => buildOutboundEmail({ ...minimal, to: [] })).toThrow(
      EmailValidationError,
    );
  });

  it("rejects an invalid address and names it", () => {
    try {
      buildOutboundEmail({ ...minimal, to: ["not-an-address"] });
      throw new Error("should have thrown");
    } catch (error) {
      expect(error).toBeInstanceOf(EmailValidationError);
      expect((error as EmailValidationError).issues.join(" ")).toContain(
        "not-an-address",
      );
    }
  });

  it("rejects a subject with a newline, which is header injection", () => {
    expect(() =>
      buildOutboundEmail({ ...minimal, subject: "Invoice 42\r\nBcc: evil@x.com" }),
    ).toThrow(/single line/);
  });

  it("rejects an empty subject", () => {
    expect(() => buildOutboundEmail({ ...minimal, subject: "   " })).toThrow(
      /subject/i,
    );
  });

  it("rejects an over-long subject", () => {
    expect(() =>
      buildOutboundEmail({ ...minimal, subject: "x".repeat(301) }),
    ).toThrow(/300 characters/);
  });

  it("rejects an empty body", () => {
    expect(() => buildOutboundEmail({ ...minimal, body: "\n\n" })).toThrow(
      /body/i,
    );
  });

  it("normalises CRLF in the body", () => {
    expect(
      buildOutboundEmail({ ...minimal, body: "one\r\ntwo" }).body,
    ).toBe("one\ntwo");
  });

  it("keeps the reply fields so Gmail threads the message", () => {
    const email = buildOutboundEmail({
      ...minimal,
      threadId: "t-1",
      inReplyTo: "<abc@mail.gmail.com>",
      references: ["<def@mail.gmail.com>"],
    });

    expect(email).toMatchObject({
      threadId: "t-1",
      inReplyTo: "<abc@mail.gmail.com>",
      references: ["<def@mail.gmail.com>"],
    });
  });

  it("reports every problem at once instead of one at a time", () => {
    try {
      buildOutboundEmail({ to: ["bad"], subject: "", body: "" });
      throw new Error("should have thrown");
    } catch (error) {
      expect((error as EmailValidationError).issues.length).toBeGreaterThan(2);
    }
  });

  it("rejects a payload that is not an object", () => {
    expect(() => buildOutboundEmail(null)).toThrow(/missing required fields/);
    expect(() => buildOutboundEmail("hello")).toThrow(/missing required fields/);
  });
});

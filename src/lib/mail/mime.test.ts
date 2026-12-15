import { describe, expect, it } from "vitest";
import { buildMimeMessage, toBase64Url } from "./mime";

const base = {
  from: "owner@gmail.com",
  to: ["client@acme.com"],
  subject: "Invoice 42",
  body: "Hi there,\n\nPlease find the invoice attached.\n",
};

describe("buildMimeMessage", () => {
  it("uses CRLF line endings throughout", () => {
    const message = buildMimeMessage(base);
    expect(message).not.toMatch(/[^\r]\n/);
    expect(message).toContain("\r\n");
  });

  it("includes the core headers", () => {
    const message = buildMimeMessage(base);
    expect(message).toContain("From: owner@gmail.com\r\n");
    expect(message).toContain("To: client@acme.com\r\n");
    expect(message).toContain("Subject: Invoice 42\r\n");
    expect(message).toContain("MIME-Version: 1.0\r\n");
    expect(message).toContain("Content-Type: text/plain; charset=UTF-8\r\n");
  });

  it("base64-encodes the body and wraps at 76 columns", () => {
    const longBody = "x".repeat(300);
    const message = buildMimeMessage({ ...base, body: longBody });
    const [, payload] = message.split("\r\n\r\n");

    expect(payload).not.toContain("x".repeat(77));
    expect(Buffer.from(payload, "base64").toString("utf8")).toBe(longBody);
  });

  it("preserves non-ASCII body content", () => {
    const message = buildMimeMessage({ ...base, body: "Grüße aus München — café" });
    const [, payload] = message.split("\r\n\r\n");
    expect(Buffer.from(payload, "base64").toString("utf8")).toBe(
      "Grüße aus München — café",
    );
  });

  it("encodes a non-ASCII subject as RFC 2047", () => {
    const message = buildMimeMessage({ ...base, subject: "Grüße aus München" });
    const match = message.match(/^Subject: =\?UTF-8\?B\?(.+)\?=$/m);
    expect(match).not.toBeNull();
    expect(Buffer.from(match![1], "base64").toString("utf8")).toBe(
      "Grüße aus München",
    );
  });

  it("strips CRLF from the subject to block header injection", () => {
    const message = buildMimeMessage({
      ...base,
      subject: "Hello\r\nBcc: attacker@evil.com",
    });
    expect(message).not.toMatch(/^Bcc:/m);
    expect(message).toContain("Subject: Hello Bcc: attacker@evil.com\r\n");
  });

  it("strips CRLF from recipient addresses", () => {
    const message = buildMimeMessage({
      ...base,
      to: ["ok@acme.com\r\nBcc: attacker@evil.com"],
    });
    expect(message).not.toMatch(/^Bcc:/m);
  });

  it("renders multiple recipients, Cc and Bcc", () => {
    const message = buildMimeMessage({
      ...base,
      to: ["a@acme.com", "b@acme.com"],
      cc: ["c@acme.com"],
      bcc: ["d@acme.com"],
    });
    expect(message).toContain("To: a@acme.com, b@acme.com\r\n");
    expect(message).toContain("Cc: c@acme.com\r\n");
    expect(message).toContain("Bcc: d@acme.com\r\n");
  });

  it("omits Cc and Bcc headers when not supplied", () => {
    const message = buildMimeMessage(base);
    expect(message).not.toMatch(/^Cc:/m);
    expect(message).not.toMatch(/^Bcc:/m);
  });

  it("adds reply headers for a threaded response", () => {
    const message = buildMimeMessage({
      ...base,
      inReplyTo: "<abc@mail.gmail.com>",
      references: ["<parent@mail.gmail.com>", "<abc@mail.gmail.com>"],
    });
    expect(message).toContain("In-Reply-To: <abc@mail.gmail.com>\r\n");
    expect(message).toContain(
      "References: <parent@mail.gmail.com> <abc@mail.gmail.com>\r\n",
    );
  });

  it("rejects an empty subject or body", () => {
    expect(() => buildMimeMessage({ ...base, subject: "  " })).toThrow(/subject/i);
    expect(() => buildMimeMessage({ ...base, body: "" })).toThrow(/body/i);
  });

  it("rejects an empty recipient list", () => {
    expect(() => buildMimeMessage({ ...base, to: [] })).toThrow(/recipient/i);
  });
});

describe("toBase64Url", () => {
  it("produces URL-safe base64 without padding", () => {
    const encoded = toBase64Url("hello?world/~");
    expect(encoded).not.toMatch(/[+/=]/);
    expect(Buffer.from(encoded, "base64url").toString("utf8")).toBe("hello?world/~");
  });
});

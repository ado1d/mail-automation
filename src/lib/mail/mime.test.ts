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

  it("rejects an empty subject but allows an empty body for overrides", () => {
    expect(() => buildMimeMessage({ ...base, subject: "  " })).toThrow(/subject/i);
    // An empty body is allowed so an explicit override can send an
    // attachment-only message; the approval guard/policy still requires the
    // operator to confirm it.
    expect(() => buildMimeMessage({ ...base, body: "" })).not.toThrow();
  });

  it("rejects an empty recipient list", () => {
    expect(() => buildMimeMessage({ ...base, to: [] })).toThrow(/recipient/i);
  });
});

describe("buildMimeMessage with attachments", () => {
  const resume = {
    filename: "resume.pdf",
    mimeType: "application/pdf",
    content: Buffer.from("%PDF-1.4 resume bytes", "utf8"),
  };

  it("switches to multipart/mixed and names a boundary", () => {
    const message = buildMimeMessage({ ...base, attachments: [resume] });
    expect(message).toMatch(
      /Content-Type: multipart\/mixed; boundary="[^"]+"\r\n/,
    );
  });

  it("separates the multipart header block from the first boundary", () => {
    const message = buildMimeMessage({ ...base, attachments: [resume] });
    const boundary = message.match(/boundary="([^"]+)"/)![1];
    const separator = message.indexOf("\r\n\r\n");
    expect(separator).toBeGreaterThan(-1);
    const headers = message.slice(0, separator);
    const body = message.slice(separator + 4);

    expect(headers).toContain(
      `Content-Type: multipart/mixed; boundary="${boundary}"`,
    );
    // Without the blank line ending the header block, mail clients read the
    // first boundary and the text part's headers as outer headers and deliver
    // only the attachment (the body disappears).
    expect(headers).not.toContain("text/plain");
    expect(headers).not.toContain(`--${boundary}`);
    expect(body.startsWith(`--${boundary}\r\n`)).toBe(true);

    const textPart = body.split(`--${boundary}`)[1];
    const payload = textPart.split("\r\n\r\n")[1].trim();
    expect(Buffer.from(payload, "base64").toString("utf8")).toBe(base.body);
  });

  it("keeps the text part and adds the file as a second part", () => {
    const message = buildMimeMessage({ ...base, attachments: [resume] });
    const boundary = message.match(/boundary="([^"]+)"/)![1];
    const parts = message.split(`--${boundary}`);

    expect(parts).toHaveLength(4); // preamble, text, attachment, closing "--"
    expect(parts[1]).toContain("Content-Type: text/plain; charset=UTF-8");
    expect(parts[2]).toContain('Content-Disposition: attachment; filename="resume.pdf"');
    expect(parts[2]).toContain('Content-Type: application/pdf; name="resume.pdf"');
  });

  it("carries the file bytes unchanged", () => {
    const message = buildMimeMessage({ ...base, attachments: [resume] });
    const boundary = message.match(/boundary="([^"]+)"/)![1];
    const attachment = message.split(`--${boundary}`)[2];
    const payload = attachment.split("\r\n\r\n")[1].trim();

    expect(Buffer.from(payload, "base64")).toEqual(resume.content);
  });

  it("carries the body text unchanged", () => {
    const message = buildMimeMessage({ ...base, attachments: [resume] });
    const boundary = message.match(/boundary="([^"]+)"/)![1];
    const textPart = message.split(`--${boundary}`)[1];
    const payload = textPart.split("\r\n\r\n")[1].trim();

    expect(Buffer.from(payload, "base64").toString("utf8")).toBe(base.body);
  });

  it("supports more than one attachment", () => {
    const message = buildMimeMessage({
      ...base,
      attachments: [
        resume,
        { filename: "note.txt", mimeType: "text/plain", content: Buffer.from("hi") },
      ],
    });
    expect(message).toContain('filename="resume.pdf"');
    expect(message).toContain('filename="note.txt"');
  });

  it("strips CRLF and quotes from an attachment filename", () => {
    const message = buildMimeMessage({
      ...base,
      attachments: [
        {
          filename: 'ev"il\r\nBcc: attacker@evil.com.pdf',
          mimeType: "application/pdf",
          content: Buffer.from("x"),
        },
      ],
    });
    expect(message).not.toMatch(/^Bcc:/m);
    expect(message).toContain('filename="evil Bcc: attacker@evil.com.pdf"');
  });

  it("falls back to a safe type for a malformed MIME type", () => {
    const message = buildMimeMessage({
      ...base,
      attachments: [
        {
          filename: "x.bin",
          mimeType: 'application/pdf"\r\nBcc: attacker@evil.com',
          content: Buffer.from("x"),
        },
      ],
    });
    expect(message).not.toMatch(/^Bcc:/m);
    expect(message).toContain("Content-Type: application/octet-stream");
  });

  it("stays single-part when the list is empty", () => {
    const message = buildMimeMessage({ ...base, attachments: [] });
    expect(message).toContain("Content-Type: text/plain; charset=UTF-8");
    expect(message).not.toContain("multipart");
  });
});

describe("toBase64Url", () => {
  it("produces URL-safe base64 without padding", () => {
    const encoded = toBase64Url("hello?world/~");
    expect(encoded).not.toMatch(/[+/=]/);
    expect(Buffer.from(encoded, "base64url").toString("utf8")).toBe("hello?world/~");
  });
});

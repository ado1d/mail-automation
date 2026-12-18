import { describe, expect, it } from "vitest";
import {
  MAX_ATTACHMENT_BYTES,
  MAX_ATTACHMENT_FILES,
  decodeAttachments,
  fromStoredAttachments,
  summarizeAttachments,
  toStoredAttachments,
} from "./attachments";
import { EmailValidationError } from "../compose/email-builder";

const file = {
  filename: "resume.pdf",
  mimeType: "application/pdf",
  contentBase64: Buffer.from("%PDF-1.4").toString("base64"),
};

describe("stored attachments", () => {
  it("round-trips bytes through the stored shape", () => {
    const attachments = [
      {
        filename: "resume.pdf",
        mimeType: "application/pdf",
        content: Buffer.from("%PDF-1.4"),
      },
    ];

    const stored = toStoredAttachments(attachments);
    expect(stored[0]).toMatchObject({ filename: "resume.pdf", size: 8 });

    expect(fromStoredAttachments(stored)).toEqual(attachments);
  });

  it("summarizes attachments without the bytes", () => {
    const stored = toStoredAttachments([
      { filename: "a.pdf", mimeType: "application/pdf", content: Buffer.from("hello") },
    ]);

    expect(summarizeAttachments(stored)).toEqual([
      { filename: "a.pdf", mimeType: "application/pdf", size: 5 },
    ]);
  });
});

describe("decodeAttachments", () => {
  it("returns nothing when there is nothing to attach", () => {
    expect(decodeAttachments(undefined)).toEqual([]);
    expect(decodeAttachments([])).toEqual([]);
  });

  it("decodes the bytes and keeps the name and type", () => {
    const [attachment] = decodeAttachments([file]);
    expect(attachment.filename).toBe("resume.pdf");
    expect(attachment.mimeType).toBe("application/pdf");
    expect(attachment.content.toString("utf8")).toBe("%PDF-1.4");
  });

  it("defaults an unknown type to binary", () => {
    const [attachment] = decodeAttachments([{ ...file, mimeType: undefined }]);
    expect(attachment.mimeType).toBe("application/octet-stream");
  });

  it("tolerates base64 broken across lines", () => {
    const wrapped = Buffer.from("%PDF-1.4").toString("base64").replace(/(.{4})/g, "$1\n");
    const [attachment] = decodeAttachments([{ ...file, contentBase64: wrapped }]);
    expect(attachment.content.toString("utf8")).toBe("%PDF-1.4");
  });

  it("refuses more files than the cap", () => {
    const many = Array.from({ length: MAX_ATTACHMENT_FILES + 1 }, () => file);
    expect(() => decodeAttachments(many)).toThrow(EmailValidationError);
  });

  it("refuses bytes that are not base64", () => {
    expect(() =>
      decodeAttachments([{ ...file, contentBase64: "not base64!!" }]),
    ).toThrow(/not valid base64/);
  });

  it("refuses a file with no name", () => {
    expect(() => decodeAttachments([{ ...file, filename: "  " }])).toThrow(
      /needs a name/,
    );
  });

  it("refuses a total over the size cap", () => {
    const big = Buffer.alloc(MAX_ATTACHMENT_BYTES + 1).toString("base64");
    expect(() => decodeAttachments([{ ...file, contentBase64: big }])).toThrow(
      /total under/,
    );
  });

  it("refuses an oversized payload before decoding it", () => {
    // Longer than the base64 of the whole byte cap, so it cannot be legal.
    const tooLong = "A".repeat(
      Math.ceil(MAX_ATTACHMENT_BYTES / 3) * 4 + 8,
    );
    expect(() => decodeAttachments([{ ...file, contentBase64: tooLong }])).toThrow(
      /too large/,
    );
  });
});

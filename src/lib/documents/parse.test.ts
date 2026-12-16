import { describe, expect, it } from "vitest";
import { docxBytes, pdfBytes } from "../../../tests/fixtures/documents";
import { detectKind, DocumentParseError, parseDocument } from "./parse";

describe("detectKind", () => {
  it("recognises a PDF by its magic bytes", () => {
    expect(detectKind(pdfBytes())).toBe("pdf");
  });

  it("recognises a DOCX by the Word part inside the archive", () => {
    const docx = Buffer.concat([
      Buffer.from([0x50, 0x4b, 0x03, 0x04]),
      Buffer.from("word/document.xml"),
      Buffer.from("padding"),
    ]);

    expect(detectKind(docx)).toBe("docx");
  });

  it("recognises a DOCX whose ZIP uses backslash separators", () => {
    const docx = Buffer.concat([
      Buffer.from([0x50, 0x4b, 0x03, 0x04]),
      Buffer.from("word\\document.xml"),
      Buffer.from("padding"),
    ]);

    expect(detectKind(docx)).toBe("docx");
  });

  it("does not call a plain ZIP a Word document", () => {
    const zip = Buffer.concat([
      Buffer.from([0x50, 0x4b, 0x03, 0x04]),
      Buffer.from("some/other/file.txt"),
    ]);

    expect(detectKind(zip)).toBeNull();
  });

  it("treats anything else as text", () => {
    expect(detectKind(Buffer.from("Just a note."))).toBe("text");
  });

  it("does not trust the file name", () => {
    // The bytes say text, whatever the extension claims.
    expect(detectKind(Buffer.from("plain text named .pdf"))).toBe("text");
  });

  it("returns nothing for an empty file", () => {
    expect(detectKind(Buffer.alloc(0))).toBeNull();
  });
});

describe("parseDocument", () => {
  it("reads the text out of a PDF", async () => {
    const result = await parseDocument({
      bytes: pdfBytes("Invoice 42"),
      filename: "invoice.pdf",
    });

    expect(result.kind).toBe("pdf");
    expect(result.text).toContain("Invoice 42");
  });

  it("reads the text out of a Word document", async () => {
    const result = await parseDocument({
      bytes: docxBytes("Invoice 42 is due Friday."),
      filename: "invoice.docx",
    });

    expect(result.kind).toBe("docx");
    expect(result.text).toContain("Invoice 42 is due Friday.");
  });

  it("reads a plain-text file", async () => {
    const result = await parseDocument({
      bytes: Buffer.from("Hi Sam,\n\nThe invoice is attached.\n"),
      filename: "note.txt",
    });

    expect(result.kind).toBe("text");
    expect(result.text).toBe("Hi Sam,\n\nThe invoice is attached.");
  });

  it("strips a UTF-8 byte order mark", async () => {
    const result = await parseDocument({
      bytes: Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from("Hi")]),
      filename: "bom.txt",
    });

    expect(result.text).toBe("Hi");
  });

  it("collapses runs of blank lines", async () => {
    const result = await parseDocument({
      bytes: Buffer.from("One\n\n\n\nTwo"),
      filename: "gaps.txt",
    });

    expect(result.text).toBe("One\n\nTwo");
  });

  it("rejects an empty file", async () => {
    await expect(
      parseDocument({ bytes: Buffer.alloc(0), filename: "empty.txt" }),
    ).rejects.toThrow(DocumentParseError);
  });

  it("rejects an unsupported file type", async () => {
    await expect(
      parseDocument({
        bytes: Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00, 0x01, 0x02]),
        filename: "archive.zip",
      }),
    ).rejects.toThrow(/not supported/i);
  });

  it("rejects a file over the size limit", async () => {
    const big = Buffer.alloc(11 * 1024 * 1024, 0x41);

    await expect(
      parseDocument({ bytes: big, filename: "big.txt" }),
    ).rejects.toThrow(/limit/i);
  });
});

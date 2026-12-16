/**
 * Turning an uploaded file into text.
 *
 * The file's own bytes decide how it is read, not the name or the
 * content-type the browser sent: a `.pdf` that is really a ZIP is a ZIP, and
 * a text file called `.pdf` is text. Getting this wrong means feeding
 * binary noise to the model, so the sniffing is by magic number and the
 * declared type is only ever a hint.
 */

export type DocumentKind = "pdf" | "docx" | "text";

export interface ParsedDocument {
  kind: DocumentKind;
  text: string;
  /** The file name as it was uploaded, for the logs. */
  filename: string;
}

export class DocumentParseError extends Error {
  constructor(
    message: string,
    readonly kind?: DocumentKind,
  ) {
    super(message);
    this.name = "DocumentParseError";
  }
}

/** The largest file we will read. Anything bigger is rejected, not truncated. */
export const MAX_DOCUMENT_BYTES = 10 * 1024 * 1024;

const PDF_MAGIC = Buffer.from("%PDF", "ascii");
const ZIP_MAGIC = Buffer.from([0x50, 0x4b, 0x03, 0x04]);

/**
 * Identifies the file by its first bytes.
 *
 * DOCX is a ZIP, so the ZIP magic only narrows it down; the check for
 * `word/document.xml` inside the archive settles it.
 */
export function detectKind(bytes: Buffer): DocumentKind | null {
  if (bytes.length === 0) return null;

  if (bytes.subarray(0, PDF_MAGIC.length).equals(PDF_MAGIC)) return "pdf";

  if (bytes.subarray(0, ZIP_MAGIC.length).equals(ZIP_MAGIC)) {
    return isDocx(bytes) ? "docx" : null;
  }

  return "text";
}

/** A DOCX is a ZIP that contains a Word document part. */
function isDocx(bytes: Buffer): boolean {
  // The marker is stored uncompressed in the local file header of the first
  // entry, so a byte scan is enough and far cheaper than reading the archive.
  // Word writes `word/document.xml`; ZIP writers on Windows (PowerShell's
  // Compress-Archive, for one) use a backslash, so accept both.
  const head = bytes.subarray(0, Math.min(bytes.length, 8_192));
  return (
    head.includes(Buffer.from("word/document.xml", "ascii")) ||
    head.includes(Buffer.from("word\\document.xml", "ascii"))
  );
}

/**
 * Reads a file into plain text.
 *
 * The text is normalised — CRLF becomes LF, trailing spaces go, runs of blank
 * lines collapse — because the model reads it and the recipient never sees
 * it, and every one of those characters costs tokens.
 */
export async function parseDocument(input: {
  bytes: Buffer;
  filename: string;
}): Promise<ParsedDocument> {
  const { bytes, filename } = input;

  if (bytes.length === 0) {
    throw new DocumentParseError("The file is empty.");
  }

  if (bytes.length > MAX_DOCUMENT_BYTES) {
    throw new DocumentParseError(
      `The file is ${Math.round(bytes.length / 1024 / 1024)} MB. The limit is ${MAX_DOCUMENT_BYTES / 1024 / 1024} MB.`,
    );
  }

  const kind = detectKind(bytes);

  switch (kind) {
    case "pdf":
      return { kind, filename, text: normalise(await readPdf(bytes)) };
    case "docx":
      return { kind, filename, text: normalise(await readDocx(bytes)) };
    case "text":
      return { kind, filename, text: normalise(readText(bytes)) };
    default:
      throw new DocumentParseError(
        "That file type is not supported. Upload a PDF, a Word document or a plain-text file.",
      );
  }
}

async function readPdf(bytes: Buffer): Promise<string> {
  const { PDFParse } = await import("pdf-parse");
  const parser = new PDFParse({ data: new Uint8Array(bytes) });

  try {
    const result = await parser.getText();
    return typeof result.text === "string" ? result.text : "";
  } catch (error) {
    throw new DocumentParseError(
      `The PDF could not be read: ${error instanceof Error ? error.message : "unknown error"}`,
      "pdf",
    );
  } finally {
    await parser.destroy();
  }
}

async function readDocx(bytes: Buffer): Promise<string> {
  const mammoth = await import("mammoth");

  try {
    const result = await mammoth.extractRawText({ buffer: bytes });
    return result.value;
  } catch (error) {
    throw new DocumentParseError(
      `The Word document could not be read: ${error instanceof Error ? error.message : "unknown error"}`,
      "docx",
    );
  }
}

function readText(bytes: Buffer): string {
  // Strip a UTF-8 BOM if there is one; it is not whitespace to the model.
  if (
    bytes.length >= 3 &&
    bytes[0] === 0xef &&
    bytes[1] === 0xbb &&
    bytes[2] === 0xbf
  ) {
    return bytes.subarray(3).toString("utf8");
  }

  return bytes.toString("utf8");
}

function normalise(text: string): string {
  return text
    .replace(/\r\n/g, "\n")
    .replace(/[ \t]+$/gm, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

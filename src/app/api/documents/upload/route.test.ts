import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/server", () => ({ connection: async () => undefined }));

const { POST } = await import("./route");
const { MAX_DOCUMENT_BYTES } = await import("@/lib/documents/parse");
const { resetRateLimitsForTests } = await import("@/lib/api/rate-limit");

const URL = "http://localhost/api/documents/upload";

function multipart(fields: { file?: File | string }) {
  const form = new FormData();

  for (const [key, value] of Object.entries(fields)) {
    if (value !== undefined) form.set(key, value);
  }

  return new Request(URL, { method: "POST", body: form });
}

beforeEach(() => {
  resetRateLimitsForTests();
});

describe("POST /api/documents/upload", () => {
  it("returns the text of a plain-text file", async () => {
    const response = await POST(
      multipart({
        file: new File(["Send this to sam@acme.com"], "note.txt", {
          type: "text/plain",
        }),
      }),
    );
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body).toEqual({
      filename: "note.txt",
      kind: "text",
      text: "Send this to sam@acme.com",
    });
  });

  it("answers 400 when the body is not multipart", async () => {
    const request = new Request(URL, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ file: "nope" }),
    });

    const response = await POST(request);

    expect(response.status).toBe(400);
    expect((await response.json()).error).toMatch(/attach a file/i);
  });

  it("answers 400 when no file is attached", async () => {
    const response = await POST(multipart({}));

    expect(response.status).toBe(400);
    expect((await response.json()).error).toMatch(/attach a file/i);
  });

  it("answers 400 for an empty file", async () => {
    const response = await POST(
      multipart({ file: new File([], "empty.txt", { type: "text/plain" }) }),
    );

    expect(response.status).toBe(400);
    expect((await response.json()).error).toMatch(/empty/i);
  });

  it("answers 413 for a file over the size limit", async () => {
    const response = await POST(
      multipart({
        file: new File([Buffer.alloc(MAX_DOCUMENT_BYTES + 1)], "big.txt", {
          type: "text/plain",
        }),
      }),
    );

    expect(response.status).toBe(413);
    expect((await response.json()).error).toMatch(/too large/i);
  });

  it("answers 422 for a file whose type it cannot read", async () => {
    const zip = Buffer.concat([
      Buffer.from([0x50, 0x4b, 0x03, 0x04]),
      Buffer.from("not a word document"),
    ]);

    const response = await POST(
      multipart({ file: new File([zip], "archive.zip") }),
    );

    expect(response.status).toBe(422);
    expect((await response.json()).error).toMatch(/not supported/i);
  });

  it("answers 429 once the upload allowance is spent", async () => {
    const upload = () =>
      POST(
        multipart({
          file: new File(["hello"], "note.txt", { type: "text/plain" }),
        }),
      );

    for (let attempt = 0; attempt < 6; attempt += 1) {
      expect((await upload()).status).toBe(200);
    }

    expect((await upload()).status).toBe(429);
  });
});

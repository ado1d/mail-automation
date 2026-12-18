import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  InvalidRequestBodyError,
  PayloadTooLargeError,
  handleRouteError,
  readJson,
  readJsonLimited,
} from "./respond";
import { HttpError } from "../errors";
import { MailAuthError, MailProviderError } from "../mail/types";

const json = (body: string, headers: Record<string, string> = {}) =>
  new Request("http://localhost/api/messages/m1", {
    method: "PATCH",
    headers: { "content-type": "application/json", ...headers },
    body,
  });

function streamChunks(chunks: string[]): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(new TextEncoder().encode(chunk));
      }
      controller.close();
    },
  });
}

function streamThatErrors(): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode('{"subject":"partial'));
      controller.error(new Error("connection reset"));
    },
  });
}

const streamRequest = (body: ReadableStream<Uint8Array>) =>
  new Request("http://localhost/api/messages/m1", {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body,
    duplex: "half",
  } as RequestInit & { duplex: "half" });

describe("readJsonLimited", () => {
  it("parses a normal JSON body", async () => {
    await expect(
      readJsonLimited(json('{"subject":"Hi"}'), 1000),
    ).resolves.toEqual({
      subject: "Hi",
    });
  });

  it("rejects a body that exceeds the cap while streaming", async () => {
    await expect(
      readJsonLimited(json(`{"subject":"${"x".repeat(500)}"}`), 100),
    ).rejects.toBeInstanceOf(PayloadTooLargeError);
  });

  it("rejects a chunked body that exceeds the cap while streaming", async () => {
    // No content-length: a chunked request must still be bounded as it arrives.
    const request = new Request("http://localhost/api/messages/m1", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: streamChunks(['{"subject":"', "x".repeat(200), '"}']),
      duplex: "half",
    } as RequestInit & { duplex: "half" });

    await expect(readJsonLimited(request, 64)).rejects.toBeInstanceOf(
      PayloadTooLargeError,
    );
  });

  it("does not reject a small body just because the declared length is large", async () => {
    // The stream is authoritative; a misconfigured proxy header must not
    // produce a false 413.
    await expect(
      readJsonLimited(
        json('{"subject":"ok"}', { "content-length": "100000" }),
        1000,
      ),
    ).resolves.toEqual({ subject: "ok" });
  });

  it("rejects a mid-body stream failure as an invalid request", async () => {
    await expect(
      readJsonLimited(streamRequest(streamThatErrors()), 1000),
    ).rejects.toBeInstanceOf(InvalidRequestBodyError);
  });

  it("still rejects malformed JSON with a validation error", async () => {
    await expect(readJsonLimited(json("{not json"), 1000)).rejects.toThrow();
  });

  it("readJson keeps its existing behavior", async () => {
    await expect(readJson(json('{"body":"b"}'))).resolves.toEqual({
      body: "b",
    });
  });
});

describe("handleRouteError", () => {
  it("maps a Gmail auth error to 503 with reconnect guidance", async () => {
    const response = handleRouteError(new MailAuthError(), "test");
    expect(response.status).toBe(503);
    expect((await response.json()).error).toContain("Reconnect Gmail");
  });

  it("maps a provider rejection to 502", async () => {
    const response = handleRouteError(
      new MailProviderError("Gmail refused"),
      "test",
    );
    expect(response.status).toBe(502);
  });

  it("maps a Zod validation error to 422 with fields", async () => {
    const error = new z.ZodError([
      { code: "custom", path: ["body"], message: "bad body" } as z.ZodIssue,
    ]);
    const response = handleRouteError(error, "test");
    expect(response.status).toBe(422);
    const body = await response.json();
    expect(body.fields).toBeDefined();
    expect(body.issues).toContain("bad body");
  });

  it("maps an oversized body to 413", () => {
    const response = handleRouteError(new PayloadTooLargeError(10), "test");
    expect(response.status).toBe(413);
  });

  it("maps an unreadable body to 400", () => {
    const response = handleRouteError(new InvalidRequestBodyError(), "test");
    expect(response.status).toBe(400);
  });

  it("returns a generic 500 without leaking internal details", async () => {
    const response = handleRouteError(
      new Error("secret internal detail"),
      "test",
    );
    expect(response.status).toBe(500);
    expect((await response.json()).error).not.toContain("secret");
  });

  it("passes through an HttpError with its actionable status", async () => {
    const response = handleRouteError(
      new HttpError(409, "m1 is not awaiting review"),
      "test",
    );
    expect(response.status).toBe(409);
    expect((await response.json()).error).toBe("m1 is not awaiting review");
  });
});

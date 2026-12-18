import { z } from "zod";
import { fieldErrors } from "../compose/request";
import { EmailValidationError } from "../compose/email-builder";
import { createLogger } from "../logging/logger";
import { MailAuthError, MailProviderError } from "../mail/types";
import { HttpError } from "../errors";

const logger = createLogger("api");

/**
 * The error shape every route returns, so the client has one thing to render.
 *
 * `issues` is always present (possibly empty) and is where field-level detail
 * goes; `error` is the sentence a human reads.
 */
export interface ApiErrorBody {
  error: string;
  issues?: string[];
  fields?: Record<string, string>;
}

export function badRequest(body: ApiErrorBody): Response {
  return Response.json(body, { status: 400 });
}

export function unprocessable(body: ApiErrorBody): Response {
  return Response.json(body, { status: 422 });
}

export function unavailable(body: ApiErrorBody): Response {
  return Response.json(body, { status: 503 });
}

/**
 * Turns a thrown error into a response.
 *
 * Validation errors keep their messages because the user can fix them. Anything
 * else becomes a generic 500 with the detail logged server-side only, so a
 * provider error cannot leak a key fragment or an internal path to the browser.
 */
export function handleRouteError(error: unknown, context: string): Response {
  if (error instanceof HttpError) {
    return Response.json({ error: error.message }, { status: error.status });
  }

  if (error instanceof z.ZodError) {
    return unprocessable({
      error: "The request is not valid.",
      fields: fieldErrors(error),
      issues: error.issues.map((issue) => issue.message),
    });
  }

  if (error instanceof EmailValidationError) {
    return unprocessable({ error: error.message, issues: error.issues });
  }

  if (error instanceof PayloadTooLargeError) {
    return Response.json(
      { error: "The request is too large." },
      { status: 413 },
    );
  }

  if (error instanceof InvalidRequestBodyError) {
    return Response.json(
      { error: "The request body could not be read." },
      { status: 400 },
    );
  }

  // The provider's own credentials are dead: the operator can fix it by
  // reconnecting Gmail, so the response says so instead of a generic 500.
  if (error instanceof MailAuthError) {
    return unavailable({
      error: "Reconnect Gmail in Settings, then try again.",
    });
  }

  // A provider rejection is not a server fault: Gmail answered and refused
  // the message, so the draft is kept and the message is the useful part.
  if (error instanceof MailProviderError) {
    return Response.json({ error: error.message }, { status: 502 });
  }

  const message = error instanceof Error ? error.message : "unknown error";

  // Configuration gaps are the operator's to fix and must be actionable, not
  // buried in a 500.
  if (
    /OPENAI_API_KEY|GOOGLE_CLIENT_ID|No Gmail account connected/i.test(message)
  ) {
    return unavailable({ error: message });
  }

  logger.error("route failed", {
    context,
    reason: message,
    stack: error instanceof Error ? error.stack : undefined,
  });
  return Response.json(
    { error: "Something went wrong. Check the server log for the details." },
    { status: 500 },
  );
}

/** Parses a JSON body, rejecting anything that is not an object. */
export async function readJson(request: Request): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    throw new z.ZodError([
      {
        code: "custom",
        path: ["body"],
        message: "the request body must be JSON",
      },
    ]);
  }
}

/** Thrown when a body exceeds the streamed ceiling. */
export class PayloadTooLargeError extends Error {
  constructor(readonly maxBytes: number) {
    super(`request body exceeds ${maxBytes} bytes`);
  }
}

/** Thrown when the body stream fails before a complete body arrives. */
export class InvalidRequestBodyError extends Error {
  constructor() {
    super("the request body could not be read");
  }
}

/**
 * Reads a JSON body with a hard ceiling enforced while it arrives.
 *
 * Checking only `content-length` is not enough: a chunked request (or one that
 * omits the header) arrives without a usable size, so the stream is counted
 * as it is read and rejected mid-flight instead of buffering an unbounded body
 * before validation runs.
 */
export async function readJsonLimited(
  request: Request,
  maxBytes: number,
): Promise<unknown> {
  if (!request.body) return {};

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new PayloadTooLargeError(maxBytes);
      }
      chunks.push(value);
    }
  } catch (error) {
    if (error instanceof PayloadTooLargeError) throw error;
    // A client disconnect or a mid-body stream error is a bad request, not a
    // server fault.
    throw new InvalidRequestBodyError();
  } finally {
    reader.releaseLock();
  }

  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }

  try {
    return JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    throw new z.ZodError([
      {
        code: "custom",
        path: ["body"],
        message: "the request body must be JSON",
      },
    ]);
  }
}

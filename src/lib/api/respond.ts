import { z } from "zod";
import { fieldErrors } from "../compose/request";
import { EmailValidationError } from "../compose/email-builder";
import { createLogger } from "../logging/logger";
import { MailAuthError, MailProviderError } from "../mail/types";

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

  // The provider's own credentials are dead: the operator can fix it by
  // reconnecting Gmail, so the response says so instead of a generic 500.
  if (error instanceof MailAuthError) {
    return unavailable({ error: "Reconnect Gmail in Settings, then try again." });
  }

  // A provider rejection is not a server fault: Gmail answered and refused
  // the message, so the draft is kept and the message is the useful part.
  if (error instanceof MailProviderError) {
    return Response.json({ error: error.message }, { status: 502 });
  }

  const message = error instanceof Error ? error.message : "unknown error";

  // Configuration gaps are the operator's to fix and must be actionable, not
  // buried in a 500.
  if (/OPENAI_API_KEY|GOOGLE_CLIENT_ID|No Gmail account connected/i.test(message)) {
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

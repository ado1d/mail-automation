import { buildMimeMessage, toBase64Url } from "./mime";
import {
  MailAuthError,
  MailConfigError,
  MailProviderError,
  type DraftResult,
  type InboundMessage,
  type InboundThread,
  type MailProvider,
  type MailQuery,
  type OutboundEmail,
  type SentMessage,
} from "./types";

/** The parts of a Gmail message payload we read. */
interface GmailHeader {
  name?: string | null;
  value?: string | null;
}

interface GmailBodyPart {
  mimeType?: string | null;
  body?: { data?: string | null } | null;
  parts?: GmailBodyPart[] | null;
}

interface GmailMessagePayload {
  headers?: GmailHeader[] | null;
  body?: { data?: string | null } | null;
  parts?: GmailBodyPart[] | null;
}

interface GmailRawMessage {
  id?: string | null;
  threadId?: string | null;
  snippet?: string | null;
  payload?: GmailMessagePayload | null;
}

interface GmailRawThread {
  id?: string | null;
  messages?: GmailRawMessage[] | null;
}

/**
 * The slice of the Gmail client we use. Typing it locally keeps the provider
 * testable without pulling `googleapis` into every test run.
 */
export interface GmailApi {
  users: {
    getProfile(args: { userId: string }): Promise<{
      data: { emailAddress?: string | null };
    }>;
    messages: {
      send(args: {
        userId: string;
        requestBody: { raw: string; threadId?: string };
      }): Promise<{ data: { id?: string | null; threadId?: string | null } }>;
      list(args: {
        userId: string;
        q?: string;
        maxResults?: number;
        labelIds?: string[];
      }): Promise<{ data: { messages?: Array<{ id?: string | null }> | null } }>;
      get(args: {
        userId: string;
        id: string;
        format?: string;
      }): Promise<{ data: GmailRawMessage }>;
    };
    drafts: {
      create(args: {
        userId: string;
        requestBody: { message: { raw: string; threadId?: string } };
      }): Promise<{
        data: {
          id?: string | null;
          message?: { id?: string | null; threadId?: string | null } | null;
        };
      }>;
    };
    threads: {
      get(args: {
        userId: string;
        id: string;
        format?: string;
      }): Promise<{ data: GmailRawThread }>;
    };
  };
}

export interface GmailProviderOptions {
  gmail: GmailApi;
  /** The connected account's address, used as the From header. */
  from: string;
}

function encode(email: OutboundEmail, from: string) {
  const mime = buildMimeMessage({
    from,
    to: email.to,
    cc: email.cc,
    bcc: email.bcc,
    subject: email.subject,
    body: email.body,
    inReplyTo: email.inReplyTo,
    references: email.references,
    attachments: email.attachments,
  });
  return toBase64Url(mime);
}

/**
 * Google reports a dead refresh token as `invalid_grant` on a 400, and a
 * missing scope as `insufficientPermissions` on a 403. Both mean "the operator
 * has to reconnect", so they get their own error; everything else stays a
 * provider error that is not retried blind.
 *
 * A 403 is not auth by default: Gmail also uses it for rate and quota limits,
 * which a retry can clear.
 */
function toMailError(error: unknown): MailProviderError {
  if (error instanceof MailProviderError) return error;

  const shaped = error as {
    message?: unknown;
    response?: { status?: number; data?: unknown };
  };
  const status = shaped?.response?.status;
  const data = shaped?.response?.data;
  const detail =
    (typeof data === "string" ? data : JSON.stringify(data ?? "")) +
    " " +
    String(shaped?.message ?? "");

  const auth =
    status === 401 ||
    /invalid_grant|invalid_client|unauthorized_client/i.test(detail) ||
    (status === 403 && /insufficientPermissions|insufficient_scope/i.test(detail));

  if (auth) return new MailAuthError(undefined, error);

  // The Google Cloud project has not enabled the Gmail API. Reconnecting will
  // not help; the operator has to enable it in the Cloud Console.
  if (/SERVICE_DISABLED|accessNotConfigured|has not been used in project/i.test(detail)) {
    const project =
      /[?&]project=(\d+)/.exec(detail)?.[1] ??
      /in project (\d+)/.exec(detail)?.[1] ??
      /containerInfo\\?":\\?"(\d+)/.exec(detail)?.[1];
    const link = project
      ? `https://console.developers.google.com/apis/api/gmail.googleapis.com/overview?project=${project}`
      : "https://console.cloud.google.com/apis/library/gmail.googleapis.com";
    return new MailConfigError(
      `Gmail API is disabled for your Google Cloud project. Enable it at ${link}, wait a minute, then try again.`,
      error,
    );
  }

  return new MailProviderError(
    `Gmail rejected the request${status ? ` (HTTP ${status})` : ""}. The draft was kept.`,
    error,
  );
}

/**
 * Runs `run` over `items` with at most `limit` promises in flight, preserving
 * the input order in the result.
 */
async function mapWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  run: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;

  const workers = Array.from(
    { length: Math.min(limit, items.length) },
    async () => {
      for (;;) {
        const index = next++;
        if (index >= items.length) return;
        results[index] = await run(items[index]);
      }
    },
  );

  await Promise.all(workers);
  return results;
}

export function createGmailProvider({
  gmail,
  from,
}: GmailProviderOptions): MailProvider {
  return {
    async getProfile() {
      try {
        const response = await gmail.users.getProfile({ userId: "me" });
        const address = response.data.emailAddress;
        if (!address) {
          throw new MailProviderError("Gmail profile did not return an address");
        }
        return { email: address };
      } catch (error) {
        throw toMailError(error);
      }
    },

    async send(email: OutboundEmail): Promise<SentMessage> {
      const raw = encode(email, from);

      let response;
      try {
        response = await gmail.users.messages.send({
          userId: "me",
          requestBody: { raw, ...(email.threadId ? { threadId: email.threadId } : {}) },
        });
      } catch (error) {
        throw toMailError(error);
      }

      const id = response.data.id;
      if (!id) throw new MailProviderError("Gmail returned no message id");

      return { id, threadId: response.data.threadId ?? email.threadId ?? "" };
    },

    async createDraft(email: OutboundEmail): Promise<DraftResult> {
      const raw = encode(email, from);

      let response;
      try {
        response = await gmail.users.drafts.create({
          userId: "me",
          requestBody: {
            message: { raw, ...(email.threadId ? { threadId: email.threadId } : {}) },
          },
        });
      } catch (error) {
        throw toMailError(error);
      }

      const draftId = response.data.id;
      if (!draftId) throw new MailProviderError("Gmail returned no draft id");

      return {
        draftId,
        message: {
          id: response.data.message?.id ?? "",
          threadId: response.data.message?.threadId ?? "",
        },
      };
    },

    async listMessages(query: MailQuery): Promise<InboundMessage[]> {
      try {
        const response = await gmail.users.messages.list({
          userId: "me",
          ...(query.q ? { q: query.q } : {}),
          ...(query.labelIds?.length ? { labelIds: query.labelIds } : {}),
          maxResults: query.maxResults ?? 25,
        });

        const ids = (response.data.messages ?? [])
          .map((message) => message.id)
          .filter((id): id is string => Boolean(id));

        // Fetching each message one after another turns a 40-message thread
        // list into 40 round trips. Bound the concurrency so the burst stays
        // within Gmail's rate limits, and keep the input order in the result.
        const messages = await mapWithConcurrency(ids, 8, async (id) => {
          const full = await gmail.users.messages.get({
            userId: "me",
            id,
            format: "full",
          });
          return toInboundMessage(full.data);
        });

        return messages;
      } catch (error) {
        throw toMailError(error);
      }
    },

    async getThread(threadId: string): Promise<InboundThread> {
      try {
        const response = await gmail.users.threads.get({
          userId: "me",
          id: threadId,
          format: "full",
        });

        const raw = response.data;
        const messages = (raw.messages ?? []).map(toInboundMessage);

        return {
          id: raw.id ?? threadId,
          subject: messages[0]?.subject ?? "",
          messages,
        };
      } catch (error) {
        throw toMailError(error);
      }
    },
  };
}

function toInboundMessage(raw: GmailRawMessage): InboundMessage {
  const headers = new Map<string, string>();
  for (const header of raw.payload?.headers ?? []) {
    const name = header.name?.toLowerCase();
    if (name && header.value) headers.set(name, header.value);
  }

  return {
    id: raw.id ?? "",
    threadId: raw.threadId ?? "",
    from: headers.get("from") ?? "",
    to: headers.get("to") ?? "",
    subject: headers.get("subject") ?? "",
    body: decodeBody(raw.payload),
    date: headers.get("date") ?? "",
    snippet: raw.snippet ?? "",
  };
}

/**
 * Turns a Gmail payload into plain text.
 *
 * HTML is stripped rather than passed on: the model reads text, and a raw HTML
 * blob in the prompt is both noise and a place to hide instructions.
 */
function decodeBody(payload: GmailMessagePayload | null | undefined): string {
  if (!payload) return "";

  const parts = collectTextParts(payload);

  if (parts.length > 0) {
    return parts.join("\n\n").trim();
  }

  const fallback = decodeBase64Url(payload.body?.data);
  return stripHtml(fallback).trim();
}

/** Collects the `text/plain` leaves of a multipart payload. */
function collectTextParts(part: GmailBodyPart): string[] {
  const collected: string[] = [];

  const mimeType = part.mimeType ?? "";

  if (mimeType === "text/plain" && part.body?.data) {
    const text = decodeBase64Url(part.body.data);
    if (text.trim()) collected.push(text.trim());
    return collected;
  }

  for (const child of part.parts ?? []) {
    collected.push(...collectTextParts(child));
  }

  // A multipart message with no text/plain part still has an HTML one; take it
  // rather than returning an empty body.
  if (collected.length === 0 && mimeType === "text/html" && part.body?.data) {
    const text = stripHtml(decodeBase64Url(part.body.data)).trim();
    if (text) collected.push(text);
  }

  return collected;
}

function decodeBase64Url(data: string | null | undefined): string {
  if (!data) return "";

  try {
    const padded = data.replace(/-/g, "+").replace(/_/g, "/");
    const binary = Buffer.from(padded, "base64").toString("utf8");
    return binary;
  } catch {
    return "";
  }
}

const TAG_PATTERN = /<[^>]*>/g;

function stripHtml(html: string): string {
  return html
    .replace(/<style[\s\S]*?<\/style>/gi, "")
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|tr|li|h[1-6])>/gi, "\n")
    .replace(TAG_PATTERN, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

import { buildMimeMessage, toBase64Url } from "./mime";
import {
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

export function createGmailProvider({
  gmail,
  from,
}: GmailProviderOptions): MailProvider {
  return {
    async getProfile() {
      const response = await gmail.users.getProfile({ userId: "me" });
      const address = response.data.emailAddress;
      if (!address) {
        throw new MailProviderError("Gmail profile did not return an address");
      }
      return { email: address };
    },

    async send(email: OutboundEmail): Promise<SentMessage> {
      const raw = encode(email, from);

      const response = await gmail.users.messages.send({
        userId: "me",
        requestBody: { raw, ...(email.threadId ? { threadId: email.threadId } : {}) },
      });

      const id = response.data.id;
      if (!id) throw new MailProviderError("Gmail returned no message id");

      return { id, threadId: response.data.threadId ?? email.threadId ?? "" };
    },

    async createDraft(email: OutboundEmail): Promise<DraftResult> {
      const raw = encode(email, from);

      const response = await gmail.users.drafts.create({
        userId: "me",
        requestBody: {
          message: { raw, ...(email.threadId ? { threadId: email.threadId } : {}) },
        },
      });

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
      const response = await gmail.users.messages.list({
        userId: "me",
        ...(query.q ? { q: query.q } : {}),
        ...(query.labelIds?.length ? { labelIds: query.labelIds } : {}),
        maxResults: query.maxResults ?? 25,
      });

      const ids = (response.data.messages ?? [])
        .map((message) => message.id)
        .filter((id): id is string => Boolean(id));

      const messages: InboundMessage[] = [];
      for (const id of ids) {
        const full = await gmail.users.messages.get({
          userId: "me",
          id,
          format: "full",
        });
        messages.push(toInboundMessage(full.data));
      }

      return messages;
    },

    async getThread(threadId: string): Promise<InboundThread> {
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

import { buildMimeMessage, toBase64Url } from "./mime";
import {
  MailProviderError,
  type DraftResult,
  type MailProvider,
  type OutboundEmail,
  type SentMessage,
} from "./types";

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
  };
}

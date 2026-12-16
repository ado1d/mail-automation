import type { MimeAttachment } from "./mime";

/** A file that travels with the message. */
export type MailAttachment = MimeAttachment;

/** Transport-agnostic email contract. Gmail is one implementation. */
export interface OutboundEmail {
  to: string[];
  cc?: string[];
  bcc?: string[];
  subject: string;
  body: string;
  /** Files that travel with the message, as multipart parts. */
  attachments?: MailAttachment[];
  /** Present when replying, so the message joins the existing thread. */
  threadId?: string;
  inReplyTo?: string;
  references?: string[];
}

export interface SentMessage {
  id: string;
  threadId: string;
}

export interface DraftResult {
  draftId: string;
  message: SentMessage;
}

/** One message read back out of the mailbox. */
export interface InboundMessage {
  id: string;
  threadId: string;
  from: string;
  to: string;
  subject: string;
  /** Plain text. HTML is stripped rather than handed to the model raw. */
  body: string;
  /** RFC 3339 timestamp, or an empty string when Gmail gave none. */
  date: string;
  snippet: string;
}

export interface InboundThread {
  id: string;
  subject: string;
  messages: InboundMessage[];
}

/** A Gmail search, kept in the vendor's own query language. */
export interface MailQuery {
  maxResults?: number;
  /** A Gmail search expression, e.g. `is:unread -label:spam`. */
  q?: string;
  labelIds?: string[];
}

export interface MailProvider {
  getProfile(): Promise<{ email: string }>;
  send(email: OutboundEmail): Promise<SentMessage>;
  createDraft(email: OutboundEmail): Promise<DraftResult>;
  /** Reads messages. Used by the watcher and by thread grounding. */
  listMessages(query: MailQuery): Promise<InboundMessage[]>;
  /** Reads one thread and every message in it. */
  getThread(threadId: string): Promise<InboundThread>;
}

/** Raised when the provider cannot complete a send. Never retried blindly. */
export class MailProviderError extends Error {
  constructor(
    message: string,
    readonly cause?: unknown,
  ) {
    super(message);
    this.name = "MailProviderError";
  }
}

/**
 * The provider rejected our credentials.
 *
 * Distinct from a generic provider error because the operator can fix it — by
 * reconnecting Gmail — and a retry will not. Routes turn it into a 503 with the
 * same sentence the UI shows.
 */
export class MailAuthError extends MailProviderError {
  constructor(
    message = "Gmail rejected the stored credentials. Reconnect Gmail in Settings, then try again.",
    cause?: unknown,
  ) {
    super(message, cause);
    this.name = "MailAuthError";
  }
}

/**
 * The Google Cloud project is not ready to serve Gmail — most often because the
 * Gmail API was never enabled for it. The operator fixes this in the Cloud
 * Console, not by reconnecting, so the message says where to click.
 */
export class MailConfigError extends MailProviderError {
  constructor(message: string, cause?: unknown) {
    super(message, cause);
    this.name = "MailConfigError";
  }
}

/** Transport-agnostic email contract. Gmail is one implementation. */
export interface OutboundEmail {
  to: string[];
  cc?: string[];
  bcc?: string[];
  subject: string;
  body: string;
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

export interface MailProvider {
  getProfile(): Promise<{ email: string }>;
  send(email: OutboundEmail): Promise<SentMessage>;
  createDraft(email: OutboundEmail): Promise<DraftResult>;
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

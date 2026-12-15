import type { TokenUsage } from "./cost";

/** One draftable email. `questions` is how the model asks instead of inventing. */
export interface EmailDraft {
  subject: string;
  body: string;
  questions: string[];
}

export interface GeneratedDraft {
  draft: EmailDraft;
  model: string;
  usage: TokenUsage;
  /** Micro-dollars; see `cost.ts`. */
  costMicros: number;
}

export interface LlmCompletionRequest {
  system: string;
  user: string;
  schemaName: string;
  schema: Record<string, unknown>;
  maxOutputTokens?: number;
}

export interface LlmCompletion {
  text: string;
  usage: TokenUsage;
  model: string;
}

/**
 * The narrow seam between our prompt code and a model vendor. Everything above
 * it is testable with a fake; everything below it is a thin HTTP call.
 */
export interface LlmProvider {
  readonly model: string;
  complete(request: LlmCompletionRequest): Promise<LlmCompletion>;
  /**
   * Optional: yields the raw text as it arrives.
   *
   * A provider that cannot stream simply leaves this off, and the caller falls
   * back to `complete`. That keeps the interface honest about what a vendor
   * supports instead of pretending every one of them does.
   */
  stream?(request: LlmCompletionRequest): AsyncIterable<string>;
}

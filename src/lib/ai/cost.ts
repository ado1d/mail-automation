/**
 * Token accounting for the composer.
 *
 * Costs are stored in **micro-dollars** (1e-6 USD), not cents: a single
 * generation costs a fraction of a cent, and rounding to cents would record
 * every one of them as zero. Micro-dollars stay exact for the log page and are
 * trivial to format.
 */
export interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens?: number;
}

/** USD per 1M tokens, which is also micro-dollars per token. */
export interface ModelPrice {
  input: number;
  cachedInput: number;
  output: number;
}

const PRICES: Record<string, ModelPrice> = {
  // https://developers.openai.com/api/docs/models/gpt-6-luna
  "gpt-6-luna": { input: 0.1, cachedInput: 0.01, output: 0.5 },
};

export const DEFAULT_MODEL = "gpt-6-luna";

export function priceFor(model: string): ModelPrice {
  return PRICES[model] ?? PRICES[DEFAULT_MODEL];
}

export function costMicros(model: string, usage: TokenUsage): number {
  if (usage.inputTokens < 0 || usage.outputTokens < 0) {
    throw new Error("token counts cannot be negative");
  }

  const price = priceFor(model);
  // A provider that reports more cached tokens than prompt tokens is confused,
  // not generous. Clamp so the estimate cannot go negative on the uncached slice.
  const cached = Math.max(
    0,
    Math.min(usage.cachedInputTokens ?? 0, usage.inputTokens),
  );
  const uncached = usage.inputTokens - cached;

  return Math.round(
    uncached * price.input + cached * price.cachedInput + usage.outputTokens * price.output,
  );
}

/** Formats micro-dollars for display: 450 → "$0.00045", 0 → "$0.00". */
export function formatCost(micros: number): string {
  if (micros <= 0) return "$0.00";
  if (micros < 10_000) return `$${(micros / 1_000_000).toFixed(5)}`;
  return `$${(micros / 1_000_000).toFixed(2)}`;
}

/** Formats micro-dollars for a whole batch (e.g. a month of drafts). */
export function formatTotalCost(micros: number): string {
  return `$${(micros / 1_000_000).toFixed(micros >= 10_000 ? 2 : 4)}`;
}

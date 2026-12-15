import { createHash } from "node:crypto";
import { normalizeAddress } from "./allowlist";

export interface IdempotencyInput {
  accountId: string;
  to: readonly string[];
  subject: string;
  /** Any moment inside the day the send belongs to; only the date is used. */
  day: Date;
}

/**
 * Deterministic key for "this message, from this account, on this day".
 *
 * A retried job recomputes the same key and hits the unique index instead of
 * sending twice. The day is part of the hash so a recurring note is not blocked
 * forever, and recipient order, case and duplicates are normalised so a
 * reordered list does not look like a new message.
 */
export function buildIdempotencyKey(input: IdempotencyInput): string {
  const recipients = [...new Set(input.to.map(normalizeAddress))].sort().join(",");
  const day = input.day.toISOString().slice(0, 10);

  const material = [
    input.accountId,
    recipients,
    input.subject.trim().toLowerCase(),
    day,
  ].join("\n");

  return createHash("sha256").update(material, "utf8").digest("hex");
}

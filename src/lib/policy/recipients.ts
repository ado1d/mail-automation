import { normalizeAddress } from "./allowlist";

const EMAIL_PATTERN =
  /^[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}$/;

export interface RecipientList {
  valid: string[];
  invalid: string[];
}

/**
 * Normalises, validates and de-duplicates addresses without throwing: callers
 * need the invalid ones so the UI can point at exactly what is wrong.
 */
export function normalizeRecipients(addresses: readonly string[]): RecipientList {
  const valid: string[] = [];
  const invalid: string[] = [];
  const seen = new Set<string>();

  for (const raw of addresses) {
    const address = normalizeAddress(raw);

    if (!EMAIL_PATTERN.test(address) || /[\r\n]/.test(raw)) {
      invalid.push(address);
      continue;
    }

    if (seen.has(address)) continue;
    seen.add(address);
    valid.push(address);
  }

  return { valid, invalid };
}

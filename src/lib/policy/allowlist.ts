/**
 * Allowlisting. Two rule shapes: one exact address, or one whole domain.
 *
 * A domain rule deliberately does not cover its subdomains. `acme.com` and
 * `mail.acme.com` are usually different tenants, so inheriting trust downward
 * would let a compromised subdomain receive mail you never approved.
 */

export interface AllowRule {
  pattern: string;
  mode: "exact" | "domain";
}

const EMAIL_PATTERN =
  /^[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}$/;

const DOMAIN_PATTERN =
  /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;

export function normalizeAddress(email: string): string {
  return email.trim().toLowerCase();
}

/** Validates and canonicalises a rule before it reaches the policy engine. */
export function parseAllowPattern(input: {
  pattern: string;
  mode: "exact" | "domain";
}): AllowRule {
  const pattern = normalizeAddress(input.pattern);
  if (!pattern) throw new Error("allowlist pattern must not be empty");

  if (input.mode === "domain") {
    if (!DOMAIN_PATTERN.test(pattern)) {
      throw new Error(
        `allowlist domain must be a bare domain like "acme.com", got "${input.pattern}"`,
      );
    }
    return { pattern, mode: "domain" };
  }

  if (!EMAIL_PATTERN.test(pattern)) {
    throw new Error(
      `allowlist address must be a full email address, got "${input.pattern}"`,
    );
  }
  return { pattern, mode: "exact" };
}

export function isAllowlisted(
  email: string,
  rules: readonly AllowRule[],
): boolean {
  const address = normalizeAddress(email);
  if (!EMAIL_PATTERN.test(address)) return false;

  const domain = address.slice(address.lastIndexOf("@") + 1);

  return rules.some((rule) =>
    rule.mode === "domain" ? domain === rule.pattern : address === rule.pattern,
  );
}

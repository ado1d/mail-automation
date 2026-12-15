/**
 * Structured logging.
 *
 * Every line is one JSON object on stderr, so the output can be piped into a
 * log file and grepped without a parser. The one rule that matters here:
 * recipient addresses are never written in full. A log file is copied around,
 * attached to bug reports and kept for years; an email address is personal data
 * and most of the time only the domain and a stable hash are needed to debug.
 */

export type LogLevel = "debug" | "info" | "warn" | "error";

const LEVEL_ORDER: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
};

export type LogFields = Record<string, unknown>;

export interface LogRecord {
  level: LogLevel;
  message: string;
  context?: string;
  fields?: LogFields;
  timestamp: string;
}

/**
 * A short, stable hash of an address, so the same recipient can be correlated
 * across log lines without the address itself appearing anywhere.
 */
export function recipientFingerprint(address: string): string {
  const trimmed = address.trim().toLowerCase();
  if (!trimmed) return "anon:empty";

  // djb2: cheap, and collisions here only cost a confusing log line.
  let hash = 5381;
  for (let index = 0; index < trimmed.length; index += 1) {
    hash = ((hash << 5) + hash + trimmed.charCodeAt(index)) | 0;
  }

  const domain = trimmed.includes("@")
    ? trimmed.slice(trimmed.indexOf("@") + 1)
    : "";
  const domainPart = domain ? `:${domain}` : "";
  return `fp:${(hash >>> 0).toString(36)}${domainPart}`;
}

/**
 * Replaces recipient addresses with fingerprints.
 *
 * Anything that looks like an email address is replaced, wherever it sits in
 * the field tree, so a subject line that mentions the recipient is covered too.
 */
export function redactRecipients(fields: LogFields): LogFields {
  const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;

  const walk = (value: unknown, depth: number): unknown => {
    if (depth > 6) return "[deep]";
    if (typeof value === "string") {
      return value.replace(EMAIL, (match) => recipientFingerprint(match));
    }
    if (Array.isArray(value)) {
      return value.map((item) => walk(item, depth + 1));
    }
    if (value && typeof value === "object") {
      const result: LogFields = {};
      for (const [key, item] of Object.entries(value as LogFields)) {
        result[key] = walk(item, depth + 1);
      }
      return result;
    }
    return value;
  };

  return walk(fields, 0) as LogFields;
}

/** Field names whose values are secret and must never be written out. */
const SECRET_KEYS = new Set([
  "apikey",
  "api_key",
  "authorization",
  "clientsecret",
  "client_secret",
  "password",
  "refresh_token",
  "refreshtoken",
  "secret",
  "token",
  "mail_token_key",
]);

function redactSecrets(fields: LogFields): LogFields {
  const result: LogFields = {};
  for (const [key, value] of Object.entries(fields)) {
    if (SECRET_KEYS.has(key.toLowerCase())) {
      result[key] = "[redacted]";
      continue;
    }
    result[key] = value;
  }
  return result;
}

let minimumLevel: LogLevel = "info";

/** Raises or lowers the threshold. Anything below it is dropped. */
export function setLogLevel(level: LogLevel): void {
  minimumLevel = level;
}

export function getLogLevel(): LogLevel {
  return minimumLevel;
}

function emit(record: LogRecord): void {
  if (LEVEL_ORDER[record.level] < LEVEL_ORDER[minimumLevel]) return;

  const line = JSON.stringify(record);
  // stderr keeps logs out of the way of anything that prints to stdout.
  console.error(line);
}

/**
 * Writes one structured record. Fields are redacted before they are written.
 */
export function log(
  level: LogLevel,
  message: string,
  fields: LogFields = {},
  context?: string,
): void {
  emit({
    level,
    message,
    context,
    fields: redactRecipients(redactSecrets(fields)),
    timestamp: new Date().toISOString(),
  });
}

/**
 * A logger bound to a context string, so call sites do not repeat it.
 *
 * `logger.warn("send blocked", { reasons })` reads better at the call site
 * than `log("warn", "send blocked", { reasons }, "send.service")`, and the
 * context is what makes the line searchable later.
 */
export function createLogger(context: string) {
  return {
    debug: (message: string, fields?: LogFields) =>
      log("debug", message, fields, context),
    info: (message: string, fields?: LogFields) =>
      log("info", message, fields, context),
    warn: (message: string, fields?: LogFields) =>
      log("warn", message, fields, context),
    error: (message: string, fields?: LogFields) =>
      log("error", message, fields, context),
  };
}

export type Logger = ReturnType<typeof createLogger>;

import { z } from "zod";

const KEY_BYTES = 32;

/** Thrown when the environment is missing or has invalid values. */
export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfigError";
  }
}

const optionalPositiveInt = (name: string, fallback: number) =>
  z
    .string()
    .optional()
    .transform((value, ctx) => {
      if (value === undefined || value.trim() === "") return fallback;
      const parsed = Number(value);
      if (!Number.isInteger(parsed) || parsed < 1) {
        ctx.addIssue({
          code: "custom",
          message: `${name} must be a positive integer`,
        });
        return z.NEVER;
      }
      return parsed;
    });

const envSchema = z.object({
  MAIL_TOKEN_KEY: z.string().min(1),
  GOOGLE_CLIENT_ID: z.string().optional(),
  GOOGLE_CLIENT_SECRET: z.string().optional(),
  GOOGLE_REDIRECT_URI: z
    .string()
    .optional()
    .transform((value) => value || "http://localhost:3100/api/auth/google/callback"),
  // PostgreSQL (Neon) pooled runtime URL. When set, the container uses
  // PostgreSQL; unset (the default) runs on SQLite.
  DATABASE_URL: z.string().optional(),
  // SQLite — runtime path in PR2a, test fixture, and migration source
  MAIL_DB_PATH: z
    .string()
    .optional()
    .transform((value) => value || "./data/mail.db"),
  MAIL_KILL_SWITCH: z
    .string()
    .optional()
    .transform((value) => value === "1" || value === "true"),
  MAIL_DAILY_CAP: optionalPositiveInt("MAIL_DAILY_CAP", 50),
  MAIL_PER_RECIPIENT_CAP: optionalPositiveInt("MAIL_PER_RECIPIENT_CAP", 1),
  MAIL_CAMPAIGN_RUN_CAP: optionalPositiveInt("MAIL_CAMPAIGN_RUN_CAP", 25),
  MAIL_AUTOREPLY_THREAD_CAP: optionalPositiveInt(
    "MAIL_AUTOREPLY_THREAD_CAP",
    2,
  ),
  MAIL_MAX_RECIPIENTS: optionalPositiveInt("MAIL_MAX_RECIPIENTS", 20),
  MAIL_RATE_LIMIT_PER_MINUTE: optionalPositiveInt(
    "MAIL_RATE_LIMIT_PER_MINUTE",
    30,
  ),
  MAIL_AUTOREPLY_ENABLED: z
    .string()
    .optional()
    .transform((value) => value === "1" || value === "true"),
  MAIL_AUTOREPLY_MIN_CONFIDENCE: z
    .string()
    .optional()
    .transform((value) => {
      const parsed = Number(value);
      return Number.isFinite(parsed) && parsed > 0 && parsed <= 1 ? parsed : 0.8;
    }),
  MAIL_WATCHER_POLL_SECONDS: optionalPositiveInt(
    "MAIL_WATCHER_POLL_SECONDS",
    120,
  ),
  MAIL_SCHEDULER_TICK_SECONDS: optionalPositiveInt(
    "MAIL_SCHEDULER_TICK_SECONDS",
    60,
  ),
  MAIL_DIGEST_HOUR: z
    .string()
    .optional()
    .transform((value) => {
      const parsed = Number(value);
      return Number.isInteger(parsed) && parsed >= 0 && parsed <= 23 ? parsed : 8;
    }),
  MAIL_LOG_LEVEL: z
    .enum(["debug", "info", "warn", "error"])
    .optional()
    .transform((value) => value ?? "info"),
  OPENAI_API_KEY: z.string().optional(),
  AI_MODEL: z
    .string()
    .optional()
    .transform((value) => value || "gpt-6-luna"),
});

export interface AppConfig {
  google: {
    clientId: string;
    clientSecret: string;
    redirectUri: string;
    /** False until both halves of the OAuth client are present. */
    configured: boolean;
  };
  ai: {
    apiKey: string;
    model: string;
    /** False until OPENAI_API_KEY is present; the UI says so instead of failing a request. */
    configured: boolean;
  };
  tokenKey: string;
  /** PostgreSQL URL (pooled); null selects the SQLite runtime. */
  databaseUrl: string | null;
  /** SQLite path used when DATABASE_URL is unset, for tests, and as the migration source. */
  dbPath: string;
  killSwitch: boolean;
  limits: {
    dailyEmails: number;
    perRecipientPerDay: number;
    perCampaignRun: number;
    autoRepliesPerThread: number;
    maxRecipientsPerMessage: number;
  };
  /** Requests allowed per minute, per route, for the local API. */
  rateLimit: {
    requestsPerMinute: number;
  };
  /** The inbox watcher and automatic replies. Off unless explicitly enabled. */
  autoreply: {
    enabled: boolean;
    /** Below this the reply is held as a draft instead of being sent. */
    minConfidence: number;
    pollSeconds: number;
  };
  /** The in-process scheduler that drains the jobs table. */
  scheduler: {
    tickSeconds: number;
    /** Local hour of day the daily digest is sent. */
    digestHour: number;
  };
  logLevel: "debug" | "info" | "warn" | "error";
}

/**
 * Parses and validates configuration. Pure: takes the environment as input so
 * tests never touch `process.env`.
 */
export function loadConfig(env: Record<string, string | undefined>): AppConfig {
  const parsed = envSchema.safeParse(env);

  if (!parsed.success) {
    const missing = new Set<string>();
    for (const issue of parsed.error.issues) {
      const field = issue.path[0];
      if (typeof field === "string") missing.add(field);
    }
    throw new ConfigError(
      `Invalid configuration. Add these to .env.local: ${[...missing].join(", ")}`,
    );
  }

  const data = parsed.data;
  const keyBytes = Buffer.from(data.MAIL_TOKEN_KEY, "base64");

  if (keyBytes.length !== KEY_BYTES) {
    throw new ConfigError(
      `MAIL_TOKEN_KEY must decode to ${KEY_BYTES} bytes. Generate one with: node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"`,
    );
  }

  return {
    google: {
      clientId: data.GOOGLE_CLIENT_ID ?? "",
      clientSecret: data.GOOGLE_CLIENT_SECRET ?? "",
      redirectUri: data.GOOGLE_REDIRECT_URI,
      configured: Boolean(data.GOOGLE_CLIENT_ID && data.GOOGLE_CLIENT_SECRET),
    },
    ai: {
      apiKey: data.OPENAI_API_KEY ?? "",
      model: data.AI_MODEL,
      configured: Boolean(data.OPENAI_API_KEY),
    },
    tokenKey: data.MAIL_TOKEN_KEY,
    databaseUrl: data.DATABASE_URL ?? null,
    dbPath: data.MAIL_DB_PATH,
    killSwitch: data.MAIL_KILL_SWITCH,
    limits: {
      dailyEmails: data.MAIL_DAILY_CAP,
      perRecipientPerDay: data.MAIL_PER_RECIPIENT_CAP,
      perCampaignRun: data.MAIL_CAMPAIGN_RUN_CAP,
      autoRepliesPerThread: data.MAIL_AUTOREPLY_THREAD_CAP,
      maxRecipientsPerMessage: data.MAIL_MAX_RECIPIENTS,
    },
    rateLimit: {
      requestsPerMinute: data.MAIL_RATE_LIMIT_PER_MINUTE,
    },
    autoreply: {
      enabled: data.MAIL_AUTOREPLY_ENABLED,
      minConfidence: data.MAIL_AUTOREPLY_MIN_CONFIDENCE,
      pollSeconds: data.MAIL_WATCHER_POLL_SECONDS,
    },
    scheduler: {
      tickSeconds: data.MAIL_SCHEDULER_TICK_SECONDS,
      digestHour: data.MAIL_DIGEST_HOUR,
    },
    logLevel: data.MAIL_LOG_LEVEL,
  };
}

let cached: AppConfig | null = null;

/** Process-wide config, loaded once on first use. */
export function getConfig(): AppConfig {
  if (!cached) cached = loadConfig(process.env);
  return cached;
}

/** Test helper: clears the memoised config. */
export function resetConfigForTests(): void {
  cached = null;
}

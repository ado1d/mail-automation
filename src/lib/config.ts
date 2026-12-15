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
});

export interface AppConfig {
  google: {
    clientId: string;
    clientSecret: string;
    redirectUri: string;
    /** False until both halves of the OAuth client are present. */
    configured: boolean;
  };
  tokenKey: string;
  dbPath: string;
  killSwitch: boolean;
  limits: {
    dailyEmails: number;
    perRecipientPerDay: number;
    perCampaignRun: number;
    autoRepliesPerThread: number;
    maxRecipientsPerMessage: number;
  };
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
    tokenKey: data.MAIL_TOKEN_KEY,
    dbPath: data.MAIL_DB_PATH,
    killSwitch: data.MAIL_KILL_SWITCH,
    limits: {
      dailyEmails: data.MAIL_DAILY_CAP,
      perRecipientPerDay: data.MAIL_PER_RECIPIENT_CAP,
      perCampaignRun: data.MAIL_CAMPAIGN_RUN_CAP,
      autoRepliesPerThread: data.MAIL_AUTOREPLY_THREAD_CAP,
      maxRecipientsPerMessage: data.MAIL_MAX_RECIPIENTS,
    },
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

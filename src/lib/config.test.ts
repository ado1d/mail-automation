import { describe, expect, it } from "vitest";
import { randomBytes } from "node:crypto";
import { ConfigError, loadConfig } from "./config";

function baseEnv() {
  return {
    MAIL_TOKEN_KEY: randomBytes(32).toString("base64"),
    GOOGLE_CLIENT_ID: "client-id.apps.googleusercontent.com",
    GOOGLE_CLIENT_SECRET: "client-secret",
  };
}

describe("loadConfig", () => {
  it("applies defaults for optional values", () => {
    const config = loadConfig(baseEnv());

    expect(config.google.redirectUri).toBe(
      "http://localhost:3100/api/auth/google/callback",
    );
    expect(config.dbPath).toBe("./data/mail.db");
    expect(config.killSwitch).toBe(false);
    expect(config.limits).toEqual({
      dailyEmails: 50,
      perRecipientPerDay: 1,
      perCampaignRun: 25,
      autoRepliesPerThread: 2,
      maxRecipientsPerMessage: 20,
    });
  });

  it("reads explicit values", () => {
    const env = {
      ...baseEnv(),
      GOOGLE_REDIRECT_URI: "http://127.0.0.1:4000/cb",
      MAIL_DB_PATH: "D:/tmp/custom.db",
      MAIL_KILL_SWITCH: "1",
      MAIL_DAILY_CAP: "120",
    };
    const config = loadConfig(env);

    expect(config.google.redirectUri).toBe("http://127.0.0.1:4000/cb");
    expect(config.dbPath).toBe("D:/tmp/custom.db");
    expect(config.killSwitch).toBe(true);
    expect(config.limits.dailyEmails).toBe(120);
  });

  it("treats any value other than 1/true as kill switch off", () => {
    for (const value of ["0", "false", "", "no"]) {
      expect(loadConfig({ ...baseEnv(), MAIL_KILL_SWITCH: value }).killSwitch).toBe(
        false,
      );
    }
    expect(loadConfig({ ...baseEnv(), MAIL_KILL_SWITCH: "true" }).killSwitch).toBe(
      true,
    );
  });

  it("reports the missing token key", () => {
    const error = (() => {
      try {
        loadConfig({});
        return null;
      } catch (caught) {
        return caught as ConfigError;
      }
    })();

    expect(error).toBeInstanceOf(ConfigError);
    expect(error?.message).toMatch(/MAIL_TOKEN_KEY/);
  });

  it("treats Google credentials as optional so setup can finish in the UI", () => {
    const config = loadConfig({ MAIL_TOKEN_KEY: randomBytes(32).toString("base64") });
    expect(config.google.configured).toBe(false);

    const full = loadConfig(baseEnv());
    expect(full.google.configured).toBe(true);
  });

  it("reports Google as unconfigured when only one half is present", () => {
    const config = loadConfig({
      MAIL_TOKEN_KEY: randomBytes(32).toString("base64"),
      GOOGLE_CLIENT_ID: "only-the-id",
    });
    expect(config.google.configured).toBe(false);
  });

  it("defaults the AI model and reports AI as unconfigured without a key", () => {
    const config = loadConfig(baseEnv());

    expect(config.ai.model).toBe("gpt-6-luna");
    expect(config.ai.apiKey).toBe("");
    expect(config.ai.configured).toBe(false);
  });

  it("reads the AI key and model", () => {
    const config = loadConfig({
      ...baseEnv(),
      OPENAI_API_KEY: "sk-test-key",
      AI_MODEL: "gpt-6-mini",
    });

    expect(config.ai).toEqual({
      apiKey: "sk-test-key",
      model: "gpt-6-mini",
      configured: true,
    });
  });

  it("treats an empty AI key as unconfigured", () => {
    const config = loadConfig({ ...baseEnv(), OPENAI_API_KEY: "" });
    expect(config.ai.configured).toBe(false);
    expect(config.ai.model).toBe("gpt-6-luna");
  });

  it("rejects a token key that is not 32 bytes", () => {
    expect(() =>
      loadConfig({
        ...baseEnv(),
        MAIL_TOKEN_KEY: randomBytes(16).toString("base64"),
      }),
    ).toThrow(/32 bytes/);
  });

  it("rejects a non-numeric limit", () => {
    expect(() => loadConfig({ ...baseEnv(), MAIL_DAILY_CAP: "lots" })).toThrow(
      /MAIL_DAILY_CAP/,
    );
  });

  it("never echoes secret values in the error message", () => {
    const key = randomBytes(16).toString("base64");
    const error = (() => {
      try {
        loadConfig({ ...baseEnv(), MAIL_TOKEN_KEY: key });
        return null;
      } catch (caught) {
        return caught as Error;
      }
    })();
    expect(error?.message).not.toContain(key);
  });
});

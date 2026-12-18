import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { getContainer, resetContainerForTests } from "./container";
import { resetConfigForTests } from "./config";

const originalDatabaseUrl = process.env.DATABASE_URL;
const originalTokenKey = process.env.MAIL_TOKEN_KEY;

function setEnv(key: string, value: string | undefined): void {
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
}

beforeEach(() => {
  resetContainerForTests();
  resetConfigForTests();
  setEnv("DATABASE_URL", undefined);
  setEnv("MAIL_TOKEN_KEY", Buffer.alloc(32).toString("base64"));
});

afterEach(() => {
  resetContainerForTests();
  resetConfigForTests();
  setEnv("DATABASE_URL", originalDatabaseUrl);
  setEnv("MAIL_TOKEN_KEY", originalTokenKey);
});

describe("container runtime", () => {
  it("refuses the SQLite fallback when DATABASE_URL is missing", () => {
    expect(() => getContainer()).toThrow(/DATABASE_URL is not set/);
  });

  it("builds a PostgreSQL container when DATABASE_URL is set", () => {
    setEnv("DATABASE_URL", "postgresql://user:pass@localhost:5432/test");

    const container = getContainer();

    expect(container.config.databaseUrl).toBe(process.env.DATABASE_URL);
    expect(container.dbHandle).toBeDefined();
  });
});
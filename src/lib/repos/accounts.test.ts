import { beforeEach, describe, expect, it } from "vitest";
import { randomBytes } from "node:crypto";
import { createDatabase, type DatabaseHandle } from "../db/client";
import { sqliteContext } from "../db/context";
import { createAccountsRepo } from "./accounts";

const tokenKey = randomBytes(32).toString("base64");

let handle: DatabaseHandle;
let repo: ReturnType<typeof createAccountsRepo>;

beforeEach(() => {
  handle = createDatabase(":memory:");
  repo = createAccountsRepo(sqliteContext(handle.db), tokenKey);
});

const sample = {
  id: "acc-1",
  email: "owner@gmail.com",
  refreshToken: "1//refresh-token-value",
  scopes: "gmail.send gmail.readonly",
};

describe("accounts repo", () => {
  it("stores the refresh token sealed, never in plaintext", async () => {
    await repo.upsert(sample);
    const row = handle.raw
      .prepare("select refresh_token from accounts where id = ?")
      .get("acc-1") as { refresh_token: string };

    expect(row.refresh_token).not.toContain("refresh-token-value");
    expect(row.refresh_token.startsWith("v1.")).toBe(true);
  });

  it("returns the decrypted refresh token", async () => {
    await repo.upsert(sample);
    expect(await repo.getRefreshToken("acc-1")).toBe(sample.refreshToken);
  });

  it("lists accounts without exposing tokens", async () => {
    await repo.upsert(sample);
    const [account] = await repo.list();
    expect(account.email).toBe("owner@gmail.com");
    expect(account).not.toHaveProperty("refreshToken");
  });

  it("updates an existing account on re-connect", async () => {
    await repo.upsert(sample);
    await repo.upsert({ ...sample, refreshToken: "1//rotated", scopes: "gmail.send" });

    expect(await repo.getRefreshToken("acc-1")).toBe("1//rotated");
    expect(await repo.list()).toHaveLength(1);
  });

  it("marks an account revoked", async () => {
    await repo.upsert(sample);
    await repo.markRevoked("acc-1");
    expect((await repo.list())[0].status).toBe("revoked");
  });

  it("throws a clear error when the account is missing", async () => {
    await expect(repo.getRefreshToken("nope")).rejects.toThrow(/not found/i);
  });
});
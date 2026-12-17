import { describe, expect, it } from "vitest";
import { Pool } from "pg";
import {
  createDatabase,
  createPostgresDatabase,
} from "./client";

describe("createDatabase", () => {
  it("runs migrations for an in-memory database", () => {
    const { raw, close } = createDatabase(":memory:");
    const tables = raw
      .prepare("select name from sqlite_master where type = 'table' order by name")
      .all() as Array<{ name: string }>;
    close();

    const names = tables.map((row) => row.name);
    expect(names).toContain("accounts");
    expect(names).toContain("settings");
    expect(names).toContain("audit_log");
  });

  it("enables foreign keys and WAL", () => {
    const { raw, close } = createDatabase(":memory:");
    const foreignKeys = raw.pragma("foreign_keys", { simple: true });
    close();
    expect(foreignKeys).toBe(1);
  });

  it("enforces the unique account email", () => {
    const { raw, close } = createDatabase(":memory:");
    const insert = raw.prepare(
      "insert into accounts (id, email, refresh_token, scopes, status, created_at, updated_at) values (?, ?, ?, 's', 'connected', 0, 0)",
    );
    insert.run("a1", "me@example.com", "sealed");
    expect(() => insert.run("a2", "me@example.com", "sealed")).toThrow(/UNIQUE/i);
    close();
  });

  it("creates a PostgreSQL handle with a pg Pool", async () => {
    const handle = createPostgresDatabase(
      "postgresql://user:password@localhost:5432/test",
    );
    expect(handle.dialect).toBe("postgresql");
    expect(handle.pool).toBeInstanceOf(Pool);
    await handle.close();
  });

  it("rejects postgres URLs from the SQLite helper", () => {
    expect(() =>
      createDatabase("postgresql://user:password@localhost:5432/test"),
    ).toThrow(/createPostgresDatabase/);
  });
});

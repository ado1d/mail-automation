import { beforeEach, describe, expect, it } from "vitest";
import { createDatabase, type DatabaseHandle } from "../db/client";
import { sqliteContext } from "../db/context";
import { createSettingsRepo } from "./settings";

let handle: DatabaseHandle;
let repo: ReturnType<typeof createSettingsRepo>;

beforeEach(() => {
  handle = createDatabase(":memory:");
  repo = createSettingsRepo(sqliteContext(handle.db));
});

describe("settings repo", () => {
  it("returns the fallback for an unset key", async () => {
    expect(await repo.get("dailyCap", 50)).toBe(50);
  });

  it("round-trips structured values", async () => {
    await repo.set("allowlist", { domains: ["acme.com"], addresses: [] });
    expect(await repo.get("allowlist", null)).toEqual({
      domains: ["acme.com"],
      addresses: [],
    });
  });

  it("overwrites on repeated set", async () => {
    await repo.set("dailyCap", 10);
    await repo.set("dailyCap", 20);
    expect(await repo.get("dailyCap", 0)).toBe(20);
  });

  it("falls back when a stored value is corrupt JSON", async () => {
    handle.raw
      .prepare("insert into settings (key, value, updated_at) values (?, ?, 0)")
      .run("broken", "{not json");
    expect(await repo.get("broken", "fallback")).toBe("fallback");
  });

  it("lists all keys", async () => {
    await repo.set("a", 1);
    await repo.set("b", 2);
    expect(await repo.all()).toEqual({ a: 1, b: 2 });
  });
});
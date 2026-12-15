import { beforeEach, describe, expect, it } from "vitest";
import { createDatabase, type DatabaseHandle } from "../db/client";
import { createSettingsRepo } from "./settings";

let handle: DatabaseHandle;
let repo: ReturnType<typeof createSettingsRepo>;

beforeEach(() => {
  handle = createDatabase(":memory:");
  repo = createSettingsRepo(handle.db);
});

describe("settings repo", () => {
  it("returns the fallback for an unset key", () => {
    expect(repo.get("dailyCap", 50)).toBe(50);
  });

  it("round-trips structured values", () => {
    repo.set("allowlist", { domains: ["acme.com"], addresses: [] });
    expect(repo.get("allowlist", null)).toEqual({
      domains: ["acme.com"],
      addresses: [],
    });
  });

  it("overwrites on repeated set", () => {
    repo.set("dailyCap", 10);
    repo.set("dailyCap", 20);
    expect(repo.get("dailyCap", 0)).toBe(20);
  });

  it("falls back when a stored value is corrupt JSON", () => {
    handle.raw
      .prepare("insert into settings (key, value, updated_at) values (?, ?, 0)")
      .run("broken", "{not json");
    expect(repo.get("broken", "fallback")).toBe("fallback");
  });

  it("lists all keys", () => {
    repo.set("a", 1);
    repo.set("b", 2);
    expect(repo.all()).toEqual({ a: 1, b: 2 });
  });
});

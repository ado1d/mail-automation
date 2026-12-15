import { beforeEach, describe, expect, it } from "vitest";
import { createDatabase, type DatabaseHandle } from "../db/client";
import { createAllowlistRepo } from "./allowlist-rules";

let handle: DatabaseHandle;
let repo: ReturnType<typeof createAllowlistRepo>;

beforeEach(() => {
  handle = createDatabase(":memory:");
  repo = createAllowlistRepo(handle.db);
});

describe("allowlist repo", () => {
  it("adds a domain rule and returns it as a policy rule", () => {
    repo.add({ pattern: "Acme.com", mode: "domain" });
    expect(repo.activeRules()).toEqual([{ pattern: "acme.com", mode: "domain" }]);
  });

  it("rejects a malformed pattern", () => {
    expect(() => repo.add({ pattern: "not a domain", mode: "domain" })).toThrow(
      /domain/i,
    );
    expect(() => repo.add({ pattern: "acme.com", mode: "exact" })).toThrow(
      /address/i,
    );
  });

  it("is idempotent for the same pattern and mode", () => {
    repo.add({ pattern: "acme.com", mode: "domain" });
    repo.add({ pattern: "ACME.com", mode: "domain" });
    expect(repo.list()).toHaveLength(1);
  });

  it("keeps an exact rule alongside a domain rule", () => {
    repo.add({ pattern: "acme.com", mode: "domain" });
    repo.add({ pattern: "boss@acme.com", mode: "exact" });
    expect(repo.list()).toHaveLength(2);
  });

  it("drops inactive rules from the policy view", () => {
    repo.add({ pattern: "acme.com", mode: "domain" });
    const rule = repo.list()[0];
    repo.setActive(rule.id, false);

    expect(repo.activeRules()).toEqual([]);
    expect(repo.list({ includeInactive: true })).toHaveLength(1);
  });

  it("removes a rule", () => {
    repo.add({ pattern: "acme.com", mode: "domain" });
    const rule = repo.list()[0];
    repo.remove(rule.id);
    expect(repo.list()).toEqual([]);
  });
});

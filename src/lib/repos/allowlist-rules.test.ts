import { beforeEach, describe, expect, it } from "vitest";
import { createDatabase, type DatabaseHandle } from "../db/client";
import { sqliteContext } from "../db/context";
import { createAllowlistRepo } from "./allowlist-rules";

let handle: DatabaseHandle;
let repo: ReturnType<typeof createAllowlistRepo>;

beforeEach(() => {
  handle = createDatabase(":memory:");
  repo = createAllowlistRepo(sqliteContext(handle.db));
});

describe("allowlist repo", () => {
  it("adds a domain rule and returns it as a policy rule", async () => {
    await repo.add({ pattern: "Acme.com", mode: "domain" });
    expect(await repo.activeRules()).toEqual([{ pattern: "acme.com", mode: "domain" }]);
  });

  it("rejects a malformed pattern", async () => {
    await expect(repo.add({ pattern: "not a domain", mode: "domain" })).rejects.toThrow(
      /domain/i,
    );
    await expect(repo.add({ pattern: "acme.com", mode: "exact" })).rejects.toThrow(
      /address/i,
    );
  });

  it("is idempotent for the same pattern and mode", async () => {
    await repo.add({ pattern: "acme.com", mode: "domain" });
    await repo.add({ pattern: "ACME.com", mode: "domain" });
    expect(await repo.list()).toHaveLength(1);
  });

  it("keeps an exact rule alongside a domain rule", async () => {
    await repo.add({ pattern: "acme.com", mode: "domain" });
    await repo.add({ pattern: "boss@acme.com", mode: "exact" });
    expect(await repo.list()).toHaveLength(2);
  });

  it("drops inactive rules from the policy view", async () => {
    await repo.add({ pattern: "acme.com", mode: "domain" });
    const rule = (await repo.list())[0];
    await repo.setActive(rule.id, false);

    expect(await repo.activeRules()).toEqual([]);
    expect(await repo.list({ includeInactive: true })).toHaveLength(1);
  });

  it("removes a rule", async () => {
    await repo.add({ pattern: "acme.com", mode: "domain" });
    const rule = (await repo.list())[0];
    await repo.remove(rule.id);
    expect(await repo.list()).toEqual([]);
  });
});
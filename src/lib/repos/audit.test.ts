import { beforeEach, describe, expect, it } from "vitest";
import { createDatabase, type DatabaseHandle } from "../db/client";
import { createAuditRepo } from "./audit";

let handle: DatabaseHandle;
let repo: ReturnType<typeof createAuditRepo>;

beforeEach(() => {
  handle = createDatabase(":memory:");
  repo = createAuditRepo(handle.db);
});

describe("audit repo", () => {
  it("records an entry and returns its id", () => {
    const id = repo.record({ actor: "user", action: "gmail.connected" });
    expect(id).toBeGreaterThan(0);
  });

  it("round-trips structured detail", () => {
    repo.record({
      actor: "ai",
      action: "email.sent",
      subjectId: "msg-1",
      detail: { model: "gpt-4o-mini", tokens: 412 },
    });

    const [entry] = repo.recent(1);
    expect(entry.action).toBe("email.sent");
    expect(entry.subjectId).toBe("msg-1");
    expect(entry.detail).toEqual({ model: "gpt-4o-mini", tokens: 412 });
  });

  it("returns newest first and honours the limit", () => {
    repo.record({ actor: "user", action: "first" });
    repo.record({ actor: "user", action: "second" });
    repo.record({ actor: "user", action: "third" });

    const entries = repo.recent(2);
    expect(entries.map((e) => e.action)).toEqual(["third", "second"]);
  });

  it("defaults detail to an empty object", () => {
    repo.record({ actor: "system", action: "boot" });
    expect(repo.recent(1)[0].detail).toEqual({});
  });
});

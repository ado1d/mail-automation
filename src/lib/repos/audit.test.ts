import { beforeEach, describe, expect, it } from "vitest";
import { createDatabase, type DatabaseHandle } from "../db/client";
import { sqliteContext } from "../db/context";
import { createAuditRepo } from "./audit";

let handle: DatabaseHandle;
let repo: ReturnType<typeof createAuditRepo>;

beforeEach(() => {
  handle = createDatabase(":memory:");
  repo = createAuditRepo(sqliteContext(handle.db));
});

describe("audit repo", () => {
  it("records an entry and returns its id", async () => {
    const id = await repo.record({ actor: "user", action: "gmail.connected" });
    expect(id).toBeGreaterThan(0);
  });

  it("round-trips structured detail", async () => {
    await repo.record({
      actor: "ai",
      action: "email.sent",
      subjectId: "msg-1",
      detail: { model: "gpt-4o-mini", tokens: 412 },
    });

    const [entry] = await repo.recent(1);
    expect(entry.action).toBe("email.sent");
    expect(entry.subjectId).toBe("msg-1");
    expect(entry.detail).toEqual({ model: "gpt-4o-mini", tokens: 412 });
  });

  it("returns newest first and honours the limit", async () => {
    await repo.record({ actor: "user", action: "first" });
    await repo.record({ actor: "user", action: "second" });
    await repo.record({ actor: "user", action: "third" });

    const entries = await repo.recent(2);
    expect(entries.map((e) => e.action)).toEqual(["third", "second"]);
  });

  it("defaults detail to an empty object", async () => {
    await repo.record({ actor: "system", action: "boot" });
    expect((await repo.recent(1))[0].detail).toEqual({});
  });
});
import { beforeEach, describe, expect, it } from "vitest";
import { createDatabase, type DatabaseHandle } from "../db/client";
import { sqliteContext } from "../db/context";
import { createJobsRepo } from "./jobs";

let handle: DatabaseHandle;
let repo: ReturnType<typeof createJobsRepo>;

beforeEach(() => {
  handle = createDatabase(":memory:");
  repo = createJobsRepo(sqliteContext(handle.db));
});

describe("jobs repo", () => {
  it("enqueues a pending job", async () => {
    await repo.enqueue({ id: "j1", kind: "digest", payload: { to: "me@acme.com" } });

    const job = await repo.get("j1");
    expect(job?.status).toBe("pending");
    expect(job?.kind).toBe("digest");
    expect(job?.payload).toEqual({ to: "me@acme.com" });
    expect(job?.attempts).toBe(0);
  });

  it("returns nothing for a job that was never queued", async () => {
    expect(await repo.get("nope")).toBeNull();
  });

  it("does not return a job that is not due yet", async () => {
    const now = new Date("2026-01-01T10:00:00Z");
    await repo.enqueue({
      id: "j1",
      kind: "digest",
      runAt: new Date("2026-01-01T11:00:00Z"),
    });

    expect(await repo.due(now)).toHaveLength(0);
  });

  it("returns a job whose time has come, oldest first", async () => {
    const now = new Date("2026-01-01T12:00:00Z");
    await repo.enqueue({
      id: "later",
      kind: "digest",
      runAt: new Date("2026-01-01T11:00:00Z"),
    });
    await repo.enqueue({
      id: "earlier",
      kind: "digest",
      runAt: new Date("2026-01-01T09:00:00Z"),
    });

    expect((await repo.due(now)).map((job) => job.id)).toEqual(["earlier", "later"]);
  });

  it("does not return a job that is already running", async () => {
    const now = new Date("2026-01-01T12:00:00Z");
    await repo.enqueue({ id: "j1", kind: "digest" });
    await repo.markRunning("j1");

    expect(await repo.due(now)).toHaveLength(0);
  });

  it("lets only one caller claim a job", async () => {
    await repo.enqueue({ id: "j1", kind: "digest" });

    expect(await repo.markRunning("j1")).not.toBeNull();
    expect(await repo.markRunning("j1")).toBeNull();
  });

  it("requires the claim attempt to finish a job", async () => {
    await repo.enqueue({ id: "j1", kind: "digest" });
    const attempt = await repo.markRunning("j1");
    expect(attempt).not.toBeNull();

    expect(await repo.markDone("j1", (attempt ?? 0) + 1)).toBe(false);
    expect((await repo.get("j1"))?.status).toBe("running");

    expect(await repo.markDone("j1", attempt!)).toBe(true);
    expect((await repo.get("j1"))?.status).toBe("done");
  });

  it("requires the claim attempt to record a failure", async () => {
    await repo.enqueue({ id: "j1", kind: "digest" });
    const attempt = await repo.markRunning("j1");
    expect(attempt).not.toBeNull();

    expect(await repo.markFailed("j1", "stale", 3, (attempt ?? 0) + 1)).toBe(false);
    expect((await repo.get("j1"))?.status).toBe("running");

    expect(await repo.markFailed("j1", "boom", 3, attempt!)).toBe(true);
    expect((await repo.get("j1"))?.status).toBe("pending");
  });

  it("counts the attempt when it claims a job", async () => {
    await repo.enqueue({ id: "j1", kind: "digest" });
    await repo.markRunning("j1");

    expect((await repo.get("j1"))?.attempts).toBe(1);
  });

  it("marks a job done and clears the error", async () => {
    await repo.enqueue({ id: "j1", kind: "digest" });
    await repo.markRunning("j1");
    await repo.markDone("j1");

    expect(await repo.get("j1")).toMatchObject({ status: "done", lastError: null });
  });

  it("retries a failed job a minute later", async () => {
    await repo.enqueue({ id: "j1", kind: "digest" });
    await repo.markRunning("j1");
    await repo.markFailed("j1", "gmail said no");

    const job = await repo.get("j1");
    expect(job?.status).toBe("pending");
    expect(job?.lastError).toBe("gmail said no");
    expect(job?.runAt.getTime()).toBeGreaterThan(Date.now());
  });

  it("parks a job that has failed too many times", async () => {
    await repo.enqueue({ id: "j1", kind: "digest" });

    for (let attempt = 0; attempt < 3; attempt += 1) {
      await repo.markRunning("j1");
      await repo.markFailed("j1", "gmail said no");
    }

    expect((await repo.get("j1"))?.status).toBe("failed");
  });

  it("puts a job left running by a dead process back in the queue", async () => {
    await repo.enqueue({ id: "j1", kind: "digest" });
    await repo.markRunning("j1");

    // Age the lease past the stale threshold, as a dead process would leave it.
    handle.raw
      .prepare("update jobs set updated_at = ? where id = ?")
      .run(Date.now() - 60 * 60 * 1000, "j1");

    expect(await repo.recoverStale()).toBe(1);
    expect((await repo.get("j1"))?.status).toBe("pending");
  });

  it("does not recover a job that is still inside its lease", async () => {
    await repo.enqueue({ id: "j1", kind: "digest" });
    await repo.markRunning("j1");

    expect(await repo.recoverStale()).toBe(0);
    expect((await repo.get("j1"))?.status).toBe("running");
  });

  it("counts jobs by status", async () => {
    await repo.enqueue({ id: "j1", kind: "digest" });
    await repo.enqueue({ id: "j2", kind: "digest" });
    await repo.markRunning("j2");
    await repo.markDone("j2");

    expect(await repo.countByStatus("pending")).toBe(1);
    expect(await repo.countByStatus("running")).toBe(0);
    expect(await repo.countByStatus("done")).toBe(1);
  });

  it("re-queueing the same id replaces the job rather than duplicating it", async () => {
    await repo.enqueue({ id: "j1", kind: "digest", payload: { to: "a@acme.com" } });
    await repo.enqueue({ id: "j1", kind: "digest", payload: { to: "b@acme.com" } });

    expect(await repo.list()).toHaveLength(1);
    expect((await repo.get("j1"))?.payload).toEqual({ to: "b@acme.com" });
  });

  it("treats a corrupt payload as empty rather than throwing", async () => {
    await repo.enqueue({ id: "j1", kind: "digest" });
    handle.raw
      .prepare("update jobs set payload = ? where id = ?")
      .run("{not json", "j1");

    expect((await repo.get("j1"))?.payload).toEqual({});
  });

  it("removes a job", async () => {
    await repo.enqueue({ id: "j1", kind: "digest" });
    await repo.remove("j1");

    expect(await repo.get("j1")).toBeNull();
  });
});
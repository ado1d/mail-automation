import { beforeEach, describe, expect, it } from "vitest";
import { createDatabase, type DatabaseHandle } from "../db/client";
import { createJobsRepo } from "./jobs";

let handle: DatabaseHandle;
let repo: ReturnType<typeof createJobsRepo>;

beforeEach(() => {
  handle = createDatabase(":memory:");
  repo = createJobsRepo(handle.db);
});

describe("jobs repo", () => {
  it("enqueues a pending job", () => {
    repo.enqueue({ id: "j1", kind: "digest", payload: { to: "me@acme.com" } });

    const job = repo.get("j1");
    expect(job?.status).toBe("pending");
    expect(job?.kind).toBe("digest");
    expect(job?.payload).toEqual({ to: "me@acme.com" });
    expect(job?.attempts).toBe(0);
  });

  it("returns nothing for a job that was never queued", () => {
    expect(repo.get("nope")).toBeNull();
  });

  it("does not return a job that is not due yet", () => {
    const now = new Date("2026-01-01T10:00:00Z");
    repo.enqueue({
      id: "j1",
      kind: "digest",
      runAt: new Date("2026-01-01T11:00:00Z"),
    });

    expect(repo.due(now)).toHaveLength(0);
  });

  it("returns a job whose time has come, oldest first", () => {
    const now = new Date("2026-01-01T12:00:00Z");
    repo.enqueue({
      id: "later",
      kind: "digest",
      runAt: new Date("2026-01-01T11:00:00Z"),
    });
    repo.enqueue({
      id: "earlier",
      kind: "digest",
      runAt: new Date("2026-01-01T09:00:00Z"),
    });

    expect(repo.due(now).map((job) => job.id)).toEqual(["earlier", "later"]);
  });

  it("does not return a job that is already running", () => {
    const now = new Date("2026-01-01T12:00:00Z");
    repo.enqueue({ id: "j1", kind: "digest" });
    repo.markRunning("j1");

    expect(repo.due(now)).toHaveLength(0);
  });

  it("lets only one caller claim a job", () => {
    repo.enqueue({ id: "j1", kind: "digest" });

    expect(repo.markRunning("j1")).toBe(true);
    expect(repo.markRunning("j1")).toBe(false);
  });

  it("counts the attempt when it claims a job", () => {
    repo.enqueue({ id: "j1", kind: "digest" });
    repo.markRunning("j1");

    expect(repo.get("j1")?.attempts).toBe(1);
  });

  it("marks a job done and clears the error", () => {
    repo.enqueue({ id: "j1", kind: "digest" });
    repo.markRunning("j1");
    repo.markDone("j1");

    expect(repo.get("j1")).toMatchObject({ status: "done", lastError: null });
  });

  it("retries a failed job a minute later", () => {
    repo.enqueue({ id: "j1", kind: "digest" });
    repo.markRunning("j1");
    repo.markFailed("j1", "gmail said no");

    const job = repo.get("j1");
    expect(job?.status).toBe("pending");
    expect(job?.lastError).toBe("gmail said no");
    expect(job?.runAt.getTime()).toBeGreaterThan(Date.now());
  });

  it("parks a job that has failed too many times", () => {
    repo.enqueue({ id: "j1", kind: "digest" });

    for (let attempt = 0; attempt < 3; attempt += 1) {
      repo.markRunning("j1");
      repo.markFailed("j1", "gmail said no");
    }

    expect(repo.get("j1")?.status).toBe("failed");
  });

  it("puts a job left running by a dead process back in the queue", () => {
    repo.enqueue({ id: "j1", kind: "digest" });
    repo.markRunning("j1");

    expect(repo.recoverStale()).toBe(1);
    expect(repo.get("j1")?.status).toBe("pending");
  });

  it("counts jobs by status", () => {
    repo.enqueue({ id: "j1", kind: "digest" });
    repo.enqueue({ id: "j2", kind: "digest" });
    repo.markRunning("j2");
    repo.markDone("j2");

    expect(repo.countByStatus("pending")).toBe(1);
    expect(repo.countByStatus("running")).toBe(0);
    expect(repo.countByStatus("done")).toBe(1);
  });

  it("re-queueing the same id replaces the job rather than duplicating it", () => {
    repo.enqueue({ id: "j1", kind: "digest", payload: { to: "a@acme.com" } });
    repo.enqueue({ id: "j1", kind: "digest", payload: { to: "b@acme.com" } });

    expect(repo.list()).toHaveLength(1);
    expect(repo.get("j1")?.payload).toEqual({ to: "b@acme.com" });
  });

  it("treats a corrupt payload as empty rather than throwing", () => {
    repo.enqueue({ id: "j1", kind: "digest" });
    handle.raw
      .prepare("update jobs set payload = ? where id = ?")
      .run("{not json", "j1");

    expect(repo.get("j1")?.payload).toEqual({});
  });

  it("removes a job", () => {
    repo.enqueue({ id: "j1", kind: "digest" });
    repo.remove("j1");

    expect(repo.get("j1")).toBeNull();
  });
});

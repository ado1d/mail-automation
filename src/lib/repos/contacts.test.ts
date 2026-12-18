import { beforeEach, describe, expect, it } from "vitest";
import { createDatabase, type DatabaseHandle } from "../db/client";
import { sqliteContext } from "../db/context";
import { createContactsRepo } from "./contacts";

let handle: DatabaseHandle;
let repo: ReturnType<typeof createContactsRepo>;

beforeEach(() => {
  handle = createDatabase(":memory:");
  repo = createContactsRepo(sqliteContext(handle.db));
});

describe("contacts repo", () => {
  it("creates a contact with a normalised address", async () => {
    await repo.upsert({ id: "c1", email: " Client@Acme.com ", name: "Sam" });
    const contact = await repo.findByEmail("client@acme.com");

    expect(contact?.email).toBe("client@acme.com");
    expect(contact?.name).toBe("Sam");
    expect(contact?.allowlisted).toBe(false);
  });

  it("updates the existing row when the address is already known", async () => {
    await repo.upsert({ id: "c1", email: "client@acme.com", name: "Sam" });
    await repo.upsert({ id: "c2", email: "CLIENT@acme.com", name: "Samantha" });

    expect(await repo.list()).toHaveLength(1);
    expect((await repo.list())[0]).toMatchObject({ id: "c1", name: "Samantha" });
  });

  it("returns null for an unknown address", async () => {
    expect(await repo.findByEmail("nobody@acme.com")).toBeNull();
  });

  it("toggles the allowlist flag", async () => {
    await repo.upsert({ id: "c1", email: "client@acme.com" });
    await repo.setAllowlisted("client@acme.com", true);
    expect((await repo.findByEmail("client@acme.com"))?.allowlisted).toBe(true);

    await repo.setAllowlisted("client@acme.com", false);
    expect((await repo.findByEmail("client@acme.com"))?.allowlisted).toBe(false);
  });

  it("lists only allowlisted contacts when asked", async () => {
    await repo.upsert({ id: "c1", email: "a@acme.com" });
    await repo.upsert({ id: "c2", email: "b@acme.com", allowlisted: true });

    expect(
      (await repo.list({ allowlistedOnly: true })).map((c) => c.email),
    ).toEqual(["b@acme.com"]);
  });

  it("records when a contact was last emailed", async () => {
    await repo.upsert({ id: "c1", email: "client@acme.com" });
    await repo.touchLastContacted("client@acme.com", new Date("2026-03-01T09:00:00Z"));

    expect(
      (await repo.findByEmail("client@acme.com"))?.lastContactedAt?.toISOString(),
    ).toBe("2026-03-01T09:00:00.000Z");
  });

  it("removes a contact", async () => {
    await repo.upsert({ id: "c1", email: "client@acme.com" });
    await repo.remove("client@acme.com");
    expect(await repo.findByEmail("client@acme.com")).toBeNull();
  });

  it("rejects an invalid address", async () => {
    await expect(repo.upsert({ id: "c1", email: "nope" })).rejects.toThrow(/address/i);
  });
});
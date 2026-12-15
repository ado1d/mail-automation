import { beforeEach, describe, expect, it } from "vitest";
import { createDatabase, type DatabaseHandle } from "../db/client";
import { createContactsRepo } from "./contacts";

let handle: DatabaseHandle;
let repo: ReturnType<typeof createContactsRepo>;

beforeEach(() => {
  handle = createDatabase(":memory:");
  repo = createContactsRepo(handle.db);
});

describe("contacts repo", () => {
  it("creates a contact with a normalised address", () => {
    repo.upsert({ id: "c1", email: " Client@Acme.com ", name: "Sam" });
    const contact = repo.findByEmail("client@acme.com");

    expect(contact?.email).toBe("client@acme.com");
    expect(contact?.name).toBe("Sam");
    expect(contact?.allowlisted).toBe(false);
  });

  it("updates the existing row when the address is already known", () => {
    repo.upsert({ id: "c1", email: "client@acme.com", name: "Sam" });
    repo.upsert({ id: "c2", email: "CLIENT@acme.com", name: "Samantha" });

    expect(repo.list()).toHaveLength(1);
    expect(repo.list()[0]).toMatchObject({ id: "c1", name: "Samantha" });
  });

  it("returns null for an unknown address", () => {
    expect(repo.findByEmail("nobody@acme.com")).toBeNull();
  });

  it("toggles the allowlist flag", () => {
    repo.upsert({ id: "c1", email: "client@acme.com" });
    repo.setAllowlisted("client@acme.com", true);
    expect(repo.findByEmail("client@acme.com")?.allowlisted).toBe(true);

    repo.setAllowlisted("client@acme.com", false);
    expect(repo.findByEmail("client@acme.com")?.allowlisted).toBe(false);
  });

  it("lists only allowlisted contacts when asked", () => {
    repo.upsert({ id: "c1", email: "a@acme.com" });
    repo.upsert({ id: "c2", email: "b@acme.com", allowlisted: true });

    expect(repo.list({ allowlistedOnly: true }).map((c) => c.email)).toEqual([
      "b@acme.com",
    ]);
  });

  it("records when a contact was last emailed", () => {
    repo.upsert({ id: "c1", email: "client@acme.com" });
    repo.touchLastContacted("client@acme.com", new Date("2026-03-01T09:00:00Z"));

    expect(
      repo.findByEmail("client@acme.com")?.lastContactedAt?.toISOString(),
    ).toBe("2026-03-01T09:00:00.000Z");
  });

  it("removes a contact", () => {
    repo.upsert({ id: "c1", email: "client@acme.com" });
    repo.remove("client@acme.com");
    expect(repo.findByEmail("client@acme.com")).toBeNull();
  });

  it("rejects an invalid address", () => {
    expect(() => repo.upsert({ id: "c1", email: "nope" })).toThrow(/address/i);
  });
});

import { beforeEach, describe, expect, it } from "vitest";
import { createDatabase, type DatabaseHandle } from "../db/client";
import { generateKey } from "../security/crypto";
import { createAccountsRepo } from "./accounts";
import { createMessagesRepo, type MessageInput } from "./messages";

const ACCOUNT_ID = "acc-1";

let handle: DatabaseHandle;
let repo: ReturnType<typeof createMessagesRepo>;
let sequence = 0;

function input(overrides: Partial<MessageInput> = {}): MessageInput {
  sequence += 1;
  return {
    id: `msg-${sequence}`,
    accountId: ACCOUNT_ID,
    to: ["client@acme.com"],
    subject: "Invoice 42",
    body: "Attached.",
    status: "queued",
    source: "composer",
    idempotencyKey: `key-${sequence}`,
    ...overrides,
  };
}

beforeEach(() => {
  sequence = 0;
  handle = createDatabase(":memory:");
  createAccountsRepo(handle.db, generateKey()).upsert({
    id: ACCOUNT_ID,
    email: "owner@gmail.com",
    refreshToken: "refresh",
    scopes: "gmail.send",
  });
  repo = createMessagesRepo(handle.db);
});

describe("messages repo — create", () => {
  it("stores a message and reads it back", () => {
    const id = repo.upsert(input());
    const record = repo.findById(id);

    expect(record?.to).toEqual(["client@acme.com"]);
    expect(record?.cc).toEqual([]);
    expect(record?.status).toBe("queued");
    expect(record?.sentAt).toBeNull();
  });

  it("reuses the row when the idempotency key matches", () => {
    const first = repo.upsert(input());
    const second = repo.upsert(
      input({
        id: "msg-2",
        idempotencyKey: "key-1",
        body: "Edited body",
        status: "draft",
      }),
    );

    expect(second).toBe(first);
    expect(repo.listRecent(10)).toHaveLength(1);
    expect(repo.findById(first)?.body).toBe("Edited body");
  });

  it("keeps separate rows for different keys", () => {
    repo.upsert(input());
    repo.upsert(input({ id: "msg-2", idempotencyKey: "key-2" }));
    expect(repo.listRecent(10)).toHaveLength(2);
  });
});

describe("messages repo — lifecycle", () => {
  it("marks a message sent with the Gmail ids", () => {
    const id = repo.upsert(input());
    repo.markSent(id, {
      gmailMessageId: "g-1",
      gmailThreadId: "t-1",
      sentAt: new Date("2026-03-01T09:00:00Z"),
    });

    const record = repo.findById(id);
    expect(record?.status).toBe("sent");
    expect(record?.gmailMessageId).toBe("g-1");
    expect(record?.sentAt?.toISOString()).toBe("2026-03-01T09:00:00.000Z");
  });

  it("records why a message was held", () => {
    const id = repo.upsert(input());
    repo.markHeld(id, "draft", "recipient_not_allowlisted");
    expect(repo.findById(id)).toMatchObject({
      status: "draft",
      blockReason: "recipient_not_allowlisted",
    });
  });

  it("records a failure", () => {
    const id = repo.upsert(input());
    repo.markHeld(id, "failed", "smtp_timeout");
    expect(repo.findById(id)?.status).toBe("failed");
  });

  it("throws when marking an unknown id", () => {
    expect(() => repo.markSent("nope", { sentAt: new Date() })).toThrow(
      /not found/i,
    );
  });
});

describe("messages repo — counters", () => {
  const nineAm = new Date("2026-03-01T09:00:00Z");
  const startOfDay = new Date("2026-03-01T00:00:00Z");

  function sent(at: Date, overrides: Partial<MessageInput> = {}) {
    const id = repo.upsert(input(overrides));
    repo.markSent(id, { sentAt: at });
    return id;
  }

  it("counts only messages sent after the cutoff", () => {
    sent(new Date("2026-03-01T09:00:00Z"), { idempotencyKey: "a" });
    sent(new Date("2026-03-01T11:00:00Z"), { idempotencyKey: "b" });
    sent(new Date("2026-02-28T11:00:00Z"), { idempotencyKey: "c" });

    expect(repo.countSentSince(ACCOUNT_ID, startOfDay)).toBe(2);
  });

  it("does not count drafts or failures", () => {
    repo.upsert(input({ status: "draft", idempotencyKey: "d" }));
    repo.upsert(input({ status: "blocked", idempotencyKey: "e" }));
    expect(repo.countSentSince(ACCOUNT_ID, startOfDay)).toBe(0);
  });

  it("is scoped to one account", () => {
    createAccountsRepo(handle.db, generateKey()).upsert({
      id: "acc-2",
      email: "other@gmail.com",
      refreshToken: "r",
      scopes: "gmail.send",
    });
    sent(nineAm, { idempotencyKey: "a" });
    sent(nineAm, { idempotencyKey: "b", accountId: "acc-2", to: ["x@acme.com"] });

    expect(repo.countSentSince(ACCOUNT_ID, startOfDay)).toBe(1);
  });

  it("counts per recipient inside the JSON address list", () => {
    sent(nineAm, {
      idempotencyKey: "a",
      to: ["client@acme.com", "other@acme.com"],
    });
    sent(nineAm, { idempotencyKey: "b", to: ["third@acme.com"] });

    expect(
      repo.countSentToRecipientSince(ACCOUNT_ID, "client@acme.com", startOfDay),
    ).toBe(1);
    expect(
      repo.countSentToRecipientSince(ACCOUNT_ID, "third@acme.com", startOfDay),
    ).toBe(1);
    expect(
      repo.countSentToRecipientSince(ACCOUNT_ID, "nobody@acme.com", startOfDay),
    ).toBe(0);
  });

  it("does not treat a longer address as a prefix match", () => {
    sent(nineAm, { idempotencyKey: "a", to: ["client@acme.com"] });
    expect(
      repo.countSentToRecipientSince(
        ACCOUNT_ID,
        "client@acme.com.evil.net",
        startOfDay,
      ),
    ).toBe(0);
  });

  it("counts replies sent in one thread", () => {
    const first = repo.upsert(input({ idempotencyKey: "a" }));
    repo.markSent(first, { sentAt: nineAm, gmailThreadId: "t-1" });
    const second = repo.upsert(input({ idempotencyKey: "b" }));
    repo.markSent(second, { sentAt: nineAm, gmailThreadId: "t-2" });

    expect(repo.countSentInThreadSince(ACCOUNT_ID, "t-1", startOfDay)).toBe(1);
    expect(repo.countSentInThreadSince(ACCOUNT_ID, "", startOfDay)).toBe(0);
    expect(
      repo.countSentInThreadSince(ACCOUNT_ID, "t-9", startOfDay),
    ).toBe(0);
  });

  it("returns the keys already sent today", () => {
    sent(nineAm, { idempotencyKey: "a" });
    repo.upsert(input({ idempotencyKey: "b", status: "draft" }));

    const keys = repo.sentKeysSince(ACCOUNT_ID, startOfDay);
    expect(keys.has("a")).toBe(true);
    expect(keys.has("b")).toBe(false);
  });

  it("returns a recipient count of zero for records without an address", () => {
    expect(
      repo.countSentToRecipientSince(ACCOUNT_ID, "", startOfDay),
    ).toBe(0);
  });
});

describe("messages repo — listing", () => {
  it("returns newest first", () => {
    repo.upsert(input({ id: "m-1", idempotencyKey: "a", subject: "First" }));
    repo.upsert(input({ id: "m-2", idempotencyKey: "b", subject: "Second" }));

    expect(repo.listRecent(10).map((message) => message.subject)).toEqual([
      "Second",
      "First",
    ]);
  });

  it("honours the limit", () => {
    for (const key of ["a", "b", "c"]) {
      repo.upsert(input({ idempotencyKey: key, id: `m-${key}` }));
    }
    expect(repo.listRecent(2)).toHaveLength(2);
  });
});

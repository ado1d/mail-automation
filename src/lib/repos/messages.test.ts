import { beforeEach, describe, expect, it } from "vitest";
import { createDatabase, type DatabaseHandle } from "../db/client";
import { sqliteContext } from "../db/context";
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

beforeEach(async () => {
  sequence = 0;
  handle = createDatabase(":memory:");
  await createAccountsRepo(sqliteContext(handle.db), generateKey()).upsert({
    id: ACCOUNT_ID,
    email: "owner@gmail.com",
    refreshToken: "refresh",
    scopes: "gmail.send",
  });
  repo = createMessagesRepo(sqliteContext(handle.db));
});

describe("messages repo — create", () => {
  it("stores a message and reads it back", async () => {
    const id = await repo.upsert(input());
    const record = await repo.findById(id);

    expect(record?.to).toEqual(["client@acme.com"]);
    expect(record?.cc).toEqual([]);
    expect(record?.status).toBe("queued");
    expect(record?.sentAt).toBeNull();
  });

  it("stores attachments with the message", async () => {
    const attachments = [
      {
        filename: "resume.pdf",
        mimeType: "application/pdf",
        size: 8,
        contentBase64: Buffer.from("%PDF-1.4").toString("base64"),
      },
    ];

    const id = await repo.upsert(input({ attachments }));
    expect((await repo.findById(id))?.attachments).toEqual(attachments);
  });

  it("keeps attachments when the content is edited", async () => {
    const attachments = [
      {
        filename: "resume.pdf",
        mimeType: "application/pdf",
        size: 8,
        contentBase64: Buffer.from("%PDF-1.4").toString("base64"),
      },
    ];

    const id = await repo.upsert(input({ status: "draft", attachments }));
    await repo.updateContent(id, { subject: "New subject", body: "New body" });

    const record = await repo.findById(id);
    expect(record?.attachments).toEqual(attachments);
    expect(record?.body).toBe("New body");
  });

  it("refuses to edit a message that is not awaiting review", async () => {
    const id = await repo.upsert(input());

    expect(
      await repo.updateContent(id, { subject: "Nope", body: "Nope" }),
    ).toBe(false);
    expect((await repo.findById(id))?.body).toBe("Attached.");
  });

  it("keeps attachments when a same-key update omits them", async () => {
    const attachments = [
      {
        filename: "resume.pdf",
        mimeType: "application/pdf",
        size: 8,
        contentBase64: Buffer.from("%PDF-1.4").toString("base64"),
      },
    ];
    const base = {
      id: "same-key",
      accountId: ACCOUNT_ID,
      to: ["client@acme.com"],
      subject: "Invoice",
      status: "draft" as const,
      source: "composer" as const,
      idempotencyKey: "same-key",
    };

    const id = await repo.upsert({ ...base, body: "Original", attachments });
    await repo.upsert({ ...base, body: "Updated" }); // attachments omitted

    const record = await repo.findById(id);
    expect(record?.attachments).toEqual(attachments);
    expect(record?.attachmentSummaries).toEqual([
      { filename: "resume.pdf", mimeType: "application/pdf", size: 8 },
    ]);
    expect(record?.body).toBe("Updated");
  });

  it("reuses the row when the idempotency key matches", async () => {
    const first = await repo.upsert(input());
    const second = await repo.upsert(
      input({
        id: "msg-2",
        idempotencyKey: "key-1",
        body: "Edited body",
        status: "draft",
      }),
    );

    expect(second).toBe(first);
    expect(await repo.listRecent(10)).toHaveLength(1);
    expect((await repo.findById(first))?.body).toBe("Edited body");
  });

  it("keeps separate rows for different keys", async () => {
    await repo.upsert(input());
    await repo.upsert(input({ id: "msg-2", idempotencyKey: "key-2" }));
    expect(await repo.listRecent(10)).toHaveLength(2);
  });
});

describe("messages repo — lifecycle", () => {
  it("marks a message sent with the Gmail ids", async () => {
    const id = await repo.upsert(input({ status: "sending" }));
    await repo.markSent(id, {
      gmailMessageId: "g-1",
      gmailThreadId: "t-1",
      sentAt: new Date("2026-03-01T09:00:00Z"),
    });

    const record = await repo.findById(id);
    expect(record?.status).toBe("sent");
    expect(record?.gmailMessageId).toBe("g-1");
    expect(record?.sentAt?.toISOString()).toBe("2026-03-01T09:00:00.000Z");
  });

  it("records why a message was held", async () => {
    const id = await repo.upsert(input());
    await repo.markHeld(id, "draft", "recipient_not_allowlisted");
    expect(await repo.findById(id)).toMatchObject({
      status: "draft",
      blockReason: "recipient_not_allowlisted",
    });
  });

  it("records a failure", async () => {
    const id = await repo.upsert(input());
    await repo.markHeld(id, "failed", "smtp_timeout");
    expect((await repo.findById(id))?.status).toBe("failed");
  });

  it("throws when marking an unknown id", async () => {
    await expect(repo.markSent("nope", { sentAt: new Date() })).rejects.toThrow(
      /not found/i,
    );
  });

  it("finds a row only while it is sending", async () => {
    const id = await repo.upsert(
      input({ status: "sending", idempotencyKey: "k1" }),
    );

    expect(
      await repo.findSendingByIdempotencyKey(ACCOUNT_ID, "k1"),
    ).toMatchObject({
      id,
      status: "sending",
    });

    await repo.markSent(id, { sentAt: new Date("2026-03-01T09:00:00Z") });
    expect(await repo.findSendingByIdempotencyKey(ACCOUNT_ID, "k1")).toBeNull();
  });
});

describe("messages repo — counters", () => {
  const nineAm = new Date("2026-03-01T09:00:00Z");
  const startOfDay = new Date("2026-03-01T00:00:00Z");

  async function sent(at: Date, overrides: Partial<MessageInput> = {}) {
    const id = await repo.upsert(input({ status: "sending", ...overrides }));
    await repo.markSent(id, { sentAt: at });
    return id;
  }

  it("counts only messages sent after the cutoff", async () => {
    await sent(new Date("2026-03-01T09:00:00Z"), { idempotencyKey: "a" });
    await sent(new Date("2026-03-01T11:00:00Z"), { idempotencyKey: "b" });
    await sent(new Date("2026-02-28T11:00:00Z"), { idempotencyKey: "c" });

    expect(await repo.countSentSince(ACCOUNT_ID, startOfDay)).toBe(2);
  });

  it("does not count drafts or failures", async () => {
    await repo.upsert(input({ status: "draft", idempotencyKey: "d" }));
    await repo.upsert(input({ status: "blocked", idempotencyKey: "e" }));
    expect(await repo.countSentSince(ACCOUNT_ID, startOfDay)).toBe(0);
  });

  it("is scoped to one account", async () => {
    await createAccountsRepo(sqliteContext(handle.db), generateKey()).upsert({
      id: "acc-2",
      email: "other@gmail.com",
      refreshToken: "r",
      scopes: "gmail.send",
    });
    await sent(nineAm, { idempotencyKey: "a" });
    await sent(nineAm, {
      idempotencyKey: "b",
      accountId: "acc-2",
      to: ["x@acme.com"],
    });

    expect(await repo.countSentSince(ACCOUNT_ID, startOfDay)).toBe(1);
  });

  it("counts per recipient inside the JSON address list", async () => {
    await sent(nineAm, {
      idempotencyKey: "a",
      to: ["client@acme.com", "other@acme.com"],
    });
    await sent(nineAm, { idempotencyKey: "b", to: ["third@acme.com"] });

    expect(
      await repo.countSentToRecipientSince(
        ACCOUNT_ID,
        "client@acme.com",
        startOfDay,
      ),
    ).toBe(1);
    expect(
      await repo.countSentToRecipientSince(
        ACCOUNT_ID,
        "third@acme.com",
        startOfDay,
      ),
    ).toBe(1);
    expect(
      await repo.countSentToRecipientSince(
        ACCOUNT_ID,
        "nobody@acme.com",
        startOfDay,
      ),
    ).toBe(0);
  });

  it("does not treat a longer address as a prefix match", async () => {
    await sent(nineAm, { idempotencyKey: "a", to: ["client@acme.com"] });
    expect(
      await repo.countSentToRecipientSince(
        ACCOUNT_ID,
        "client@acme.com.evil.net",
        startOfDay,
      ),
    ).toBe(0);
  });

  it("counts replies sent in one thread", async () => {
    const first = await repo.upsert(
      input({ idempotencyKey: "a", status: "sending" }),
    );
    await repo.markSent(first, { sentAt: nineAm, gmailThreadId: "t-1" });
    const second = await repo.upsert(
      input({ idempotencyKey: "b", status: "sending" }),
    );
    await repo.markSent(second, { sentAt: nineAm, gmailThreadId: "t-2" });

    expect(
      await repo.countSentInThreadSince(ACCOUNT_ID, "t-1", startOfDay),
    ).toBe(1);
    expect(await repo.countSentInThreadSince(ACCOUNT_ID, "", startOfDay)).toBe(
      0,
    );
    expect(
      await repo.countSentInThreadSince(ACCOUNT_ID, "t-9", startOfDay),
    ).toBe(0);
  });

  it("returns the keys already sent today", async () => {
    await sent(nineAm, { idempotencyKey: "a" });
    await repo.upsert(input({ idempotencyKey: "b", status: "draft" }));

    const keys = await repo.sentKeysSince(ACCOUNT_ID, startOfDay);
    expect(keys.has("a")).toBe(true);
    expect(keys.has("b")).toBe(false);
  });

  it("returns a recipient count of zero for records without an address", async () => {
    expect(
      await repo.countSentToRecipientSince(ACCOUNT_ID, "", startOfDay),
    ).toBe(0);
  });
});

describe("messages repo — listing", () => {
  it("returns newest first", async () => {
    await repo.upsert(
      input({ id: "m-1", idempotencyKey: "a", subject: "First" }),
    );
    await repo.upsert(
      input({ id: "m-2", idempotencyKey: "b", subject: "Second" }),
    );

    expect(
      (await repo.listRecent(10)).map((message) => message.subject),
    ).toEqual(["Second", "First"]);
  });

  it("honours the limit", async () => {
    for (const key of ["a", "b", "c"]) {
      await repo.upsert(input({ idempotencyKey: key, id: `m-${key}` }));
    }
    expect(await repo.listRecent(2)).toHaveLength(2);
  });
});

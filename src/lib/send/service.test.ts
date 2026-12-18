import { beforeEach, describe, expect, it, vi } from "vitest";
import { loadConfig, type AppConfig } from "../config";
import { createDatabase, type DatabaseHandle } from "../db/client";
import { sqliteContext } from "../db/context";
import type { MailProvider, OutboundEmail } from "../mail/types";
import { generateKey } from "../security/crypto";
import { createAccountsRepo } from "../repos/accounts";
import { createAllowlistRepo } from "../repos/allowlist-rules";
import { createAuditRepo } from "../repos/audit";
import { createContactsRepo } from "../repos/contacts";
import { createMessagesRepo } from "../repos/messages";
import { createSendService } from "./service";

const ACCOUNT_ID = "acc-1";
const NOW = new Date("2026-03-01T09:00:00Z");

let handle: DatabaseHandle;
let messages: ReturnType<typeof createMessagesRepo>;
let allowlist: ReturnType<typeof createAllowlistRepo>;
let contacts: ReturnType<typeof createContactsRepo>;
let audit: ReturnType<typeof createAuditRepo>;
let provider: MailProvider;

function config(overrides: Record<string, string> = {}): AppConfig {
  return loadConfig({ MAIL_TOKEN_KEY: generateKey(), ...overrides });
}

function service(appConfig = config()) {
  return createSendService({
    config: appConfig,
    accountId: ACCOUNT_ID,
    provider,
    messages,
    allowlist,
    contacts,
    audit,
    now: () => NOW,
  });
}

function email(overrides: Partial<OutboundEmail> = {}): OutboundEmail {
  return {
    to: ["client@acme.com"],
    subject: "Invoice 42",
    body: "Hi Sam, invoice 42 is attached.",
    ...overrides,
  };
}

beforeEach(async () => {
  handle = createDatabase(":memory:");
  await createAccountsRepo(sqliteContext(handle.db), generateKey()).upsert({
    id: ACCOUNT_ID,
    email: "owner@gmail.com",
    refreshToken: "refresh",
    scopes: "gmail.send",
  });

  messages = createMessagesRepo(sqliteContext(handle.db));
  allowlist = createAllowlistRepo(sqliteContext(handle.db));
  contacts = createContactsRepo(sqliteContext(handle.db));
  audit = createAuditRepo(sqliteContext(handle.db));

  await allowlist.add({ pattern: "acme.com", mode: "domain" });

  provider = {
    getProfile: vi.fn(async () => ({ email: "owner@gmail.com" })),
    send: vi.fn(async (out: OutboundEmail) => ({
      id: "g-1",
      threadId: out.threadId ?? "t-1",
    })),
    createDraft: vi.fn(async () => ({
      draftId: "d-1",
      message: { id: "m-1", threadId: "t-1" },
    })),
    listMessages: vi.fn(async () => []),
    getThread: vi.fn(async (threadId: string) => ({
      id: threadId,
      subject: "",
      messages: [],
    })),
  };
});

describe("send service — the send path", () => {
  it("sends an allowlisted message and records it as sent", async () => {
    const result = await service().send(email(), { source: "composer" });

    expect(result.decision).toBe("send");
    expect(result.gmailMessageId).toBe("g-1");
    expect(provider.send).toHaveBeenCalledTimes(1);

    const record = await messages.findById(result.messageId);
    expect(record?.status).toBe("sent");
    expect(record?.sentAt?.toISOString()).toBe(NOW.toISOString());
    expect(record?.gmailThreadId).toBe("t-1");
  });

  it("persists attachments on a held draft", async () => {
    const result = await service().send(
      email({
        to: ["stranger@evil.com"],
        attachments: [
          {
            filename: "resume.pdf",
            mimeType: "application/pdf",
            content: Buffer.from("%PDF-1.4"),
          },
        ],
      }),
      { source: "document", confirmed: false },
    );

    expect(result.decision).toBe("draft");
    const record = await messages.findById(result.messageId);
    expect(record?.attachments).toHaveLength(1);
    expect(record?.attachments[0]).toMatchObject({
      filename: "resume.pdf",
      mimeType: "application/pdf",
      size: 8,
    });
  });

  it("audits the send without logging the body", async () => {
    await service().send(email(), { source: "composer" });

    const [entry] = await audit.recent(1);
    expect(entry.action).toBe("message.sent");
    expect(JSON.stringify(entry.detail)).not.toContain("attached");
    expect(entry.detail).toMatchObject({ recipients: ["client@acme.com"] });
  });

  it("accepts a contact that is allowlisted directly", async () => {
    await contacts.upsert({
      id: "c1",
      email: "boss@elsewhere.com",
      allowlisted: true,
    });

    const result = await service().send(
      email({ to: ["boss@elsewhere.com"] }),
      { source: "composer" },
    );

    expect(result.decision).toBe("send");
  });

  it("stamps the message with the prompt and model when given", async () => {
    const result = await service().send(email(), {
      source: "composer",
      prompt: "write a follow-up about invoice 42",
      aiModel: "gpt-5",
      costMicros: 450,
    });

    expect(await messages.findById(result.messageId)).toMatchObject({
      prompt: "write a follow-up about invoice 42",
      aiModel: "gpt-5",
      costMicros: 450,
    });
  });
});

describe("send service — held messages", () => {
  it("drafts a non-allowlisted recipient without calling Gmail", async () => {
    const result = await service().send(
      email({ to: ["stranger@elsewhere.com"] }),
      { source: "composer" },
    );

    expect(result.decision).toBe("draft");
    expect(provider.send).not.toHaveBeenCalled();
    expect(await messages.findById(result.messageId)).toMatchObject({
      status: "draft",
      blockReason: "recipient_not_allowlisted",
    });
  });

  it("drafts everything when the kill switch is on", async () => {
    const result = await service(config({ MAIL_KILL_SWITCH: "1" })).send(email(), {
      source: "composer",
    });

    expect(result.decision).toBe("draft");
    expect(result.reasons[0].code).toBe("kill_switch");
    expect(provider.send).not.toHaveBeenCalled();
  });

  it("drafts a bulk send until it is confirmed", async () => {
    const unconfirmed = await service().send(
      email({ to: ["a@acme.com", "b@acme.com"] }),
      { source: "composer" },
    );
    expect(unconfirmed.decision).toBe("draft");
    expect(provider.send).not.toHaveBeenCalled();

    const confirmed = await service().send(
      email({ to: ["a@acme.com", "b@acme.com"] }),
      { source: "composer", confirmed: true },
    );
    expect(confirmed.decision).toBe("send");
    expect(provider.send).toHaveBeenCalledTimes(1);
  });

  it("drafts a document-driven send until it is confirmed", async () => {
    const unconfirmed = await service().send(email(), { source: "document" });
    expect(unconfirmed.decision).toBe("draft");
    expect(unconfirmed.reasons.map((r) => r.code)).toContain(
      "document_requires_confirmation",
    );
    expect(provider.send).not.toHaveBeenCalled();
  });

  it("drafts once the daily cap is reached", async () => {
    const appConfig = config({ MAIL_DAILY_CAP: "1" });
    const first = await service(appConfig).send(email(), { source: "composer" });
    expect(first.decision).toBe("send");

    const second = await service(appConfig).send(
      email({ to: ["other@acme.com"] }),
      { source: "composer" },
    );
    expect(second.decision).toBe("draft");
    expect(second.reasons.map((r) => r.code)).toContain("daily_cap_reached");
  });

  it("drafts an auto-reply past the per-thread cap", async () => {
    const svc = service(config({ MAIL_PER_RECIPIENT_CAP: "5" }));
    for (const subject of ["Re: hello", "Re: hello again"]) {
      const sent = await svc.send(email({ subject, threadId: "t-9" }), {
        source: "autoreply",
      });
      expect(sent.decision).toBe("send");
    }

    const third = await svc.send(email({ subject: "Re: hello once more", threadId: "t-9" }), {
      source: "autoreply",
    });
    expect(third.decision).toBe("draft");
    expect(third.reasons.map((r) => r.code)).toContain("thread_reply_cap_reached");
  });
});

describe("send service — duplicates and failures", () => {
  it("blocks the same message twice on the same day", async () => {
    const svc = service();
    const first = await svc.send(email(), { source: "composer" });
    const second = await svc.send(email(), { source: "composer" });

    expect(first.decision).toBe("send");
    expect(second.decision).toBe("block");
    expect(second.reasons.map((r) => r.code)).toContain("duplicate_send");
    expect(provider.send).toHaveBeenCalledTimes(1);
    expect(await messages.listRecent(10)).toHaveLength(1);
  });

  it("marks the row failed and rethrows when Gmail rejects the send", async () => {
    const failure = new Error("smtp timeout");
    provider.send = vi.fn(async () => {
      throw failure;
    });

    await expect(service().send(email(), { source: "composer" })).rejects.toThrow(
      /smtp timeout/,
    );

    const record = (await messages.listRecent(1))[0];
    expect(record.status).toBe("failed");
    expect(record.blockReason).toBe("smtp timeout");
    expect((await audit.recent(1))[0].action).toBe("message.failed");
  });

  it("does not burn the idempotency key when the send failed", async () => {
    provider.send = vi.fn(async () => {
      throw new Error("rate limited");
    });
    await expect(service().send(email(), { source: "composer" })).rejects.toThrow();

    provider.send = vi.fn(async () => ({ id: "g-2", threadId: "t-2" }));
    const retry = await service().send(email(), { source: "composer" });

    expect(retry.decision).toBe("send");
    expect(retry.gmailMessageId).toBe("g-2");
  });
});

describe("send service — stuck sends", () => {
  async function waitForSending(): Promise<void> {
    for (let attempt = 0; attempt < 50; attempt += 1) {
      const rows = await messages.listRecent(10);
      if (rows.some((row) => row.status === "sending")) return;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    throw new Error("the message never reached the sending state");
  }

  it("holds a second send while the first is in flight", async () => {
    let release!: (value: { id: string; threadId: string }) => void;
    const gate = new Promise<{ id: string; threadId: string }>((resolve) => {
      release = resolve;
    });
    const send = vi.fn(() => gate);
    provider.send = send as unknown as MailProvider["send"];

    const first = service().send(email(), { source: "composer" });
    await waitForSending();

    const second = await service().send(email(), { source: "composer" });

    expect(second.decision).toBe("block");
    expect(second.reasons[0].code).toBe("send_in_progress");
    expect(second.messageId).toBe((await messages.listRecent(1))[0]?.id);
    expect(send).toHaveBeenCalledTimes(1);

    release({ id: "g-1", threadId: "t-1" });
    expect((await first).decision).toBe("send");
  });

  it("recovers a stuck sending row instead of resending", async () => {
    const first = await service().send(email(), { source: "composer" });
    expect(first.decision).toBe("send");

    // Simulate a crash after Gmail accepted the message but before the row
    // was marked sent, and age it past the recovery grace period.
    handle.raw
      .prepare("update messages set status = 'sending', updated_at = ? where id = ?")
      .run(
        new Date(NOW.getTime() - 10 * 60 * 1000).toISOString(),
        first.messageId,
      );

    const retry = await service().send(email(), { source: "composer" });

    expect(retry.decision).toBe("block");
    expect(retry.reasons[0].code).toBe("stuck_send_recovered");
    expect(retry.messageId).toBe(first.messageId);

    const recovered = await messages.findById(first.messageId);
    expect(recovered?.status).toBe("blocked");
    expect(recovered?.blockReason).toBe("stuck_sending_recovery");
    expect(provider.send).toHaveBeenCalledTimes(1);
  });
});

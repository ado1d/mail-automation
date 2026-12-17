import { beforeEach, describe, expect, it, vi } from "vitest";
import { desc } from "drizzle-orm";
import { createAutoReplyService } from "./service";
import type { AppConfig } from "../config";
import type { EmailWriter } from "../ai/writer";
import type { InboundMessage, InboundThread, MailProvider } from "../mail/types";
import type { SendService } from "../send/service";
import { createDatabase, type DatabaseHandle } from "../db/client";
import { createContactsRepo } from "../repos/contacts";
import { createMessagesRepo } from "../repos/messages";
import { createAllowlistRepo } from "../repos/allowlist-rules";
import { auditLog as testAuditLog } from "../db/test-schema";

const config = {
  killSwitch: false,
  limits: {
    dailyEmails: 50,
    perRecipientPerDay: 1,
    perCampaignRun: 25,
    autoRepliesPerThread: 2,
    maxRecipientsPerMessage: 20,
  },
  autoreply: { enabled: true, minConfidence: 0.8, pollSeconds: 120 },
} as unknown as AppConfig;

function message(
  body: string,
  options: { id?: string; threadId?: string; from?: string; subject?: string } = {},
): InboundMessage {
  return {
    id: options.id ?? "m1",
    threadId: options.threadId ?? "t1",
    from: options.from ?? "Sam <sam@acme.com>",
    to: "owner@gmail.com",
    subject: options.subject ?? "Hello",
    body,
    date: "2026-12-15T10:00:00Z",
    snippet: body.slice(0, 80),
  };
}

function thread(
  body: string,
  options: { id?: string; from?: string; subject?: string } = {},
): InboundThread {
  return {
    id: options.id ?? "t1",
    subject: options.subject ?? "Hello",
    messages: [
      message(body, {
        id: "m1",
        threadId: options.id ?? "t1",
        from: options.from,
        subject: options.subject,
      }),
    ],
  };
}

let handle: DatabaseHandle;

beforeEach(() => {
  handle = createDatabase(":memory:");
});

function writer(): EmailWriter {
  return {
    generate: vi.fn(async () => [
      {
        draft: { subject: "S", body: "B", questions: [] },
        model: "gpt-6-luna",
        usage: { inputTokens: 10, outputTokens: 5 },
        costMicros: 100,
      },
    ]),
    refine: vi.fn(),
    stream: vi.fn(),
    replyTo: vi.fn(async () => ({
      draft: { subject: "Re: Hello", body: "Thanks.", questions: [] },
      model: "gpt-6-luna",
      usage: { inputTokens: 10, outputTokens: 5 },
      costMicros: 100,
    })),
  } as unknown as EmailWriter;
}

function providerFake(
  threads: InboundThread[],
  listResults?: InboundMessage[],
): MailProvider {
  const list =
    listResults ??
    threads.flatMap((t) =>
      t.messages.map((m) => ({ ...m, threadId: t.id })),
    );

  return {
    send: vi.fn(async () => ({ id: "sent-1", threadId: "t1" })),
    listMessages: vi.fn(async () => list),
    getThread: vi.fn(async (id: string) => {
      const found = threads.find((t) => t.id === id);
      if (!found) throw new Error(`no such thread: ${id}`);
      return found;
    }),
  } as unknown as MailProvider;
}

function sendFake(decision: "send" | "draft" | "block" = "send"): SendService {
  return {
    send: vi.fn(async () => ({
      messageId: "m-1",
      decision,
      reasons: [],
      idempotencyKey: "key-1",
      gmailMessageId: "gmail-1",
    })),
  } as unknown as SendService;
}

function build(overrides: {
  provider?: MailProvider;
  send?: SendService;
  writer?: EmailWriter;
  enabled?: boolean;
} = {}) {
  const testAudit = handle.db;
  const container = {
    audit: {
      record(input: { actor: string; action: string; subjectId?: string | null; detail?: Record<string, unknown> }): number {
        const result = testAudit
          .insert(testAuditLog)
          .values({
            actor: input.actor,
            action: input.action,
            subjectId: input.subjectId ?? null,
            detail: JSON.stringify(input.detail ?? {}),
            createdAt: new Date(),
          })
          .run();
        return Number(result.lastInsertRowid);
      },
      recent(limit = 50) {
        return testAudit
          .select()
          .from(testAuditLog)
          .orderBy(desc(testAuditLog.id))
          .limit(limit)
          .all()
          .map((row) => ({
            id: row.id,
            actor: row.actor,
            action: row.action,
            subjectId: row.subjectId,
            detail: JSON.parse(row.detail),
            createdAt: row.createdAt,
          }));
      },
    },
    contacts: createContactsRepo(handle.db),
    messages: createMessagesRepo(handle.db),
    allowlist: createAllowlistRepo(handle.db),
  };

  const service = createAutoReplyService({
    config: {
      ...config,
      autoreply: {
        ...config.autoreply,
        enabled: overrides.enabled ?? config.autoreply.enabled,
      },
    } as AppConfig,
    accountId: "acc-1",
    provider: overrides.provider ?? providerFake([]),
    writer: overrides.writer ?? writer(),
    send: overrides.send ?? sendFake(),
    messages: container.messages,
    contacts: container.contacts,
    allowlist: container.allowlist,
    audit: container.audit,
    now: () => new Date("2026-12-15T10:00:00Z"),
  });

  return { service, ...container };
}

describe("auto-reply service — watch", () => {
  it("does nothing when auto-reply is switched off", async () => {
    const provider = providerFake([thread("Can you send me the invoice?")]);
    const { service } = build({ provider, enabled: false });

    const outcome = await service.watch();

    expect(outcome.autoSent).toBe(0);
    expect(provider.listMessages).not.toHaveBeenCalled();
    expect(outcome.skipped[0].reason).toMatch(/switched off/i);
  });

  it("reads unread mail only", async () => {
    const provider = providerFake([]);
    const { service } = build({ provider });

    await service.watch();

    expect(provider.listMessages).toHaveBeenCalledWith(
      expect.objectContaining({ q: expect.stringContaining("is:unread") }),
    );
  });

  it("skips a sender who is not on the allowlist", async () => {
    const provider = providerFake([thread("Can you send me the invoice?")]);
    const { service } = build({ provider });

    const outcome = await service.watch();

    expect(outcome.autoSent).toBe(0);
    expect(outcome.skipped[0].reason).toMatch(/allowlist/i);
  });

  it("answers an allowlisted sender", async () => {
    const provider = providerFake([
      thread("Can you send me the invoice by Friday?", {
        from: "Sam <sam@acme.com>",
      }),
    ]);
    const { service, allowlist } = build({ provider });
    allowlist.add({ pattern: "sam@acme.com", mode: "exact" });

    const outcome = await service.watch();

    expect(outcome.autoSent).toBe(1);
    expect(outcome.scanned).toBe(1);
    expect(outcome.skipped).toHaveLength(0);
  });

  it("treats a contact flagged allowlisted as allowed", async () => {
    const provider = providerFake([
      thread("Can you send me the invoice by Friday?"),
    ]);
    const { service, contacts } = build({ provider });
    contacts.upsert({
      id: "c1",
      email: "sam@acme.com",
      allowlisted: true,
    });

    const outcome = await service.watch();

    expect(outcome.autoSent).toBe(1);
  });

  it("holds the reply when the policy engine says draft", async () => {
    const provider = providerFake([thread("Can you send me the invoice?")]);
    const { service, allowlist } = build({
      provider,
      send: sendFake("draft"),
    });
    allowlist.add({ pattern: "sam@acme.com", mode: "exact" });

    const outcome = await service.watch();

    expect(outcome.autoSent).toBe(0);
    expect(outcome.held).toBe(1);
  });

  it("scans one thread once even with several messages", async () => {
    const provider = providerFake([
      {
        id: "t1",
        subject: "Hello",
        messages: [
          message("first", { id: "m1" }),
          message("Can you send me the invoice?", { id: "m2" }),
        ],
      },
    ]);
    const { service, allowlist } = build({ provider });
    allowlist.add({ pattern: "sam@acme.com", mode: "exact" });

    const outcome = await service.watch();

    expect(outcome.scanned).toBe(1);
    expect(provider.getThread).toHaveBeenCalledTimes(1);
  });

  it("records the reason a thread was skipped", async () => {
    const provider = providerFake([thread("FYI the invoice was paid.")]);
    const { service, allowlist } = build({ provider });
    allowlist.add({ pattern: "sam@acme.com", mode: "exact" });

    const outcome = await service.watch();

    expect(outcome.skipped).toHaveLength(1);
    expect(outcome.skipped[0].threadId).toBe("t1");
  });

  it("carries on after one thread throws", async () => {
    const provider = {
      send: vi.fn(),
      listMessages: vi.fn(async () => [
        message("a", { id: "m1", threadId: "bad" }),
        message("b", { id: "m2", threadId: "good" }),
      ]),
      getThread: vi.fn(async (id: string) => {
        if (id === "bad") throw new Error("g exploded");
        return thread("Can you send me the invoice?", { id: "good" });
      }),
    } as unknown as MailProvider;

    const { service, allowlist } = build({ provider });
    allowlist.add({ pattern: "sam@acme.com", mode: "exact" });

    const outcome = await service.watch();

    expect(outcome.skipped[0].reason).toMatch(/g exploded/);
    expect(outcome.autoSent).toBe(1);
  });

  it("passes the maximum result count through", async () => {
    const provider = providerFake([]);
    const { service } = build({ provider });

    await service.watch({ maxResults: 5 });

    expect(provider.listMessages).toHaveBeenCalledWith(
      expect.objectContaining({ maxResults: 5 }),
    );
  });
});

describe("auto-reply service — handleThread", () => {
  it("writes a reply addressed to the sender", async () => {
    const w = writer();
    const send = sendFake();
    const { service, allowlist } = build({ writer: w, send });
    allowlist.add({ pattern: "sam@acme.com", mode: "exact" });

    await service.handleThread(thread("Can you send me the invoice?"));

    expect(w.replyTo).toHaveBeenCalled();
    const email = (send.send as unknown as { mock: { calls: unknown[][] } })
      .mock.calls[0][0] as { to: string[]; subject: string };
    expect(email.to).toEqual(["sam@acme.com"]);
    expect(email.subject).toBe("Re: Hello");
  });

  it("marks the send with the auto-reply source", async () => {
    const send = sendFake();
    const { service, allowlist } = build({ send });
    allowlist.add({ pattern: "sam@acme.com", mode: "exact" });

    await service.handleThread(thread("Can you send me the invoice?"));

    const meta = (send.send as unknown as { mock: { calls: unknown[][] } })
      .mock.calls[0][1] as { source: string; aiModel: string };
    expect(meta.source).toBe("autoreply");
    expect(meta.aiModel).toBe("gpt-6-luna");
  });

  it("skips an empty thread", async () => {
    const { service } = build();

    const result = await service.handleThread({ id: "t1", subject: "", messages: [] });

    expect(result).toEqual({ skipped: expect.stringMatching(/empty/i) });
  });

  it("audits every classification", async () => {
    const { service, audit, allowlist } = build();
    allowlist.add({ pattern: "sam@acme.com", mode: "exact" });

    await service.handleThread(thread("Can you send me the invoice?"));

    const entry = audit
      .recent(10)
      .find((e) => e.action === "autoreply.classified");
    expect(entry).toBeDefined();
    expect(entry!.detail).toMatchObject({
      kind: "needs_reply",
      needsReply: true,
    });
  });

  it("audits a reply that went out", async () => {
    const { service, audit, allowlist } = build();
    allowlist.add({ pattern: "sam@acme.com", mode: "exact" });

    await service.handleThread(thread("Can you send me the invoice?"));

    expect(audit.recent(5).map((e) => e.action)).toContain("autoreply.sent");
  });
});

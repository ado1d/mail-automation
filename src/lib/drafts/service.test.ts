import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AppConfig } from "../config";
import type { MessageRecord } from "../repos/messages";
import {
  MailAuthError,
  MailConfigError,
  MailProviderError,
} from "../mail/types";
import { createDraftsService, type DraftsServiceDeps } from "./service";

const config = {
  killSwitch: false,
  limits: {
    dailyEmails: 50,
    perRecipientPerDay: 5,
    perCampaignRun: 25,
    autoRepliesPerThread: 3,
    maxRecipientsPerMessage: 20,
  },
} as unknown as AppConfig;

const draft: MessageRecord = {
  id: "m1",
  accountId: "a1",
  to: ["client@acme.com"],
  cc: [],
  bcc: [],
  subject: "Application",
  body: "Dear Acme",
  attachments: [],
  attachmentSummaries: [],
  status: "draft",
  source: "document",
  prompt: null,
  aiModel: null,
  costMicros: 0,
  gmailMessageId: null,
  gmailThreadId: null,
  gmailDraftId: null,
  idempotencyKey: "k1",
  blockReason: "recipient_not_allowlisted",
  createdAt: new Date(),
  updatedAt: new Date(),
  sentAt: null,
};

function harness(overrides: Partial<DraftsServiceDeps> = {}) {
  const messages = {
    findById: vi.fn(() => draft),
    countSentSince: vi.fn(() => 0),
    countSentToRecipientSince: vi.fn(() => 0),
    sentKeysSince: vi.fn(() => new Set<string>()),
    markSent: vi.fn(),
    markHeld: vi.fn(),
    markDiscarded: vi.fn(async () => true),
    updateContent: vi.fn(async () => true),
    claimForSending: vi.fn(async () => true),
    getEditContent: vi.fn(async () => ({
      id: draft.id,
      status: draft.status,
      subject: draft.subject,
      body: draft.body,
    })),
    listDraftPage: vi.fn(async () => [
      { id: draft.id, createdAt: new Date("2026-01-01T00:00:00Z") },
    ]),
  };

  const deps = {
    config,
    accountId: "a1",
    messages,
    drafts: {
      findByMessageId: vi.fn(() => ({ id: 1, messageId: "m1" })),
      delete: vi.fn(),
    },
    allowlist: {
      activeRules: vi.fn(() => [{ pattern: "client@acme.com", mode: "exact" }]),
    },
    contacts: { list: vi.fn(() => []) },
    audit: { record: vi.fn() },
    provider: {
      send: vi.fn(async () => ({ id: "g1", threadId: "t1" })),
    },
    ...overrides,
  } as unknown as DraftsServiceDeps;

  return { service: createDraftsService(deps), deps };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("approving a draft", () => {
  it("sends an allowlisted message and clears it from the queue", async () => {
    const { service, deps } = harness();

    const result = await service.approve("m1");

    expect(result.decision).toBe("send");
    expect(deps.provider.send).toHaveBeenCalledTimes(1);
    expect(deps.messages.markSent).toHaveBeenCalledWith(
      "m1",
      expect.objectContaining({ gmailMessageId: "g1" }),
    );
    expect(deps.drafts.delete).toHaveBeenCalled();
  });

  it("sends the attachments stored with the draft", async () => {
    const { service, deps } = harness();
    (
      deps.messages.findById as unknown as ReturnType<typeof vi.fn>
    ).mockResolvedValue({
      ...draft,
      attachments: [
        {
          filename: "resume.pdf",
          mimeType: "application/pdf",
          size: 8,
          contentBase64: Buffer.from("%PDF-1.4").toString("base64"),
        },
      ],
    });

    await service.approve("m1");

    const email = (deps.provider.send as unknown as ReturnType<typeof vi.fn>)
      .mock.calls[0][0];
    expect(email.attachments).toEqual([
      expect.objectContaining({
        filename: "resume.pdf",
        mimeType: "application/pdf",
      }),
    ]);
    expect(Buffer.isBuffer(email.attachments?.[0]?.content)).toBe(true);
  });

  it("still refuses a recipient that is not on the allowlist", async () => {
    const { service, deps } = harness({
      allowlist: {
        activeRules: () => [],
      } as unknown as DraftsServiceDeps["allowlist"],
    });

    const result = await service.approve("m1");

    expect(result.decision).toBe("draft");
    expect(result.reasons.map((reason) => reason.code)).toContain(
      "recipient_not_allowlisted",
    );
    expect(deps.provider.send).not.toHaveBeenCalled();
  });

  it("keeps the message in the queue when Gmail rejects the credentials", async () => {
    const { service, deps } = harness();
    (
      deps.provider.send as unknown as ReturnType<typeof vi.fn>
    ).mockRejectedValue(new MailAuthError());

    await expect(service.approve("m1")).rejects.toBeInstanceOf(MailAuthError);

    // The row has to stay a draft: marking it `failed` would hide it from the
    // review queue and the operator could not retry after reconnecting.
    expect(deps.messages.markHeld).toHaveBeenCalledWith(
      "m1",
      "draft",
      "gmail_reconnect_required",
    );
    expect(deps.drafts.delete).not.toHaveBeenCalled();
  });

  it("keeps the message in the queue when Gmail fails for another reason", async () => {
    const { service, deps } = harness();
    (
      deps.provider.send as unknown as ReturnType<typeof vi.fn>
    ).mockRejectedValue(
      new MailProviderError("Gmail rejected the request (HTTP 502)."),
    );

    await expect(service.approve("m1")).rejects.toBeInstanceOf(
      MailProviderError,
    );

    expect(deps.messages.markHeld).toHaveBeenCalledWith(
      "m1",
      "draft",
      "send_failed",
    );
    expect(deps.drafts.delete).not.toHaveBeenCalled();
  });

  it("keeps the message in the queue when the Gmail API is disabled", async () => {
    const { service, deps } = harness();
    (
      deps.provider.send as unknown as ReturnType<typeof vi.fn>
    ).mockRejectedValue(
      new MailConfigError(
        "Gmail API is disabled for your Google Cloud project.",
      ),
    );

    await expect(service.approve("m1")).rejects.toBeInstanceOf(MailConfigError);

    // A project-level switch is not a credential problem: the operator has to
    // enable the API, and the queue must keep the message for the retry.
    expect(deps.messages.markHeld).toHaveBeenCalledWith(
      "m1",
      "draft",
      "gmail_api_disabled",
    );
    expect(deps.drafts.delete).not.toHaveBeenCalled();
  });

  it("does not send when the row was discarded while approving", async () => {
    const { service, deps } = harness();
    (
      deps.messages.claimForSending as unknown as ReturnType<typeof vi.fn>
    ).mockResolvedValue(false);

    const result = await service.approve("m1");

    expect(result.decision).toBe("block");
    expect(result.reasons[0].code).toBe("not_reviewable");
    expect(deps.provider.send).not.toHaveBeenCalled();
    expect(deps.messages.markSent).not.toHaveBeenCalled();
  });

  it("does not re-queue a message when finalizing an already-sent send fails", async () => {
    const { service, deps } = harness();
    (
      deps.messages.markSent as unknown as ReturnType<typeof vi.fn>
    ).mockRejectedValueOnce(new Error("db down"));

    const result = await service.approve("m1");

    expect(result.decision).toBe("send");
    // A post-send bookkeeping failure must not put the row back in the queue,
    // or the operator could approve it again and get a duplicate send.
    expect(deps.messages.markHeld).not.toHaveBeenCalled();
  });

  it("claims the row before sending it", async () => {
    const { service, deps } = harness();

    await service.approve("m1");

    expect(deps.messages.claimForSending).toHaveBeenCalledWith("m1");
    expect(
      (deps.messages.claimForSending as unknown as ReturnType<typeof vi.fn>)
        .mock.invocationCallOrder[0],
    ).toBeLessThan(
      (deps.provider.send as unknown as ReturnType<typeof vi.fn>).mock
        .invocationCallOrder[0],
    );
  });
});

describe("editing a draft", () => {
  it("rejects a message that left the queue instead of overwriting it", async () => {
    const { service, deps } = harness();
    (
      deps.messages.updateContent as unknown as ReturnType<typeof vi.fn>
    ).mockResolvedValue(false);

    await expect(service.edit("m1", { body: "changed" })).rejects.toMatchObject(
      {
        status: 409,
      },
    );
  });

  it("rejects an empty subject with a 422 instead of a 500", async () => {
    const { service } = harness();

    await expect(service.edit("m1", { subject: "" })).rejects.toMatchObject({
      status: 422,
    });
  });

  it("writes new text through the conditional update", async () => {
    const { service, deps } = harness();

    await service.edit("m1", { subject: "Updated", body: "Updated body" });

    expect(deps.messages.updateContent).toHaveBeenCalledWith("m1", {
      subject: "Updated",
      body: "Updated body",
    });
  });
});

describe("discarding drafts", () => {
  it("discards every queued draft", async () => {
    const { service, deps } = harness();
    (deps.messages.listDraftPage as unknown as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce([
        { id: "m1", createdAt: new Date("2026-01-01T00:00:00Z") },
        { id: "m2", createdAt: new Date("2026-01-01T00:00:01Z") },
      ])
      .mockResolvedValueOnce([]);

    const result = await service.discardAll();

    expect(result).toEqual({ discarded: 2, skipped: 0, failed: [] });
    expect(deps.messages.markDiscarded).toHaveBeenCalledWith("m1");
    expect(deps.messages.markDiscarded).toHaveBeenCalledWith("m2");
    expect(deps.drafts.delete).toHaveBeenCalledTimes(2);
  });

  it("continues when one draft fails and reports it", async () => {
    const { service, deps } = harness();
    (deps.messages.listDraftPage as unknown as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce([
        { id: "m1", createdAt: new Date("2026-01-01T00:00:00Z") },
        { id: "m2", createdAt: new Date("2026-01-01T00:00:01Z") },
      ])
      .mockResolvedValueOnce([]);
    (
      deps.messages.markDiscarded as unknown as ReturnType<typeof vi.fn>
    ).mockImplementation(async (id: string) => {
      if (id === "m2") throw new Error("boom");
      return true;
    });

    const result = await service.discardAll();

    expect(result.discarded).toBe(1);
    expect(result.skipped).toBe(0);
    expect(result.failed).toEqual([{ id: "m2", reason: "boom" }]);
  });

  it("skips a draft that was approved while paging, without failing it", async () => {
    const { service, deps } = harness();
    (deps.messages.listDraftPage as unknown as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce([
        { id: "m1", createdAt: new Date("2026-01-01T00:00:00Z") },
        { id: "m2", createdAt: new Date("2026-01-01T00:00:01Z") },
      ])
      .mockResolvedValueOnce([]);
    (
      deps.messages.markDiscarded as unknown as ReturnType<typeof vi.fn>
    ).mockImplementation(
      // approved concurrently between the listing and the discard
      async (id: string) => id !== "m2",
    );

    const result = await service.discardAll();

    expect(result.discarded).toBe(1);
    expect(result.skipped).toBe(1);
    expect(result.failed).toEqual([]);
    expect(deps.drafts.delete).toHaveBeenCalledTimes(1);
  });

  it("pages through the whole queue with a keyset cursor", async () => {
    const { service, deps } = harness();
    const queue = Array.from({ length: 1200 }, (_, index) => ({
      id: `m${index}`,
      createdAt: new Date(1_700_000_000_000 + index),
    }));
    let calls = 0;

    (
      deps.messages.listDraftPage as unknown as ReturnType<typeof vi.fn>
    ).mockImplementation(
      async (limit: number, cursor?: { createdAt: Date; id: string }) => {
        calls += 1;
        if (!cursor) {
          if (calls === 1) return queue.slice(0, limit);
          // Dropping the cursor must not loop forever or re-read page one.
          return [];
        }
        const start = queue.findIndex(
          (row) =>
            row.createdAt.getTime() === cursor.createdAt.getTime() &&
            row.id === cursor.id,
        );
        if (start < 0) return [];
        return queue.slice(start + 1, start + 1 + limit);
      },
    );

    const result = await service.discardAll();

    expect(result.discarded).toBe(1200);
    expect(result.skipped).toBe(0);
    expect(result.failed).toEqual([]);
    expect(calls).toBe(3);
  });
});

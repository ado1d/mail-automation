import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AppConfig } from "../config";
import type { MessageRecord } from "../repos/messages";
import { MailAuthError, MailConfigError, MailProviderError } from "../mail/types";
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

  it("still refuses a recipient that is not on the allowlist", async () => {
    const { service, deps } = harness({
      allowlist: { activeRules: () => [] } as unknown as DraftsServiceDeps["allowlist"],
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
    (deps.provider.send as unknown as ReturnType<typeof vi.fn>).mockRejectedValue(
      new MailAuthError(),
    );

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
    (deps.provider.send as unknown as ReturnType<typeof vi.fn>).mockRejectedValue(
      new MailProviderError("Gmail rejected the request (HTTP 502)."),
    );

    await expect(service.approve("m1")).rejects.toBeInstanceOf(MailProviderError);

    expect(deps.messages.markHeld).toHaveBeenCalledWith("m1", "draft", "send_failed");
    expect(deps.drafts.delete).not.toHaveBeenCalled();
  });

  it("keeps the message in the queue when the Gmail API is disabled", async () => {
    const { service, deps } = harness();
    (deps.provider.send as unknown as ReturnType<typeof vi.fn>).mockRejectedValue(
      new MailConfigError("Gmail API is disabled for your Google Cloud project."),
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
});

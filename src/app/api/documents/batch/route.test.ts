import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/server", () => ({ connection: async () => undefined }));

const send = vi.fn(async () => ({
  messageId: "m-1",
  decision: "send" as const,
  reasons: [],
  idempotencyKey: "key-1",
}));

vi.mock("@/lib/container", () => ({
  getContainer: () => ({
    config: {
      limits: {
        dailyEmails: 1000,
        perRecipientPerDay: 100,
        perCampaignRun: 1000,
        autoRepliesPerThread: 100,
        maxRecipientsPerMessage: 50,
      },
    },
  }),
  getSendService: async () => ({ send }),
}));

const { POST } = await import("./route");
const { resetRateLimitsForTests } = await import("@/lib/api/rate-limit");

function bodyFor(receipts: number, confirmed = true) {
  return {
    subject: "Invoice",
    body: "Hi {{name}}",
    confirmed,
    recipients: Array.from({ length: receipts }, (_, index) => ({
      email: `r${index}@example.com`,
      name: "",
      note: "",
    })),
  };
}

beforeEach(() => {
  send.mockClear();
  resetRateLimitsForTests();
});

describe("POST /api/documents/batch", () => {
  it("rejects an oversized recipient list without sending", async () => {
    const response = await POST(
      new Request("http://localhost/api/documents/batch", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(bodyFor(501)),
      }),
    );

    expect(response.status).toBe(422);
    expect(send).not.toHaveBeenCalled();
  });

  it("sends one message per confirmed recipient", async () => {
    const response = await POST(
      new Request("http://localhost/api/documents/batch", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(bodyFor(2)),
      }),
    );

    expect(response.status).toBe(200);
    expect(send).toHaveBeenCalledTimes(2);
    const payload = await response.json();
    expect(payload.result.sent).toBe(2);
  });

  it("sends nothing without confirmation", async () => {
    const response = await POST(
      new Request("http://localhost/api/documents/batch", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(bodyFor(2, false)),
      }),
    );

    expect(response.status).toBe(200);
    expect(send).not.toHaveBeenCalled();
    expect((await response.json()).result.held).toBe(2);
  });

  it("accepts a large attachment that fits the composer's 10 MiB limit", async () => {
    // ~9 MiB decoded -> ~12 MB of base64 JSON, under the 15 MB raw ceiling
    // but over the old 12 MB one. decodeAttachments still caps at 10 MiB.
    const large = Buffer.alloc(9 * 1024 * 1024, 0x61).toString("base64");
    const response = await POST(
      new Request("http://localhost/api/documents/batch", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          subject: "Invoice",
          body: "Hi",
          confirmed: true,
          recipients: [{ email: "large@example.com", name: "", note: "" }],
          attachments: [{ filename: "big.bin", contentBase64: large }],
        }),
      }),
    );

    expect(response.status).toBe(200);
    expect(send).toHaveBeenCalledTimes(1);
  });
});

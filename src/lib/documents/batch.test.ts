import { describe, expect, it, vi } from "vitest";
import { createBatchService } from "./batch";
import type { AppConfig } from "../config";
import type { OutboundEmail } from "../mail/types";
import type { SendMeta, SendResult, SendService } from "../send/service";

const config = {
  limits: {
    dailyEmails: 50,
    perRecipientPerDay: 1,
    perCampaignRun: 25,
    autoRepliesPerThread: 2,
    maxRecipientsPerMessage: 20,
  },
} as unknown as AppConfig;

function sendFake(decision: "send" | "draft" | "block" = "send") {
  const send = vi.fn(
    async (_email: OutboundEmail, _meta: SendMeta): Promise<SendResult> => ({
      messageId: "m-1",
      decision,
      reasons:
        decision === "send"
          ? []
          : [{ code: "recipient_not_allowlisted", message: "held", severity: "draft" }],
      idempotencyKey: "key-1",
    }),
  );

  return { send } as unknown as SendService & { send: typeof send };
}

const recipients = [
  { email: "sam@acme.com", name: "Sam", note: "" },
  { email: "lee@acme.com", name: "Lee", note: "" },
];

describe("batch service", () => {
  it("sends nothing without a confirmation", async () => {
    const send = sendFake();
    const service = createBatchService({ config, send });

    const result = await service.send({
      subject: "Invoice",
      body: "Hi {{name}}",
      recipients,
      confirmed: false,
    });

    expect(send.send).not.toHaveBeenCalled();
    expect(result.held).toBe(2);
    expect(result.sent).toBe(0);
  });

  it("sends one message per recipient", async () => {
    const send = sendFake();
    const service = createBatchService({ config, send });

    const result = await service.send({
      subject: "Invoice",
      body: "Hi {{name}}",
      recipients,
      confirmed: true,
    });

    expect(send.send).toHaveBeenCalledTimes(2);
    expect(result.sent).toBe(2);
  });

  it("gives each person their own copy", async () => {
    const send = sendFake();
    const service = createBatchService({ config, send });

    await service.send({
      subject: "Invoice",
      body: "Hi {{name}}, your invoice is attached.",
      recipients,
      confirmed: true,
    });
    const first = send.send.mock.calls[0][0] as {
      to: string[];
      body: string;
    };
    const second = send.send.mock.calls[1][0] as {
      to: string[];
      body: string;
    };

    expect(first.to).toEqual(["sam@acme.com"]);
    expect(first.body).toContain("Hi Sam");
    expect(second.body).toContain("Hi Lee");
  });

  it("marks the send as a document send that was confirmed", async () => {
    const send = sendFake();
    const service = createBatchService({ config, send });

    await service.send({
      subject: "Invoice",
      body: "Hi",
      recipients: [recipients[0]],
      confirmed: true,
    });

    const meta = send.send.mock.calls[0][1] as {
      source: string;
      confirmed: boolean;
    };

    expect(meta.source).toBe("document");
    expect(meta.confirmed).toBe(true);
  });

  it("reports a held recipient with the reason", async () => {
    const send = sendFake("draft");
    const service = createBatchService({ config, send });

    const result = await service.send({
      subject: "Invoice",
      body: "Hi",
      recipients: [recipients[0]],
      confirmed: true,
    });

    expect(result.held).toBe(1);
    expect(result.results[0].outcome).toBe("held");
    expect(result.results[0].reason).toContain("held");
  });

  it("reports a blocked recipient", async () => {
    const send = sendFake("block");
    const service = createBatchService({ config, send });

    const result = await service.send({
      subject: "Invoice",
      body: "Hi",
      recipients: [recipients[0]],
      confirmed: true,
    });

    expect(result.blocked).toBe(1);
  });

  it("keeps going when one recipient throws", async () => {
    const send = sendFake();
    send.send
      .mockRejectedValueOnce(new Error("gmail said no"))
      .mockResolvedValueOnce({
        messageId: "m-2",
        decision: "send",
        reasons: [],
        idempotencyKey: "key-2",
      });

    const service = createBatchService({ config, send });

    const result = await service.send({
      subject: "Invoice",
      body: "Hi",
      recipients,
      confirmed: true,
    });

    expect(result.failed).toBe(1);
    expect(result.sent).toBe(1);
    expect(result.results[0].reason).toContain("gmail said no");
  });

  it("processes every recipient even when the run cap is 1", async () => {
    const send = sendFake();
    const service = createBatchService({
      config: {
        ...config,
        limits: { ...config.limits, perCampaignRun: 1 },
      } as unknown as AppConfig,
      send,
    });

    const result = await service.send({
      subject: "Invoice",
      body: "Hi",
      recipients: [
        ...recipients,
        { email: "third@acme.com", name: "Third", note: "" },
      ],
      confirmed: true,
    });

    expect(send.send).toHaveBeenCalledTimes(3);
    expect(result.sent).toBe(3);
  });

  it("stops at a global cap instead of drafting every remaining recipient", async () => {
    const send = vi.fn(async () => ({
      messageId: "m-cap",
      decision: "draft" as const,
      reasons: [
        { code: "daily_cap_reached", message: "daily limit", severity: "draft" as const },
      ],
      idempotencyKey: "key-cap",
    }));
    const service = createBatchService({
      config,
      send: { send } as unknown as SendService,
    });

    const result = await service.send({
      subject: "Invoice",
      body: "Hi",
      recipients: [
        ...recipients,
        { email: "third@acme.com", name: "Third", note: "" },
      ],
      confirmed: true,
    });

    expect(send).toHaveBeenCalledTimes(1);
    expect(result.results.slice(1).every((item) => item.outcome === "held")).toBe(true);
    expect(result.results[1].reason).toContain("Stopped");
  });

  it("defers the rest instead of writing unbounded review rows", async () => {
    const send = sendFake("draft");
    const service = createBatchService({ config, send });

    const result = await service.send({
      subject: "Invoice",
      body: "Hi",
      recipients: Array.from({ length: 500 }, (_, index) => ({
        email: `r${index}@example.com`,
        name: "",
        note: "",
      })),
      confirmed: true,
    });

    expect(send.send).toHaveBeenCalledTimes(200);
    expect(result.results).toHaveLength(500);
    expect(result.results.slice(0, 200).every((item) => item.outcome === "held")).toBe(true);
    expect(result.results.slice(200).every((item) => item.reason?.includes("separate batch"))).toBe(
      true,
    );
  });

  it("deduplicates recipients by address", async () => {
    const send = sendFake();
    const service = createBatchService({ config, send });

    const result = await service.send({
      subject: "Invoice",
      body: "Hi",
      recipients: [
        { email: "sam@acme.com", name: "Sam", note: "" },
        { email: "SAM@acme.com", name: "Sam again", note: "" },
        ...recipients,
      ],
      confirmed: true,
    });

    expect(send.send).toHaveBeenCalledTimes(2);
    expect(result.results).toHaveLength(2);
  });

  it("adds the recipient's note to their copy", async () => {
    const send = sendFake();
    const service = createBatchService({ config, send });

    await service.send({
      subject: "Invoice",
      body: "Hi {{name}}",
      recipients: [
        { email: "sam@acme.com", name: "Sam", note: "Sam asked for a copy." },
      ],
      confirmed: true,
    });

    const email = send.send.mock.calls[0][0] as { body: string };
    expect(email.body).toContain("Sam asked for a copy.");
  });

  it("falls back to the address when there is no name", async () => {
    const send = sendFake();
    const service = createBatchService({ config, send });

    await service.send({
      subject: "Invoice",
      body: "Hi {{name}}",
      recipients: [{ email: "sam@acme.com", name: "", note: "" }],
      confirmed: true,
    });

    const email = send.send.mock.calls[0][0] as { body: string };
    expect(email.body).toContain("sam@acme.com");
    expect(email.body).not.toContain("{{");
  });

  it("carries the attachments on every copy", async () => {
    const send = sendFake();
    const service = createBatchService({ config, send });
    const resume = {
      filename: "resume.pdf",
      mimeType: "application/pdf",
      content: Buffer.from("%PDF-1.4"),
    };

    await service.send({
      subject: "Internship application",
      body: "Hi {{name}}",
      recipients,
      attachments: [resume],
      confirmed: true,
    });

    expect(send.send).toHaveBeenCalledTimes(2);
    for (const call of send.send.mock.calls) {
      expect((call[0] as OutboundEmail).attachments).toEqual([resume]);
    }
  });

  it("omits attachments when there are none", async () => {
    const send = sendFake();
    const service = createBatchService({ config, send });

    await service.send({
      subject: "Invoice",
      body: "Hi {{name}}",
      recipients,
      confirmed: true,
    });

    expect((send.send.mock.calls[0][0] as OutboundEmail).attachments).toBeUndefined();
  });
});

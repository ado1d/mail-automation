import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/server", () => ({ connection: async () => undefined }));

const send = vi.fn();

vi.mock("@/lib/container", () => ({
  getSendService: () => ({ send }),
}));

const { POST } = await import("./route");

function post(body: unknown) {
  return new Request("http://localhost/api/messages/send", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

const message = {
  to: ["client@acme.com"],
  subject: "Invoice 42",
  body: "Due Friday.",
};

beforeEach(() => {
  send.mockReset();
});

describe("POST /api/messages/send", () => {
  it("sends a plain message and reports the decision", async () => {
    send.mockResolvedValue({
      messageId: "m1",
      decision: "send",
      reasons: [],
      idempotencyKey: "k1",
      gmailMessageId: "g1",
    });

    const response = await POST(post(message));

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      messageId: "m1",
      decision: "send",
      reasons: [],
      idempotencyKey: "k1",
      gmailMessageId: "g1",
    });
  });

  it("passes the source, confirmation and prompt metadata to the service", async () => {
    send.mockResolvedValue({
      messageId: "m1",
      decision: "send",
      reasons: [],
      idempotencyKey: "k1",
    });

    await POST(
      post({
        ...message,
        confirmed: true,
        source: "document",
        prompt: "send the invoice",
        aiModel: "gpt-6-luna",
        costMicros: 450,
      }),
    );

    const [email, meta] = send.mock.calls[0];
    expect(email.to).toEqual(["client@acme.com"]);
    expect(meta).toEqual({
      source: "document",
      confirmed: true,
      prompt: "send the invoice",
      aiModel: "gpt-6-luna",
      costMicros: 450,
    });
  });

  it("defaults the source to composer", async () => {
    send.mockResolvedValue({
      messageId: "m1",
      decision: "send",
      reasons: [],
      idempotencyKey: "k1",
    });

    await POST(post(message));
    expect(send.mock.calls[0][1]).toMatchObject({ source: "composer" });
  });

  it("returns a draft verdict as a 200 with reasons, not an error", async () => {
    send.mockResolvedValue({
      messageId: "m2",
      decision: "draft",
      reasons: [{ code: "unconfirmed_bulk", message: "bulk needs confirmation" }],
      idempotencyKey: "k2",
    });

    const response = await POST(post({ ...message, to: ["a@acme.com", "b@acme.com"] }));
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.decision).toBe("draft");
    expect(body.reasons).toHaveLength(1);
    expect(body.gmailMessageId).toBeNull();
  });

  it("rejects an invalid recipient before the policy engine sees it", async () => {
    const response = await POST(post({ ...message, to: ["not-an-address"] }));

    expect(response.status).toBe(422);
    expect((await response.json()).issues.join(" ")).toContain("not-an-address");
    expect(send).not.toHaveBeenCalled();
  });

  it("rejects a subject with a newline", async () => {
    const response = await POST(
      post({ ...message, subject: "Invoice\r\nBcc: evil@x.com" }),
    );

    expect(response.status).toBe(422);
    expect(send).not.toHaveBeenCalled();
  });

  it("rejects a message with no recipients", async () => {
    const response = await POST(post({ ...message, to: [] }));
    expect(response.status).toBe(422);
    expect(send).not.toHaveBeenCalled();
  });

  it("tells the operator to connect Gmail when no account exists", async () => {
    send.mockRejectedValue(
      new Error("No Gmail account connected. Open Settings and connect Gmail first."),
    );

    const response = await POST(post(message));

    expect(response.status).toBe(503);
    expect((await response.json()).error).toMatch(/No Gmail account connected/);
  });

  it("does not leak a provider failure to the browser", async () => {
    send.mockRejectedValue(new Error("invalid_grant: token has been expired or revoked"));

    const response = await POST(post(message));
    const body = await response.json();

    expect(response.status).toBe(500);
    expect(body.error).not.toContain("invalid_grant");
  });
});

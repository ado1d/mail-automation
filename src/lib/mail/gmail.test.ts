import { describe, expect, it, vi } from "vitest";
import { createGmailProvider, type GmailApi } from "./gmail";

function fakeGmail(overrides: Partial<GmailApi["users"]> = {}): GmailApi {
  return {
    users: {
      getProfile: vi.fn(async () => ({
        data: { emailAddress: "owner@gmail.com" },
      })),
      messages: {
        send: vi.fn(async () => ({ data: { id: "m1", threadId: "t1" } })),
        list: vi.fn(async () => ({ data: { messages: [] } })),
        get: vi.fn(async () => ({ data: {} })),
      },
      drafts: {
        create: vi.fn(async () => ({
          data: { id: "d1", message: { id: "m1", threadId: "t1" } },
        })),
      },
      threads: {
        get: vi.fn(async () => ({
          data: { id: "t1", subject: "Hello", messages: [] },
        })),
      },
      ...overrides,
    },
  };
}

const email = {
  to: ["client@acme.com"],
  subject: "Hello",
  body: "Body text",
};

describe("GmailProvider", () => {
  it("sends a base64url-encoded MIME message", async () => {
    const gmail = fakeGmail();
    const provider = createGmailProvider({ gmail, from: "owner@gmail.com" });

    const sent = await provider.send(email);

    expect(sent).toEqual({ id: "m1", threadId: "t1" });
    const call = vi.mocked(gmail.users.messages.send).mock.calls[0][0];
    expect(call.userId).toBe("me");
    const raw = call.requestBody.raw as string;
    const decoded = Buffer.from(raw, "base64url").toString("utf8");
    expect(decoded).toContain("To: client@acme.com");
    expect(decoded).toContain("Subject: Hello");
  });

  it("passes threadId so replies stay in the thread", async () => {
    const gmail = fakeGmail();
    const provider = createGmailProvider({ gmail, from: "owner@gmail.com" });

    await provider.send({ ...email, threadId: "t9" });

    const call = vi.mocked(gmail.users.messages.send).mock.calls[0][0];
    expect(call.requestBody.threadId).toBe("t9");
  });

  it("throws when Gmail returns no message id", async () => {
    const gmail = fakeGmail({
      messages: {
        send: vi.fn(async () => ({ data: {} })),
        list: vi.fn(async () => ({ data: { messages: [] } })),
        get: vi.fn(async () => ({ data: {} })),
      },
    });
    const provider = createGmailProvider({ gmail, from: "owner@gmail.com" });

    await expect(provider.send(email)).rejects.toThrow(/no message id/i);
  });

  it("rejects before calling the API when there are no recipients", async () => {
    const gmail = fakeGmail();
    const provider = createGmailProvider({ gmail, from: "owner@gmail.com" });

    await expect(provider.send({ ...email, to: [] })).rejects.toThrow(
      /recipient/i,
    );
    expect(gmail.users.messages.send).not.toHaveBeenCalled();
  });

  it("creates a draft and returns its id", async () => {
    const gmail = fakeGmail();
    const provider = createGmailProvider({ gmail, from: "owner@gmail.com" });

    const draft = await provider.createDraft(email);

    expect(draft.draftId).toBe("d1");
    expect(draft.message.id).toBe("m1");
  });

  it("throws when a draft is created without a draft id", async () => {
    const gmail = fakeGmail({
      drafts: { create: vi.fn(async () => ({ data: {} })) },
    });
    const provider = createGmailProvider({ gmail, from: "owner@gmail.com" });

    await expect(provider.createDraft(email)).rejects.toThrow(/no draft id/i);
  });

  it("reads the connected address from the profile", async () => {
    const provider = createGmailProvider({
      gmail: fakeGmail(),
      from: "owner@gmail.com",
    });
    await expect(provider.getProfile()).resolves.toEqual({
      email: "owner@gmail.com",
    });
  });

  it("throws when the profile has no address", async () => {
    const provider = createGmailProvider({
      gmail: fakeGmail({ getProfile: vi.fn(async () => ({ data: {} })) }),
      from: "owner@gmail.com",
    });
    await expect(provider.getProfile()).rejects.toThrow(/profile/i);
  });
});

import { describe, expect, it } from "vitest";
import { createGmailProvider, type GmailApi } from "./gmail";

function fakeGmail(ids: string[], latencyMs: number) {
  let inFlight = 0;
  let maxInFlight = 0;

  const gmail = {
    users: {
      getProfile: async () => ({ data: { emailAddress: "sender@example.com" } }),
      messages: {
        list: async () => ({ data: { messages: ids.map((id) => ({ id })) } }),
        get: async ({ id }: { id: string }) => {
          inFlight += 1;
          maxInFlight = Math.max(maxInFlight, inFlight);
          try {
            await new Promise((resolve) => setTimeout(resolve, latencyMs));
            return {
              data: { id, threadId: "thread-1", snippet: "snippet", payload: null },
            };
          } finally {
            inFlight -= 1;
          }
        },
        send: async () => ({ data: {} }),
      },
      drafts: { create: async () => ({ data: {} }) },
      threads: { get: async () => ({ data: { id: "thread-1", messages: [] } }) },
    },
  };

  return { gmail: gmail as unknown as GmailApi, maxInFlight: () => maxInFlight };
}

describe("Gmail listMessages", () => {
  it("fetches messages with bounded concurrency and preserves order", async () => {
    const ids = Array.from({ length: 20 }, (_, index) => `message-${index}`);
    const { gmail, maxInFlight } = fakeGmail(ids, 30);

    const provider = createGmailProvider({ gmail, from: "sender@example.com" });
    const started = Date.now();
    const messages = await provider.listMessages({ maxResults: ids.length });

    expect(messages.map((message) => message.id)).toEqual(ids);
    expect(maxInFlight()).toBeGreaterThan(1);
    expect(maxInFlight()).toBeLessThanOrEqual(8);
    expect(Date.now() - started).toBeLessThan(400);
  });
});
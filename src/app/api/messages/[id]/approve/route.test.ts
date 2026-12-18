import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/server", () => ({ connection: async () => undefined }));

const approve = vi.fn();

vi.mock("@/lib/container", () => ({
  getDraftsService: async () => ({ approve }),
}));

const { POST } = await import("./route");
const { resetRateLimitsForTests } = await import("@/lib/api/rate-limit");

const call = (body?: string) =>
  POST(
    new Request("http://localhost/api/messages/m1/approve", {
      method: "POST",
      ...(body ? { headers: { "content-type": "application/json" }, body } : {}),
    }),
    { params: Promise.resolve({ id: "m1" }) },
  );

beforeEach(() => {
  approve.mockReset();
  resetRateLimitsForTests();
});

describe("POST /api/messages/:id/approve", () => {
  it("passes the empty-body acknowledgement through", async () => {
    approve.mockResolvedValue({
      decision: "send",
      reasons: [],
      messageId: "m1",
      gmailMessageId: "g-1",
    });

    const response = await call(JSON.stringify({ acknowledgeEmptyBody: true }));

    expect(response.status).toBe(200);
    expect(approve).toHaveBeenCalledWith("m1", { acknowledgeEmptyBody: true });
    expect((await response.json()).requiresConfirmation).toBe(false);
  });

  it("defaults the acknowledgement to false", async () => {
    approve.mockResolvedValue({
      decision: "block",
      reasons: [],
      messageId: "m1",
      requiresConfirmation: true,
    });

    const response = await call();

    expect(approve).toHaveBeenCalledWith("m1", { acknowledgeEmptyBody: false });
    expect((await response.json()).requiresConfirmation).toBe(true);
  });
});
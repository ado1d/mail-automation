import { beforeEach, describe, expect, it, vi } from "vitest";
import { resetRateLimitsForTests } from "@/lib/api/rate-limit";

vi.mock("next/server", () => ({ connection: async () => undefined }));

const discardAll = vi.fn();

vi.mock("@/lib/container", () => ({
  getDraftsService: () => ({ discardAll }),
}));

const { POST } = await import("./route");

beforeEach(() => {
  discardAll.mockReset();
  resetRateLimitsForTests();
});

describe("POST /api/messages/discard-all", () => {
  it("discards every draft and returns the counts", async () => {
    discardAll.mockResolvedValue({ discarded: 2, skipped: 0, failed: [] });

    const response = await POST(
      new Request("http://localhost/api/messages/discard-all", { method: "POST" }),
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ discarded: 2, skipped: 0, failed: [] });
    expect(discardAll).toHaveBeenCalledTimes(1);
  });

  it("reports partial failures instead of hiding them", async () => {
    discardAll.mockResolvedValue({
      discarded: 1,
      skipped: 1,
      failed: [{ id: "m2", reason: "boom" }],
    });

    const response = await POST(
      new Request("http://localhost/api/messages/discard-all", { method: "POST" }),
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      discarded: 1,
      skipped: 1,
      failed: [{ id: "m2", reason: "boom" }],
    });
  });

  it("rejects a cross-origin request before touching the queue", async () => {
    const response = await POST(
      new Request("http://localhost/api/messages/discard-all", {
        method: "POST",
        headers: { origin: "http://evil.example" },
      }),
    );

    expect(response.status).toBe(403);
    expect(discardAll).not.toHaveBeenCalled();
  });

  it("rate limits the destructive bulk action", async () => {
    discardAll.mockResolvedValue({ discarded: 0, skipped: 0, failed: [] });

    const statuses: number[] = [];
    for (let index = 0; index < 7; index += 1) {
      const response = await POST(
        new Request("http://localhost/api/messages/discard-all", {
          method: "POST",
          headers: { origin: "http://localhost" },
        }),
      );
      statuses.push(response.status);
    }

    expect(statuses.slice(0, 6)).toEqual(Array(6).fill(200));
    expect(statuses[6]).toBe(429);
    expect(discardAll).toHaveBeenCalledTimes(6);
  });

  it("returns 500 when the queue cannot be read", async () => {
    discardAll.mockRejectedValue(new Error("boom"));

    const response = await POST(
      new Request("http://localhost/api/messages/discard-all", { method: "POST" }),
    );

    expect(response.status).toBe(500);
  });
});
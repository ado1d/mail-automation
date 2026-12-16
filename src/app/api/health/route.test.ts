import { describe, expect, it, vi } from "vitest";

vi.mock("next/server", () => ({ connection: async () => undefined }));

const container = {
  accounts: { list: vi.fn(() => [{ id: "a1" }]) },
  config: {
    google: { configured: true },
    ai: { configured: false },
    killSwitch: false,
  },
};

vi.mock("@/lib/container", () => ({ getContainer: () => container }));

const { GET } = await import("./route");

describe("GET /api/health", () => {
  it("reports what the app has configured", async () => {
    const response = await GET();
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body).toEqual({
      ok: true,
      accounts: 1,
      googleConfigured: true,
      aiConfigured: false,
      killSwitch: false,
    });
  });
});

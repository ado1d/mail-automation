import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/server", () => ({ connection: async () => undefined }));

const list = vi.fn();
const markRevoked = vi.fn();
const getProfile = vi.fn();

vi.mock("@/lib/container", () => ({
  getContainer: () => ({
    accounts: { list, markRevoked },
    config: { rateLimit: { requestsPerMinute: 60 } },
  }),
  getMailProvider: () => ({ getProfile }),
}));

const { GET } = await import("./route");
const { MailAuthError, MailProviderError } = await import("@/lib/mail/types");

const account = {
  id: "a1",
  email: "owner@gmail.com",
  scopes: [],
  status: "connected" as const,
  updatedAt: new Date(),
};

function request() {
  return new Request("http://localhost/api/auth/status", {
    headers: { "x-forwarded-for": `status-${Math.random()}` },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  list.mockReturnValue([account]);
  getProfile.mockResolvedValue({ email: "owner@gmail.com" });
});

describe("GET /api/auth/status", () => {
  it("reports the connected address when Gmail answers", async () => {
    const response = await GET(request());
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body).toMatchObject({
      connected: true,
      needsReconnect: false,
      email: "owner@gmail.com",
    });
    expect(markRevoked).not.toHaveBeenCalled();
  });

  it("reports nothing connected before the first sign-in", async () => {
    list.mockReturnValue([]);

    const response = await GET(request());
    const body = await response.json();

    expect(body).toMatchObject({
      connected: false,
      needsReconnect: false,
      email: null,
    });
    expect(getProfile).not.toHaveBeenCalled();
  });

  it("marks the account revoked when the refresh token is dead", async () => {
    getProfile.mockRejectedValue(new MailAuthError());

    const response = await GET(request());
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body).toMatchObject({
      connected: false,
      needsReconnect: true,
      email: "owner@gmail.com",
    });
    expect(body.error).toMatch(/reconnect gmail/i);
    expect(markRevoked).toHaveBeenCalledWith("a1");
  });

  it("does not call the sign-in broken when Gmail merely failed to answer", async () => {
    getProfile.mockRejectedValue(new MailProviderError("Gmail rejected the request (HTTP 502)."));

    const response = await GET(request());
    const body = await response.json();

    expect(body).toMatchObject({ connected: false, needsReconnect: false });
    expect(body.error).toMatch(/HTTP 502/);
    expect(markRevoked).not.toHaveBeenCalled();
  });
});

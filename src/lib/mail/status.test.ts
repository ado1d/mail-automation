import { beforeEach, describe, expect, it, vi } from "vitest";

const list = vi.fn();
const markRevoked = vi.fn();
const getProfile = vi.fn();

vi.mock("@/lib/container", () => ({
  getContainer: () => ({ accounts: { list, markRevoked } }),
  getMailProvider: () => ({ getProfile }),
}));

import type { Container } from "../container";
import { getMailStatus } from "./status";
import { MailAuthError, MailConfigError, MailProviderError } from "./types";

function deps() {
  return { accounts: { list, markRevoked } } as unknown as Container;
}

const account = {
  id: "a1",
  email: "owner@gmail.com",
  scopes: [],
  status: "connected" as const,
  updatedAt: new Date(),
};

beforeEach(() => {
  vi.clearAllMocks();
  list.mockReturnValue([account]);
  getProfile.mockResolvedValue({ email: "owner@gmail.com" });
});

describe("getMailStatus", () => {
  it("reports the connected address when Gmail answers", async () => {
    const status = await getMailStatus(deps());

    expect(status).toEqual({
      connected: true,
      needsReconnect: false,
      email: "owner@gmail.com",
      error: null,
    });
    expect(markRevoked).not.toHaveBeenCalled();
  });

  it("reports nothing connected before the first sign-in", async () => {
    list.mockReturnValue([]);

    const status = await getMailStatus(deps());

    expect(status).toEqual({
      connected: false,
      needsReconnect: false,
      email: null,
      error: null,
    });
    expect(getProfile).not.toHaveBeenCalled();
  });

  it("marks the account revoked when the refresh token is dead", async () => {
    getProfile.mockRejectedValue(new MailAuthError());

    const status = await getMailStatus(deps());

    expect(status.connected).toBe(false);
    expect(status.needsReconnect).toBe(true);
    expect(status.email).toBe("owner@gmail.com");
    expect(markRevoked).toHaveBeenCalledWith("a1");
  });

  it("distinguishes a disabled Gmail API from a dead token", async () => {
    getProfile.mockRejectedValue(
      new MailConfigError("Gmail API is disabled for your Google Cloud project."),
    );

    const status = await getMailStatus(deps());

    expect(status.connected).toBe(false);
    expect(status.needsReconnect).toBe(false);
    expect(status.error).toMatch(/Google Cloud project/);
    expect(markRevoked).not.toHaveBeenCalled();
  });

  it("keeps other provider failures visible without a reconnect prompt", async () => {
    getProfile.mockRejectedValue(
      new MailProviderError("Gmail rejected the request (HTTP 502)."),
    );

    const status = await getMailStatus(deps());

    expect(status.connected).toBe(false);
    expect(status.needsReconnect).toBe(false);
    expect(status.error).toMatch(/HTTP 502/);
    expect(markRevoked).not.toHaveBeenCalled();
  });
});

import { describe, expect, it, vi } from "vitest";
import {
  GMAIL_SCOPES,
  buildAuthUrl,
  exchangeCode,
  fetchUserEmail,
} from "./google";

const config = {
  clientId: "client-id.apps.googleusercontent.com",
  clientSecret: "super-secret",
  redirectUri: "http://localhost:3000/api/auth/google/callback",
};

describe("buildAuthUrl", () => {
  it("targets Google's consent screen with offline access", () => {
    const url = new URL(buildAuthUrl({ ...config, state: "abc123" }));

    expect(url.host).toBe("accounts.google.com");
    expect(url.searchParams.get("client_id")).toBe(config.clientId);
    expect(url.searchParams.get("redirect_uri")).toBe(config.redirectUri);
    expect(url.searchParams.get("response_type")).toBe("code");
    expect(url.searchParams.get("access_type")).toBe("offline");
    expect(url.searchParams.get("prompt")).toBe("consent");
    expect(url.searchParams.get("state")).toBe("abc123");
  });

  it("requests the Gmail and email scopes", () => {
    const url = new URL(buildAuthUrl({ ...config, state: "s" }));
    const scopes = url.searchParams.get("scope")!.split(" ");

    expect(scopes).toEqual(GMAIL_SCOPES);
    expect(scopes).toContain("https://www.googleapis.com/auth/gmail.send");
  });

  it("refuses to build a URL without a state value", () => {
    expect(() => buildAuthUrl({ ...config, state: "  " })).toThrow(/state/i);
  });
});

describe("exchangeCode", () => {
  it("exchanges the code for tokens", async () => {
    const fetchImpl = vi.fn(async () => ({
      ok: true,
      json: async () => ({
        access_token: "access-1",
        refresh_token: "refresh-1",
        expires_in: 3599,
        scope: "gmail.send gmail.readonly",
        token_type: "Bearer",
      }),
    })) as unknown as typeof fetch;

    const tokens = await exchangeCode({ ...config, code: "code-1", fetchImpl });

    expect(tokens).toEqual({
      accessToken: "access-1",
      refreshToken: "refresh-1",
      expiresIn: 3599,
      scopes: ["gmail.send", "gmail.readonly"],
    });

    const [url, init] = vi.mocked(fetchImpl).mock.calls[0];
    expect(url).toBe("https://oauth2.googleapis.com/token");
    expect(init?.method).toBe("POST");
    const body = new URLSearchParams(String(init?.body));
    expect(body.get("grant_type")).toBe("authorization_code");
    expect(body.get("code")).toBe("code-1");
  });

  it("fails when Google returns no refresh token", async () => {
    const fetchImpl = vi.fn(async () => ({
      ok: true,
      json: async () => ({ access_token: "a", expires_in: 10 }),
    })) as unknown as typeof fetch;

    await expect(
      exchangeCode({ ...config, code: "c", fetchImpl }),
    ).rejects.toThrow(/refresh token/i);
  });

  it("surfaces the error without leaking the client secret", async () => {
    const fetchImpl = vi.fn(async () => ({
      ok: false,
      status: 400,
      json: async () => ({ error: "invalid_grant" }),
    })) as unknown as typeof fetch;

    let error: Error | null = null;
    try {
      await exchangeCode({ ...config, code: "bad", fetchImpl });
    } catch (caught) {
      error = caught as Error;
    }

    expect(error).toBeInstanceOf(Error);
    expect(error!.message).toMatch(/invalid_grant|token exchange/i);
    expect(error!.message).not.toContain(config.clientSecret);
  });
});

describe("fetchUserEmail", () => {
  it("returns the authenticated address", async () => {
    const fetchImpl = vi.fn(async () => ({
      ok: true,
      json: async () => ({ email: "owner@gmail.com" }),
    })) as unknown as typeof fetch;

    await expect(fetchUserEmail("token", fetchImpl)).resolves.toBe(
      "owner@gmail.com",
    );
  });

  it("throws when the call fails", async () => {
    const fetchImpl = vi.fn(async () => ({
      ok: false,
      status: 401,
      json: async () => ({}),
    })) as unknown as typeof fetch;

    await expect(fetchUserEmail("bad", fetchImpl)).rejects.toThrow(/401/);
  });

  it("throws when no email is present", async () => {
    const fetchImpl = vi.fn(async () => ({
      ok: true,
      json: async () => ({}),
    })) as unknown as typeof fetch;

    await expect(fetchUserEmail("token", fetchImpl)).rejects.toThrow(/email/i);
  });
});

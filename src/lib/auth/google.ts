/**
 * Google OAuth 2.0 for a local-first desktop-style app.
 *
 * Hand-rolled rather than using `googleapis`'s OAuth2Client so the flow is
 * testable with an injected `fetch` and has no hidden global state.
 */

const AUTH_ENDPOINT = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_ENDPOINT = "https://oauth2.googleapis.com/token";
const USERINFO_ENDPOINT = "https://openidconnect.googleapis.com/v1/userinfo";

export const GMAIL_SCOPES = [
  "https://www.googleapis.com/auth/gmail.send",
  "https://www.googleapis.com/auth/gmail.readonly",
  "https://www.googleapis.com/auth/gmail.modify",
  "https://www.googleapis.com/auth/userinfo.email",
] as const;

export interface OAuthConfig {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
}

export interface OAuthTokens {
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
  scopes: string[];
}

export class OAuthError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "OAuthError";
  }
}

export function buildAuthUrl(
  config: OAuthConfig & { state: string; scopes?: readonly string[] },
): string {
  const state = config.state.trim();
  if (!state) throw new OAuthError("state is required to prevent CSRF");

  const url = new URL(AUTH_ENDPOINT);
  url.searchParams.set("client_id", config.clientId);
  url.searchParams.set("redirect_uri", config.redirectUri);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", (config.scopes ?? GMAIL_SCOPES).join(" "));
  url.searchParams.set("access_type", "offline");
  // prompt=consent forces a refresh token on every connect. Without it, a
  // second authorisation silently returns none and the app breaks later.
  url.searchParams.set("prompt", "consent");
  url.searchParams.set("include_granted_scopes", "true");
  url.searchParams.set("state", state);

  return url.toString();
}

export async function exchangeCode(
  config: OAuthConfig & { code: string; fetchImpl?: typeof fetch },
): Promise<OAuthTokens> {
  const doFetch = config.fetchImpl ?? fetch;

  const response = await doFetch(TOKEN_ENDPOINT, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code: config.code,
      client_id: config.clientId,
      client_secret: config.clientSecret,
      redirect_uri: config.redirectUri,
    }).toString(),
  });

  const payload = (await response.json()) as Record<string, unknown>;

  if (!response.ok) {
    const reason =
      typeof payload.error === "string" ? payload.error : `HTTP ${response.status}`;
    throw new OAuthError(`token exchange failed: ${reason}`);
  }

  const accessToken = payload.access_token;
  const refreshToken = payload.refresh_token;
  if (typeof accessToken !== "string") {
    throw new OAuthError("token exchange returned no access token");
  }
  if (typeof refreshToken !== "string") {
    throw new OAuthError(
      "token exchange returned no refresh token — revoke the app at myaccount.google.com/permissions and connect again",
    );
  }

  return {
    accessToken,
    refreshToken,
    expiresIn: typeof payload.expires_in === "number" ? payload.expires_in : 0,
    scopes:
      typeof payload.scope === "string"
        ? payload.scope.split(" ").filter(Boolean)
        : [],
  };
}

export async function fetchUserEmail(
  accessToken: string,
  fetchImpl: typeof fetch = fetch,
): Promise<string> {
  const response = await fetchImpl(USERINFO_ENDPOINT, {
    headers: { authorization: `Bearer ${accessToken}` },
  });

  if (!response.ok) {
    throw new OAuthError(`could not read Google profile: HTTP ${response.status}`);
  }

  const payload = (await response.json()) as { email?: unknown };
  if (typeof payload.email !== "string" || !payload.email) {
    throw new OAuthError("Google profile did not include an email address");
  }

  return payload.email;
}

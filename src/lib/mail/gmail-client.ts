import { google } from "googleapis";
import type { GmailApi } from "./gmail";

export interface GmailClientOptions {
  clientId: string;
  clientSecret: string;
  refreshToken: string;
}

/**
 * Builds a Gmail client bound to a stored refresh token. Tokens are refreshed
 * transparently by the OAuth2 client.
 */
export function createGmailClient({
  clientId,
  clientSecret,
  refreshToken,
}: GmailClientOptions): GmailApi {
  const auth = new google.auth.OAuth2(clientId, clientSecret);
  auth.setCredentials({ refresh_token: refreshToken });

  return google.gmail({ version: "v1", auth }) as unknown as GmailApi;
}

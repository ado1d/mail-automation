import {
  MailAuthError,
  MailConfigError,
} from "./types";
import { getMailProvider, type Container } from "../container";

export interface MailStatus {
  connected: boolean;
  needsReconnect: boolean;
  email: string | null;
  error: string | null;
}

const RECONNECT_MESSAGE = "Reconnect Gmail in Settings, then try again.";

/**
 * Reads the account row and asks Gmail whether the stored refresh token still
 * works. A dead token is marked revoked in the database so every other screen
 * shows the same "reconnect" prompt instead of a 500.
 */
export async function getMailStatus(
  container: Container,
): Promise<MailStatus> {
  const accounts = await container.accounts.list();

  if (accounts.length === 0) {
    return { connected: false, needsReconnect: false, email: null, error: null };
  }

  const account = accounts[0];

  if (account.status === "revoked") {
    return {
      connected: false,
      needsReconnect: true,
      email: account.email,
      error: RECONNECT_MESSAGE,
    };
  }

  try {
    const profile = await (await getMailProvider(container)).getProfile();
    return { connected: true, needsReconnect: false, email: profile.email, error: null };
  } catch (error) {
    if (error instanceof MailAuthError) {
      await container.accounts.markRevoked(account.id);
      return {
        connected: false,
        needsReconnect: true,
        email: account.email,
        error: RECONNECT_MESSAGE,
      };
    }

    if (error instanceof MailConfigError) {
      // Not a credential problem: the operator has to enable the Gmail API in
      // the Cloud Console. Reconnecting will not help, so this is not
      // needsReconnect.
      return {
        connected: false,
        needsReconnect: false,
        email: account.email,
        error: error.message,
      };
    }

    return {
      connected: false,
      needsReconnect: false,
      email: account.email,
      error: error instanceof Error ? error.message : "unknown error",
    };
  }
}

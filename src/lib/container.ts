import { getConfig, type AppConfig } from "./config";
import { getDatabase, type Db } from "./db/client";
import { createAccountsRepo, type AccountsRepo } from "./repos/accounts";
import {
  createAllowlistRepo,
  type AllowlistRepo,
} from "./repos/allowlist-rules";
import { createAuditRepo, type AuditRepo } from "./repos/audit";
import { createContactsRepo, type ContactsRepo } from "./repos/contacts";
import { createMessagesRepo, type MessagesRepo } from "./repos/messages";
import { createSettingsRepo, type SettingsRepo } from "./repos/settings";

/**
 * Composition root. Everything that needs config, a database, or a repository
 * asks here, so no module reaches for `process.env` on its own.
 */
export interface Container {
  config: AppConfig;
  accounts: AccountsRepo;
  allowlist: AllowlistRepo;
  audit: AuditRepo;
  contacts: ContactsRepo;
  messages: MessagesRepo;
  settings: SettingsRepo;
}

/** Builds a container over an explicit database handle (used by tests). */
export function createContainer(config: AppConfig, db: Db): Container {
  return {
    config,
    accounts: createAccountsRepo(db, config.tokenKey),
    allowlist: createAllowlistRepo(db),
    audit: createAuditRepo(db),
    contacts: createContactsRepo(db),
    messages: createMessagesRepo(db),
    settings: createSettingsRepo(db),
  };
}

let container: Container | null = null;

export function getContainer(): Container {
  if (!container) {
    const config = getConfig();
    const { db } = getDatabase(config.dbPath);
    container = createContainer(config, db);
  }
  return container;
}

/** The account id sends are attributed to. Single-account app for now. */
export function getActiveAccountId(container: Container): string {
  const [account] = container.accounts.list();
  if (!account) {
    throw new Error(
      "No Gmail account connected. Open Settings and connect Gmail first.",
    );
  }
  return account.id;
}

/** Test helper: forgets the memoised container. */
export function resetContainerForTests(): void {
  container = null;
}

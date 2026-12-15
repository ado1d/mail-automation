import { getConfig, type AppConfig } from "./config";
import { getDatabase, type Db } from "./db/client";
import { createAccountsRepo, type AccountsRepo } from "./repos/accounts";
import { createAuditRepo, type AuditRepo } from "./repos/audit";
import { createSettingsRepo, type SettingsRepo } from "./repos/settings";

/**
 * Composition root. Everything that needs config, a database, or a repository
 * asks here, so no module reaches for `process.env` on its own.
 */
export interface Container {
  config: AppConfig;
  accounts: AccountsRepo;
  settings: SettingsRepo;
  audit: AuditRepo;
}

/** Builds a container over an explicit database handle (used by tests). */
export function createContainer(config: AppConfig, db: Db): Container {
  return {
    config,
    accounts: createAccountsRepo(db, config.tokenKey),
    settings: createSettingsRepo(db),
    audit: createAuditRepo(db),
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

/** Test helper: forgets the memoised container. */
export function resetContainerForTests(): void {
  container = null;
}

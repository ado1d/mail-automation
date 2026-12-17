import { createEmailWriter, type EmailWriter } from "./ai/writer";
import type { LlmProvider } from "./ai/types";
import { createOpenAiProvider } from "./ai/openai";
import { createComposeService, type ComposeService } from "./compose/service";
import { getConfig, type AppConfig } from "./config";
import { createSqliteDatabase, getSyncDb, type DatabaseHandle } from "./db/client";
import { createGmailClient } from "./mail/gmail-client";
import { createGmailProvider } from "./mail/gmail";
import type { MailProvider } from "./mail/types";
import { createAccountsRepo, type AccountsRepo, type AccountSummary } from "./repos/accounts";
import {
  createAllowlistRepo,
  type AllowlistRepo,
} from "./repos/allowlist-rules";
import { createAuditRepo, type AuditRepo } from "./repos/audit";
import { createContactsRepo, type ContactsRepo } from "./repos/contacts";
import { createMessagesRepo, type MessagesRepo } from "./repos/messages";
import { createDraftsRepo, type DraftsRepo } from "./repos/drafts";
import { createSavedPromptsRepo, type SavedPromptsRepo } from "./repos/saved-prompts";
import { createSettingsRepo, type SettingsRepo } from "./repos/settings";
import { createJobsRepo, type JobsRepo } from "./repos/jobs";
import {
  createCampaignsRepo,
  type CampaignsRepo,
} from "./repos/campaigns";
import { createSendService, type SendService } from "./send/service";
import { createDraftsService, type DraftsService } from "./drafts/service";
import {
  createAutoReplyService,
  type AutoReplyService,
} from "./autoreply/service";
import { setLogLevel } from "./logging/logger";
import {
  createSettingsService,
  type SettingsService,
} from "./settings/service";
import {
  createCampaignService,
  type CampaignService,
} from "./campaigns/service";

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
  drafts: DraftsRepo;
  savedPrompts: SavedPromptsRepo;
  settings: SettingsRepo;
  jobs: JobsRepo;
  campaigns: CampaignsRepo;
  /** The underlying database handle, for direct SQL when needed. */
  dbHandle: DatabaseHandle;
}

let dbHandle: DatabaseHandle | null = null;
let container: Container | null = null;

function getDbHandle(config: AppConfig): DatabaseHandle {
  if (!dbHandle) {
    if (config.databaseUrl) {
      throw new Error(
        "PostgreSQL runtime wiring lands in PR2b. For now run on SQLite with MAIL_DB_PATH (DATABASE_URL is unset by default).",
      );
    }
    dbHandle = createSqliteDatabase(config.dbPath);
  }
  return dbHandle;
}

/** Builds a container over an explicit database handle (used by tests). */
export function createContainer(config: AppConfig, handle: DatabaseHandle): Container {
  const db = getSyncDb(handle);
  return {
    config,
    accounts: createAccountsRepo(db, config.tokenKey),
    allowlist: createAllowlistRepo(db),
    audit: createAuditRepo(db),
    contacts: createContactsRepo(db),
    messages: createMessagesRepo(db),
    drafts: createDraftsRepo(db),
    savedPrompts: createSavedPromptsRepo(db),
    settings: createSettingsRepo(db),
    jobs: createJobsRepo(db),
    campaigns: createCampaignsRepo(db),
    dbHandle: handle,
  };
}

export function getContainer(): Container {
  if (!container) {
    const config = getConfig();
    setLogLevel(config.logLevel);
    const handle = getDbHandle(config);
    container = createContainer(config, handle);
  }
  return container;
}

/** The account sends are attributed to. Single-account app for now. */
export function getActiveAccount(container: Container): AccountSummary {
  const [account] = container.accounts.list();
  if (!account) {
    throw new Error(
      "No Gmail account connected. Open Settings and connect Gmail first.",
    );
  }
  return account;
}

/** The account id sends are attributed to. */
export function getActiveAccountId(container: Container): string {
  return getActiveAccount(container).id;
}

/**
 * A Gmail transport bound to the connected account. Built per call rather than
 * memoised: the refresh token can change when the operator reconnects.
 */
export function getMailProvider(container: Container): MailProvider {
  const account = getActiveAccount(container);

  if (!container.config.google.configured) {
    throw new Error(
      "Google OAuth credentials are missing. Add GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET to .env.local.",
    );
  }

  return createGmailProvider({
    from: account.email,
    gmail: createGmailClient({
      clientId: container.config.google.clientId,
      clientSecret: container.config.google.clientSecret,
      refreshToken: container.accounts.getRefreshToken(account.id),
    }),
  });
}

let writer: EmailWriter | null = null;
let provider: LlmProvider | null = null;

/**
 * The model provider, built on first use.
 *
 * The writer and anything else that needs the raw provider — the document
 * extractor, for one — share this one, so the API key is read in a single
 * place.
 */
export function getLlmProvider(): LlmProvider {
  const config = getConfig();

  if (!config.ai.configured) {
    throw new Error(
      "OPENAI_API_KEY is not configured. Add it to .env.local and restart the server.",
    );
  }

  if (!provider) {
    provider = createOpenAiProvider({
      apiKey: config.ai.apiKey,
      model: config.ai.model,
    });
  }

  return provider;
}

/**
 * The email writer, built on first use. Throws a message the UI can show when
 * OPENAI_API_KEY is missing, rather than failing deep inside a request.
 */
export function getEmailWriter(): EmailWriter {
  if (!writer) {
    writer = createEmailWriter(getLlmProvider());
  }

  return writer;
}

export function getComposeService(): ComposeService {
  const { audit } = getContainer();
  return createComposeService({ writer: getEmailWriter(), audit });
}

/**
 * The operator-adjustable settings.
 *
 * Built per call so a change saved through the settings API is visible to
 * the next request without a restart.
 */
export function getSettingsService(): SettingsService {
  const container = getContainer();
  return createSettingsService({ settings: container.settings, config: container.config });
}

/**
 * The send path for the UI. Built per call: the account, the token and the
 * config can all change between requests, and a stale provider is a silent
 * failure to send.
 */
export function getSendService(): SendService {
  const container = getContainer();
  const accountId = getActiveAccountId(container);

  return createSendService({
    config: container.config,
    accountId,
    provider: getMailProvider(container),
    messages: container.messages,
    allowlist: container.allowlist,
    contacts: container.contacts,
    audit: container.audit,
    drafts: container.drafts,
  });
}

/**
 * The review queue for held messages.
 *
 * Built per call for the same reason as the send service: the account and its
 * refresh token can change between requests.
 */
export function getDraftsService(): DraftsService {
  const container = getContainer();
  const accountId = getActiveAccountId(container);

  return createDraftsService({
    config: container.config,
    accountId,
    provider: getMailProvider(container),
    messages: container.messages,
    drafts: container.drafts,
    allowlist: container.allowlist,
    contacts: container.contacts,
    audit: container.audit,
  });
}

/**
 * The inbox watcher.
 *
 * Built per call for the same reason as the send service: the account and its
 * refresh token can change between requests.
 */
export function getAutoReplyService(): AutoReplyService {
  const container = getContainer();
  const accountId = getActiveAccountId(container);

  return createAutoReplyService({
    config: container.config,
    accountId,
    provider: getMailProvider(container),
    writer: getEmailWriter(),
    send: getSendService(),
    messages: container.messages,
    contacts: container.contacts,
    allowlist: container.allowlist,
    audit: container.audit,
    settings: getSettingsService(),
  });
}

/**
 * Campaigns and their drip steps.
 *
 * Built per call so the account, the token and the config can all change
 * between requests.
 */
export function getCampaignService(): CampaignService {
  const container = getContainer();

  return createCampaignService({
    config: container.config,
    campaigns: container.campaigns,
    contacts: container.contacts,
    jobs: container.jobs,
    writer: () => getEmailWriter(),
    send: () => getSendService(),
    audit: container.audit,
  });
}

/** Test helper: forgets the memoised container and writer. */
export function resetContainerForTests(): void {
  container = null;
  writer = null;
  provider = null;
}

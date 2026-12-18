import { createEmailWriter, type EmailWriter } from "./ai/writer";
import type { LlmProvider } from "./ai/types";
import { createOpenAiProvider } from "./ai/openai";
import { createComposeService, type ComposeService } from "./compose/service";
import { getConfig, type AppConfig } from "./config";
import {
  createPostgresDatabase,
  createSqliteDatabase,
  getSyncDb,
  type DatabaseHandle,
  type PostgresDatabaseHandle,
} from "./db/client";
import { postgresContext, sqliteContext, type RepoContext } from "./db/context";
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
  dbHandle: DatabaseHandle | PostgresDatabaseHandle;
}

let sqliteHandle: DatabaseHandle | null = null;
let postgresHandle: PostgresDatabaseHandle | null = null;
let container: Container | null = null;

function buildContainer(
  config: AppConfig,
  ctx: RepoContext,
  handle: DatabaseHandle | PostgresDatabaseHandle,
): Container {
  return {
    config,
    accounts: createAccountsRepo(ctx, config.tokenKey),
    allowlist: createAllowlistRepo(ctx),
    audit: createAuditRepo(ctx),
    contacts: createContactsRepo(ctx),
    messages: createMessagesRepo(ctx),
    drafts: createDraftsRepo(ctx),
    savedPrompts: createSavedPromptsRepo(ctx),
    settings: createSettingsRepo(ctx),
    jobs: createJobsRepo(ctx),
    campaigns: createCampaignsRepo(ctx),
    dbHandle: handle,
  };
}

/** Builds a container over an explicit SQLite handle (used by tests). */
export function createContainer(config: AppConfig, handle: DatabaseHandle): Container {
  return buildContainer(config, sqliteContext(getSyncDb(handle)), handle);
}

/** Builds a container over an explicit PostgreSQL handle (used by tests/smokes). */
export function createPostgresContainer(
  config: AppConfig,
  handle: PostgresDatabaseHandle,
): Container {
  return buildContainer(config, postgresContext(handle.db), handle);
}

function getSqliteHandle(config: AppConfig): DatabaseHandle {
  if (!sqliteHandle) sqliteHandle = createSqliteDatabase(config.dbPath);
  return sqliteHandle;
}

function getPostgresHandle(config: AppConfig): PostgresDatabaseHandle {
  if (!postgresHandle && config.databaseUrl) {
    postgresHandle = createPostgresDatabase(config.databaseUrl);
  }
  if (!postgresHandle) {
    throw new Error("No PostgreSQL database configured.");
  }
  return postgresHandle;
}

export function getContainer(): Container {
  if (!container) {
    const config = getConfig();
    setLogLevel(config.logLevel);
    container = config.databaseUrl
      ? createPostgresContainer(config, getPostgresHandle(config))
      : createContainer(config, getSqliteHandle(config));
  }
  return container;
}

/** The account sends are attributed to. Single-account app for now. */
export async function getActiveAccount(container: Container): Promise<AccountSummary> {
  const [account] = await container.accounts.list();
  if (!account) {
    throw new Error(
      "No Gmail account connected. Open Settings and connect Gmail first.",
    );
  }
  return account;
}

/** The account id sends are attributed to. */
export async function getActiveAccountId(container: Container): Promise<string> {
  return (await getActiveAccount(container)).id;
}

/**
 * A Gmail transport bound to the connected account. Built per call rather than
 * memoised: the refresh token can change when the operator reconnects.
 */
export async function getMailProvider(container: Container): Promise<MailProvider> {
  const account = await getActiveAccount(container);

  if (!container.config.google.configured) {
    throw new Error(
      "Google OAuth credentials are missing. Add GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET to .env.local.",
    );
  }

  const refreshToken = await container.accounts.getRefreshToken(account.id);

  return createGmailProvider({
    from: account.email,
    gmail: createGmailClient({
      clientId: container.config.google.clientId,
      clientSecret: container.config.google.clientSecret,
      refreshToken,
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
export async function getSendService(): Promise<SendService> {
  const container = getContainer();
  const accountId = await getActiveAccountId(container);
  const provider = await getMailProvider(container);

  return createSendService({
    config: container.config,
    accountId,
    provider,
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
export async function getDraftsService(): Promise<DraftsService> {
  const container = getContainer();
  const accountId = await getActiveAccountId(container);
  const provider = await getMailProvider(container);

  return createDraftsService({
    config: container.config,
    accountId,
    provider,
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
export async function getAutoReplyService(): Promise<AutoReplyService> {
  const container = getContainer();
  const accountId = await getActiveAccountId(container);
  const provider = await getMailProvider(container);
  const send = await getSendService();

  return createAutoReplyService({
    config: container.config,
    accountId,
    provider,
    writer: getEmailWriter(),
    send,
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
export async function getCampaignService(): Promise<CampaignService> {
  const container = getContainer();
  const send = await getSendService();

  return createCampaignService({
    config: container.config,
    campaigns: container.campaigns,
    contacts: container.contacts,
    jobs: container.jobs,
    writer: () => getEmailWriter(),
    send: () => send,
    audit: container.audit,
  });
}

/** Test helper: forgets the memoised container and writer. */
export function resetContainerForTests(): void {
  container = null;
  writer = null;
  provider = null;
  if (postgresHandle) {
    // Closing the pool is the only way to release its connections in tests.
    const handle = postgresHandle;
    postgresHandle = null;
    void handle.close();
  }
}

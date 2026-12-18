import {
  getCampaignService,
  getContainer,
  getEmailWriter,
  getSendService,
} from "../container";
import { createScheduler, type Scheduler } from "./service";
import { createLogger } from "../logging/logger";

const logger = createLogger("scheduler.runner");

let scheduler: Scheduler | null = null;
let started = false;

/**
 * The process-wide scheduler.
 *
 * Built on first use so the database is not opened at import time, which
 * would break the build.
 */
export async function getScheduler(): Promise<Scheduler> {
  if (!scheduler) {
    const container = getContainer();
    const [account] = await container.accounts.list();
    const send = await getSendService();
    const campaignService = await getCampaignService();

    scheduler = createScheduler({
      config: container.config,
      jobs: container.jobs,
      campaigns: container.campaigns,
      contacts: container.contacts,
      writer: () => getEmailWriter(),
      send: () => send,
      queueDue: () => campaignService.queueDue(),
      audit: container.audit,
      selfAddress: account?.email ?? "",
    });
  }

  return scheduler;
}

/**
 * Starts the scheduler once.
 *
 * Calling this from several places is safe: the second call does nothing.
 */
export async function startScheduler(): Promise<void> {
  if (started) return;
  started = true;

  try {
    (await getScheduler()).start();
  } catch (error) {
    // A missing API key or an unconnected account should not take the app
    // down; the scheduler simply does not run until it is fixed.
    logger.warn("scheduler did not start", {
      reason: error instanceof Error ? error.message : "unknown error",
    });
  }
}

/** Test helper: forgets the memoised scheduler. */
export function resetSchedulerForTests(): void {
  scheduler?.stop();
  scheduler = null;
  started = false;
}
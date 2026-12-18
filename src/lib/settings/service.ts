import type { AppConfig } from "../config";
import type { SettingsRepo } from "../repos/settings";

/**
 * The operator-adjustable settings.
 *
 * These override the environment defaults when a value has been saved here,
 * so the settings page can flip the auto-reply switch without a restart.
 */
export interface AppSettings {
  autoReplyEnabled: boolean;
  autoReplyMinConfidence: number;
  watcherPollSeconds: number;
  schedulerTickSeconds: number;
  digestHour: number;
  killSwitch: boolean;
}

export const SETTINGS_KEY = "app.settings";

export interface SettingsServiceDeps {
  settings: SettingsRepo;
  config: AppConfig;
}

/**
 * Reads and writes the runtime settings.
 *
 * The environment stays the default; a saved value only overrides what it
 * names. An unreadable or partial stored blob falls back field by field, so a
 * corrupt row degrades to the defaults rather than throwing.
 */
export function createSettingsService(deps: SettingsServiceDeps) {
  function defaults(): AppSettings {
    return {
      autoReplyEnabled: deps.config.autoreply.enabled,
      autoReplyMinConfidence: deps.config.autoreply.minConfidence,
      watcherPollSeconds: deps.config.autoreply.pollSeconds,
      schedulerTickSeconds: deps.config.scheduler.tickSeconds,
      digestHour: deps.config.scheduler.digestHour,
      killSwitch: deps.config.killSwitch,
    };
  }

  async function get(): Promise<AppSettings> {
    const base = defaults();
    const stored = await deps.settings.get<Partial<AppSettings>>(SETTINGS_KEY, {});

    return {
      autoReplyEnabled: pick(stored.autoReplyEnabled, base.autoReplyEnabled),
      autoReplyMinConfidence: pick(
        stored.autoReplyMinConfidence,
        base.autoReplyMinConfidence,
      ),
      watcherPollSeconds: pick(
        stored.watcherPollSeconds,
        base.watcherPollSeconds,
      ),
      schedulerTickSeconds: pick(
        stored.schedulerTickSeconds,
        base.schedulerTickSeconds,
      ),
      digestHour: pick(stored.digestHour, base.digestHour),
      killSwitch: pick(stored.killSwitch, base.killSwitch),
    };
  }

  async function update(patch: Partial<AppSettings>): Promise<AppSettings> {
    const next = { ...(await get()), ...patch };
    await deps.settings.set(SETTINGS_KEY, next);
    return next;
  }

  return { get, update, defaults };
}

export type SettingsService = ReturnType<typeof createSettingsService>;

function pick<T>(value: T | undefined, fallback: T): T {
  return value === undefined ? fallback : value;
}
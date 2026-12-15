import { beforeEach, describe, expect, it } from "vitest";
import { createSettingsService, SETTINGS_KEY } from "./service";
import type { AppConfig } from "../config";
import { createDatabase, type DatabaseHandle } from "../db/client";
import { createSettingsRepo } from "../repos/settings";

const config = {
  killSwitch: false,
  autoreply: {
    enabled: false,
    minConfidence: 0.8,
    pollSeconds: 120,
  },
  scheduler: { tickSeconds: 60, digestHour: 8 },
} as unknown as AppConfig;

let handle: DatabaseHandle;
let settings: ReturnType<typeof createSettingsRepo>;

beforeEach(() => {
  handle = createDatabase(":memory:");
  settings = createSettingsRepo(handle.db);
});

describe("settings service", () => {
  it("falls back to the environment defaults", () => {
    const service = createSettingsService({ settings, config });

    expect(service.get()).toEqual({
      autoReplyEnabled: false,
      autoReplyMinConfidence: 0.8,
      watcherPollSeconds: 120,
      schedulerTickSeconds: 60,
      digestHour: 8,
      killSwitch: false,
    });
  });

  it("saves a changed value", () => {
    const service = createSettingsService({ settings, config });

    service.update({ autoReplyEnabled: true });

    expect(service.get().autoReplyEnabled).toBe(true);
  });

  it("keeps the value after the service is rebuilt", () => {
    createSettingsService({ settings, config }).update({ digestHour: 20 });

    const rebuilt = createSettingsService({ settings, config });

    expect(rebuilt.get().digestHour).toBe(20);
  });

  it("changes only the named field", () => {
    const service = createSettingsService({ settings, config });

    service.update({ autoReplyEnabled: true });

    expect(service.get().autoReplyMinConfidence).toBe(0.8);
  });

  it("stores the settings under one key", () => {
    const service = createSettingsService({ settings, config });

    service.update({ autoReplyEnabled: true });

    expect(Object.keys(settings.all())).toEqual([SETTINGS_KEY]);
  });

  it("falls back field by field when the stored blob is partial", () => {
    settings.set(SETTINGS_KEY, { digestHour: 6 });

    const service = createSettingsService({ settings, config });

    expect(service.get().digestHour).toBe(6);
    expect(service.get().autoReplyEnabled).toBe(false);
  });

  it("survives a corrupt settings row", () => {
    settings.set(SETTINGS_KEY, "{not json");

    const service = createSettingsService({ settings, config });

    expect(service.get().autoReplyEnabled).toBe(false);
  });

  it("exposes the defaults separately", () => {
    const service = createSettingsService({ settings, config });

    service.update({ digestHour: 3 });

    expect(service.defaults().digestHour).toBe(8);
  });
});

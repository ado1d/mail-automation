import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eq, like } from "drizzle-orm";
import { createPostgresDatabase, type PostgresDatabaseHandle } from "../db/client";
import { postgresContext } from "../db/context";
import * as pgSchema from "../db/schema.pg";
import { generateKey } from "../security/crypto";
import { createAccountsRepo } from "./accounts";
import { createAllowlistRepo } from "./allowlist-rules";
import { createAuditRepo } from "./audit";
import { createCampaignsRepo } from "./campaigns";
import { createContactsRepo } from "./contacts";
import { createJobsRepo } from "./jobs";
import { createMessagesRepo } from "./messages";
import { createSettingsRepo } from "./settings";

const PG_URL = process.env.PG_TEST_URL;

/**
 * Repository integration tests against a disposable PostgreSQL database with
 * the baseline schema. They run only when PG_TEST_URL points at one; the
 * default suite stays on SQLite and these files are skipped otherwise.
 *
 * Every row is created with a unique prefix and removed in afterAll, so the
 * database is left exactly as it was found.
 */
describe.runIf(Boolean(PG_URL))("repositories on PostgreSQL", () => {
  // The database is remote; the default 5s timeout is too tight for a
  // round trip that includes a commit.
  vi.setConfig({ testTimeout: 60_000 });
  let handle: PostgresDatabaseHandle;
  let ctx: ReturnType<typeof postgresContext>;
  const prefix = `pg-it-${randomUUID()}`;
  const auditIds: number[] = [];
  const settingKeys: string[] = [];

  const accounts = () => createAccountsRepo(ctx, generateKey());
  const allowlist = () => createAllowlistRepo(ctx);
  const audit = () => createAuditRepo(ctx);
  const campaigns = () => createCampaignsRepo(ctx);
  const contacts = () => createContactsRepo(ctx);
  const jobs = () => createJobsRepo(ctx);
  const messages = () => createMessagesRepo(ctx);
  const settings = () => createSettingsRepo(ctx);

  beforeAll(async () => {
    handle = createPostgresDatabase(PG_URL!);
    ctx = postgresContext(handle.db);
  });

  afterAll(async () => {
    try {
      await handle.db.delete(pgSchema.messages).where(like(pgSchema.messages.id, `${prefix}%`));
      await handle.db.delete(pgSchema.drafts).where(like(pgSchema.drafts.id, `${prefix}%`));
      await handle.db.delete(pgSchema.jobs).where(like(pgSchema.jobs.id, `${prefix}%`));
      for (const id of auditIds) {
        await handle.db.delete(pgSchema.auditLog).where(eq(pgSchema.auditLog.id, id));
      }
      await handle.db
        .delete(pgSchema.campaigns)
        .where(like(pgSchema.campaigns.id, `${prefix}%`));
      await handle.db
        .delete(pgSchema.enrollments)
        .where(like(pgSchema.enrollments.id, `${prefix}%`));
      await handle.db
        .delete(pgSchema.contacts)
        .where(like(pgSchema.contacts.id, `${prefix}%`));
      await handle.db
        .delete(pgSchema.accounts)
        .where(like(pgSchema.accounts.id, `${prefix}%`));
      await handle.db
        .delete(pgSchema.savedPrompts)
        .where(like(pgSchema.savedPrompts.id, `${prefix}%`));
      for (const key of settingKeys) {
        await handle.db.delete(pgSchema.settings).where(eq(pgSchema.settings.key, key));
      }
      await handle.db
        .delete(pgSchema.allowlistRules)
        .where(like(pgSchema.allowlistRules.pattern, `${prefix}%`));
    } finally {
      await handle.close();
    }
  });

  it("stores, reads and lists messages with JSON recipient lists", async () => {
    const repo = messages();
    await accounts().upsert({
      id: `${prefix}-acc`,
      email: "owner@gmail.com",
      refreshToken: "refresh",
      scopes: "gmail.send",
    });

    const id = await repo.upsert({
      id: `${prefix}-msg`,
      accountId: `${prefix}-acc`,
      to: ["one@acme.com", "two@acme.com"],
      cc: ["cc@acme.com"],
      subject: "Invoice 42",
      body: "Attached.",
      status: "queued",
      source: "composer",
      idempotencyKey: `${prefix}-key`,
    });

    const record = await repo.findById(id);
    expect(record?.to).toEqual(["one@acme.com", "two@acme.com"]);
    expect(record?.cc).toEqual(["cc@acme.com"]);
    expect(record?.status).toBe("queued");

    await repo.markSent(id, {
      gmailMessageId: "g-1",
      gmailThreadId: "t-1",
      sentAt: new Date("2026-03-01T09:00:00Z"),
    });
    expect((await repo.findById(id))?.status).toBe("sent");
    expect(await repo.countSentSince(`${prefix}-acc`, new Date(0))).toBe(1);
    expect(
      await repo.countSentToRecipientSince(`${prefix}-acc`, "two@acme.com", new Date(0)),
    ).toBe(1);
    expect(await repo.sentKeysSince(`${prefix}-acc`, new Date(0))).toEqual(
      new Set([`${prefix}-key`]),
    );

    // A second row makes the tiebreaker observable: PostgreSQL orders by id desc.
    await repo.upsert({
      id: `${prefix}-msg-2`,
      accountId: `${prefix}-acc`,
      to: ["three@acme.com"],
      subject: "Second",
      body: "Second.",
      status: "queued",
      source: "composer",
      idempotencyKey: `${prefix}-key-2`,
    });
    expect((await repo.listRecent(1))[0]?.id).toBe(`${prefix}-msg-2`);
  });

  it("enrols, advances and unsubscribes a campaign", async () => {
    const repos = {
      campaigns: campaigns(),
      contacts: contacts(),
    };

    const campaignId = await repos.campaigns.create({
      id: `${prefix}-camp`,
      name: `PG ${prefix}`,
    });
    expect(campaignId).toBe(`${prefix}-camp`);

    await repos.campaigns.addStep({
      id: `${prefix}-s1`,
      campaignId,
      stepNo: 1,
      template: "First",
    });
    await repos.campaigns.addStep({
      id: `${prefix}-s2`,
      campaignId,
      stepNo: 2,
      delayHours: 24,
      template: "Second",
    });

    await repos.contacts.upsert({ id: `${prefix}-c1`, email: "sam@acme.com", name: "Sam" });
    await repos.campaigns.enroll({ id: `${prefix}-e1`, campaignId, contactId: `${prefix}-c1` });

    const due = await repos.campaigns.due(new Date(Date.now() + 60_000), 10);
    expect(due.map((row) => row.contactId)).toEqual([`${prefix}-c1`]);

    const at = new Date();
    await repos.campaigns.advance(campaignId, `${prefix}-c1`, { stepNo: 2, delayHours: 24 }, at);
    const advanced = await repos.campaigns.enrollment(campaignId, `${prefix}-c1`);
    expect(advanced?.state).toBe("active");
    expect(advanced?.nextRunAt.getTime()).toBe(at.getTime() + 24 * 60 * 60 * 1000);

    await repos.campaigns.unsubscribe(campaignId, `${prefix}-c1`);
    expect(await repos.campaigns.isUnsubscribed(campaignId, `${prefix}-c1`)).toBe(true);
    expect(await repos.campaigns.due(new Date(Date.now() - 60_000), 10)).toHaveLength(0);

    // Advancing an unsubscribed enrolment must not clear the unsubscribed state.
    await repos.campaigns.advance(campaignId, `${prefix}-c1`, { stepNo: 3, delayHours: 1 });
    expect(await repos.campaigns.isUnsubscribed(campaignId, `${prefix}-c1`)).toBe(true);
  });

  it("claims a job exactly once and tracks its attempts", async () => {
    const repo = jobs();
    await repo.enqueue({ id: `${prefix}-job`, kind: "digest", payload: { to: "me@acme.com" } });

    expect(await repo.markRunning(`${prefix}-job`)).toBe(true);
    expect(await repo.markRunning(`${prefix}-job`)).toBe(false);
    expect((await repo.get(`${prefix}-job`))?.attempts).toBe(1);

    await repo.markDone(`${prefix}-job`);
    expect((await repo.get(`${prefix}-job`))?.status).toBe("done");
    expect(await repo.countByStatus("done")).toBeGreaterThan(0);
  });

  it("writes audit entries and parses structured detail", async () => {
    const repo = audit();
    const id = await repo.record({
      actor: "test",
      action: "pg.test",
      subjectId: `${prefix}-msg`,
      detail: { nested: { ok: true }, n: 2 },
    });
    auditIds.push(id);

    const [entry] = await repo.recent(1);
    expect(entry.action).toBe("pg.test");
    expect(entry.detail).toEqual({ nested: { ok: true }, n: 2 });
  });

  it("round-trips settings and allowlist rules", async () => {
    const settingsRepo = settings();
    const key = `${prefix}.dailyCap`;
    settingKeys.push(key);
    await settingsRepo.set(key, { domains: ["acme.com"], addresses: [] });
    expect(await settingsRepo.get(key, null)).toEqual({
      domains: ["acme.com"],
      addresses: [],
    });

    const rules = allowlist();
    await rules.add({ pattern: `${prefix}.example.com`, mode: "domain" });
    const active = await rules.activeRules();
    expect(active).toContainEqual({
      pattern: `${prefix}.example.com`,
      mode: "domain",
    });

    const [row] = (await rules.list()).filter(
      (entry) => entry.pattern === `${prefix}.example.com`,
    );
    expect(row).toBeDefined();
    await rules.setActive(row!.id, false);
    expect(await rules.activeRules()).not.toContainEqual({
      pattern: `${prefix}.example.com`,
      mode: "domain",
    });
  });

  it("works when the same idempotency key is re-upserted", async () => {
    const repo = messages();
    await accounts().upsert({
      id: `${prefix}-acc`,
      email: "owner@gmail.com",
      refreshToken: "refresh",
      scopes: "gmail.send",
    });

    const first = await repo.upsert({
      id: `${prefix}-dup-1`,
      accountId: `${prefix}-acc`,
      to: ["a@acme.com"],
      subject: "First",
      body: "One",
      status: "queued",
      source: "composer",
      idempotencyKey: `${prefix}-dup`,
    });
    const second = await repo.upsert({
      id: `${prefix}-dup-2`,
      accountId: `${prefix}-acc`,
      to: ["b@acme.com"],
      subject: "Second",
      body: "Two",
      status: "queued",
      source: "composer",
      idempotencyKey: `${prefix}-dup`,
    });

    expect(second).toBe(first);
    const dupRows = (await repo.listRecent(10)).filter((row) =>
      row.id.startsWith(`${prefix}-dup`),
    );
    expect(dupRows).toHaveLength(1);
    expect(dupRows[0]?.to).toEqual(["b@acme.com"]);
    expect((await repo.findById(first))?.to).toEqual(["b@acme.com"]);
  });

  it("writes accounts and seals the refresh token", async () => {
    const repo = accounts();
    await repo.upsert({
      id: `${prefix}-acc`,
      email: "owner@gmail.com",
      refreshToken: "1//refresh-token-value",
      scopes: "gmail.send",
    });
    expect(await repo.getRefreshToken(`${prefix}-acc`)).toBe("1//refresh-token-value");

    const [row] = await repo.list();
    expect(row?.id).toBe(`${prefix}-acc`);
    expect(row).not.toHaveProperty("refreshToken");

    await repo.markRevoked(`${prefix}-acc`);
    expect((await repo.list())[0]?.status).toBe("revoked");
  });
});
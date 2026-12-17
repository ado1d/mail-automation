import { afterAll, beforeAll, describe, expect, it } from "vitest";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import * as testSchema from "../test-schema";
import { createClient, targetCounts } from "./pg";
import { runMigration } from "./run";

const PG_URL = process.env.PG_TEST_URL;
let fixtureDb: Database.Database | null = null;

async function resetTarget(): Promise<void> {
  const client = createClient(PG_URL!);
  await client.connect();
  try {
    await client.query(
      "TRUNCATE TABLE audit_log, allowlist_rules, campaign_steps, campaigns, contacts, drafts, enrollments, jobs, messages, saved_prompts, settings, accounts RESTART IDENTITY CASCADE",
    );
  } finally {
    await client.end();
  }
}

function buildFixture(sourcePath: string): void {
  const sqlite = new Database(sourcePath);
  fixtureDb = sqlite;
  const db = drizzle(sqlite, { schema: testSchema });

  migrate(db, { migrationsFolder: path.resolve(process.cwd(), "drizzle-sqlite") });

  const run = (sql: string, params: unknown[] = []) =>
    sqlite.prepare(sql).run(...params);

  run("INSERT INTO accounts (id, email, refresh_token, scopes, status) VALUES (?, ?, ?, ?, ?)", [
    "acc-1",
    "a@example.com",
    "sealed-token",
    "read open",
    "connected",
  ]);
  run("INSERT INTO settings (key, value) VALUES (?, ?)", ["daily_cap", "50"]);
  run("INSERT INTO audit_log (actor, action, subject_id, detail) VALUES (?, ?, ?, ?)", [
    "test",
    "test.action",
    "acc-1",
    "{}",
  ]);
  run("INSERT INTO contacts (id, email, allowlisted, last_contacted_at) VALUES (?, ?, ?, ?)", [
    "c-1",
    "c@example.com",
    1,
    1700000000000,
  ]);
  run("INSERT INTO allowlist_rules (pattern, mode, active) VALUES (?, ?, ?)", [
    "example.com",
    "domain",
    1,
  ]);
  run("INSERT INTO allowlist_rules (pattern, mode, active) VALUES (?, ?, ?)", [
    "a@example.com",
    "exact",
    0,
  ]);
  run("INSERT INTO jobs (id, kind, run_at, status) VALUES (?, ?, ?, ?)", [
    "job-1",
    "digest",
    1700000000000,
    "pending",
  ]);
  run(
    'INSERT INTO messages (id, account_id, "to", cc, bcc, subject, body, status, source, cost_micros, idempotency_key, created_at, updated_at, sent_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    [
      "m-1",
      "acc-1",
      '["a@example.com"]',
      "[]",
      "[]",
      "Hello",
      "Body",
      "sent",
      "composer",
      12,
      "key-1",
      1700000000000,
      1700000001000,
      1700000001000,
    ],
  );
  run(
    'INSERT INTO messages (id, account_id, "to", cc, bcc, subject, body, status, source, cost_micros, idempotency_key, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    [
      "m-2",
      "acc-1",
      '["b@example.com"]',
      "[]",
      "[]",
      "Blocked",
      "Body 2",
      "blocked",
      "autoreply",
      0,
      "key-2",
      1700000002000,
      1700000002000,
    ],
  );
  run("INSERT INTO saved_prompts (id, name, prompt_text, defaults) VALUES (?, ?, ?, ?)", [
    "p-1",
    "Welcome",
    "Hi",
    "{}",
  ]);
  run("INSERT INTO drafts (id, message_id, reason_blocked, review_token) VALUES (?, ?, ?, ?)", [
    "d-1",
    "m-2",
    "policy",
    "review-token",
  ]);
  run("INSERT INTO campaigns (id, name, status) VALUES (?, ?, ?)", [
    "camp-1",
    "Welcome",
    "active",
  ]);
  run("INSERT INTO campaign_steps (id, campaign_id, step_no, delay_hours, template) VALUES (?, ?, ?, ?, ?)", [
    "s-1",
    "camp-1",
    1,
    0,
    "Hi",
  ]);
  run("INSERT INTO campaign_steps (id, campaign_id, step_no, delay_hours, template) VALUES (?, ?, ?, ?, ?)", [
    "s-2",
    "camp-1",
    2,
    24,
    "Bye",
  ]);
  run("INSERT INTO enrollments (id, campaign_id, contact_id, next_run_at, state) VALUES (?, ?, ?, ?, ?)", [
    "e-1",
    "camp-1",
    "c-1",
    1700000000000,
    "active",
  ]);
}

describe.runIf(Boolean(PG_URL))("SQLite → PostgreSQL data migration", () => {
  beforeAll(async () => {
    await resetTarget();
  });

  afterAll(async () => {
    await resetTarget();
  });

  it("dry-runs a fixture, verifies it, and rolls back", async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "mail-migration-"));
    const sourcePath = path.join(directory, "source.db");

    try {
      buildFixture(sourcePath);

      const report = await runMigration({
        sourcePath,
        targetUrl: PG_URL!,
        dryRun: true,
        verifyOnly: false,
        batchSize: 2,
        skipBackup: true,
        force: false,
        log: () => {},
      });

      expect(report.dryRun).toBe(true);
      expect(report.inserted).toBeGreaterThan(0);
      expect(report.verification.ok).toBe(true);

      const client = createClient(PG_URL!);
      await client.connect();
      try {
        const counts = await targetCounts(client);
        expect(Object.values(counts).every((count) => count === 0)).toBe(
          true,
        );
      } finally {
        await client.end();
      }
    } finally {
      fixtureDb?.close();
      fixtureDb = null;

      let cleaned = false;
      for (let attempt = 0; attempt < 20; attempt += 1) {
        try {
          fs.rmSync(directory, { recursive: true, force: true });
          cleaned = true;
          break;
        } catch (error) {
          const code = (error as NodeJS.ErrnoException).code;
          if (code !== "EPERM" && code !== "EBUSY") throw error;
          await new Promise((resolve) => setTimeout(resolve, 100));
        }
      }
      if (!cleaned) {
        console.warn(`Could not remove temporary directory: ${directory}`);
      }
    }
  }, 120_000);

  it("commits a fixture, verifies content/sequences, and refuses a non-empty target", async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "mail-migration-live-"));
    const sourcePath = path.join(directory, "source.db");

    try {
      buildFixture(sourcePath);

      const report = await runMigration({
        sourcePath,
        targetUrl: PG_URL!,
        dryRun: false,
        verifyOnly: false,
        batchSize: 2,
        skipBackup: true,
        force: false,
        log: () => {},
      });

      expect(report.verification.ok).toBe(true);
      expect(report.inserted).toBeGreaterThan(0);

      const client = createClient(PG_URL!);
      await client.connect();
      try {
        const account = await client.query<{ email: string; refresh_token: string }>(
          "SELECT email, refresh_token FROM accounts WHERE id = $1",
          ["acc-1"],
        );
        expect(account.rows[0]?.email).toBe("a@example.com");
        expect(account.rows[0]?.refresh_token).toBe("sealed-token");

        const contact = await client.query<{ allowlisted: boolean }>(
          "SELECT allowlisted FROM contacts WHERE id = $1",
          ["c-1"],
        );
        expect(contact.rows[0]?.allowlisted).toBe(true);

        const message = await client.query<{
          cost_micros: string;
          sent_at: Date;
          cc: string;
        }>("SELECT cost_micros, sent_at, cc FROM messages WHERE id = $1", ["m-1"]);
        expect(Number(message.rows[0]?.cost_micros)).toBe(12);
        expect(
          message.rows[0]?.sent_at.getTime(),
        ).toBe(1700000001000);
        expect(message.rows[0]?.cc).toBe("[]");

        const settings = await client.query<{ value: string }>(
          "SELECT value FROM settings WHERE key = $1",
          ["daily_cap"],
        );
        expect(settings.rows[0]?.value).toBe("50");

        const sequences = await client.query<{
          sequencename: string;
          last_value: string;
        }>(
          `SELECT sequencename, last_value FROM pg_sequences
           WHERE schemaname = 'public'
           AND sequencename IN ('audit_log_id_seq', 'allowlist_rules_id_seq')
           ORDER BY sequencename`,
        );
        expect(sequences.rows).toHaveLength(2);
        for (const row of sequences.rows) {
          expect(Number(row.last_value)).toBeGreaterThanOrEqual(1);
        }
      } finally {
        await client.end();
      }

      // A second live run must refuse a non-empty target without --force.
      await expect(
        runMigration({
          sourcePath,
          targetUrl: PG_URL!,
          dryRun: false,
          verifyOnly: false,
          batchSize: 2,
          skipBackup: true,
          force: false,
          log: () => {},
        }),
      ).rejects.toThrow(/Target contains data/);
    } finally {
      fixtureDb?.close();
      fixtureDb = null;

      let cleaned = false;
      for (let attempt = 0; attempt < 20; attempt += 1) {
        try {
          fs.rmSync(directory, { recursive: true, force: true });
          cleaned = true;
          break;
        } catch (error) {
          const code = (error as NodeJS.ErrnoException).code;
          if (code !== "EPERM" && code !== "EBUSY") throw error;
          await new Promise((resolve) => setTimeout(resolve, 100));
        }
      }
      if (!cleaned) {
        console.warn(`Could not remove temporary directory: ${directory}`);
      }
    }
  }, 120_000);
});
import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { beforeEach, describe, expect, it } from "vitest";

const MIGRATIONS = path.resolve(process.cwd(), "drizzle-sqlite");
const BACKFILL = path.join(MIGRATIONS, "0006_backfill_attachment_summaries.sql");

function applyUpTo(database: Database.Database, upTo: string): void {
  const files = fs
    .readdirSync(MIGRATIONS)
    .filter((file) => file.endsWith(".sql"))
    .sort();
  for (const file of files) {
    if (file > upTo) break;
    database.exec(fs.readFileSync(path.join(MIGRATIONS, file), "utf8"));
  }
}

function insertLegacy(database: Database.Database, summaries: string | null): void {
  database
    .prepare(
      `INSERT INTO accounts (id, email, refresh_token, scopes, status)
       VALUES ('acc-1', 'a@example.com', 'token', 'read', 'connected')`,
    )
    .run();
  database
    .prepare(
      `INSERT INTO messages
        (id, account_id, "to", cc, bcc, subject, body, status, source,
         idempotency_key, attachments, attachment_summaries)
       VALUES (?, 'acc-1', '["a@example.com"]', '[]', '[]', 'Old', 'Body', 'draft',
         'document', 'legacy-key', ?, ?)`,
    )
    .run(
      "legacy-1",
      '[{"filename":"resume.pdf","mimeType":"application/pdf","size":3,"contentBase64":"YV9mZg=="}]',
      summaries,
    );
}

function applyBackfill(database: Database.Database): void {
  database.exec(fs.readFileSync(BACKFILL, "utf8"));
}

function summariesOf(database: Database.Database): unknown {
  const row = database
    .prepare("SELECT attachment_summaries FROM messages WHERE id = 'legacy-1'")
    .get() as { attachment_summaries: string } | undefined;
  return row ? JSON.parse(row.attachment_summaries) : null;
}

describe("attachment summary backfill", () => {
  let database: Database.Database;

  beforeEach(() => {
    database = new Database(":memory:");
    applyUpTo(database, "0005_parallel_lifeguard.sql");
  });

  it("backfills summaries for a row that predates the column", () => {
    insertLegacy(database, null);

    applyBackfill(database);

    expect(summariesOf(database)).toEqual([
      { filename: "resume.pdf", mimeType: "application/pdf", size: 3 },
    ]);
  });

  it("repairs a row whose summaries were written empty", () => {
    insertLegacy(database, "[]");

    applyBackfill(database);

    expect(summariesOf(database)).toEqual([
      { filename: "resume.pdf", mimeType: "application/pdf", size: 3 },
    ]);
  });

  it("leaves rows that already have summaries untouched", () => {
    insertLegacy(
      database,
      '[{"filename":"other.pdf","mimeType":"application/pdf","size":9}]',
    );

    applyBackfill(database);

    expect(summariesOf(database)).toEqual([
      { filename: "other.pdf", mimeType: "application/pdf", size: 9 },
    ]);
  });

  it("leaves rows without attachments alone", () => {
    database
      .prepare(
        `INSERT INTO accounts (id, email, refresh_token, scopes, status)
         VALUES ('acc-1', 'a@example.com', 'token', 'read', 'connected')`,
      )
      .run();
    database
      .prepare(
        `INSERT INTO messages
          (id, account_id, "to", cc, bcc, subject, body, status, source,
           idempotency_key, attachments, attachment_summaries)
         VALUES ('no-attach', 'acc-1', '[]', '[]', '[]', 'Plain', 'Body', 'draft',
           'document', 'plain-key', '[]', NULL)`,
      )
      .run();

    applyBackfill(database);

    const row = database
      .prepare("SELECT attachment_summaries FROM messages WHERE id = 'no-attach'")
      .get() as { attachment_summaries: string | null };
    expect(row.attachment_summaries).toBeNull();
  });

  it("keeps the backfill last and after the column-add migration in both journals", () => {
    for (const journalFile of [
      "drizzle-pg/meta/_journal.json",
      "drizzle-sqlite/meta/_journal.json",
    ]) {
      const journal = JSON.parse(
        fs.readFileSync(path.resolve(process.cwd(), journalFile), "utf8"),
      ) as { entries: Array<{ tag: string; when: number }> };
      const index = journal.entries.findIndex((entry) =>
        entry.tag.includes("backfill"),
      );
      expect(index).toBe(journal.entries.length - 1);
      expect(journal.entries[index].when).toBeGreaterThan(
        journal.entries[index - 1].when,
      );
    }
  });
});
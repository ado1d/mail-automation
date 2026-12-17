#!/usr/bin/env node
/**
 * Data migration: SQLite → PostgreSQL (Neon)
 *
 * Usage:
 *   DATABASE_URL="postgresql://..." npx tsx scripts/migrate-sqlite-to-pg.ts
 *
 * Requires:
 *   - Local SQLite database at ./data/mail.db (or MAIL_DB_PATH)
 *   - DATABASE_URL env var pointing to Neon PostgreSQL
 */

import Database from "better-sqlite3";
import { neon } from "@neondatabase/serverless";
import fs from "node:fs";
import path from "node:path";

function loadEnv() {
  const envPath = path.join(process.cwd(), ".env.local");
  if (fs.existsSync(envPath)) {
    const text = fs.readFileSync(envPath, "utf8");
    for (const line of text.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const idx = trimmed.indexOf("=");
      if (idx < 0) continue;
      const key = trimmed.slice(0, idx).trim();
      let value = trimmed.slice(idx + 1).trim();
      if (
        (value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'"))
      ) {
        value = value.slice(1, -1);
      }
      if (!process.env[key]) process.env[key] = value;
    }
  }
}

loadEnv();

const sqlitePath = process.env.MAIL_DB_PATH || "./data/mail.db";
const pgUrl = process.env.DATABASE_URL;

if (!pgUrl) {
  console.error("DATABASE_URL not set");
  process.exit(1);
}

if (!fs.existsSync(sqlitePath)) {
  console.error(`SQLite database not found at ${sqlitePath}`);
  process.exit(1);
}

const sqlite = new Database(sqlitePath, { readonly: true });
const pg = neon(pgUrl);

const tables = [
  "accounts",
  "settings",
  "audit_log",
  "contacts",
  "allowlist_rules",
  "jobs",
  "messages",
  "saved_prompts",
  "drafts",
  "campaigns",
  "campaign_steps",
  "enrollments",
];

async function migrateTable(table: string) {
  console.log(`\n--- Migrating ${table} ---`);

  const rows = sqlite.prepare(`SELECT * FROM ${table}`).all() as Record<
    string,
    unknown
  >[];

  if (rows.length === 0) {
    console.log(`  ${table}: 0 rows (skipping)`);
    return;
  }

  console.log(`  ${table}: ${rows.length} rows`);

  // Build INSERT with ON CONFLICT DO NOTHING for unique columns
  const columns = Object.keys(rows[0]);
  const placeholders = columns.map((_, i) => `$${i + 1}`).join(", ");
  const columnList = columns.map((c) => `"${c}"`).join(", ");

  // Check for unique constraints to build ON CONFLICT
  let conflictClause = "";
  if (table === "accounts") conflictClause = 'ON CONFLICT ("email") DO NOTHING';
  else if (table === "contacts") conflictClause = 'ON CONFLICT ("email") DO NOTHING';
  else if (table === "allowlist_rules")
    conflictClause = 'ON CONFLICT ("pattern", "mode") DO NOTHING';
  else if (table === "saved_prompts") conflictClause = 'ON CONFLICT ("name") DO NOTHING';
  else if (table === "campaigns") conflictClause = 'ON CONFLICT ("name") DO NOTHING';
  else if (table === "enrollments")
    conflictClause = 'ON CONFLICT ("campaign_id", "contact_id") DO NOTHING';
  else if (table === "campaign_steps")
    conflictClause = 'ON CONFLICT ("campaign_id", "step_no") DO NOTHING';
  else if (table === "messages") conflictClause = 'ON CONFLICT ("idempotency_key") DO NOTHING';
  else if (table === "settings") conflictClause = 'ON CONFLICT ("key") DO NOTHING';
  else if (table === "drafts") conflictClause = 'ON CONFLICT ("message_id") DO NOTHING';

  const sql = `INSERT INTO "${table}" (${columnList}) VALUES (${placeholders}) ${conflictClause} RETURNING 1`;

  let success = 0;
  let skipped = 0;
  let failed = 0;

  for (const row of rows) {
    const values = columns.map((col) => {
      let val = row[col];
      // Convert SQLite integers to proper types
      if (typeof val === "number" && Number.isInteger(val)) {
        // Keep as number for integer columns
      }
      // Convert timestamps from milliseconds to ISO strings for PostgreSQL
      if (
        typeof val === "number" &&
        val > 1e12 &&
        (col.endsWith("_at") || col.endsWith("At") || col === "runAt")
      ) {
        val = new Date(val).toISOString();
      }
      return val;
    });

    try {
      const result = await pg.query(sql, values);
      if (result.length === 0) skipped++;
      else success++;
    } catch (err) {
      failed++;
      console.error(`    Failed row:`, err);
      console.error(`    Values:`, values);
    }
  }

  console.log(
    `  ${table}: ${success} inserted, ${skipped} skipped (conflicts), ${failed} failed`,
  );
}

async function main() {
  const databaseUrl = pgUrl;
  if (!databaseUrl) throw new Error("DATABASE_URL not set");
  console.log("Starting SQLite → PostgreSQL migration");
  console.log(`Source: ${sqlitePath}`);
  console.log(`Target: ${databaseUrl.replace(/:[^:@]+@/, ":****@")}`);

  for (const table of tables) {
    await migrateTable(table);
  }

  console.log("\n--- Migration complete ---");
  sqlite.close();
}

main().catch((err) => {
  console.error("Migration failed:", err);
  sqlite.close();
  process.exit(1);
});
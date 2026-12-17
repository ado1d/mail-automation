import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import type { Client } from "pg";
import { TABLE_SPECS } from "./spec";
import { openSource, preflightSource, readAllSource } from "./source";
import { validateRow } from "./transform";
import {
  assertTargetSchema,
  createClient,
  migrateAll,
  resetSequences,
  targetCounts,
  verifyTarget,
  type VerificationReport,
} from "./pg";

export interface RunOptions {
  sourcePath: string;
  targetUrl: string;
  dryRun: boolean;
  verifyOnly: boolean;
  batchSize: number;
  skipBackup: boolean;
  force: boolean;
  log: (message: string) => void;
}

export interface MigrationReport {
  dryRun: boolean;
  verifyOnly: boolean;
  backupPath: string | null;
  inserted: number;
  skipped: number;
  verification: VerificationReport;
}

export class MigrationError extends Error {}

// Transaction-scoped advisory lock: only one live migration per target.
const MIGRATION_LOCK_ID = 7412001;

function createBackup(
  sourcePath: string,
  log: (message: string) => void,
): string {
  const backupDir = path.join(process.cwd(), "data", "backups");
  fs.mkdirSync(backupDir, { recursive: true, mode: 0o700 });
  const backupPath = path.join(
    backupDir,
    `mail-pre-pg-${new Date().toISOString().replace(/[:.]/g, "-")}.db`,
  );

  // Open read-write only to run VACUUM INTO; the source is never modified.
  const source = new Database(sourcePath);
  try {
    source.exec(`VACUUM INTO '${backupPath.replace(/'/g, "''")}'`);
  } finally {
    source.close();
  }

  // The backup contains sealed refresh tokens and message bodies.
  fs.chmodSync(backupPath, 0o600);

  log(`Backup: ${backupPath}`);
  return backupPath;
}

/** Counts duplicate groups without returning the values (safe to log). */
function countDuplicateGroups(
  rows: Array<Record<string, unknown>>,
  key: string[],
  lower: boolean,
): number {
  const groups = new Map<string, number>();

  for (const row of rows) {
    const value = key
      .map((column) => {
        const raw = row[column];
        const text = raw === null || raw === undefined ? "" : String(raw);
        return lower ? text.toLowerCase() : text;
      })
      .join("\u0000");
    groups.set(value, (groups.get(value) ?? 0) + 1);
  }

  let duplicates = 0;
  for (const count of groups.values()) {
    if (count > 1) duplicates += 1;
  }
  return duplicates;
}

/**
 * The PostgreSQL target adds case-insensitive uniqueness on campaigns.name and
 * saved_prompts.name. Refuse a source that would violate those constraints
 * before writing, with counts only (no values).
 */
function assertSourceUniqueness(
  sourceRows: Map<string, Array<Record<string, unknown>>>,
): void {
  const problems: string[] = [];

  for (const spec of TABLE_SPECS) {
    const rows = sourceRows.get(spec.table) ?? [];

    for (const key of spec.uniqueKeys) {
      const duplicates = countDuplicateGroups(rows, key, false);
      if (duplicates > 0) {
        problems.push(
          `${spec.table} (${key.join(", ")}): ${duplicates} duplicate group(s)`,
        );
      }
    }

    for (const key of spec.lowerUniqueKeys) {
      const duplicates = countDuplicateGroups(rows, key, true);
      if (duplicates > 0) {
        problems.push(
          `${spec.table} (lower(${key.join(", ")})): ${duplicates} duplicate group(s)`,
        );
      }
    }
  }

  if (problems.length > 0) {
    throw new MigrationError(
      `Source violates unique constraints and cannot be migrated:\n${problems.join("\n")}`,
    );
  }
}

function logVerification(
  report: VerificationReport,
  log: (message: string) => void,
): void {
  log("Verification:");
  for (const spec of TABLE_SPECS) {
    const counts = report.counts[spec.table];
    log(`  ${spec.table}: source ${counts.source}, target ${counts.target}`);
  }

  if (report.ok) {
    log("  OK: counts, IDs, content, foreign keys, duplicates and sequences match");
    return;
  }

  for (const issue of report.issues) {
    log(`  ${issue.kind}: ${issue.table}: ${issue.detail}`);
  }
}

export async function runMigration(
  options: RunOptions,
): Promise<MigrationReport> {
  if (options.dryRun && options.verifyOnly) {
    throw new MigrationError("--dry-run and --verify-only are mutually exclusive");
  }

  const live = !options.dryRun && !options.verifyOnly;
  const useBackup =
    live && !options.skipBackup && options.sourcePath !== ":memory:";

  // A live run migrates from a consistent backup snapshot taken immediately
  // before the read, so the backup is both the recovery point and the source.
  let sourcePath = options.sourcePath;
  let backupPath: string | null = null;

  if (useBackup) {
    backupPath = createBackup(options.sourcePath, options.log);
    sourcePath = backupPath;
  }

  const source = openSource(sourcePath);
  let client: Client | null = null;
  let inTransaction = false;
  let inserted = 0;
  let skipped = 0;

  try {
    const preflight = preflightSource(source);
    options.log(
      `Source: ${sourcePath}${useBackup ? " (backup snapshot)" : ""} (integrity ${preflight.integrity})`,
    );

    const sourceRows = readAllSource(source);
    assertSourceUniqueness(sourceRows);

    const validationErrors: string[] = [];
    for (const spec of TABLE_SPECS) {
      for (const row of sourceRows.get(spec.table) ?? []) {
        const result = validateRow(spec, row);
        if (result.errors.length > 0) {
          validationErrors.push(
            `${spec.table} row ${result.rowId}: ${result.errors.join("; ")}`,
          );
        }
      }
    }

    if (validationErrors.length > 0) {
      throw new MigrationError(
        `Source validation failed (${validationErrors.length} issue(s)):\n${validationErrors
          .slice(0, 20)
          .join("\n")}${validationErrors.length > 20 ? "\n..." : ""}`,
      );
    }

    client = createClient(options.targetUrl);
    await client.connect();
    await assertTargetSchema(client);

    if (options.verifyOnly) {
      const report = await verifyTarget(client, sourceRows);
      logVerification(report, options.log);
      if (!report.ok) {
        throw new MigrationError("Verification failed");
      }
      return {
        dryRun: false,
        verifyOnly: true,
        backupPath,
        inserted,
        skipped,
        verification: report,
      };
    }

    const counts = await targetCounts(client);
    if (Object.values(counts).some((count) => count > 0) && !options.force) {
      throw new MigrationError(
        "Target contains data; refusing to migrate. Use a fresh database/branch or --force (dangerous: --force only bypasses this guard; verification still requires an exact full match, so it does not delete extra rows).",
      );
    }

    await client.query("BEGIN");
    inTransaction = true;

    const lock = await client.query<{ acquired: boolean }>(
      "SELECT pg_try_advisory_xact_lock($1) AS acquired",
      [MIGRATION_LOCK_ID],
    );
    if (!lock.rows[0]?.acquired) {
      throw new MigrationError(
        "Another migration holds the target lock; wait for it to finish and retry.",
      );
    }

    const result = await migrateAll(
      client,
      sourceRows,
      options.batchSize,
      options.log,
    );
    inserted = result.inserted;
    skipped = result.skipped;

    await resetSequences(client);

    const report = await verifyTarget(client, sourceRows);
    logVerification(report, options.log);

    if (!report.ok) {
      throw new MigrationError("Verification failed; rolling back");
    }

    if (options.dryRun) {
      await client.query("ROLLBACK");
      inTransaction = false;
      options.log(
        "Dry run complete: all changes were rolled back; verification passed.",
      );
    } else {
      await client.query("COMMIT");
      inTransaction = false;
      options.log(
        `Migration committed: ${inserted} inserted, ${skipped} skipped.`,
      );
    }

    return {
      dryRun: options.dryRun,
      verifyOnly: false,
      backupPath,
      inserted,
      skipped,
      verification: report,
    };
  } catch (error) {
    if (client && inTransaction) {
      try {
        await client.query("ROLLBACK");
      } catch {
        // The original error is more useful than a rollback failure.
      }
    }

    if (error instanceof MigrationError) throw error;
    throw new MigrationError(
      error instanceof Error ? error.message : String(error),
    );
  } finally {
    if (client) {
      try {
        await client.end();
      } catch {
        // Ignore close errors during failure handling.
      }
    }
    source.close();
  }
}
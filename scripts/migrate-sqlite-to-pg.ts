#!/usr/bin/env node
import { loadEnvFiles } from "../src/lib/db/migration/env";
import { runMigration } from "../src/lib/db/migration/run";

interface Args {
  dryRun: boolean;
  verifyOnly: boolean;
  skipBackup: boolean;
  force: boolean;
  batchSize: number;
  source?: string;
  target?: string;
  help: boolean;
}

function printHelp(): void {
  console.log(`
Usage: tsx scripts/migrate-sqlite-to-pg.ts [options]

Options:
  --dry-run              Run in a transaction, verify, then roll back.
  --verify-only          Compare the source and target without writing.
  --batch-size=<n>       Rows per INSERT batch (default: 500).
  --skip-backup          Do not create a SQLite backup (not recommended).
  --force                Bypass the non-empty target guard (dangerous). Verification still requires an exact full match, so this only safely re-runs the same source onto an identical target; it does not delete extra rows.
  --source=<path>        SQLite source (default: $MAIL_DB_PATH or ./data/mail.db).
  --target=<url>         PostgreSQL target (direct/unpooled URL). Prefer the
                         environment: putting a password here exposes it in
                         shell history and the process list.
  --help                 Show this help.

Target URL:
  Set NEON_DIRECT_URL or DATABASE_URL_UNPOOLED. The pooled DATABASE_URL is
  for the app runtime, not migrations.

Backup behavior:
  A live run creates a consistent backup and migrates from that snapshot.
  Dry runs and --verify-only do not create a backup. --skip-backup is only
  for a deliberate run against a quiesced source.
`);
}

function parseArgs(argv: string[]): Args {
  const args: Args = {
    dryRun: false,
    verifyOnly: false,
    skipBackup: false,
    force: false,
    batchSize: 500,
    help: false,
  };

  for (const argument of argv) {
    if (argument === "--dry-run") args.dryRun = true;
    else if (argument === "--verify-only") args.verifyOnly = true;
    else if (argument === "--skip-backup") args.skipBackup = true;
    else if (argument === "--force") args.force = true;
    else if (argument === "--help") args.help = true;
    else if (argument.startsWith("--batch-size=")) {
      const value = Number(argument.slice("--batch-size=".length));
      if (!Number.isInteger(value) || value <= 0) {
        throw new Error("--batch-size must be a positive integer");
      }
      args.batchSize = value;
    } else if (argument.startsWith("--source=")) {
      args.source = argument.slice("--source=".length);
    } else if (argument.startsWith("--target=")) {
      args.target = argument.slice("--target=".length);
    } else {
      throw new Error(`Unknown argument: ${argument}`);
    }
  }

  return args;
}

function describeTarget(url: string): string {
  try {
    const parsed = new URL(url);
    return `${parsed.protocol}//${parsed.host}${parsed.pathname}`;
  } catch {
    return "<invalid target URL>";
  }
}

async function main(): Promise<void> {
  loadEnvFiles(".env.local");

  const args = parseArgs(process.argv.slice(2));

  if (args.help) {
    printHelp();
    return;
  }

  if (args.dryRun && args.verifyOnly) {
    throw new Error("--dry-run and --verify-only are mutually exclusive");
  }

  const source = args.source ?? process.env.MAIL_DB_PATH ?? "./data/mail.db";
  const target =
    args.target ??
    process.env.NEON_DIRECT_URL ??
    process.env.DATABASE_URL_UNPOOLED;

  if (!target) {
    console.error(
      "Target PostgreSQL URL not set. Set NEON_DIRECT_URL (preferred, direct/unpooled) or DATABASE_URL_UNPOOLED. The pooled DATABASE_URL is for the app runtime, not migrations.",
    );
    process.exitCode = 1;
    return;
  }

  console.log(
    `SQLite → PostgreSQL migration (${args.verifyOnly ? "verify-only" : args.dryRun ? "dry-run" : "live"})`,
  );
  console.log(`Source: ${source}`);
  console.log(`Target: ${describeTarget(target)}`);

  try {
    const report = await runMigration({
      sourcePath: source,
      targetUrl: target,
      dryRun: args.dryRun,
      verifyOnly: args.verifyOnly,
      batchSize: args.batchSize,
      skipBackup: args.skipBackup,
      force: args.force,
      log: (message) => console.log(message),
    });

    if (report.verifyOnly) {
      console.log("Verification passed.");
    } else if (report.dryRun) {
      console.log("Dry run complete; nothing committed.");
    } else {
      console.log("Migration complete.");
    }
  } catch (error) {
    console.error(`Migration failed: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}

main().catch((error) => {
  console.error(`Migration failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});

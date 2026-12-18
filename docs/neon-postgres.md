# Neon PostgreSQL setup

PR1 delivered the PostgreSQL schema, the baseline migration, and the SQLite →
Neon migration tooling. PR2c wires the PostgreSQL runtime, and PR4 cut over the
data (349 rows across all 12 tables) with `npm run verify:data` passing. PR5
made the runtime PostgreSQL-only: the container requires `DATABASE_URL` and no
longer falls back to SQLite, so the app fails fast when it is unset.

Keep connection strings in `.env.local` or the deployment secret manager; never
commit them. The `drizzle-sqlite/` migrations remain only as the legacy fixture
used by the migration test; the runtime does not use them.

## Prerequisites

- Neon pooled URL for the eventual app runtime and a direct/unpooled URL for
  migrations/DDL. Migrations must never use the pooled URL.
- `MAIL_TOKEN_KEY` identical to the source: account refresh tokens are sealed
  with it, so rotating it during cutover makes existing accounts unreadable.
- Stop the app, scheduler, and watcher before cutover. A live run migrates from
  a backup snapshot taken immediately before the read, so writes after that
  snapshot are not migrated; for a clean cutover, quiesce the source first.
- Back up `data/mail.db` before migrating (the live migration script does this
  by default; backups are created `0600`).

The current migration supports up to 100,000 source rows per table and 60,000
bind parameters per batch. All rows are held in memory, so very large tables
need more RAM; larger datasets need a chunked/resumable mode (not implemented
yet).

## 1. Preflight

The migration script checks:

- SQLite `integrity_check` and `foreign_key_check`.
- Source columns against the PostgreSQL schema (missing/extra columns abort).
- Every row's types, timestamps, booleans, enums, and JSON text.
- Source uniqueness, including the new case-insensitive constraints on
  `campaigns.name` and `saved_prompts.name`.
- Target: the Drizzle journal exists, every column has the expected type,
  NOT NULL/identity shape, and the case-insensitive indexes exist. It refuses
  the old all-UUID scaffold or a partial/old schema.
- Target emptiness (unless `--force`; see below).

Neon currently has the new baseline applied (12 tables, one Drizzle journal
row) and is empty of data. If you start from the old scaffold instead, verify
every table is empty and drop the 12 tables plus `drizzle.__drizzle_migrations`
(CASCADE), or use a fresh Neon branch. Never drop non-empty tables or an
existing journal.

## 2. Apply the baseline

Set `NEON_DIRECT_URL` (direct/unpooled) in `.env.local`, then run:

```bash
npm run db:migrate
```

The npm scripts load `.env.local`. This applies `drizzle-pg/` (the baseline) to
Neon. It creates the tables, identity sequences for `audit_log.id` and
`allowlist_rules.id`, checks, and indexes. Runtime auto-migration is disabled;
migrations are explicit. `drizzle.config.ts` requires a direct URL and has no
local/pooled fallback.

## 3. Dry run

```bash
npm run migrate:data:dry
```

The script:

1. Reads and validates every row from the live SQLite source (no backup is
   created for a dry run, so it does not duplicate PII).
2. Inserts rows in batches, in foreign-key-safe order, using `ON CONFLICT DO
   NOTHING`, inside one transaction.
3. Resets the integer sequences and verifies counts, IDs, content (timestamp
   bounds and numeric sums for all rows, plus full-row spot checks), foreign
   keys, duplicates (including case-insensitive names), and sequences.
4. Rolls back, so nothing is committed.

`--dry-run` and `--verify-only` are mutually exclusive. If the dry run passes,
a live run uses the same code and commits only after verification passes. Use
`--skip-backup` only when you already have a backup or the source is quiesced.

## 4. Live migration

```bash
npm run migrate:data
```

This created `data/backups/mail-pre-pg-2026-12-18T03-16-30-555Z.db`
(`0600`), migrated 349 rows from that backup snapshot, and committed in one
transaction after verification. `npm run verify:data` still passes against the
live SQLite source. The backup is the recovery point and the migrated source.

`--force` only bypasses the non-empty-target guard. It does **not** delete extra
rows: verification still requires an exact full match, so it is only safe for a
re-run of the same source onto an identical target. For a partial or extra-row
target, reset/truncate the target deliberately first.

If the process dies after `COMMIT` but before reporting success, re-run
`npm run verify:data` to confirm the target rather than assuming nothing was
written. The migration takes a transaction-scoped advisory lock, so only one
live migration runs at a time; a concurrent run fails fast with a lock error.

Cutover (PR4) is complete: the migration above was committed and the app
runtime was pointed at Neon with `DATABASE_URL`, then smoke-tested
(`/api/health`, messages, campaigns, scheduler counts, and a write that landed
in Neon and was cleaned up). The runtime URL in use is the direct/unpooled
Neon URL because no pooled URL was configured; production should set
`DATABASE_URL` to the pooled URL. The SQLite source and the backup above are
retained for rollback.

Rollback: redeploy the previous release (it still had the SQLite fallback) or
restore the SQLite backup and run that release; restore the old
environment/`MAIL_TOKEN_KEY`. Writes made to Neon after cutover are not in the
SQLite backup; reverse-migrate them or accept/document the loss for the window.
Keep the backup and previous release for 24–72 hours.

## 5. Verify

```bash
npm run verify:data
```

Compares source and target counts, IDs, content aggregates/spot checks, foreign
keys, duplicates, and sequences without writing. Exits non-zero on any mismatch.

### Running the migration integration test

Set `PG_TEST_URL` to a disposable PostgreSQL database that already has the
baseline applied and is empty, then run:

```bash
PG_TEST_URL=your_direct_url npx vitest run src/lib/db/migration/run.test.ts
```

The suite builds a fixture SQLite database, dry-runs and rolls back one run,
then live-commits a second run and asserts concrete values (emails, sealed
tokens, booleans, cost micros, timestamps, JSON text), sequence positions, and
that a second live run refuses a non-empty target. It truncates the target
before and after. It does not touch the app runtime.

## Operational notes

- The script uses the direct URL and `pg` with a transaction; it does not use
  the pooled runtime URL or neon-http. It rejects pooled targets and requires
  TLS verification (no `rejectUnauthorized: false`).
- Logs counts, kinds, and opaque primary keys; they do not print row values,
  emails, bodies, or connection strings. Source-validation messages include row
  primary keys, not column values.
- A live run creates a `0600` backup and migrates from it; a dry run reads the
  live source and rolls back, so it creates no backup. On platforms with Unix
  modes the script chmods the backup `0600`; on Windows it is kept in the
  gitignored `data/backups/` directory and should be restricted with the file
  ACL instead.
- All rows are read into memory (100k per table cap). Plan RAM accordingly.
- Run migrations as a single job/deploy step; do not auto-run them on boot.
- The scheduler/watcher need a single leader (dedicated worker or external cron
  with a DB lease/claim). Do not run multiple automated schedulers.
- Protect `POST /api/scheduler/tick` and `/api/autoreply/watch` (currently
  unauthenticated) before exposing the app.
- For rollback window length and reverse-migration, see the deployment runbook.
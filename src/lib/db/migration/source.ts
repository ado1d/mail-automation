import Database from "better-sqlite3";
import { MIGRATION_ORDER, specFor, type TableSpec } from "./spec";
import { quoteIdentifier } from "./util";

export type SourceRow = Record<string, unknown>;

export const MAX_SOURCE_ROWS = 100_000;

export function openSource(path: string): Database.Database {
  return new Database(path, { readonly: true });
}

export function preflightSource(
  db: Database.Database,
): { integrity: string; counts: Record<string, number> } {
  const integrity = db.pragma("integrity_check", { simple: true }) as string;
  if (integrity !== "ok") {
    throw new Error(`SQLite integrity check failed: ${integrity}`);
  }

  const violations = db.pragma("foreign_key_check") as unknown[];
  if (violations.length > 0) {
    throw new Error(
      `SQLite foreign key check failed (${violations.length} violation(s)); refusing to migrate`,
    );
  }

  const counts: Record<string, number> = {};
  for (const table of MIGRATION_ORDER) counts[table] = countRows(db, table);
  return { integrity, counts };
}

export function countRows(db: Database.Database, table: string): number {
  const row = db
    .prepare(`SELECT COUNT(*) AS count FROM ${quoteIdentifier(table)}`)
    .get() as { count: number } | undefined;
  return Number(row?.count ?? 0);
}

export function assertSourceColumns(
  db: Database.Database,
  spec: TableSpec,
): void {
  const info = db.pragma(`table_info(${quoteIdentifier(spec.table)})`, {
    simple: false,
  }) as Array<{ name: string }>;
  const actual = new Set(info.map((column) => column.name));
  const missing = spec.columns.filter((column) => !actual.has(column));
  const extra = [...actual].filter((column) => !spec.columns.includes(column));

  if (missing.length > 0 || extra.length > 0) {
    throw new Error(
      `Source schema mismatch for ${spec.table}: missing [${missing.join(", ")}], extra [${extra.join(", ")}]`,
    );
  }
}

export function readSourceRows(
  db: Database.Database,
  spec: TableSpec,
): SourceRow[] {
  assertSourceColumns(db, spec);

  const count = countRows(db, spec.table);
  if (count > MAX_SOURCE_ROWS) {
    throw new Error(
      `${spec.table} has ${count} rows; this migration version supports at most ${MAX_SOURCE_ROWS}`,
    );
  }

  const columns = spec.columns.map(quoteIdentifier).join(", ");
  return db
    .prepare(`SELECT ${columns} FROM ${quoteIdentifier(spec.table)}`)
    .all() as SourceRow[];
}

export function readAllSource(
  db: Database.Database,
): Map<string, SourceRow[]> {
  const rows = new Map<string, SourceRow[]>();
  for (const table of MIGRATION_ORDER) {
    rows.set(table, readSourceRows(db, specFor(table)));
  }
  return rows;
}
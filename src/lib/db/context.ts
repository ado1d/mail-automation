import type { Db, PgDb } from "./client";
import * as sqliteSchema from "./schema";
import * as pgSchema from "./schema.pg";

export type RepoDb = Db | PgDb;

/**
 * Execution context for a repository.
 *
 * SQLite uses the synchronous better-sqlite3 driver; PostgreSQL uses the
 * asynchronous pg driver. Repositories are written once and go through
 * {@link all}/{@link run} so their public API can be async on both.
 */
export interface RepoContext {
  db: RepoDb;
  dialect: "sqlite" | "postgresql";
  /**
   * Table objects for the active dialect, typed as the SQLite schema so the
   * repository code stays readable. The PostgreSQL context passes the PG
   * tables cast to this shape; the generated SQL uses the real table objects.
   */
  schema: typeof sqliteSchema;
}

export function sqliteContext(
  db: Db,
  schemaModule: typeof sqliteSchema = sqliteSchema,
): RepoContext {
  return { db, dialect: "sqlite", schema: schemaModule };
}

export function postgresContext(db: PgDb): RepoContext {
  return {
    db,
    dialect: "postgresql",
    schema: pgSchema as unknown as typeof sqliteSchema,
  };
}

export interface RunResult {
  changes: number;
  lastInsertRowid?: number;
}

/** Typed escape hatch for building queries with the active driver. */
// `any` is confined to the driver boundary: Drizzle's builder types differ
// between the two drivers, and repositories narrow the results immediately.
/* eslint-disable @typescript-eslint/no-explicit-any */
export function queryDb(ctx: RepoContext): any {
  return ctx.db as any;
}

/** Resolves a Drizzle query builder on either driver. */
export async function all<T>(ctx: RepoContext, qb: any): Promise<T[]> {
  return ctx.dialect === "postgresql" ? await qb : qb.all();
}

/** Resolves an insert/update/delete and normalizes the driver result. */
export async function run(ctx: RepoContext, qb: any): Promise<RunResult> {
  if (ctx.dialect === "postgresql") {
    const result = await qb;
    return { changes: result.rowCount ?? 0 };
  }

  const result = qb.run();
  return { changes: result.changes, lastInsertRowid: Number(result.lastInsertRowid) };
}
/* eslint-enable @typescript-eslint/no-explicit-any */
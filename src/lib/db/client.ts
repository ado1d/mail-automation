import Database from "better-sqlite3";
import { drizzle as drizzleSqlite } from "drizzle-orm/better-sqlite3";
import { migrate as migrateSqlite } from "drizzle-orm/better-sqlite3/migrator";
import { drizzle } from "drizzle-orm/node-postgres";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import fs from "node:fs";
import path from "node:path";
import * as schema from "./schema";
import * as pgSchema from "./schema.pg";
import * as testSchema from "./test-schema";

export type Db = ReturnType<typeof drizzleSqlite<typeof schema>>;
export type TestDb = ReturnType<typeof drizzleSqlite<typeof testSchema>>;
export type PgDb = NodePgDatabase<typeof pgSchema>;

export interface SqliteDatabaseHandle {
  db: Db | TestDb;
  raw: Database.Database;
  close: () => void;
  dialect: "sqlite";
}

export interface PostgresDatabaseHandle {
  db: PgDb;
  pool: Pool;
  close: () => Promise<void>;
  dialect: "postgresql";
}

export type DatabaseHandle = SqliteDatabaseHandle;

const SQLITE_MIGRATIONS_FOLDER = path.join(process.cwd(), "drizzle-sqlite");

/**
 * Opens a SQLite database with the pragmas this app depends on.
 * Pass `:memory:` for tests.
 */
export function createSqliteDatabase(
  dbPath: string,
  { runMigrations = true }: { runMigrations?: boolean } = {},
): SqliteDatabaseHandle {
  if (dbPath !== ":memory:") {
    fs.mkdirSync(path.dirname(path.resolve(dbPath)), { recursive: true });
  }

  const raw = new Database(dbPath);
  if (dbPath !== ":memory:") {
    raw.pragma("journal_mode = WAL");
  }
  raw.pragma("foreign_keys = ON");
  raw.pragma("busy_timeout = 5000");

  // Use test schema (SQLite-compatible) for in-memory, production schema for file DBs
  const useSchema = dbPath === ":memory:" ? testSchema : schema;
  const db = drizzleSqlite(raw, { schema: useSchema });

  if (runMigrations) {
    migrateSqlite(db, { migrationsFolder: SQLITE_MIGRATIONS_FOLDER });
  }

  return { db, raw, close: () => raw.close(), dialect: "sqlite" };
}

/**
 * Opens a Neon PostgreSQL database with a pg Pool and Drizzle's node-postgres
 * driver. Queries are async; use db.transaction(...) for atomic units of work.
 * Migrations are explicit (`npm run db:migrate`) and are not run here.
 */
export function createPostgresDatabase(
  databaseUrl: string,
): PostgresDatabaseHandle {
  const pool = new Pool({ connectionString: databaseUrl });
  const db = drizzle(pool, { schema: pgSchema });

  return {
    db,
    pool,
    close: async () => {
      await pool.end();
    },
    dialect: "postgresql",
  };
}

/** Creates the SQLite/test handle. PostgreSQL URLs use createPostgresDatabase. */
export function createDatabase(connectionString: string): DatabaseHandle {
  if (
    connectionString.startsWith("postgresql://") ||
    connectionString.startsWith("postgres://")
  ) {
    throw new Error(
      "PostgreSQL URLs must use createPostgresDatabase(); createDatabase is the SQLite/test handle.",
    );
  }
  return createSqliteDatabase(connectionString);
}

/**
 * PR2a compatibility: repositories are still synchronous. Returns the SQLite
 * Drizzle handle; PostgreSQL handles are a separate type until the async repo
 * layer lands.
 */
export function getSyncDb(handle: DatabaseHandle): Db {
  return handle.db as unknown as Db;
}
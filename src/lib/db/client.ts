import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { neon } from "@neondatabase/serverless";
import { drizzle as drizzlePg } from "drizzle-orm/neon-http";
import { migrate as migratePg } from "drizzle-orm/neon-http/migrator";
import fs from "node:fs";
import path from "node:path";
import * as schema from "./schema";
import * as testSchema from "./test-schema";

export type Db = ReturnType<typeof drizzle<typeof schema>>;
export type TestDb = ReturnType<typeof drizzle<typeof testSchema>>;

export interface DatabaseHandle {
  db: Db | TestDb;
  raw: Database.Database | { end: () => void };
  close: () => void;
  dialect: "sqlite" | "postgresql";
}

const MIGRATIONS_FOLDER = path.join(process.cwd(), "drizzle");
const SQLITE_MIGRATIONS_FOLDER = path.join(process.cwd(), "drizzle-sqlite");

/**
 * Opens a SQLite database with the pragmas this app depends on.
 * Pass `:memory:` for tests.
 */
export function createSqliteDatabase(
  dbPath: string,
  { runMigrations = true }: { runMigrations?: boolean } = {},
): DatabaseHandle {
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
  console.log(`[DEBUG] createSqliteDatabase: dbPath=${dbPath}, using schema=${dbPath === ":memory:" ? "testSchema" : "schema"}`);
  console.log(`[DEBUG] testSchema.auditLog.id.config:`, testSchema.auditLog.id.config);
  const db = drizzle(raw, { schema: useSchema });

  if (runMigrations) {
    migrate(db, { migrationsFolder: SQLITE_MIGRATIONS_FOLDER });
  }

  return { db, raw, close: () => raw.close(), dialect: "sqlite" };
}

/**
 * Opens a Neon PostgreSQL database connection.
 * Uses DATABASE_URL from environment.
 */
export function createPostgresDatabase(
  databaseUrl: string,
  { runMigrations = true }: { runMigrations?: boolean } = {},
): DatabaseHandle {
  const sql = neon(databaseUrl);
  const db = drizzlePg(sql, { schema });

  if (runMigrations) {
    migratePg(db, { migrationsFolder: MIGRATIONS_FOLDER });
  }

  // Helper functions to avoid parsing issues with chained method calls in arrow functions
  function makeUpdateRun(table: any, values: any, condition: any) {
    const updateQuery = db.update(table);
    const setQuery = updateQuery.set(values);
    const whereQuery = setQuery.where(condition);
    return () => whereQuery.execute();
  }
  function makeDeleteRun(table: any, condition: any) {
    const deleteQuery = db.delete(table);
    const whereQuery = deleteQuery.where(condition);
    return () => whereQuery.execute();
  }

  // Create a unified query interface that works with both dialects
  const pgQuery: Record<string, any> = {
    select: (fields: any) => {
      const query = db.select(fields);
      return {
        from: (table: any) => {
          const fromQuery = query.from(table);
          return {
            where: (condition: any) => {
              const whereQuery = fromQuery.where(condition);
              return {
                orderBy: (order: any) => ({
                  all: () => whereQuery.orderBy(order).execute(),
                  get: () => whereQuery.orderBy(order).limit(1).execute().then((rows: any[]) => rows[0]),
                }),
                limit: (n: number) => ({
                  all: () => whereQuery.limit(n).execute(),
                  get: () => whereQuery.limit(n).limit(1).execute().then((rows: any[]) => rows[0]),
                }),
                all: () => whereQuery.execute(),
                get: () => whereQuery.limit(1).execute().then((rows: any[]) => rows[0]),
              };
            },
            orderBy: (order: any) => ({
              all: () => fromQuery.orderBy(order).execute(),
              get: () => fromQuery.orderBy(order).limit(1).execute().then((rows: any[]) => rows[0]),
            }),
            all: () => fromQuery.execute(),
            get: () => fromQuery.limit(1).execute().then((rows: any[]) => rows[0]),
          };
        },
      };
    },
    insert: (table: any) => ({
      values: (values: any) => {
        const insertQuery = db.insert(table).values(values);
        return {
          onConflictDoUpdate: (options: any) => {
            const conflictQuery = insertQuery.onConflictDoUpdate(options);
            return {
              returning: (fields: any) => ({
                all: () => conflictQuery.returning(fields).execute(),
                run: () => conflictQuery.execute(),
              }),
              run: () => conflictQuery.execute(),
            };
          },
          returning: (fields: any) => ({
            all: () => insertQuery.returning(fields).execute(),
          }),
          run: () => insertQuery.execute(),
        };
      },
    },
    update: (table: any) => ({
      set: (values: any) => ({
        where: (condition: any) => {
          const updateQuery = db.update(table);
          const setQuery = updateQuery.set(values);
          const whereQuery = setQuery.where(condition);
          return { run: () => whereQuery.execute() };
        },
      }),
    }),
    delete: (table: any) => ({
      where: (condition: any) => {
        const deleteQuery = db.delete(table);
        const whereQuery = deleteQuery.where(condition);
        return { run: () => whereQuery.execute() };
      },
    }),
    // Direct query execution for raw SQL
    execute: (query: any) => query.execute(),
  };

/**
 * Creates a unified database interface that works with both SQLite and PostgreSQL.
 * Provides the same interface as better-sqlite3's db object.
 */
export function createUnifiedDb(handle: DatabaseHandle) {
  const { db, dialect, query } = handle;
  const q = query ?? db;

  if (dialect === "sqlite") {
    // SQLite already has the right interface
    return db;
  }

  // PostgreSQL: wrap the query interface to match better-sqlite3
  return {
    select: (fields: any) => {
      const query = q.select(fields);
      return {
        from: (table: any) => {
          const fromQuery = query.from(table);
          return {
            where: (condition: any) => {
              const whereQuery = fromQuery.where(condition);
              return {
                orderBy: (order: any) => ({
                  all: () => whereQuery.orderBy(order).execute(),
                  get: () => whereQuery.orderBy(order).limit(1).execute().then((rows: any[]) => rows[0]),
                }),
                limit: (n: number) => ({
                  all: () => whereQuery.limit(n).execute(),
                  get: () => whereQuery.limit(n).limit(1).execute().then((rows: any[]) => rows[0]),
                }),
                all: () => whereQuery.execute(),
                get: () => whereQuery.limit(1).execute().then((rows: any[]) => rows[0]),
              };
            },
            orderBy: (order: any) => ({
              all: () => fromQuery.orderBy(order).execute(),
              get: () => fromQuery.orderBy(order).limit(1).execute().then((rows: any[]) => rows[0]),
            }),
            all: () => fromQuery.execute(),
            get: () => fromQuery.limit(1).execute().then((rows: any[]) => rows[0]),
          };
        },
      };
    },
    insert: (table: any) => ({
      values: (values: any) => {
        const insertQuery = q.insert(table).values(values);
        return {
          onConflictDoUpdate: (options: any) => {
            const conflictQuery = insertQuery.onConflictDoUpdate(options);
            return {
              returning: (fields: any) => ({
                all: () => conflictQuery.returning(fields).execute(),
                run: () => conflictQuery.execute(),
              }),
              run: () => conflictQuery.execute(),
            };
          },
          returning: (fields: any) => ({
            all: () => insertQuery.returning(fields).execute(),
          }),
          run: () => insertQuery.execute(),
        };
      }),
    }),
    update: (table: any) => ({
      set: (values: any) => ({
        where: (condition: any) => ({
          run: () => q.update(table).set(values).where(condition).execute(),
        }),
      }),
    }),
    delete: (table: any) => ({
      where: (condition: any) => ({
        run: () => q.delete(table).where(condition).execute(),
      }),
    }),
    execute: (query: any) => query.execute(),
  };
}

/** Creates the appropriate database based on the URL/path. */
export function createDatabase(
  connectionString: string,
  { runMigrations = true }: { runMigrations?: boolean } = {},
): DatabaseHandle {
  if (connectionString.startsWith("postgresql://") || connectionString.startsWith("postgres://")) {
    return createPostgresDatabase(connectionString, { runMigrations });
  }
  return createSqliteDatabase(connectionString, { runMigrations });
}

let singleton: DatabaseHandle | null = null;

/** Process-wide handle, opened lazily from DATABASE_URL or MAIL_DB_PATH. */
export function getDatabase(connectionString: string): DatabaseHandle {
  if (!singleton) singleton = createDatabase(connectionString);
  return singleton;
}

/** Test helper: closes and forgets the singleton. */
export function resetDatabaseForTests(): void {
  singleton?.close();
  singleton = null;
}
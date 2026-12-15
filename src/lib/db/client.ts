import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import fs from "node:fs";
import path from "node:path";
import * as schema from "./schema";

export type Db = ReturnType<typeof drizzle<typeof schema>>;

export interface DatabaseHandle {
  db: Db;
  raw: Database.Database;
  close: () => void;
}

const MIGRATIONS_FOLDER = path.join(process.cwd(), "drizzle");

/**
 * Opens a SQLite database with the pragmas this app depends on.
 * Pass `:memory:` for tests.
 */
export function createDatabase(
  dbPath: string,
  { runMigrations = true }: { runMigrations?: boolean } = {},
): DatabaseHandle {
  if (dbPath !== ":memory:") {
    fs.mkdirSync(path.dirname(path.resolve(dbPath)), { recursive: true });
  }

  const raw = new Database(dbPath);
  raw.pragma("journal_mode = WAL");
  raw.pragma("foreign_keys = ON");
  raw.pragma("busy_timeout = 5000");

  const db = drizzle(raw, { schema });

  if (runMigrations) {
    migrate(db, { migrationsFolder: MIGRATIONS_FOLDER });
  }

  return { db, raw, close: () => raw.close() };
}

let singleton: DatabaseHandle | null = null;

/** Process-wide handle, opened lazily from MAIL_DB_PATH. */
export function getDatabase(dbPath: string): DatabaseHandle {
  if (!singleton) singleton = createDatabase(dbPath);
  return singleton;
}

/** Test helper: closes and forgets the singleton. */
export function resetDatabaseForTests(): void {
  singleton?.close();
  singleton = null;
}

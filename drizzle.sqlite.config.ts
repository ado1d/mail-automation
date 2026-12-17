import { defineConfig } from "drizzle-kit";

/**
 * SQLite schema used as the migration source and by the legacy test fixture.
 * The app runtime no longer uses this database; do not point production here.
 */
export default defineConfig({
  dialect: "sqlite",
  schema: "./src/lib/db/schema.ts",
  out: "./drizzle-sqlite",
  dbCredentials: {
    url: process.env.MAIL_DB_PATH ?? "./data/mail.db",
  },
});
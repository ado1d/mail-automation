import { defineConfig } from "drizzle-kit";

/**
 * PostgreSQL (Neon) schema. Migrations/DDL must use the direct/unpooled URL;
 * the pooled DATABASE_URL is for the app runtime. There is no local fallback:
 * run through the npm scripts (which load .env.local) or export the variable.
 */
const url = process.env.NEON_DIRECT_URL ?? process.env.DATABASE_URL_UNPOOLED;

if (!url) {
  throw new Error(
    "Set NEON_DIRECT_URL (or DATABASE_URL_UNPOOLED) to the direct/unpooled Neon URL. Do not use the pooled DATABASE_URL for migrations/DDL.",
  );
}

export default defineConfig({
  dialect: "postgresql",
  schema: "./src/lib/db/schema.pg.ts",
  out: "./drizzle-pg",
  dbCredentials: { url },
  migrations: {
    prefix: "timestamp",
  },
});
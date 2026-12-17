import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { createPostgresDatabase } from "./client";
import * as schema from "./schema.pg";

const PG_URL = process.env.PG_TEST_URL;

describe.runIf(Boolean(PG_URL))("PostgreSQL client", () => {
  it("reads, writes, and rolls back a transaction on PostgreSQL", async () => {
    const handle = createPostgresDatabase(PG_URL!);
    const id = `pg-client-test-${randomUUID()}`;
    const rolledBackId = `${id}-rollback`;

    try {
      const inserted = await handle.db
        .insert(schema.accounts)
        .values({
          id,
          email: `${id}@example.com`,
          refreshToken: "sealed-token",
          scopes: "read open",
          status: "connected",
        })
        .returning({
          id: schema.accounts.id,
          email: schema.accounts.email,
        });

      expect(inserted).toHaveLength(1);
      expect(inserted[0]?.email).toBe(`${id}@example.com`);

      const rows = await handle.db
        .select()
        .from(schema.accounts)
        .where(eq(schema.accounts.id, id));
      expect(rows).toHaveLength(1);

      await expect(
        handle.db.transaction(async (tx) => {
          await tx.insert(schema.accounts).values({
            id: rolledBackId,
            email: `${rolledBackId}@example.com`,
            refreshToken: "sealed-token",
            scopes: "read open",
            status: "connected",
          });
          throw new Error("rollback");
        }),
      ).rejects.toThrow("rollback");

      const rolledBack = await handle.db
        .select()
        .from(schema.accounts)
        .where(eq(schema.accounts.id, rolledBackId));
      expect(rolledBack).toHaveLength(0);
    } finally {
      try {
        await handle.db
          .delete(schema.accounts)
          .where(eq(schema.accounts.id, id));
      } catch {
        // Ignore cleanup errors if the connection already failed.
      }
      await handle.close();
    }
  }, 60_000);
});
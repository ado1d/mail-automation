import { eq } from "drizzle-orm";
import type { RepoContext } from "../db/context";
import { all, run, queryDb } from "../db/context";
import { accounts as accountsTable } from "../db/schema";
import { openSecret, sealSecret } from "../security/crypto";

export interface AccountInput {
  id: string;
  email: string;
  refreshToken: string;
  scopes: string;
}

export interface AccountSummary {
  id: string;
  email: string;
  scopes: string[];
  status: "connected" | "revoked";
  updatedAt: Date;
}

/**
 * Account storage. The refresh token never leaves this module in plaintext
 * except through {@link AccountsRepo.getRefreshToken}.
 */
export function createAccountsRepo(ctx: RepoContext, tokenKey: string) {
  const db = queryDb(ctx);
  const accounts = ctx.schema.accounts;

  return {
    async upsert(input: AccountInput): Promise<void> {
      const sealed = sealSecret(input.refreshToken, tokenKey);
      const now = new Date();

      await run(
        ctx,
        db.insert(accounts)
          .values({
            id: input.id,
            email: input.email,
            refreshToken: sealed,
            scopes: input.scopes,
            status: "connected",
            createdAt: now,
            updatedAt: now,
          })
          .onConflictDoUpdate({
            target: accounts.id,
            set: {
              email: input.email,
              refreshToken: sealed,
              scopes: input.scopes,
              status: "connected",
              updatedAt: now,
            },
          }),
      );
    },

    async getRefreshToken(id: string): Promise<string> {
      const rows = await all<typeof accounts.$inferSelect>(
        ctx,
        db
          .select({ refreshToken: accounts.refreshToken })
          .from(accounts)
          .where(eq(accounts.id, id)),
      );
      const row = rows[0];

      if (!row) throw new Error(`account not found: ${id}`);
      return openSecret(row.refreshToken, tokenKey);
    },

    async findByEmail(email: string): Promise<AccountSummary | null> {
      const rows = await all<typeof accounts.$inferSelect>(
        ctx,
        db.select().from(accounts).where(eq(accounts.email, email)),
      );
      const row = rows[0];
      return row ? toSummary(row) : null;
    },

    async list(): Promise<AccountSummary[]> {
      const rows = await all<typeof accounts.$inferSelect>(
        ctx,
        db.select().from(accounts).orderBy(accounts.createdAt),
      );
      return rows.map(toSummary);
    },

    async markRevoked(id: string): Promise<void> {
      await run(
        ctx,
        db.update(accounts)
          .set({ status: "revoked", updatedAt: new Date() })
          .where(eq(accounts.id, id)),
      );
    },
  };
}

function toSummary(row: typeof accountsTable.$inferSelect): AccountSummary {
  return {
    id: row.id,
    email: row.email,
    scopes: row.scopes.split(" ").filter(Boolean),
    status: row.status,
    updatedAt: new Date(row.updatedAt),
  };
}

export type AccountsRepo = ReturnType<typeof createAccountsRepo>;
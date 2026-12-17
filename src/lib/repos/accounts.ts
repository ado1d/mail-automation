import { eq } from "drizzle-orm";
import type { Db } from "../db/client";
import { accounts } from "../db/schema";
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
export function createAccountsRepo(db: Db, tokenKey: string) {
  return {
    upsert(input: AccountInput): void {
      const sealed = sealSecret(input.refreshToken, tokenKey);
      const now = new Date();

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
        })
        .run();
    },

    getRefreshToken(id: string): string {
      const row = db
        .select({ refreshToken: accounts.refreshToken })
        .from(accounts)
        .where(eq(accounts.id, id))
        .get();

      if (!row) throw new Error(`account not found: ${id}`);
      return openSecret(row.refreshToken, tokenKey);
    },

    findByEmail(email: string): AccountSummary | null {
      const row = db
        .select()
        .from(accounts)
        .where(eq(accounts.email, email))
        .get();
      return row ? toSummary(row) : null;
    },

    list(): AccountSummary[] {
      return db
        .select()
        .from(accounts)
        .orderBy(accounts.createdAt)
        .all()
        .map(toSummary);
    },

    markRevoked(id: string): void {
      db.update(accounts)
        .set({ status: "revoked", updatedAt: new Date() })
        .where(eq(accounts.id, id))
        .run();
    },
  };
}

function toSummary(row: typeof accounts.$inferSelect): AccountSummary {
  return {
    id: row.id,
    email: row.email,
    scopes: row.scopes.split(" ").filter(Boolean),
    status: row.status,
    updatedAt: new Date(row.updatedAt),
  };
}

export type AccountsRepo = ReturnType<typeof createAccountsRepo>;
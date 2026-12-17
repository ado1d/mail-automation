import { eq, desc, asc, sql } from "drizzle-orm";
import type { DatabaseHandle } from "../db/client";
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
export function createAccountsRepo(dbHandle: DatabaseHandle) {
  const q = dbHandle.query ?? dbHandle.db;
  const dialect = dbHandle.dialect;

  // Helper to execute queries for both dialects
  const exec = async (query: any) => {
    if (dialect === "postgresql") {
      return query.execute();
    }
    return query;
  };

  const getOne = async (query: any) => {
    if (dialect === "postgresql") {
      const rows = await query.limit(1).execute();
      return rows[0];
    }
    return query.get();
  };

  const getAll = async (query: any) => {
    if (dialect === "postgresql") {
      return query.execute();
    }
    return query.all();
  };

  const runMut = async (query: any) => {
    if (dialect === "postgresql") {
      return query.execute();
    }
    return query.run();
  };

  return {
    upsert(input: AccountInput): void {
      const sealed = sealSecret(input.refreshToken, config.tokenKey);
      const now = new Date();

      runMut(
        q.insert(accounts)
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
      );
    },

    getRefreshToken: async (id: string): Promise<string> => {
      const row = await getOne(
        q.select({ refreshToken: accounts.refreshToken })
          .from(accounts)
          .where(eq(accounts.id, id))
      );

      if (!row) throw new Error(`account not found: ${id}`);
      return openSecret(row.refreshToken, config.tokenKey);
    },

    findByEmail: async (email: string): Promise<AccountSummary | null> => {
      const row = await getOne(
        q.select()
          .from(accounts)
          .where(eq(accounts.email, email))
      );
      return row ? toSummary(row) : null;
    },

    async list(): Promise<AccountSummary[]> {
      const rows = await getAll(
        q.select()
          .from(accounts)
          .orderBy(accounts.createdAt)
      );
      return rows.map(toSummary);
    },

    markRevoked(id: string): void {
      runMut(
        q.update(accounts)
          .set({ status: "revoked", updatedAt: new Date() })
          .where(eq(accounts.id, id))
      );
    },
  };
}

function toSummary(row: any): AccountSummary {
  return {
    id: row.id,
    email: row.email,
    scopes: row.scopes.split(" ").filter(Boolean),
    status: row.status,
    updatedAt: new Date(row.updatedAt),
  };
}

export type AccountsRepo = ReturnType<typeof createAccountsRepo>;
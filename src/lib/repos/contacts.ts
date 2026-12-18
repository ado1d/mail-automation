import { eq } from "drizzle-orm";
import type { RepoContext } from "../db/context";
import { all, run, queryDb } from "../db/context";
import { contacts } from "../db/schema";
import { normalizeAddress } from "../policy/allowlist";
import { normalizeRecipients } from "../policy/recipients";

export interface ContactInput {
  id: string;
  email: string;
  name?: string | null;
  allowlisted?: boolean;
  notes?: string | null;
}

export interface ContactRecord {
  id: string;
  email: string;
  name: string | null;
  allowlisted: boolean;
  notes: string | null;
  lastContactedAt: Date | null;
  createdAt: Date;
}

export function createContactsRepo(ctx: RepoContext) {
  const db = queryDb(ctx);
  const contacts = ctx.schema.contacts;

  return {
    async upsert(input: ContactInput): Promise<string> {
      const email = normalizeAddress(input.email);
      if (normalizeRecipients([email]).valid.length === 0) {
        throw new Error(`not a valid email address: ${input.email}`);
      }

      const now = new Date();
      const rows = await all<{ id: string }>(
        ctx,
        db
          .insert(contacts)
          .values({
            id: input.id,
            email,
            name: input.name ?? null,
            allowlisted: input.allowlisted ?? false,
            notes: input.notes ?? null,
            createdAt: now,
            updatedAt: now,
          })
          .onConflictDoUpdate({
            target: contacts.email,
            set: {
              name: input.name ?? null,
              allowlisted: input.allowlisted ?? false,
              notes: input.notes ?? null,
              updatedAt: now,
            },
          })
          .returning({ id: contacts.id }),
      );

      return rows[0]?.id;
    },

    async findByEmail(email: string): Promise<ContactRecord | null> {
      const rows = await all<typeof contacts.$inferSelect>(
        ctx,
        db.select().from(contacts).where(eq(contacts.email, normalizeAddress(email))),
      );
      const row = rows[0];
      return row ? toRecord(row) : null;
    },

    async list(options: { allowlistedOnly?: boolean } = {}): Promise<ContactRecord[]> {
      const rows = await all<typeof contacts.$inferSelect>(
        ctx,
        db.select().from(contacts).orderBy(contacts.email),
      );
      return rows
        .filter((row) => !options.allowlistedOnly || row.allowlisted)
        .map(toRecord);
    },

    async setAllowlisted(email: string, allowlisted: boolean): Promise<void> {
      const result = await run(
        ctx,
        db.update(contacts)
          .set({ allowlisted, updatedAt: new Date() })
          .where(eq(contacts.email, normalizeAddress(email))),
      );

      if (result.changes === 0) throw new Error(`contact not found: ${email}`);
    },

    async touchLastContacted(email: string, at = new Date()): Promise<void> {
      await run(
        ctx,
        db.update(contacts)
          .set({ lastContactedAt: at, updatedAt: new Date() })
          .where(eq(contacts.email, normalizeAddress(email))),
      );
    },

    async remove(email: string): Promise<void> {
      await run(
        ctx,
        db.delete(contacts).where(eq(contacts.email, normalizeAddress(email))),
      );
    },
  };
}

export type ContactsRepo = ReturnType<typeof createContactsRepo>;

function toRecord(row: typeof contacts.$inferSelect): ContactRecord {
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    allowlisted: row.allowlisted,
    notes: row.notes,
    lastContactedAt: row.lastContactedAt,
    createdAt: row.createdAt,
  };
}
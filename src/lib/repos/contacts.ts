import { eq } from "drizzle-orm";
import type { Db } from "../db/client";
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

export function createContactsRepo(db: Db) {
  return {
    upsert(input: ContactInput): string {
      const email = normalizeAddress(input.email);
      if (normalizeRecipients([email]).valid.length === 0) {
        throw new Error(`not a valid email address: ${input.email}`);
      }

      const now = new Date();
      const [row] = db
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
        .returning({ id: contacts.id })
        .all();

      return row.id;
    },

    findByEmail(email: string): ContactRecord | null {
      const row = db
        .select()
        .from(contacts)
        .where(eq(contacts.email, normalizeAddress(email)))
        .get();
      return row ? toRecord(row) : null;
    },

    list(options: { allowlistedOnly?: boolean } = {}): ContactRecord[] {
      const rows = db.select().from(contacts).orderBy(contacts.email).all();
      return rows
        .filter((row) => !options.allowlistedOnly || row.allowlisted)
        .map(toRecord);
    },

    setAllowlisted(email: string, allowlisted: boolean): void {
      const result = db
        .update(contacts)
        .set({ allowlisted, updatedAt: new Date() })
        .where(eq(contacts.email, normalizeAddress(email)))
        .run();

      if (result.changes === 0) throw new Error(`contact not found: ${email}`);
    },

    touchLastContacted(email: string, at = new Date()): void {
      db.update(contacts)
        .set({ lastContactedAt: at, updatedAt: new Date() })
        .where(eq(contacts.email, normalizeAddress(email)))
        .run();
    },

    remove(email: string): void {
      db.delete(contacts).where(eq(contacts.email, normalizeAddress(email))).run();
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

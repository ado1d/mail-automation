import { describe, expect, it } from "vitest";
import { getTableColumns } from "drizzle-orm";
import * as pgSchema from "../schema.pg";
import { MIGRATION_ORDER, TABLE_SPECS, specFor } from "./spec";

type AnyPgTable = Parameters<typeof getTableColumns>[0];

const schemaByTable: Record<string, AnyPgTable> = {
  accounts: pgSchema.accounts,
  contacts: pgSchema.contacts,
  campaigns: pgSchema.campaigns,
  settings: pgSchema.settings,
  audit_log: pgSchema.auditLog,
  allowlist_rules: pgSchema.allowlistRules,
  jobs: pgSchema.jobs,
  messages: pgSchema.messages,
  saved_prompts: pgSchema.savedPrompts,
  drafts: pgSchema.drafts,
  campaign_steps: pgSchema.campaignSteps,
  enrollments: pgSchema.enrollments,
};

describe("PostgreSQL migration spec", () => {
  it("covers all 12 tables in a permutation dependency order", () => {
    expect(TABLE_SPECS).toHaveLength(12);
    expect([...TABLE_SPECS].map((spec) => spec.table).sort()).toEqual(
      Object.keys(schemaByTable).sort(),
    );
    expect([...MIGRATION_ORDER].sort()).toEqual(
      Object.keys(schemaByTable).sort(),
    );
    expect(new Set(MIGRATION_ORDER).size).toBe(MIGRATION_ORDER.length);
    for (const table of MIGRATION_ORDER) {
      expect(specFor(table).table).toBe(table);
    }
  });

  it("matches the PG schema columns and nullability", () => {
    for (const spec of TABLE_SPECS) {
      const columns = Object.values(getTableColumns(schemaByTable[spec.table]));

      expect(spec.columns).toEqual(columns.map((column) => column.name));
      expect(spec.requiredColumns).toEqual(
        columns.filter((column) => column.notNull).map((column) => column.name),
      );
    }
  });

  it("maps column types for conversion", () => {
    expect(specFor("accounts").columnTypes.created_at).toBe("date");
    expect(specFor("accounts").columnTypes.email).toBe("string");
    expect(specFor("contacts").columnTypes.allowlisted).toBe("boolean");
    expect(specFor("messages").columnTypes.cost_micros).toBe("number");
    expect(specFor("messages").columnTypes.sent_at).toBe("date");
  });

  it("orders parents before children using MIGRATION_ORDER", () => {
    const position = new Map(
      MIGRATION_ORDER.map((table, index) => [table, index]),
    );

    for (const spec of TABLE_SPECS) {
      for (const foreignKey of spec.foreignKeys) {
        expect(position.has(foreignKey.referencesTable)).toBe(true);
        expect(position.has(spec.table)).toBe(true);
        expect(position.get(foreignKey.referencesTable)!).toBeLessThan(
          position.get(spec.table)!,
        );
      }
    }
  });

  it("knows the unique and foreign-key metadata", () => {
    expect(specFor("messages").uniqueKeys).toEqual([["idempotency_key"]]);
    expect(specFor("campaigns").lowerUniqueKeys).toEqual([["name"]]);
    expect(specFor("drafts").uniqueKeys).toEqual([]);
    expect(
      specFor("enrollments").foreignKeys.map((foreignKey) => foreignKey.column),
    ).toEqual(["campaign_id", "contact_id"]);
  });
});
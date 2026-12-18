import { getTableColumns } from "drizzle-orm";
import * as pgSchema from "../schema.pg";

type AnyPgTable = Parameters<typeof getTableColumns>[0];

interface ForeignKeyRef {
  column: string;
  referencesTable: string;
  referencesColumn: string;
}

type ColumnType = "string" | "number" | "boolean" | "date";

interface TableDefinition {
  tableName: string;
  table: AnyPgTable;
  timestamps: string[];
  booleans: string[];
  jsonText: string[];
  uniqueKeys: string[][];
  lowerUniqueKeys: string[][];
  foreignKeys: ForeignKeyRef[];
}

const definitions: TableDefinition[] = [
  {
    tableName: "accounts",
    table: pgSchema.accounts,
    timestamps: ["created_at", "updated_at"],
    booleans: [],
    jsonText: [],
    uniqueKeys: [["email"]],
    lowerUniqueKeys: [],
    foreignKeys: [],
  },
  {
    tableName: "contacts",
    table: pgSchema.contacts,
    timestamps: ["last_contacted_at", "created_at", "updated_at"],
    booleans: ["allowlisted"],
    jsonText: [],
    uniqueKeys: [["email"]],
    lowerUniqueKeys: [],
    foreignKeys: [],
  },
  {
    tableName: "campaigns",
    table: pgSchema.campaigns,
    timestamps: ["created_at", "updated_at"],
    booleans: [],
    jsonText: [],
    uniqueKeys: [["name"]],
    lowerUniqueKeys: [["name"]],
    foreignKeys: [],
  },
  {
    tableName: "settings",
    table: pgSchema.settings,
    timestamps: ["updated_at"],
    booleans: [],
    jsonText: ["value"],
    uniqueKeys: [],
    lowerUniqueKeys: [],
    foreignKeys: [],
  },
  {
    tableName: "audit_log",
    table: pgSchema.auditLog,
    timestamps: ["created_at"],
    booleans: [],
    jsonText: ["detail"],
    uniqueKeys: [],
    lowerUniqueKeys: [],
    foreignKeys: [],
  },
  {
    tableName: "allowlist_rules",
    table: pgSchema.allowlistRules,
    timestamps: ["created_at"],
    booleans: ["active"],
    jsonText: [],
    uniqueKeys: [["pattern", "mode"]],
    lowerUniqueKeys: [],
    foreignKeys: [],
  },
  {
    tableName: "jobs",
    table: pgSchema.jobs,
    timestamps: ["run_at", "created_at", "updated_at"],
    booleans: [],
    jsonText: ["payload"],
    uniqueKeys: [],
    lowerUniqueKeys: [],
    foreignKeys: [],
  },
  {
    tableName: "messages",
    table: pgSchema.messages,
    timestamps: ["created_at", "updated_at", "sent_at"],
    booleans: [],
    jsonText: ["cc", "bcc", "attachments", "attachment_summaries"],
    uniqueKeys: [["idempotency_key"]],
    lowerUniqueKeys: [],
    foreignKeys: [
      { column: "account_id", referencesTable: "accounts", referencesColumn: "id" },
    ],
  },
  {
    tableName: "saved_prompts",
    table: pgSchema.savedPrompts,
    timestamps: ["created_at", "updated_at"],
    booleans: [],
    jsonText: ["defaults"],
    uniqueKeys: [["name"]],
    lowerUniqueKeys: [["name"]],
    foreignKeys: [],
  },
  {
    tableName: "drafts",
    table: pgSchema.drafts,
    timestamps: ["created_at"],
    booleans: [],
    jsonText: [],
    uniqueKeys: [],
    lowerUniqueKeys: [],
    foreignKeys: [
      { column: "message_id", referencesTable: "messages", referencesColumn: "id" },
    ],
  },
  {
    tableName: "campaign_steps",
    table: pgSchema.campaignSteps,
    timestamps: ["created_at"],
    booleans: [],
    jsonText: [],
    uniqueKeys: [["campaign_id", "step_no"]],
    lowerUniqueKeys: [],
    foreignKeys: [
      { column: "campaign_id", referencesTable: "campaigns", referencesColumn: "id" },
    ],
  },
  {
    tableName: "enrollments",
    table: pgSchema.enrollments,
    timestamps: ["next_run_at", "created_at", "updated_at"],
    booleans: [],
    jsonText: [],
    uniqueKeys: [["campaign_id", "contact_id"]],
    lowerUniqueKeys: [],
    foreignKeys: [
      { column: "campaign_id", referencesTable: "campaigns", referencesColumn: "id" },
      { column: "contact_id", referencesTable: "contacts", referencesColumn: "id" },
    ],
  },
];

/** Parents first, then children; jobs has no foreign keys. */
export const MIGRATION_ORDER = [
  "accounts",
  "contacts",
  "campaigns",
  "settings",
  "audit_log",
  "allowlist_rules",
  "jobs",
  "messages",
  "saved_prompts",
  "drafts",
  "campaign_steps",
  "enrollments",
];

function columnNames(table: AnyPgTable): string[] {
  return Object.values(getTableColumns(table)).map((column) => column.name);
}

function requiredColumns(table: AnyPgTable): string[] {
  return Object.values(getTableColumns(table))
    .filter((column) => column.notNull)
    .map((column) => column.name);
}

function columnTypes(table: AnyPgTable): Record<string, ColumnType> {
  const result: Record<string, ColumnType> = {};
  for (const column of Object.values(getTableColumns(table))) {
    if (column.dataType === "string") result[column.name] = "string";
    else if (column.dataType === "boolean") result[column.name] = "boolean";
    else if (column.dataType === "date") result[column.name] = "date";
    else result[column.name] = "number";
  }
  return result;
}

export interface TableSpec {
  table: string;
  primaryKey: string;
  columns: string[];
  requiredColumns: string[];
  columnTypes: Record<string, ColumnType>;
  enums: Record<string, string[]>;
  timestamps: string[];
  booleans: string[];
  jsonText: string[];
  uniqueKeys: string[][];
  lowerUniqueKeys: string[][];
  foreignKeys: ForeignKeyRef[];
}

const enumMaps: Record<string, Record<string, string[]>> = {
  accounts: { status: ["connected", "revoked"] },
  campaigns: { status: ["active", "paused", "done"] },
  allowlist_rules: { mode: ["exact", "domain"] },
  jobs: { status: ["pending", "running", "done", "failed"] },
  messages: {
    status: [
      "queued",
      "policy_check",
      "sending",
      "sent",
      "failed",
      "blocked",
      "draft",
      "discarded",
    ],
    source: ["composer", "autoreply", "campaign", "document", "digest"],
  },
  enrollments: { state: ["active", "unsubscribed", "completed"] },
};

export const TABLE_SPECS: TableSpec[] = definitions.map((definition) => ({
  table: definition.tableName,
  primaryKey: definition.tableName === "settings" ? "key" : "id",
  columns: columnNames(definition.table),
  requiredColumns: requiredColumns(definition.table),
  columnTypes: columnTypes(definition.table),
  enums: enumMaps[definition.tableName] ?? {},
  timestamps: definition.timestamps,
  booleans: definition.booleans,
  jsonText: definition.jsonText,
  uniqueKeys: definition.uniqueKeys,
  lowerUniqueKeys: definition.lowerUniqueKeys,
  foreignKeys: definition.foreignKeys,
}));

export function specFor(table: string): TableSpec {
  const spec = TABLE_SPECS.find((candidate) => candidate.table === table);
  if (!spec) throw new Error(`Unknown migration table: ${table}`);
  return spec;
}
import { Client } from "pg";
import {
  MIGRATION_ORDER,
  TABLE_SPECS,
  type TableSpec,
} from "./spec";
import { quoteIdentifier } from "./util";
import { buildInsert, planBatches, safeBatchSize } from "./transform";

export interface VerificationIssue {
  table: string;
  kind: string;
  detail: string;
}

export interface VerificationReport {
  ok: boolean;
  counts: Record<string, { source: number; target: number }>;
  issues: VerificationIssue[];
}

export function createClient(connectionString: string): Client {
  assertDirectTarget(connectionString);
  return new Client({ connectionString });
}

/** Migrations must use a direct/unpooled PostgreSQL URL, never a pooler. */
export function assertDirectTarget(connectionString: string): void {
  let url: URL;
  try {
    url = new URL(connectionString);
  } catch {
    throw new Error("Target is not a valid PostgreSQL connection URL");
  }

  if (url.protocol !== "postgresql:" && url.protocol !== "postgres:") {
    throw new Error("Target must be a postgresql:// connection URL");
  }

  if (url.hostname.includes("pooler")) {
    throw new Error(
      "Refusing a pooled target for migrations. Use the direct/unpooled URL (NEON_DIRECT_URL or DATABASE_URL_UNPOOLED).",
    );
  }
}

interface TargetColumn {
  column_name: string;
  data_type: string;
  is_nullable: string;
  is_identity: string | null;
}

export function expectedColumnType(spec: TableSpec, column: string): string {
  if (spec.timestamps.includes(column)) return "timestamp with time zone";
  if (spec.booleans.includes(column)) return "boolean";
  if (spec.jsonText.includes(column)) return "text";
  if (spec.table === "messages" && column === "cost_micros") return "bigint";
  if (
    (spec.table === "audit_log" || spec.table === "allowlist_rules") &&
    column === "id"
  ) {
    return "integer";
  }
  if (spec.table === "jobs" && column === "attempts") return "integer";
  if (
    spec.table === "campaign_steps" &&
    (column === "step_no" || column === "delay_hours")
  ) {
    return "integer";
  }
  return "text";
}

export async function assertTargetSchema(client: Client): Promise<void> {
  let journalRows: { n: number }[];
  try {
    ({ rows: journalRows } = await client.query<{ n: number }>(
      "SELECT COUNT(*)::int AS n FROM drizzle.__drizzle_migrations",
    ));
  } catch {
    throw new Error(
      "Target has no Drizzle migration journal (drizzle.__drizzle_migrations). Apply the PostgreSQL baseline first (npm run db:migrate).",
    );
  }

  if ((journalRows[0]?.n ?? 0) === 0) {
    throw new Error(
      "Target Drizzle journal is empty; apply the PostgreSQL baseline first (npm run db:migrate).",
    );
  }

  for (const spec of TABLE_SPECS) {
    const { rows } = await client.query<TargetColumn>(
      `SELECT column_name, data_type, is_nullable, is_identity
       FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = $1`,
      [spec.table],
    );
    const actual = new Map(rows.map((row) => [row.column_name, row]));

    const missing = spec.columns.filter((column) => !actual.has(column));
    if (missing.length > 0) {
      throw new Error(
        `Target schema is missing ${spec.table} columns: ${missing.join(", ")}. Apply the PostgreSQL baseline first.`,
      );
    }

    for (const column of spec.columns) {
      const row = actual.get(column)!;
      const expected = expectedColumnType(spec, column);

      if (row.data_type !== expected) {
        throw new Error(
          `Target schema type mismatch for ${spec.table}.${column}: expected ${expected}, found ${row.data_type}. Apply or reset the baseline first.`,
        );
      }

      if (spec.requiredColumns.includes(column) && row.is_nullable === "YES") {
        throw new Error(
          `Target schema column ${spec.table}.${column} must be NOT NULL; apply or reset the baseline first.`,
        );
      }

      if (
        (spec.table === "audit_log" || spec.table === "allowlist_rules") &&
        column === "id" &&
        row.is_identity !== "YES"
      ) {
        throw new Error(
          `Target schema ${spec.table}.id must be an identity column; apply or reset the baseline first.`,
        );
      }
    }
  }

  const { rows: indexes } = await client.query<{
    tablename: string;
    indexdef: string;
  }>(
    `SELECT tablename, indexdef FROM pg_indexes
     WHERE schemaname = 'public' AND tablename = ANY($1::text[])`,
    [["campaigns", "saved_prompts"]],
  );

  const hasCaseInsensitiveUnique = (table: string): boolean =>
    indexes.some(
      (row) =>
        row.tablename === table &&
        /UNIQUE/i.test(row.indexdef) &&
        /lower\(\s*"?name"?\s*\)/i.test(row.indexdef),
    );

  for (const table of ["campaigns", "saved_prompts"]) {
    if (!hasCaseInsensitiveUnique(table)) {
      throw new Error(
        `Target is missing the case-insensitive unique index on ${table}.name. Apply the PostgreSQL baseline first.`,
      );
    }
  }
}

export async function targetCounts(
  client: Client,
  specs: TableSpec[] = TABLE_SPECS,
): Promise<Record<string, number>> {
  const counts: Record<string, number> = {};

  for (const spec of specs) {
    const result = await client.query<{ count: number }>(
      `SELECT COUNT(*)::int AS count FROM ${quoteIdentifier(spec.table)}`,
    );
    counts[spec.table] = result.rows[0]?.count ?? 0;
  }

  return counts;
}

export async function resetSequences(client: Client): Promise<void> {
  for (const table of ["audit_log", "allowlist_rules"]) {
    const result = await client.query<{ seq: string | null }>(
      "SELECT pg_get_serial_sequence($1, 'id') AS seq",
      [table],
    );
    const sequence = result.rows[0]?.seq;

    if (!sequence) {
      throw new Error(`No sequence found for ${table}.id`);
    }

    await client.query(
      `SELECT setval(
        $1::regclass,
        COALESCE((SELECT MAX(id) FROM ${quoteIdentifier(table)}), 1),
        (SELECT MAX(id) FROM ${quoteIdentifier(table)}) IS NOT NULL
      )`,
      [sequence],
    );
  }
}

export async function migrateTable(
  client: Client,
  spec: TableSpec,
  rows: Array<Record<string, unknown>>,
  requestedBatchSize: number,
): Promise<{ table: string; source: number; inserted: number; skipped: number }> {
  const batchSize = safeBatchSize(spec, requestedBatchSize);
  let inserted = 0;

  for (const batch of planBatches(rows, batchSize)) {
    const statement = buildInsert(spec, batch);
    const result = await client.query(statement.text, statement.values);
    inserted += result.rowCount ?? 0;
  }

  return {
    table: spec.table,
    source: rows.length,
    inserted,
    skipped: rows.length - inserted,
  };
}

export async function migrateAll(
  client: Client,
  sourceRows: Map<string, Array<Record<string, unknown>>>,
  batchSize: number,
  log: (message: string) => void,
): Promise<{ inserted: number; skipped: number }> {
  let inserted = 0;
  let skipped = 0;

  for (const table of MIGRATION_ORDER) {
    const spec = TABLE_SPECS.find((candidate) => candidate.table === table);
    if (!spec) throw new Error(`Missing spec for ${table}`);

    const result = await migrateTable(
      client,
      spec,
      sourceRows.get(table) ?? [],
      batchSize,
    );
    inserted += result.inserted;
    skipped += result.skipped;
    log(
      `  ${spec.table}: ${result.inserted} inserted, ${result.skipped} skipped (${result.source} source rows)`,
    );
  }

  return { inserted, skipped };
}

const CONTENT_SAMPLE_SIZE = 25;

function epochMillis(value: unknown): number | null {
  if (value instanceof Date) return value.getTime();
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string") {
    const parsed = Date.parse(value);
    return Number.isNaN(parsed) ? null : parsed;
  }
  return null;
}

/** Compares one source value with one target value, returning a problem or null. */
export function compareColumnValue(
  spec: TableSpec,
  column: string,
  expected: unknown,
  actual: unknown,
): string | null {
  const type = spec.columnTypes[column];

  if (expected === null || expected === undefined) {
    return actual === null || actual === undefined
      ? null
      : `${column}: expected null, found a value`;
  }
  if (actual === null || actual === undefined) {
    return `${column}: missing in target`;
  }

  if (type === "date") {
    const source = epochMillis(expected);
    const target = epochMillis(actual);
    if (source === null || target === null) {
      return `${column}: unparsable timestamp`;
    }
    return source === target ? null : `${column}: timestamp mismatch`;
  }

  if (type === "boolean") {
    const source =
      expected === true || expected === 1
        ? 1
        : expected === false || expected === 0
          ? 0
          : null;
    const target = actual === true ? 1 : actual === false ? 0 : null;
    if (source === null || target === null) return `${column}: boolean mismatch`;
    return source === target ? null : `${column}: boolean mismatch`;
  }

  if (type === "number") {
    const source = typeof expected === "number" ? expected : Number(expected);
    const target = typeof actual === "number" ? actual : Number(actual);
    if (!Number.isFinite(source) || !Number.isFinite(target)) {
      return `${column}: numeric mismatch`;
    }
    return Object.is(source, target) ? null : `${column}: numeric mismatch`;
  }

  const source = String(expected);
  const target = String(actual);
  return source === target ? null : `${column}: text mismatch`;
}

/**
 * Checks values that counts/IDs cannot catch: timestamp bounds and numeric sums
 * for every row, plus a deterministic spot check of full rows. Logs no row
 * values, only columns and aggregate numbers.
 */
async function verifyContent(
  client: Client,
  sourceRows: Map<string, Array<Record<string, unknown>>>,
  specs: TableSpec[],
): Promise<VerificationIssue[]> {
  const issues: VerificationIssue[] = [];

  for (const spec of specs) {
    const source = sourceRows.get(spec.table) ?? [];
    if (source.length === 0) continue;

    for (const column of spec.timestamps) {
      const values = source
        .map((row) => row[column])
        .filter(
          (value): value is number =>
            typeof value === "number" && Number.isFinite(value),
        );

      let sourceMin = Number.POSITIVE_INFINITY;
      let sourceMax = Number.NEGATIVE_INFINITY;
      for (const value of values) {
        sourceMin = Math.min(sourceMin, value);
        sourceMax = Math.max(sourceMax, value);
      }

      const result = await client.query<{ min: Date | null; max: Date | null }>(
        `SELECT MIN(${quoteIdentifier(column)}) AS min,
                MAX(${quoteIdentifier(column)}) AS max
         FROM ${quoteIdentifier(spec.table)}`,
      );
      const row = result.rows[0];
      const targetMin = row?.min ? epochMillis(row.min) : null;
      const targetMax = row?.max ? epochMillis(row.max) : null;

      if (values.length === 0) {
        if (targetMin !== null || targetMax !== null) {
          issues.push({
            table: spec.table,
            kind: "content",
            detail: `${column}: source has no timestamps but target does`,
          });
        }
        continue;
      }

      if (targetMin !== sourceMin || targetMax !== sourceMax) {
        issues.push({
          table: spec.table,
          kind: "content",
          detail: `${column}: range mismatch (source [${sourceMin}, ${sourceMax}], target [${targetMin}, ${targetMax}])`,
        });
      }
    }

    for (const column of spec.columns) {
      if (spec.columnTypes[column] !== "number" || column === spec.primaryKey) {
        continue;
      }

      let sourceSum = 0;
      for (const row of source) {
        const value = row[column];
        const numeric = typeof value === "number" ? value : Number(value);
        if (Number.isFinite(numeric)) sourceSum += numeric;
      }

      const result = await client.query<{ total: string | null }>(
        `SELECT SUM(${quoteIdentifier(column)})::text AS total
         FROM ${quoteIdentifier(spec.table)}`,
      );
      const total = result.rows[0]?.total;
      const targetSum = total === null || total === undefined ? 0 : Number(total);

      if (targetSum !== sourceSum) {
        issues.push({
          table: spec.table,
          kind: "content",
          detail: `${column}: sum mismatch (source ${sourceSum}, target ${targetSum})`,
        });
      }
    }

    const sample = source.slice(0, CONTENT_SAMPLE_SIZE);
    const keys = sample.map((row) => String(row[spec.primaryKey]));
    const placeholders = keys.map((_, index) => `$${index + 1}`).join(", ");
    const result = await client.query<Record<string, unknown>>(
      `SELECT ${spec.columns.map(quoteIdentifier).join(", ")}
       FROM ${quoteIdentifier(spec.table)}
       WHERE ${quoteIdentifier(spec.primaryKey)} IN (${placeholders})`,
      keys,
    );
    const targetById = new Map(
      result.rows.map((row) => [String(row[spec.primaryKey]), row]),
    );

    for (const row of sample) {
      const key = String(row[spec.primaryKey]);
      const target = targetById.get(key);
      if (!target) continue;

      for (const column of spec.columns) {
        const problem = compareColumnValue(spec, column, row[column], target[column]);
        if (problem) {
          issues.push({
            table: spec.table,
            kind: "content",
            detail: `${key}: ${problem}`,
          });
        }
      }
    }
  }

  return issues;
}

async function countDuplicateGroups(
  client: Client,
  table: string,
  key: string[],
  lower: boolean,
): Promise<number> {
  const expressions = key.map((column) =>
    lower ? `lower(${quoteIdentifier(column)})` : quoteIdentifier(column),
  );

  const result = await client.query<{ n: number }>(
    `SELECT COUNT(*)::int AS n
     FROM (
       SELECT 1
       FROM ${quoteIdentifier(table)}
       GROUP BY ${expressions.join(", ")}
       HAVING COUNT(*) > 1
     ) AS groups`,
  );

  return result.rows[0]?.n ?? 0;
}

export async function verifyTarget(
  client: Client,
  sourceRows: Map<string, Array<Record<string, unknown>>>,
  specs: TableSpec[] = TABLE_SPECS,
): Promise<VerificationReport> {
  const issues: VerificationIssue[] = [];
  const counts: Record<string, { source: number; target: number }> = {};
  const targets = await targetCounts(client, specs);

  for (const spec of specs) {
    const source = sourceRows.get(spec.table)?.length ?? 0;
    const target = targets[spec.table] ?? 0;
    counts[spec.table] = { source, target };

    if (source !== target) {
      issues.push({
        table: spec.table,
        kind: "count",
        detail: `source ${source}, target ${target}`,
      });
    }
  }

  for (const spec of specs) {
    const sourceIds = (sourceRows.get(spec.table) ?? []).map((row) =>
      String(row[spec.primaryKey]),
    );
    const result = await client.query<{ id: string | number }>(
      `SELECT ${quoteIdentifier(spec.primaryKey)} AS id FROM ${quoteIdentifier(spec.table)}`,
    );
    const targetIds = new Set(result.rows.map((row) => String(row.id)));
    const sourceSet = new Set(sourceIds);

    const missing = sourceIds.filter((id) => !targetIds.has(id));
    const extra = [...targetIds].filter((id) => !sourceSet.has(id));

    if (missing.length > 0) {
      issues.push({
        table: spec.table,
        kind: "missing",
        detail: `${missing.length} row(s) missing`,
      });
    }
    if (extra.length > 0) {
      issues.push({
        table: spec.table,
        kind: "extra",
        detail: `${extra.length} extra row(s)`,
      });
    }
  }

  for (const spec of specs) {
    for (const foreignKey of spec.foreignKeys) {
      const result = await client.query<{ n: number }>(
        `SELECT COUNT(*)::int AS n
         FROM ${quoteIdentifier(spec.table)} child
         WHERE NOT EXISTS (
           SELECT 1 FROM ${quoteIdentifier(foreignKey.referencesTable)} parent
           WHERE parent."id" = child."${foreignKey.column}"
         )`,
      );
      const count = result.rows[0]?.n ?? 0;

      if (count !== 0) {
        issues.push({
          table: spec.table,
          kind: "orphan",
          detail: `${foreignKey.column} -> ${foreignKey.referencesTable}.id: ${count} orphan(s)`,
        });
      }
    }
  }

  for (const spec of specs) {
    for (const key of spec.uniqueKeys) {
      const duplicates = await countDuplicateGroups(
        client,
        spec.table,
        key,
        false,
      );
      if (duplicates > 0) {
        issues.push({
          table: spec.table,
          kind: "duplicate",
          detail: `(${key.join(", ")}) duplicate group(s): ${duplicates}`,
        });
      }
    }

    for (const key of spec.lowerUniqueKeys) {
      const duplicates = await countDuplicateGroups(
        client,
        spec.table,
        key,
        true,
      );
      if (duplicates > 0) {
        issues.push({
          table: spec.table,
          kind: "duplicate",
          detail: `lower(${key.join(", ")}) duplicate group(s): ${duplicates}`,
        });
      }
    }
  }

  for (const table of ["audit_log", "allowlist_rules"]) {
    const sequence = await client.query<{ seq: string | null }>(
      "SELECT pg_get_serial_sequence($1, 'id') AS seq",
      [table],
    );
    const sequenceName = sequence.rows[0]?.seq;

    if (!sequenceName) {
      issues.push({ table, kind: "sequence", detail: "no sequence found for id" });
      continue;
    }

    const state = await client.query<{ last_value: string | null }>(
      `SELECT last_value
       FROM pg_sequences
       WHERE schemaname = 'public'
       AND sequencename = (
         SELECT relname FROM pg_class
         WHERE oid = to_regclass($1)
       )`,
      [sequenceName],
    );
    const max = await client.query<{ max_id: string | null }>(
      `SELECT MAX(id)::text AS max_id FROM ${quoteIdentifier(table)}`,
    );

    const lastValue =
      state.rows[0]?.last_value === null || state.rows[0]?.last_value === undefined
        ? null
        : Number(state.rows[0].last_value);
    const maxId = max.rows[0]?.max_id === null ? 0 : Number(max.rows[0].max_id);
    const ok =
      maxId > 0
        ? lastValue !== null && lastValue >= maxId
        : lastValue === 1;

    if (!ok) {
      issues.push({
        table,
        kind: "sequence",
        detail: `sequence last_value=${lastValue}, max(id)=${maxId}`,
      });
    }
  }

  issues.push(...(await verifyContent(client, sourceRows, specs)));

  return { ok: issues.length === 0, counts, issues };
}
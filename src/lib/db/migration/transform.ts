import type { TableSpec } from "./spec";
import { quoteIdentifier } from "./util";

export interface ConversionResult {
  value: unknown;
  error: string | null;
}

export function convertColumn(
  spec: TableSpec,
  column: string,
  value: unknown,
): ConversionResult {
  const required = spec.requiredColumns.includes(column);
  const isNull = value === null || value === undefined;

  if (isNull) {
    return required
      ? { value: null, error: `${column} is required` }
      : { value: null, error: null };
  }

  switch (spec.columnTypes[column]) {
    case "date": {
      if (typeof value !== "number" || !Number.isFinite(value)) {
        return {
          value: null,
          error: `${column} must be integer epoch milliseconds`,
        };
      }
      const date = new Date(value);
      if (Number.isNaN(date.getTime())) {
        return { value: null, error: `${column} is not a valid timestamp` };
      }
      return { value: date.toISOString(), error: null };
    }
    case "boolean": {
      if (typeof value === "boolean") return { value, error: null };
      if (value === 0 || value === 1) {
        return { value: value === 1, error: null };
      }
      return { value: null, error: `${column} must be 0/1` };
    }
    case "number": {
      const numeric =
        typeof value === "number"
          ? value
          : typeof value === "string" && value.trim() !== ""
            ? Number(value)
            : Number.NaN;
      if (!Number.isFinite(numeric)) {
        return { value: null, error: `${column} must be a number` };
      }
      if (!Number.isInteger(numeric)) {
        return { value: null, error: `${column} must be an integer` };
      }
      return { value: numeric, error: null };
    }
    case "string":
    default: {
      if (typeof value !== "string") {
        return { value: null, error: `${column} must be text` };
      }
      if (spec.jsonText.includes(column) && value.trim() !== "") {
        try {
          JSON.parse(value);
        } catch {
          return { value: null, error: `${column} is not valid JSON` };
        }
      }

      const allowed = spec.enums[column];
      if (allowed && !allowed.includes(value)) {
        return {
          value: null,
          error: `${column} must be one of: ${allowed.join(", ")}`,
        };
      }

      return { value, error: null };
    }
  }
}

export interface RowValidation {
  rowId: string;
  errors: string[];
}

export function validateRow(
  spec: TableSpec,
  row: Record<string, unknown>,
): RowValidation {
  if (!row || typeof row !== "object") {
    return { rowId: "unknown", errors: ["row is not an object"] };
  }

  const rowId =
    typeof row.id === "string" || typeof row.id === "number"
      ? String(row.id)
      : "unknown";
  const errors: string[] = [];

  for (const column of spec.columns) {
    if (!(column in row)) {
      errors.push(`${column} is missing`);
      continue;
    }
    const result = convertColumn(spec, column, row[column]);
    if (result.error) errors.push(result.error);
  }

  return { rowId, errors };
}

export function planBatches<T>(items: T[], size: number): T[][] {
  const batches: T[][] = [];
  for (let index = 0; index < items.length; index += size) {
    batches.push(items.slice(index, index + size));
  }
  return batches;
}

export function safeBatchSize(spec: TableSpec, requested: number): number {
  const maxByParameters = Math.floor(60_000 / Math.max(1, spec.columns.length));
  return Math.max(1, Math.min(requested, maxByParameters));
}

export interface InsertStatement {
  text: string;
  values: unknown[];
}

export function buildInsert(
  spec: TableSpec,
  batch: Array<Record<string, unknown>>,
): InsertStatement {
  if (batch.length === 0) {
    throw new Error(`Cannot build an insert for an empty batch in ${spec.table}`);
  }

  const values: unknown[] = [];
  const rows = batch.map((row) => {
    const placeholders = spec.columns.map((column) => {
      const result = convertColumn(spec, column, row[column]);
      if (result.error) {
        throw new Error(
          `Cannot build insert for ${spec.table} row ${String(row.id ?? "?")}: ${result.error}`,
        );
      }
      values.push(result.value);
      return `$${values.length}`;
    });
    return `(${placeholders.join(", ")})`;
  });

  if (values.length > 60_000) {
    throw new Error(
      `Batch for ${spec.table} has ${values.length} parameters; the limit is 60000`,
    );
  }

  const text = `INSERT INTO ${quoteIdentifier(spec.table)} (${spec.columns
    .map(quoteIdentifier)
    .join(", ")}) VALUES ${rows.join(", ")} ON CONFLICT DO NOTHING`;

  return { text, values };
}
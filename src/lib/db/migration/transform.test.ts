import { describe, expect, it } from "vitest";
import {
  buildInsert,
  convertColumn,
  planBatches,
  safeBatchSize,
  validateRow,
} from "./transform";
import { specFor } from "./spec";

const accounts = specFor("accounts");
const contacts = specFor("contacts");
const messages = specFor("messages");

describe("convertColumn", () => {
  it("converts epoch milliseconds to an ISO timestamp", () => {
    expect(convertColumn(accounts, "created_at", 0)).toEqual({
      value: "1970-01-01T00:00:00.000Z",
      error: null,
    });
  });

  it("rejects non-numeric timestamps", () => {
    const result = convertColumn(accounts, "created_at", "not-a-time");
    expect(result.value).toBeNull();
    expect(result.error).toContain("epoch milliseconds");
  });

  it("allows null only for nullable columns", () => {
    expect(convertColumn(messages, "sent_at", null)).toEqual({
      value: null,
      error: null,
    });
    expect(convertColumn(accounts, "created_at", null).error).toContain(
      "required",
    );
  });

  it("converts 0/1 booleans", () => {
    expect(convertColumn(contacts, "allowlisted", 0).value).toBe(false);
    expect(convertColumn(contacts, "allowlisted", 1).value).toBe(true);
    expect(convertColumn(contacts, "allowlisted", true).value).toBe(true);
  });

  it("rejects invalid booleans", () => {
    expect(convertColumn(contacts, "allowlisted", 2).error).toContain("0/1");
  });

  it("accepts numeric strings and rejects decimals", () => {
    expect(convertColumn(messages, "cost_micros", "12").value).toBe(12);
    expect(convertColumn(messages, "cost_micros", 1.5).error).toContain(
      "integer",
    );
  });

  it("validates JSON text columns", () => {
    expect(convertColumn(messages, "cc", "[]").value).toBe("[]");
    expect(convertColumn(messages, "cc", "not json").error).toContain(
      "not valid JSON",
    );
  });

  it("rejects non-text values in text columns", () => {
    expect(convertColumn(messages, "body", 5).error).toContain("must be text");
  });
});

describe("validateRow", () => {
  it("accepts a complete valid row", () => {
    const result = validateRow(accounts, {
      id: "acc-1",
      email: "a@example.com",
      refresh_token: "sealed",
      scopes: "read",
      status: "connected",
      created_at: 0,
      updated_at: 0,
    });

    expect(result.errors).toEqual([]);
    expect(result.rowId).toBe("acc-1");
  });

  it("reports the row id and invalid columns", () => {
    const result = validateRow(accounts, {
      id: "acc-2",
      email: "b@example.com",
      refresh_token: "sealed",
      scopes: "read",
      status: "broken",
      created_at: 0,
      updated_at: 0,
    });

    expect(result.rowId).toBe("acc-2");
    expect(result.errors.join(" ")).toContain("status");
  });
});

describe("buildInsert", () => {
  const row = {
    id: "m-1",
    account_id: "acc-1",
    to: "a@example.com",
    cc: "[]",
    bcc: "[]",
    subject: "Hello",
    body: "Body",
    status: "sent",
    source: "composer",
    idempotency_key: "key-1",
    cost_micros: 12,
    created_at: 0,
    updated_at: 0,
  };

  it("builds a multi-row parameterized insert with a conflict clause", () => {
    const statement = buildInsert(messages, [row, row]);

    expect(statement.text).toContain("ON CONFLICT DO NOTHING");
    expect(statement.values).toHaveLength(
      2 * messages.columns.length,
    );
    expect((statement.text.match(/\$\d+/g) ?? []).length).toBe(
      statement.values.length,
    );
  });

  it("caps batch size by the parameter limit", () => {
    expect(safeBatchSize(messages, 1000)).toBeLessThanOrEqual(
      Math.floor(60_000 / messages.columns.length),
    );
  });
});

describe("planBatches", () => {
  it("splits items into the requested batch size", () => {
    expect(planBatches([1, 2, 3, 4, 5], 2)).toEqual([
      [1, 2],
      [3, 4],
      [5],
    ]);
    expect(planBatches([], 3)).toEqual([]);
  });
});
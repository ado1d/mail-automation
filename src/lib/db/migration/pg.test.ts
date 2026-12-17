import { describe, expect, it } from "vitest";
import { compareColumnValue, expectedColumnType } from "./pg";
import { specFor } from "./spec";

describe("expectedColumnType", () => {
  it("maps integer, bigint, boolean, and timestamp columns correctly", () => {
    expect(expectedColumnType(specFor("campaign_steps"), "step_no")).toBe("integer");
    expect(expectedColumnType(specFor("campaign_steps"), "delay_hours")).toBe("integer");
    expect(expectedColumnType(specFor("jobs"), "attempts")).toBe("integer");
    expect(expectedColumnType(specFor("messages"), "cost_micros")).toBe("bigint");
    expect(expectedColumnType(specFor("audit_log"), "id")).toBe("integer");
    expect(expectedColumnType(specFor("accounts"), "id")).toBe("text");
    expect(expectedColumnType(specFor("accounts"), "created_at")).toBe(
      "timestamp with time zone",
    );
    expect(expectedColumnType(specFor("contacts"), "allowlisted")).toBe("boolean");
    expect(expectedColumnType(specFor("settings"), "value")).toBe("text");
  });
});

describe("compareColumnValue", () => {
  it("compares epoch-millisecond timestamps with target Date values", () => {
    const spec = specFor("accounts");

    expect(
      compareColumnValue(spec, "created_at", 1700000000000, new Date(1700000000000)),
    ).toBeNull();
    expect(
      compareColumnValue(spec, "created_at", 1700000000000, new Date(1700000000001)),
    ).toBe("created_at: timestamp mismatch");
  });

  it("compares booleans stored as 0/1 in SQLite with PG booleans", () => {
    const spec = specFor("contacts");

    expect(compareColumnValue(spec, "allowlisted", 1, true)).toBeNull();
    expect(compareColumnValue(spec, "allowlisted", 0, false)).toBeNull();
    expect(compareColumnValue(spec, "allowlisted", 1, false)).toBe(
      "allowlisted: boolean mismatch",
    );
  });

  it("compares bigint values returned as strings by pg", () => {
    const spec = specFor("messages");

    expect(compareColumnValue(spec, "cost_micros", 12, "12")).toBeNull();
    expect(compareColumnValue(spec, "cost_micros", 12, "13")).toBe(
      "cost_micros: numeric mismatch",
    );
  });

  it("treats JSON text as an opaque string", () => {
    const spec = specFor("messages");

    expect(compareColumnValue(spec, "cc", "[]", "[]")).toBeNull();
    expect(compareColumnValue(spec, "cc", "[]", '["a@example.com"]')).toBe(
      "cc: text mismatch",
    );
  });

  it("handles nulls and missing target values without logging values", () => {
    const spec = specFor("messages");

    expect(compareColumnValue(spec, "block_reason", null, null)).toBeNull();
    expect(compareColumnValue(spec, "block_reason", null, "policy")).toBe(
      "block_reason: expected null, found a value",
    );
    expect(compareColumnValue(spec, "block_reason", "policy", undefined)).toBe(
      "block_reason: missing in target",
    );
  });
});
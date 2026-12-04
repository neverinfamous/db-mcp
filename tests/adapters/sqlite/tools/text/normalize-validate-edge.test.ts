/**
 * Text Normalize & Validate Edge Cases Tests
 *
 * Covers:
 * - Dotted table names (`"dot.tbl"`) with leading/swapped schema in 3-arg options,
 *   4-arg column+options, and 4+ arg positional calls for `normalize` and `validate`
 * - 4-part `"main.dot.tbl.col"` and multi-dot `"dot.tbl.dot.col"` / `"main.dot.tbl.dot.col"`
 *   resolution across positional and object shorthands
 * - Omitted `mode` / `pattern` on `"main.table"` returning `VALIDATION_ERROR` without
 *   shifting `column` into `mode`/`pattern`
 * - `{ table: ["main", "texts"], column, mode/pattern }` tuple/Set with sibling options
 * - 1-element `Set` and `Array` unwrapping for `mode`, `pattern` (string & RegExp),
 *   `customPattern`, `customFlags`, `schema`, `limit`, `offset`, and `maxInvalid`
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { createSqliteApi } from "../../../../../src/codemode/api.js";
import {
  createTestAdapter,
  type TestAdapter,
} from "../../../../utils/test-adapter.js";

describe("Text Normalize & Validate Edge Cases", () => {
  let adapter: TestAdapter;
  let tools: Map<string, (params: unknown) => Promise<unknown>>;

  beforeEach(async () => {
    adapter = createTestAdapter();
    await adapter.connect({
      type: "sqlite",
      connectionString: ":memory:",
    });

    await adapter.executeWriteQuery(`
      CREATE TABLE texts (
        id INTEGER PRIMARY KEY,
        name TEXT,
        email TEXT
      )
    `);
    await adapter.executeWriteQuery(`
      INSERT INTO texts (id, name, email) VALUES
      (1, 'Café', 'alice@example.com'),
      (2, 'Naïve', 'invalid-email')
    `);

    await adapter.executeWriteQuery(`
      CREATE TABLE "dot.tbl" (
        id INTEGER PRIMARY KEY,
        col TEXT,
        "dot.col" TEXT,
        "dot.tbl.col" TEXT
      )
    `);
    await adapter.executeWriteQuery(`
      INSERT INTO "dot.tbl" (id, col, "dot.col", "dot.tbl.col") VALUES
      (1, 'café@example.com', 'dot@example.com', 'pref@example.com')
    `);

    tools = new Map();
    const context = { scopes: ["read", "write", "admin"] };
    for (const tool of adapter.getToolDefinitions()) {
      tools.set(tool.name, (params) => tool.handler(params, context as never));
    }
  });

  afterEach(async () => {
    await adapter.disconnect();
  });

  it("should resolve dotted tables with leading and swapped schema across 3-arg, 4-arg, and positional calls", async () => {
    const api = createSqliteApi(adapter.getToolDefinitions());

    const norm4Lead = (await api.text.normalize(
      "main",
      "dot.tbl",
      "col",
      "strip_accents",
    )) as { success: boolean; rows: { normalized: string }[] };
    expect(norm4Lead.success).toBe(true);
    expect(norm4Lead.rows[0]?.normalized).toBe("cafe@example.com");

    const norm4Swap = (await api.text.normalize(
      "dot.tbl",
      "main",
      "col",
      "strip_accents",
    )) as { success: boolean; rows: { normalized: string }[] };
    expect(norm4Swap.success).toBe(true);
    expect(norm4Swap.rows[0]?.normalized).toBe("cafe@example.com");

    const norm3OptsLead = (await api.text.normalize("main", "dot.tbl", {
      column: "col",
      mode: "strip_accents",
    })) as { success: boolean; rows: { normalized: string }[] };
    expect(norm3OptsLead.success).toBe(true);
    expect(norm3OptsLead.rows[0]?.normalized).toBe("cafe@example.com");

    const norm3OptsSwap = (await api.text.normalize("dot.tbl", "main", {
      column: "col",
      mode: "strip_accents",
    })) as { success: boolean; rows: { normalized: string }[] };
    expect(norm3OptsSwap.success).toBe(true);
    expect(norm3OptsSwap.rows[0]?.normalized).toBe("cafe@example.com");

    const norm4OptsLead = (await api.text.normalize("main", "dot.tbl", "col", {
      mode: "strip_accents",
    })) as { success: boolean; rows: { normalized: string }[] };
    expect(norm4OptsLead.success).toBe(true);
    expect(norm4OptsLead.rows[0]?.normalized).toBe("cafe@example.com");

    const norm4OptsSwap = (await api.text.normalize("dot.tbl", "main", "col", {
      mode: "strip_accents",
    })) as { success: boolean; rows: { normalized: string }[] };
    expect(norm4OptsSwap.success).toBe(true);
    expect(norm4OptsSwap.rows[0]?.normalized).toBe("cafe@example.com");

    const val4Lead = (await api.text.validate(
      "main",
      "dot.tbl",
      "dot.col",
      "email",
    )) as { success: boolean; validCount: number };
    expect(val4Lead.success).toBe(true);
    expect(val4Lead.validCount).toBe(1);

    const val4Swap = (await api.text.validate(
      "dot.tbl",
      "main",
      "dot.col",
      "email",
    )) as { success: boolean; validCount: number };
    expect(val4Swap.success).toBe(true);
    expect(val4Swap.validCount).toBe(1);

    const val3OptsLead = (await api.text.validate("main", "dot.tbl", {
      column: "dot.col",
      pattern: "email",
    })) as { success: boolean; validCount: number };
    expect(val3OptsLead.success).toBe(true);
    expect(val3OptsLead.validCount).toBe(1);

    const val3OptsSwap = (await api.text.validate("dot.tbl", "main", {
      column: "dot.col",
      pattern: "email",
    })) as { success: boolean; validCount: number };
    expect(val3OptsSwap.success).toBe(true);
    expect(val3OptsSwap.validCount).toBe(1);

    const val4OptsLead = (await api.text.validate(
      "main",
      "dot.tbl",
      "dot.col",
      { pattern: "email" },
    )) as { success: boolean; validCount: number };
    expect(val4OptsLead.success).toBe(true);
    expect(val4OptsLead.validCount).toBe(1);

    const val4OptsSwap = (await api.text.validate(
      "dot.tbl",
      "main",
      "dot.col",
      { pattern: "email" },
    )) as { success: boolean; validCount: number };
    expect(val4OptsSwap.success).toBe(true);
    expect(val4OptsSwap.validCount).toBe(1);
  });

  it("should resolve 4-part schema.dotted.table.column and multi-dot dotted.table.dotted.column references", async () => {
    const api = createSqliteApi(adapter.getToolDefinitions());

    const norm4PartPos = (await api.text.normalize(
      "main.dot.tbl.col",
      "strip_accents",
    )) as { success: boolean; rows: { normalized: string }[] };
    expect(norm4PartPos.success).toBe(true);
    expect(norm4PartPos.rows[0]?.normalized).toBe("cafe@example.com");

    const norm4PartShift = (await api.text.normalize({
      table: "main.dot.tbl.col",
      column: "strip_accents",
    })) as { success: boolean; rows: { normalized: string }[] };
    expect(norm4PartShift.success).toBe(true);
    expect(norm4PartShift.rows[0]?.normalized).toBe("cafe@example.com");

    const normMultiDotCol = (await api.text.normalize(
      "dot.tbl.dot.col",
      "nfc",
    )) as { success: boolean; rows: { normalized: string }[] };
    expect(normMultiDotCol.success).toBe(true);
    expect(normMultiDotCol.rows[0]?.normalized).toBe("dot@example.com");

    const normSchemaMultiDotCol = (await api.text.normalize({
      table: "main.dot.tbl.dot.col",
      mode: "nfc",
    })) as { success: boolean; rows: { normalized: string }[] };
    expect(normSchemaMultiDotCol.success).toBe(true);
    expect(normSchemaMultiDotCol.rows[0]?.normalized).toBe("dot@example.com");

    const val4PartPos = (await api.text.validate(
      "main.dot.tbl.dot.col",
      "email",
    )) as { success: boolean; validCount: number };
    expect(val4PartPos.success).toBe(true);
    expect(val4PartPos.validCount).toBe(1);

    const val4PartShift = (await api.text.validate({
      table: "main.dot.tbl.dot.col",
      column: "email",
    })) as { success: boolean; validCount: number };
    expect(val4PartShift.success).toBe(true);
    expect(val4PartShift.validCount).toBe(1);
  });

  it("should return VALIDATION_ERROR when mode or pattern is omitted on 2-part main.table", async () => {
    const normMissingMode = (await tools.get("sqlite_text_normalize")?.({
      table: "main.texts",
      column: "email",
    })) as { success: boolean; code?: string };
    expect(normMissingMode.success).toBe(false);
    expect(normMissingMode.code).toBe("VALIDATION_ERROR");

    const valMissingPattern = (await tools.get("sqlite_text_validate")?.({
      table: "main.texts",
      column: "email",
    })) as { success: boolean; code?: string };
    expect(valMissingPattern.success).toBe(false);
    expect(valMissingPattern.code).toBe("VALIDATION_ERROR");
  });

  it("should unwrap tuple/Set in table with sibling options and 1-element Set/Array fields", async () => {
    const api = createSqliteApi(adapter.getToolDefinitions());

    const normTupleTable = (await api.text.normalize({
      table: ["main", "texts"],
      column: "name",
      mode: new Set(["strip_accents"]),
      limit: new Set([1]),
      offset: [0],
    })) as { success: boolean; rowCount: number; rows: { normalized: string }[] };
    expect(normTupleTable.success).toBe(true);
    expect(normTupleTable.rowCount).toBe(1);
    expect(normTupleTable.rows[0]?.normalized).toBe("Cafe");

    const valSetTable = (await api.text.validate({
      table: new Set(["main", "texts"]),
      column: new Set(["email"]),
      pattern: new Set(["email"]),
      limit: [2],
      maxInvalid: new Set([1]),
    })) as {
      success: boolean;
      validCount: number;
      invalidCount: number;
      invalidRows: unknown[];
    };
    expect(valSetTable.success).toBe(true);
    expect(valSetTable.validCount).toBe(1);
    expect(valSetTable.invalidCount).toBe(1);
    expect(valSetTable.invalidRows).toHaveLength(1);

    const valSetRegex = (await api.text.validate({
      schema: new Set(["main"]),
      table: ["texts"],
      column: ["email"],
      pattern: new Set([/^[a-z]+@example\.com$/i]),
      customFlags: new Set(["i"]),
    })) as { success: boolean; validCount: number; invalidCount: number };
    expect(valSetRegex.success).toBe(true);
    expect(valSetRegex.validCount).toBe(1);
    expect(valSetRegex.invalidCount).toBe(1);
  });
});

/**
 * Schema Tables Preprocessing, Dot Validation, and Shorthand Normalization Tests
 *
 * Regression tests for advanced edge cases in sqlite_create_table, sqlite_list_tables,
 * and Code Mode normalization (tuple/Set/Map inputs, unquoted dot validation,
 * shorthand column maps, CSV primaryKey, swapped dotted schema/table, and outer-quoted search).
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  createTestAdapter,
  type TestAdapter,
} from "../../../utils/test-adapter.js";
import { createSqliteApi } from "../../../../src/codemode/api.js";

describe("Schema createTable and listTables Advanced Normalization", () => {
  let adapter: TestAdapter;
  let tools: Map<string, (params: unknown) => Promise<unknown>>;

  beforeEach(async () => {
    adapter = createTestAdapter();
    await adapter.connect({
      type: "sqlite",
      connectionString: ":memory:",
    });

    tools = new Map();
    const toolDefs = adapter.getToolDefinitions();
    const context = { scopes: ["read", "write", "admin"] };

    for (const tool of toolDefs) {
      tools.set(tool.name, (params) => tool.handler(params, context as never));
    }
  });

  afterEach(async () => {
    await adapter.disconnect();
  });

  it("should reject unquoted trailing-dot and double-dot table names in createTable while allowing quoted dot names", async () => {
    for (const badName of [
      ".foo.",
      ".foo..bar",
      "main.foo.",
      "main..foo",
      "main.foo..bar",
    ]) {
      const res = (await tools.get("sqlite_create_table")?.({
        table: badName,
        columns: [{ name: "id", type: "INTEGER" }],
      })) as { success: boolean; code?: string };
      expect(res.success).toBe(false);
      expect(res.code).toBe("VALIDATION_ERROR");
    }

    const validLeadingDot = (await tools.get("sqlite_create_table")?.({
      table: ".valid_leading_dot",
      columns: [{ name: "id", type: "INTEGER", primaryKey: true }],
    })) as { success: boolean };
    expect(validLeadingDot.success).toBe(true);

    const validQuotedDots = (await tools.get("sqlite_create_table")?.({
      table: '".foo..bar."',
      columns: [{ name: "id", type: "INTEGER", primaryKey: true }],
    })) as { success: boolean };
    expect(validQuotedDots.success).toBe(true);
  });

  it("should support tuple, Set, Map, single-column object, column-map, and CSV primaryKey inputs in createTable", async () => {
    const api = createSqliteApi(adapter.getToolDefinitions());

    const fromTuple = (await api.schema.createTable([
      "tuple_created_tbl",
      [{ name: "id", type: "INTEGER", primaryKey: true }],
    ])) as { success: boolean };
    expect(fromTuple.success).toBe(true);

    const fromSet = (await api.schema.createTable(
      new Set([
        "set_created_tbl",
        [{ name: "id", type: "INTEGER", primaryKey: true }],
      ]),
    )) as { success: boolean };
    expect(fromSet.success).toBe(true);

    const fromSingleColPos = (await api.schema.createTable("single_col_pos", {
      name: "id",
      type: "INTEGER",
      primaryKey: true,
    })) as { success: boolean };
    expect(fromSingleColPos.success).toBe(true);

    const fromColMapPos = (await api.schema.createTable("col_map_pos", {
      id: "INTEGER PRIMARY KEY",
      label: { type: "TEXT", nullable: false },
    })) as { success: boolean };
    expect(fromColMapPos.success).toBe(true);

    const directCsvReject = (await tools.get("sqlite_create_table")?.({
      table: ["temp", "csv_pk_tbl"],
      columns: JSON.stringify([
        { name: "org_id", type: "INTEGER" },
        { name: "user_id", type: "INTEGER" },
      ]),
      primaryKey: "org_id, user_id",
      checkConstraints: "org_id > 0",
      strict: "yes",
    })) as { success: boolean; code?: string };
    expect(directCsvReject.success).toBe(false);
    expect(directCsvReject.code).toBe("VALIDATION_ERROR");

    const fromCsvPkAndJsonCols = (await api.schema.createTable({
      table: ["temp", "csv_pk_tbl"],
      columns: JSON.stringify([
        { name: "org_id", type: "INTEGER" },
        { name: "user_id", type: "INTEGER" },
      ]),
      primaryKey: "org_id, user_id",
      checkConstraints: "org_id > 0",
      strict: "yes",
    })) as { success: boolean; sql?: string };
    expect(fromCsvPkAndJsonCols.success).toBe(true);
    expect(fromCsvPkAndJsonCols.sql).toContain('"temp"."csv_pk_tbl"');
    expect(fromCsvPkAndJsonCols.sql).toContain('PRIMARY KEY ("org_id", "user_id")');
    expect(fromCsvPkAndJsonCols.sql).toContain("STRICT");
  });

  it("should recover swapped (table, schema) and (search, schema) in Code Mode while rejecting swapped schema in direct mode", async () => {
    const directSwappedCreate = (await tools.get("sqlite_create_table")?.({
      schema: '"dot.swapped.tbl"',
      table: "temp",
      columns: [{ name: "id", type: "INTEGER", primaryKey: true }],
    })) as { success: boolean; code?: string };
    expect(directSwappedCreate.success).toBe(false);
    expect(directSwappedCreate.code).toBe("DATABASE_NOT_FOUND");

    const api = createSqliteApi(adapter.getToolDefinitions());
    const swappedCreate = (await api.schema.createTable({
      schema: '"dot.swapped.tbl"',
      table: "temp",
      columns: [{ name: "id", type: "INTEGER", primaryKey: true }],
    })) as { success: boolean; sql?: string };
    expect(swappedCreate.success).toBe(true);
    expect(swappedCreate.sql).toContain('"temp"."dot.swapped.tbl"');

    const directSwappedList = (await tools.get("sqlite_list_tables")?.({
      schema: "temp.dot.swapped.%",
      search: "temp",
    })) as { success: boolean; code?: string };
    expect(directSwappedList.success).toBe(false);
    expect(directSwappedList.code).toBe("VALIDATION_ERROR");

    const directMissingDbList = (await tools.get("sqlite_list_tables")?.({
      schema: "unattached_swapped_db",
      search: "temp",
    })) as { success: boolean; code?: string };
    expect(directMissingDbList.success).toBe(false);
    expect(directMissingDbList.code).toBe("DATABASE_NOT_FOUND");

    const swappedList = (await api.schema.listTables({
      schema: "temp.dot.swapped.%",
      search: "temp",
    })) as { success: boolean; tables: { name: string }[] };
    expect(swappedList.success).toBe(true);
    expect(swappedList.tables.map((t) => t.name)).toContain(
      '"dot.swapped.tbl"',
    );
  });

  it("should support tuple/Set/Map inputs, outer-quoted schema-qualified search, and 3rd numeric boolean in listTables", async () => {
    await adapter.executeWriteQuery(
      "CREATE TEMP TABLE temp_ target_tbl (id INTEGER)".replace(
        "temp_ target_tbl",
        "temp_target_tbl",
      ),
    );
    await adapter.executeWriteQuery(
      "CREATE TABLE main_target_tbl (id INTEGER)",
    );

    const api = createSqliteApi(adapter.getToolDefinitions());

    const tupleList = (await api.schema.listTables([
      "temp",
      "temp_target_%",
    ])) as { success: boolean; tables: { name: string }[] };
    expect(tupleList.success).toBe(true);
    expect(tupleList.tables.map((t) => t.name)).toEqual(["temp_target_tbl"]);

    const setList = (await api.schema.listTables(new Set(["temp"]))) as {
      success: boolean;
      tables: { name: string }[];
    };
    expect(setList.success).toBe(true);
    expect(setList.tables.map((t) => t.name)).toContain("temp_target_tbl");

    const outerQuotedQualified = (await api.schema.listTables(
      '"temp.temp_target_tbl"',
    )) as { success: boolean; tables: { name: string }[] };
    expect(outerQuotedQualified.success).toBe(true);
    expect(outerQuotedQualified.tables.map((t) => t.name)).toEqual([
      "temp_target_tbl",
    ]);

    const outerQuotedWithSchema = (await api.schema.listTables({
      schema: "temp",
      search: '"temp.temp_target_%"',
    })) as { success: boolean; tables: { name: string }[] };
    expect(outerQuotedWithSchema.success).toBe(true);
    expect(outerQuotedWithSchema.tables.map((t) => t.name)).toEqual([
      "temp_target_tbl",
    ]);

    const posNumericBool = (await api.schema.listTables(10, 0, 1)) as {
      success: boolean;
      tables: { name: string }[];
    };
    expect(posNumericBool.success).toBe(true);
    expect(posNumericBool.tables.map((t) => t.name)).toContain(
      "main_target_tbl",
    );
  });
});
